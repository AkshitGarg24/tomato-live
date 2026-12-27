import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import type { Database } from '../../src/database/connect-database';
import { databaseTime } from '../../src/database/database-time';
import { offers } from '../../src/database/schema/offers';
import { LocationService } from '../../src/modules/location/location.service';
import type { RidersResponse, StatsResponse } from '../../src/modules/admin/ops.dto';
import { admin, customer, rider, staffOf } from '../support/callers';
import { bearerOf } from '../support/event-stream';
import { createTestApp, TestApp } from '../support/test-app';
import { timeWhileDisconnected } from './setup/redis-proxy';
import { connectTestRedis } from './setup/test-redis';
import { connectTestDatabase, createOrder, createRider, offerOf } from './setup/test-rows';

const DATABASE_NUMBER = 29;

let testApp: TestApp;
let database: Database;
let redis: Redis;

beforeAll(async () => {
  database = await connectTestDatabase();
  redis = await connectTestRedis(DATABASE_NUMBER);
  await redis.flushdb();
  testApp = await createTestApp([], {}, { database, redis });
});
afterAll(() => testApp.app.close());

const get = (path: string, user: AuthUser = admin) =>
  request(testApp.app.getHttpServer())
    .get(`/api/admin/${path}`)
    .set('Authorization', bearerOf(testApp.app, user));

describe.each(['stats', 'riders'])('GET /api/admin/%s', (path) => {
  it('refuses other roles', async () => {
    for (const user of [customer(randomUUID()), rider(randomUUID()), staffOf(randomUUID())]) {
      await get(path, user).expect(403);
    }
  });
});

describe('GET /api/admin/stats', () => {
  const read = async () => (await get('stats').expect(200)).body as StatsResponse;

  it('is empty without orders', async () => {
    expect(await read()).toEqual({
      orders_by_status: {
        PLACED: 0,
        ACCEPTED: 0,
        READY: 0,
        PICKED_UP: 0,
        DELIVERED: 0,
        CANCELLED: 0,
      },
      waiting_orders: 0,
      time_to_assign_seconds: { p50: null, p95: null },
      expired_offers: 0,
      riders_online: 0,
    });
  });

  it('counts the orders of the last 24 hours', async () => {
    const now = await databaseTime(database);
    const ago = (seconds: number) => new Date(now.getTime() - seconds * 1_000);
    const { id: riderId } = await createRider(database);
    const waiting = await createOrder(database, { status: 'READY', readyAt: ago(5) });
    for (const seconds of [2, 4, 6]) {
      const [readyAt, assignedAt] = [ago(60), ago(60 - seconds)];
      await createOrder(database, { status: 'READY', riderId, readyAt, assignedAt });
    }
    const old = { createdAt: ago(25 * 3_600), readyAt: ago(9_000), assignedAt: ago(1) };
    await createOrder(database, { status: 'DELIVERED', riderId, ...old });
    await database.insert(offers).values(offerOf(waiting.id, riderId, 'EXPIRED'));

    expect(await read()).toMatchObject({
      orders_by_status: { READY: 4, DELIVERED: 0 },
      waiting_orders: 1,
      time_to_assign_seconds: { p50: 4, p95: 5.8 },
      expired_offers: 1,
    });
  });

  it('answers without the riders while Redis is down', async () => {
    await timeWhileDisconnected(redis, async () => {
      expect((await read()).riders_online).toBeNull();
    });
  });
});

describe('GET /api/admin/riders', () => {
  const read = async (query = '') =>
    ((await get(`riders${query}`).expect(200)).body as RidersResponse).data;

  it('shows riders who are online or carry an order', async () => {
    const online = await createRider(database);
    const lost = await createRider(database, { activeOrders: 1 });
    await createRider(database);
    const location = testApp.app.get(LocationService, { strict: false });
    await location.putOnline([{ id: online.id, lat: 12.97, lng: 77.59 }]);

    const riders = await read();
    expect(riders).toHaveLength(2);
    expect(riders).toContainEqual({
      id: online.id,
      name: 'Test user',
      capacity: 2,
      active_orders: 0,
      online: true,
      lat: 12.97,
      lng: 77.59,
      last_seen_at: expect.any(String) as string,
    });
    expect(riders).toContainEqual(
      expect.objectContaining({ id: lost.id, active_orders: 1, online: false, lat: null }),
    );
    expect((await read('?online=true')).map(({ id }) => id)).toEqual([online.id]);
  });

  it('refuses an unknown filter', () => get('riders?online=yes').expect(400));
});
