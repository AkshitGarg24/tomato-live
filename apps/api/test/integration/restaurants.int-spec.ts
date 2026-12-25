import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { AuthUser, Role } from '../../src/common/auth/auth-user';
import { Database } from '../../src/database/connect-database';
import { menuItems, restaurants } from '../../src/database/schema/actors';
import { TokenService } from '../../src/modules/auth/token.service';
import { MenuItemDto, RestaurantsResponse } from '../../src/modules/restaurants/restaurants.dto';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, TestApp } from '../support/test-app';
import { connectTestDatabase, createRestaurant, createUser, restaurantOf } from './setup/test-rows';

let testApp: TestApp;
let database: Database;

beforeAll(async () => {
  database = await connectTestDatabase();
  testApp = await createTestApp([], {}, { ...fakeStores(), database });
});
// Also closes the database.
afterAll(() => testApp.app.close());

function tokenOf(role: Role, restaurantId: string | null = null): string {
  const user: AuthUser = { id: randomUUID(), role, restaurantId };
  return testApp.app.get(TokenService).issue(user).token;
}

const http = () => request(testApp.app.getHttpServer());
const get = (path: string, token = tokenOf('customer')) =>
  http().get(path).set('Authorization', `Bearer ${token}`);
const list = (query: object) => get('/api/restaurants').query(query);
const addItem = (id: string, token: string, body: object = { name: 'Dosa', price: 99 }) =>
  http()
    .post(`/api/restaurants/${id}/menu-items`)
    .set('Authorization', `Bearer ${token}`)
    .send(body);

async function createRestaurantAt(lat: number, lng: number): Promise<string> {
  const owner = await createUser(database, 'restaurant');
  const [created] = await database
    .insert(restaurants)
    .values({ ...restaurantOf(owner.id), lat, lng })
    .returning();
  return created!.id;
}

/** Follows next_cursor to the end. Returns the ids of every page. */
async function readPages(query: object): Promise<string[][]> {
  const pages: string[][] = [];
  let cursor: string | null | undefined;
  do {
    const response = await list({ ...query, ...(cursor && { cursor }) }).expect(200);
    const { data, next_cursor } = response.body as RestaurantsResponse;
    pages.push(data.map(({ id }) => id));
    cursor = next_cursor;
  } while (cursor && pages.length < 50);
  return pages;
}

const itemsOf = (restaurantId: string) =>
  database.select().from(menuItems).where(eq(menuItems.restaurantId, restaurantId));

/** One field can have several problems. */
function expectInvalid(body: unknown, field: string): void {
  const { error } = body as {
    error: { code: string; details: { fields: { field: string }[] } };
  };
  expect(error.code).toBe('VALIDATION_FAILED');
  expect(new Set(error.details.fields.map((problem) => problem.field))).toEqual(new Set([field]));
}

describe('GET /api/restaurants', () => {
  // On the equator, 0.01 degrees are 1.11 km. No other test creates restaurants there.
  it('lists the restaurants within the radius, nearest first', async () => {
    const far = await createRestaurantAt(0, 10.04);
    const near = await createRestaurantAt(0, 10.01);
    const outside = await createRestaurantAt(0, 10.05);

    const response = await list({ near: '0,10' }).expect(200);
    expect(response.body).toEqual({
      data: [
        {
          id: near,
          name: 'Test restaurant',
          lat: 0,
          lng: 10.01,
          is_open: true,
          avg_prep_minutes: 15,
          distance_km: 1.11,
        },
        expect.objectContaining({ id: far, distance_km: 4.45 }),
      ],
      next_cursor: null,
    });

    expect(await readPages({ near: '0, 10', radius_km: 2 })).toEqual([[near]]);
    expect(await readPages({ near: '0,10', radius_km: 5.57 })).toEqual([[near, far, outside]]);
  });

  it('measures across the 180th meridian', async () => {
    const id = await createRestaurantAt(0, -179.99);
    const response = await list({ near: '0,179.99' }).expect(200);

    expect(response.body).toMatchObject({ data: [{ id, distance_km: 2.22 }] });
  });

  it('returns every restaurant once across pages, also with equal distances', async () => {
    const ids = [];
    for (const lng of [20.01, 20.01, 20.01, 20.02, 19.99]) {
      ids.push(await createRestaurantAt(0, lng));
    }
    const pages = await readPages({ near: '0,20', limit: 2 });

    expect(pages.map((page) => page.length)).toEqual([2, 2, 1]);
    expect(pages.flat().sort()).toEqual([...ids].sort());
    expect(pages.flat().at(-1)).toBe(ids[3]);
  });

  it('lists all restaurants in the order of their ids without "near"', async () => {
    const all = await database.select({ id: restaurants.id }).from(restaurants);
    const pages = await readPages({ limit: 3, radius_km: 1 });
    const response = await list({}).expect(200);

    expect(pages.flat()).toEqual(all.map(({ id }) => id).sort());
    expect((response.body as RestaurantsResponse).data[0]).toMatchObject({ distance_km: null });
  });

  it('has no page after an unknown cursor', async () => {
    const response = await list({ cursor: randomUUID() }).expect(200);

    expect(response.body).toEqual({ data: [], next_cursor: null });
  });

  it.each([
    ['near', ''],
    ['near', '12.97'],
    ['near', '12.97,77.59,1'],
    ['near', '91,77.59'],
    ['near', '12.97,181'],
    ['near', 'a,b'],
    ['near', '12.97,'],
    ['near', ['12.97', '77.59']],
    ['radius_km', '0'],
    ['radius_km', '50.1'],
    ['radius_km', 'far'],
    ['limit', '0'],
    ['limit', '101'],
    ['limit', '1.5'],
    ['cursor', 'abc'],
  ])('refuses %s = %j', async (field, value) => {
    const response = await list({ [field]: value }).expect(400);

    expectInvalid(response.body, field);
  });

  it('is open to every role, but needs a token', async () => {
    for (const role of ['customer', 'restaurant', 'rider', 'admin'] as const) {
      await get('/api/restaurants', tokenOf(role)).expect(200);
    }
    await http().get('/api/restaurants').expect(401);
  });
});

describe('GET /api/restaurants/:id/menu', () => {
  it('returns the items sorted by name, with prices in rupees', async () => {
    const { id } = await createRestaurant(database);
    await database.insert(menuItems).values([
      { restaurantId: id, name: 'Vada', pricePaise: 4_950, isAvailable: false },
      { restaurantId: id, name: 'Dosa', pricePaise: 19_900, isAvailable: true },
    ]);
    const response = await get(`/api/restaurants/${id}/menu`).expect(200);
    const itemId = expect.stringMatching(/^[0-9a-f-]{36}$/) as string;

    expect(response.body).toEqual({
      restaurant_id: id,
      items: [
        { id: itemId, name: 'Dosa', price: 199, is_available: true },
        { id: itemId, name: 'Vada', price: 49.5, is_available: false },
      ],
    });
  });

  it('returns 404 for an unknown id and 400 for a malformed one', async () => {
    const unknown = await get(`/api/restaurants/${randomUUID()}/menu`).expect(404);
    expect(unknown.body).toMatchObject({ error: { code: 'NOT_FOUND' } });

    const malformed = await get('/api/restaurants/abc/menu').expect(400);
    expectInvalid(malformed.body, 'id');
  });
});

describe('POST /api/restaurants/:id/menu-items', () => {
  it('adds an item for the owner, and the menu shows it', async () => {
    const { id } = await createRestaurant(database);
    const body = { name: ' Dosa ', price: 19.99 };
    const response = await addItem(id, tokenOf('restaurant', id), body).expect(201);
    const item = response.body as MenuItemDto;

    expect(item).toEqual({ id: item.id, name: 'Dosa', price: 19.99, is_available: true });
    expect(await itemsOf(id)).toMatchObject([{ pricePaise: 1_999 }]);
    const menu = await get(`/api/restaurants/${id}/menu`).expect(200);
    expect(menu.body).toEqual({ restaurant_id: id, items: [item] });
  });

  it('accepts an unavailable item, and the id in capital letters', async () => {
    const { id } = await createRestaurant(database);
    const body = { name: 'Dosa', price: 99, is_available: false };
    const token = tokenOf('restaurant', id);
    const response = await addItem(id.toUpperCase(), token, body).expect(201);

    expect(response.body).toMatchObject({ is_available: false });
  });

  it('allows an admin for every restaurant', async () => {
    const { id } = await createRestaurant(database);

    await addItem(id, tokenOf('admin')).expect(201);
  });

  it('gives the same 404 for a foreign and for a missing restaurant', async () => {
    const { id } = await createRestaurant(database);
    const missing = randomUUID();
    const responses = [
      await addItem(id, tokenOf('restaurant', randomUUID())),
      await addItem(id, tokenOf('restaurant')),
      await addItem(missing, tokenOf('admin')),
      // The token is still valid, but the restaurant is gone.
      await addItem(missing, tokenOf('restaurant', missing)),
    ];

    for (const { status, body } of responses) {
      expect(status).toBe(404);
      expect(body).toMatchObject({
        error: { code: 'NOT_FOUND', message: 'Restaurant not found.', details: {} },
      });
    }
    expect(await itemsOf(id)).toEqual([]);
  });

  it.each(['customer', 'rider'] as const)(
    'refuses a %s, before it checks the body',
    async (role) => {
      const { id } = await createRestaurant(database);
      const response = await addItem(id, tokenOf(role), {}).expect(403);

      expect(response.body).toMatchObject({ error: { code: 'FORBIDDEN' } });
    },
  );

  it.each([
    ['name', ''],
    ['name', undefined],
    ['price', undefined],
    ['price', 0],
    ['price', 1.999],
    ['price', 0.0000001],
    ['price', 100_001],
    ['price', '99'],
    ['is_available', 'yes'],
    ['is_available', null],
  ])('refuses %s = %j', async (field, value) => {
    const { id } = await createRestaurant(database);
    const body = { name: 'Dosa', price: 99, [field]: value };
    const response = await addItem(id, tokenOf('restaurant', id), body).expect(400);

    expectInvalid(response.body, field);
  });
});
