import { inArray } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { EARTH_RADIUS_KM, Position } from '../../src/common/earth';
import { Database } from '../../src/database/connect-database';
import { restaurants, riders, users } from '../../src/database/schema/actors';
import { UserResponse } from '../../src/modules/auth/auth.dto';
import { ActorsResponse } from '../../src/modules/eval/eval.dto';
import { MenuResponse } from '../../src/modules/restaurants/restaurants.dto';
import { RestaurantsService } from '../../src/modules/restaurants/restaurants.service';
import { JobsService } from '../../src/queue/jobs.service';
import { createTestApp, TestApp } from '../support/test-app';
import { connectTestRedis } from './setup/test-redis';
import { connectTestDatabase } from './setup/test-rows';

const NEAR = { lat: 12.97, lng: 77.59 };
const ENABLED = { EVAL_HOOKS_ENABLED: 'true' };
// Redis rounds positions by less than a metre.
const TOLERANCE_KM = 0.001;

let testApp: TestApp;
let database: Database;
let redis: Redis;

beforeAll(async () => {
  database = await connectTestDatabase();
  redis = await connectTestRedis();
  testApp = await createTestApp([], ENABLED, { database, redis });
});
// Also closes both stores.
afterAll(() => testApp.app.close());

const send = (body: object, { app } = testApp) =>
  request(app.getHttpServer()).post('/api/eval/actors').send(body);
const get = (path: string, token: string) =>
  request(testApp.app.getHttpServer()).get(path).set('Authorization', `Bearer ${token}`);

async function create(body: object): Promise<ActorsResponse> {
  const response = await send({ near: NEAR, ...body }).expect(201);
  return response.body as ActorsResponse;
}

const idsOf = (actors: { id: string }[]) => actors.map(({ id }) => id);
const usersOf = (actors: { id: string }[]) =>
  database
    .select()
    .from(users)
    .where(inArray(users.id, idsOf(actors)));
const restaurantsOf = (actors: { id: string }[]) =>
  database
    .select()
    .from(restaurants)
    .where(inArray(restaurants.id, idsOf(actors)));

function distanceKm(a: Position, b: Position): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const h =
    Math.sin(radians(a.lat - b.lat) / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(radians(a.lng - b.lng) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

function expectWithin(positions: Position[], radiusKm: number): void {
  for (const position of positions) {
    expect(distanceKm(NEAR, position)).toBeLessThanOrEqual(radiusKm + TOLERANCE_KM);
  }
}

describe('POST /api/eval/actors', () => {
  it('returns exactly the shape of the brief', async () => {
    const body = await create({ riders: 2, restaurants: 3, customers: 4, rider_capacity: 3 });

    expect(Object.keys(body)).toEqual(['riders', 'restaurants', 'customers']);
    expect([body.riders, body.restaurants, body.customers].map((list) => list.length)).toEqual([
      2, 3, 4,
    ]);
    for (const rider of body.riders) {
      expect(Object.keys(rider)).toEqual(['id', 'token', 'capacity']);
      expect(rider.capacity).toBe(3);
    }
    for (const actor of [...body.restaurants, ...body.customers]) {
      expect(Object.keys(actor)).toEqual(['id', 'token']);
    }
    const stored = await database
      .select()
      .from(riders)
      .where(inArray(riders.id, idsOf(body.riders)));
    expect(stored.map(({ capacity, activeOrders }) => [capacity, activeOrders])).toEqual([
      [3, 0],
      [3, 0],
    ]);
  });

  it('returns tokens that work for the role and the id of each actor', async () => {
    const body = await create({ riders: 3, restaurants: 3, customers: 3 });
    const me = async (token: string) => {
      const response = await get('/api/auth/me', token).expect(200);
      return (response.body as UserResponse).user;
    };

    for (const { id, token } of body.riders) {
      expect(await me(token)).toMatchObject({ id, role: 'rider', restaurant_id: null });
    }
    for (const { id, token } of body.customers) {
      expect(await me(token)).toMatchObject({ id, role: 'customer', restaurant_id: null });
    }
    for (const { id, token } of body.restaurants) {
      expect(await me(token)).toMatchObject({ role: 'restaurant', restaurant_id: id });
      // Checks the restaurant id inside the token itself.
      await request(testApp.app.getHttpServer())
        .post(`/api/restaurants/${id}/menu-items`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Lassi', price: 60 })
        .expect(201);
    }
  });

  it('stores numbered eval users without a password', async () => {
    const body = await create({ riders: 2, restaurants: 2, customers: 2 });
    const places = await restaurantsOf(body.restaurants);
    const owners = places.map(({ ownerUserId }) => ({ id: ownerUserId }));
    const rows = await usersOf([...body.riders, ...body.customers, ...owners]);

    expect(rows.map(({ name }) => name).sort()).toEqual([
      'Eval Customer 1',
      'Eval Customer 2',
      'Eval Restaurant 1',
      'Eval Restaurant 2',
      'Eval Rider 1',
      'Eval Rider 2',
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ isEval: true, passwordHash: null });
      expect(row.email).toMatch(/^eval-[0-9a-f-]{36}@eval\.invalid$/);
    }
    for (const { ownerUserId, name } of places) {
      expect(rows.find(({ id }) => id === ownerUserId)?.name).toBe(name);
    }
  });

  it('places restaurants within 2 km and customers within 3 km', async () => {
    const body = await create({ restaurants: 100, customers: 100 });
    const places = await restaurantsOf(body.restaurants);
    const homes = (await usersOf(body.customers)).map((user) => ({
      lat: user.defaultLat!,
      lng: user.defaultLng!,
    }));

    expect(places).toHaveLength(100);
    expect(places.every(({ isOpen, avgPrepMinutes }) => isOpen && avgPrepMinutes === 15)).toBe(
      true,
    );
    expectWithin(places, 2);
    expectWithin(homes, 3);
    expect(new Set(homes.map(({ lat }) => lat)).size).toBe(100);
  });

  it('puts every rider online within 2 km', async () => {
    const startedAt = Date.now();
    const ids = idsOf((await create({ riders: 100 })).riders);
    const finishedAt = Date.now();

    const positions = (await redis.geopos('geo:riders', ...ids)).map((position) => ({
      lng: Number(position![0]),
      lat: Number(position![1]),
    }));
    expectWithin(positions, 2);

    const seen = (await redis.zmscore('riders:last_seen', ...ids)).map(Number);
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(startedAt);
    expect(Math.max(...seen)).toBeLessThanOrEqual(finishedAt);

    for (const [index, id] of ids.entries()) {
      const latest = await redis.hgetall(`rider:${id}:loc`);
      expect(Object.keys(latest).sort()).toEqual(['lat', 'lng', 'ts']);
      expect(Number(latest.ts)).toBe(seen[index]);
      const position = { lat: Number(latest.lat), lng: Number(latest.lng) };
      expect(distanceKm(position, positions[index]!)).toBeLessThan(TOLERANCE_KM);
    }
  });

  it('starts no search for waiting orders, which an earlier test can have left', async () => {
    const matchRider = jest.spyOn(testApp.app.get(JobsService, { strict: false }), 'matchRider');
    await create({ riders: 3 });

    expect(matchRider).not.toHaveBeenCalled();
    matchRider.mockRestore();
  });

  it('gives every restaurant the same menu of 5 items', async () => {
    const { restaurants: created } = await create({ restaurants: 2 });

    for (const { id, token } of created) {
      const response = await get(`/api/restaurants/${id}/menu`, token).expect(200);
      const { items } = response.body as MenuResponse;
      expect(items.map(({ name, price }) => [name, price])).toEqual([
        ['Butter Chicken', 299],
        ['Chicken Biryani', 349],
        ['Masala Dosa', 99],
        ['Paneer Tikka', 229],
        ['Veg Biryani', 179],
      ]);
      expect(items.every(({ is_available }) => is_available)).toBe(true);
    }
  });

  it.each([
    [{}, [0, 0, 0]],
    [{ riders: 1 }, [1, 0, 0]],
    [{ restaurants: 1 }, [0, 1, 0]],
    [{ customers: 1, role: 'admin' }, [0, 0, 1]],
  ])('creates only what %j asks for', async (counts, expected) => {
    const body = await create(counts);

    expect([body.riders.length, body.restaurants.length, body.customers.length]).toEqual(expected);
    expect(body.riders.every(({ capacity }) => capacity === 2)).toBe(true);
  });

  it('creates 500 of each in one call', async () => {
    const body = await create({ riders: 500, restaurants: 500, customers: 500 });
    const all = [...body.riders, ...body.restaurants, ...body.customers];

    expect(new Set(idsOf(all)).size).toBe(1_500);
    expect(new Set(all.map(({ token }) => token)).size).toBe(1_500);
    expect(await usersOf([...body.riders, ...body.customers])).toHaveLength(1_000);
    expect(await restaurantsOf(body.restaurants)).toHaveLength(500);
  });

  it.each([85, -85])('accepts a latitude of %d, the limit', async (lat) => {
    await create({ riders: 50, near: { lat, lng: 180 } });
  });

  it.each([
    ['riders', { riders: 501 }],
    ['restaurants', { restaurants: 501 }],
    ['customers', { customers: 501 }],
    ['riders', { riders: -1 }],
    ['riders', { riders: 1.5 }],
    ['riders', { riders: '10' }],
    ['riders', { riders: null }],
    ['rider_capacity', { rider_capacity: 0 }],
    ['rider_capacity', { rider_capacity: 6 }],
    ['rider_capacity', { rider_capacity: null }],
    ['near', { near: undefined }],
    ['near', { near: null }],
    ['near', { near: [] }],
    ['near.lng', { near: { lat: 12.97 } }],
    ['near.lat', { near: { lat: 85.1, lng: 77.59 } }],
    ['near.lat', { near: { lat: '12.97', lng: 77.59 } }],
  ])('refuses an invalid %s: %j', async (field, changes) => {
    const before = await database.$count(users);
    const response = await send({ near: NEAR, customers: 1, ...changes }).expect(400);
    const { error } = response.body as {
      error: { code: string; details: { fields: { field: string }[] } };
    };

    expect(error.code).toBe('VALIDATION_FAILED');
    expect(new Set(error.details.fields.map((problem) => problem.field))).toEqual(new Set([field]));
    expect(await database.$count(users)).toBe(before);
  });

  it('leaves no users behind when the restaurants cannot be created', async () => {
    const before = await database.$count(users);
    const createWithMenu = jest
      .spyOn(testApp.app.get(RestaurantsService), 'createWithMenu')
      .mockRejectedValueOnce(new Error('Test failure'));
    await send({ near: NEAR, riders: 1, restaurants: 1 }).expect(500);

    expect(createWithMenu).toHaveBeenCalledTimes(1);
    createWithMenu.mockRestore();
    expect(await database.$count(users)).toBe(before);
  });

  it('never writes a token to the log', async () => {
    const { riders: created } = await create({ riders: 1 });

    expect(testApp.logLines.join()).toContain('/api/eval/actors');
    expect(testApp.logLines.join()).not.toContain(created[0]!.token);
  });
});

describe('with a failing Redis', () => {
  let brokenRedis: Redis;
  let brokenApp: TestApp;

  beforeAll(async () => {
    brokenRedis = await connectTestRedis(1);
    brokenApp = await createTestApp([], ENABLED, {
      database: await connectTestDatabase(),
      redis: brokenRedis,
    });
  });
  afterAll(() => brokenApp.app.close());

  const expectFailure = async () => {
    const response = await send({ near: NEAR, riders: 1 }, brokenApp).expect(500);
    expect(response.body).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
  };

  it('answers with an error when one command fails', async () => {
    await brokenRedis.set('geo:riders', 'not a list of positions');

    await expectFailure();
    expect(brokenApp.logLines.join()).toContain('WRONGTYPE');
  });

  it('answers with an error when the connection is closed', async () => {
    await brokenRedis.del('geo:riders');
    brokenRedis.disconnect();

    await expectFailure();
  });
});

describe('without EVAL_HOOKS_ENABLED', () => {
  it.each([{ near: NEAR, riders: 1 }, { riders: 'many' }])('hides the hook: %j', async (body) => {
    const disabled = await createTestApp();
    const response = await send(body, disabled).expect(404);
    await disabled.app.close();

    expect(response.body).toMatchObject({ error: { code: 'EVAL_DISABLED' } });
  });
});
