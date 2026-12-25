import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { Role } from '../../src/common/auth/auth-user';
import { Database } from '../../src/database/connect-database';
import { restaurants, riders, users } from '../../src/database/schema/actors';
import { LoginResponse, UserResponse } from '../../src/modules/auth/auth.dto';
import { TokenService } from '../../src/modules/auth/token.service';
import { RestaurantsService } from '../../src/modules/restaurants/restaurants.service';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, TestApp } from '../support/test-app';
import { connectTestDatabase } from './setup/test-rows';

const PASSWORD = 'correct-password';
const RESTAURANT = { name: 'Dosa Corner', lat: 12.97, lng: 77.59 };

let testApp: TestApp;
let database: Database;

beforeAll(async () => {
  database = await connectTestDatabase();
  testApp = await createTestApp([], {}, { ...fakeStores(), database });
});
// Also closes the database.
afterAll(() => testApp.app.close());

const http = () => request(testApp.app.getHttpServer());

/** Sends a valid user with the given changes, as a user of the given role. */
function createUser(changes: object, caller: Role = 'admin') {
  const user = { id: randomUUID(), role: caller, restaurantId: null };
  const { token } = testApp.app.get(TokenService).issue(user);
  return http()
    .post('/api/admin/users')
    .set('Authorization', `Bearer ${token}`)
    .send({ email: newEmail(), password: PASSWORD, name: 'Asha', ...changes });
}

const newEmail = () => `${randomUUID()}@example.com`;
const usersWith = (email: string) => database.select().from(users).where(eq(users.email, email));
const riderRows = (id: string) => database.select().from(riders).where(eq(riders.id, id));
const restaurantRows = (ownerId: string) =>
  database.select().from(restaurants).where(eq(restaurants.ownerUserId, ownerId));

async function created(changes: object): Promise<UserResponse['user']> {
  const response = await createUser(changes).expect(201);
  expect(Object.keys(response.body as object)).toEqual(['user']);
  return (response.body as UserResponse).user;
}

describe('POST /api/admin/users', () => {
  it.each(['customer', 'restaurant', 'rider', 'admin'] as const)(
    'creates a %s who can log in',
    async (role) => {
      const email = newEmail();
      const user = await created({
        email: email.toUpperCase(),
        role,
        ...(role === 'restaurant' && { restaurant: RESTAURANT }),
      });
      const [restaurant] = await restaurantRows(user.id);
      const restaurantId = restaurant?.id ?? null;

      expect(user).toEqual({
        id: user.id,
        email,
        name: 'Asha',
        role,
        restaurant_id: restaurantId,
        created_at: user.created_at,
      });
      expect(restaurantId !== null).toBe(role === 'restaurant');
      expect(await riderRows(user.id)).toHaveLength(role === 'rider' ? 1 : 0);

      const login = await http().post('/api/auth/login').send({ email, password: PASSWORD });
      const { token } = login.body as LoginResponse;
      const claims = new JwtService().decode<Record<string, unknown>>(token);
      expect(login.body).toMatchObject({ user });
      expect(claims).toMatchObject({ sub: user.id, role });
      expect(claims.restaurant_id ?? null).toBe(restaurantId);
    },
  );

  it('stores the restaurant, open at once', async () => {
    const user = await created({ role: 'restaurant', restaurant: RESTAURANT });

    expect(await restaurantRows(user.id)).toMatchObject([
      { ...RESTAURANT, isOpen: true, avgPrepMinutes: 15 },
    ]);
  });

  it.each([
    { rider: undefined, capacity: 2 },
    { rider: {}, capacity: 2 },
    { rider: { capacity: 1 }, capacity: 1 },
    { rider: { capacity: 5 }, capacity: 5 },
  ])('gives a rider with $rider a capacity of $capacity', async ({ rider, capacity }) => {
    const user = await created({ role: 'rider', rider });

    expect(await riderRows(user.id)).toMatchObject([{ capacity, activeOrders: 0 }]);
  });

  it('ignores the details of another role, even invalid ones', async () => {
    const details = { restaurant: { lat: 999 }, rider: 'none' };
    const user = await created({ role: 'customer', ...details });

    expect(user.restaurant_id).toBeNull();
    expect(await restaurantRows(user.id)).toEqual([]);
    expect(await riderRows(user.id)).toEqual([]);
  });

  it.each([
    ['role', { role: undefined }],
    ['role', { role: 'system' }],
    ['password', { role: 'customer', password: 'short' }],
    ['restaurant', { role: 'restaurant' }],
    ['restaurant', { role: 'restaurant', restaurant: null }],
    ['restaurant', { role: 'restaurant', restaurant: [] }],
    ['restaurant.name', { role: 'restaurant', restaurant: { ...RESTAURANT, name: ' ' } }],
    ['restaurant.lat', { role: 'restaurant', restaurant: { ...RESTAURANT, lat: 90.1 } }],
    ['restaurant.lat', { role: 'restaurant', restaurant: { ...RESTAURANT, lat: '12.97' } }],
    ['restaurant.lng', { role: 'restaurant', restaurant: { ...RESTAURANT, lng: -180.1 } }],
    ['rider', { role: 'rider', rider: [] }],
    ['rider.capacity', { role: 'rider', rider: { capacity: null } }],
    ['rider.capacity', { role: 'rider', rider: { capacity: 0 } }],
    ['rider.capacity', { role: 'rider', rider: { capacity: 6 } }],
    ['rider.capacity', { role: 'rider', rider: { capacity: 1.5 } }],
  ])('refuses an invalid %s: %j', async (field, changes) => {
    const email = newEmail();
    const response = await createUser({ email, ...changes }).expect(400);
    const { error } = response.body as {
      error: { code: string; details: { fields: { field: string }[] } };
    };

    expect(error.code).toBe('VALIDATION_FAILED');
    expect(new Set(error.details.fields.map((problem) => problem.field))).toEqual(new Set([field]));
    expect(await usersWith(email)).toEqual([]);
  });

  it('refuses an email that exists, and creates no second row', async () => {
    const { email } = await created({ role: 'customer' });
    const before = await database.$count(restaurants);
    const response = await createUser({
      email,
      role: 'restaurant',
      restaurant: RESTAURANT,
    }).expect(409);

    expect(response.body).toMatchObject({ error: { code: 'EMAIL_TAKEN' } });
    expect(await database.$count(restaurants)).toBe(before);
  });

  it('leaves no user behind when the restaurant cannot be created', async () => {
    const email = newEmail();
    const create = jest
      .spyOn(testApp.app.get(RestaurantsService), 'create')
      .mockRejectedValueOnce(new Error('Test failure'));
    await createUser({ email, role: 'restaurant', restaurant: RESTAURANT }).expect(500);

    expect(create).toHaveBeenCalledTimes(1);
    create.mockRestore();
    expect(await usersWith(email)).toEqual([]);
  });

  it.each(['customer', 'restaurant', 'rider'] as const)('refuses a %s as caller', async (role) => {
    const response = await createUser({ role: 'admin' }, role).expect(403);

    expect(response.body).toMatchObject({ error: { code: 'FORBIDDEN' } });
  });

  it('never shows the password or its hash', async () => {
    const email = newEmail();
    const responses = [
      await createUser({ email, role: 'customer' }),
      await createUser({ email, role: 'customer' }),
    ];
    const visible = [...responses.map(({ text }) => text), ...testApp.logLines].join();

    expect(visible).not.toMatch(/argon2|correct-password/);
  });
});
