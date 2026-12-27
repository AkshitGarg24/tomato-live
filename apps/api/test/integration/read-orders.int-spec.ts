import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import { ErrorResponse } from '../../src/common/errors/error-response.dto';
import { createLogger } from '../../src/common/logger/logger';
import { Database } from '../../src/database/connect-database';
import { offers } from '../../src/database/schema/offers';
import { orderEvents, orderItems } from '../../src/database/schema/orders';
import { TokenService } from '../../src/modules/auth/token.service';
import { LocationService } from '../../src/modules/location/location.service';
import { OrderDto, OrdersResponse } from '../../src/modules/orders/orders.dto';
import { connectRedis } from '../../src/redis/connect-redis';
import { admin, customer, rider, staffOf } from '../support/callers';
import { createTestApp, TestApp } from '../support/test-app';
import { RedisProxy, timeWhileDisconnected, timeWhileSilent } from './setup/redis-proxy';
import { testRedisUrl } from './setup/test-redis';
import {
  connectTestDatabase,
  createOrder,
  createRestaurant,
  createRider,
  createUser,
  offerOf,
  withOneConnection,
} from './setup/test-rows';

let testApp: TestApp;
let database: Database;
/** Between the app and Redis. */
let proxy: RedisProxy;
let redis: Redis;

beforeAll(async () => {
  database = await connectTestDatabase();
  proxy = new RedisProxy(new URL(testRedisUrl()));
  redis = await connectRedis(await proxy.listen(), createLogger({ write: () => undefined }));
  testApp = await createTestApp([], {}, { database, redis });
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  // Also closes the database and Redis.
  await testApp.app.close();
  proxy.close();
});

const get = (user: AuthUser, path: string, query: object = {}) =>
  request(testApp.app.getHttpServer())
    .get(path)
    .query(query)
    .set('Authorization', `Bearer ${testApp.app.get(TokenService).issue(user).token}`);
const getOrder = (user: AuthUser, id: string) => get(user, `/api/orders/${id}`);

async function readList(user: AuthUser, query: object = {}, path = '/api/orders') {
  const response = await get(user, path, query).expect(200);
  const { data, next_cursor } = response.body as OrdersResponse;
  return { ids: data.map(({ id }) => id), next_cursor };
}

async function expectNotFound(user: AuthUser, id: string): Promise<void> {
  const response = await getOrder(user, id).expect(404);

  expect((response.body as ErrorResponse).error).toMatchObject({
    code: 'NOT_FOUND',
    message: 'Order not found.',
    details: {},
  });
}

function expectInvalid(response: request.Response, field: string): void {
  expect(response.status).toBe(400);
  expect(response.body).toMatchObject({
    error: { code: 'VALIDATION_FAILED', details: { fields: [{ field }] } },
  });
}

describe('GET /api/orders/:id', () => {
  it('shows an order to its customer, its restaurant and an admin', async () => {
    const { id, customerId, restaurantId } = await createOrder(database);

    for (const user of [customer(customerId), staffOf(restaurantId), admin]) {
      const response = await getOrder(user, id.toUpperCase()).expect(200);
      expect(response.body).toMatchObject({ id, status: 'PLACED', total: 438 });
    }
  });

  it('gives everyone else the 404 of a missing order', async () => {
    const { id } = await createOrder(database);
    const strangers = [
      customer(randomUUID()),
      staffOf((await createRestaurant(database)).id),
      staffOf(null),
      rider((await createRider(database)).id),
    ];

    for (const user of strangers) await expectNotFound(user, id);
    for (const user of [...strangers, admin]) await expectNotFound(user, randomUUID());
  });

  it('refuses a malformed id', async () => {
    expectInvalid(await getOrder(admin, 'abc'), 'id');
  });

  it('shows an offered order to the rider only while the offer is open', async () => {
    const { id: riderId } = await createRider(database);
    const { id: otherId } = await createRider(database);
    const open = await createOrder(database, { status: 'READY' });
    const declined = await createOrder(database, { status: 'READY' });
    await database
      .insert(offers)
      .values([offerOf(open.id, riderId), offerOf(declined.id, riderId, 'DECLINED')]);

    const response = await getOrder(rider(riderId), open.id).expect(200);
    expect(response.body).toMatchObject({ id: open.id, rider: null });
    await expectNotFound(rider(otherId), open.id);
    await expectNotFound(rider(riderId), declined.id);

    // Expired, but no job has changed the offer yet.
    await database.update(offers).set({ expiresAt: sql`clock_timestamp()` });
    await expectNotFound(rider(riderId), open.id);
  });

  it('shows an assigned order with its rider and an ETA', async () => {
    const { id: riderId } = await createRider(database);
    const { id } = await createOrder(database, { status: 'READY', riderId });
    const response = await getOrder(rider(riderId), id).expect(200);

    // Promised for a time in the past.
    expect(response.body).toMatchObject({
      rider_id: riderId,
      rider: { id: riderId, name: 'Test user', vehicle: 'bike' },
      eta: { stage: 'TO_RESTAURANT' },
      is_late: true,
    });
  });

  it('sorts the items by position and the timeline by event', async () => {
    const { id: orderId, customerId } = await createOrder(database);
    const line = { orderId, name: 'Third', unitPricePaise: 100, quantity: 1, position: 3 };
    await database
      .insert(orderItems)
      .values([
        line,
        { ...line, name: 'First', position: 1 },
        { ...line, name: 'Second', position: 2 },
      ]);
    const event = { orderId, actorType: 'system' as const };
    await database.insert(orderEvents).values([
      { ...event, type: 'ORDER_PLACED' },
      { ...event, type: 'PAYMENT_SUCCEEDED' },
      { ...event, type: 'STATUS_CHANGED', payload: { from: 'PLACED', to: 'ACCEPTED' } },
    ]);
    const response = await getOrder(customer(customerId), orderId).expect(200);
    const { items, timeline } = response.body as OrderDto;

    expect(items.map(({ name }) => name)).toEqual(['First', 'Second', 'Third']);
    expect(timeline).toMatchObject([
      { type: 'ORDER_PLACED' },
      { type: 'PAYMENT_SUCCEEDED' },
      { type: 'STATUS_CHANGED', status: 'ACCEPTED' },
    ]);
  });

  it('needs only one connection, also for a rider with an offer', async () => {
    const { id: riderId } = await createRider(database);
    const { id } = await createOrder(database, { status: 'READY' });
    await database.insert(offers).values(offerOf(id, riderId));

    await withOneConnection(database, () => getOrder(rider(riderId), id).expect(200));
  });
});

describe('GET /api/orders', () => {
  it('lists only the orders of the caller, and all for an admin', async () => {
    const { id: riderId } = await createRider(database);
    const own = await createOrder(database, { status: 'READY', riderId });
    const offered = await createOrder(database, { status: 'READY' });
    await database.insert(offers).values(offerOf(offered.id, riderId));

    for (const user of [customer(own.customerId), staffOf(own.restaurantId), rider(riderId)]) {
      expect(await readList(user)).toEqual({ ids: [own.id], next_cursor: null });
    }
    expect((await readList(admin, { limit: 2 })).ids).toEqual([offered.id, own.id]);
    expect((await readList(staffOf(null))).ids).toEqual([]);
  });

  it('gives each order of a page its own items and events', async () => {
    const { id: customerId } = await createUser(database, 'customer');
    for (const name of ['Dosa', 'Vada']) {
      const { id: orderId } = await createOrder(database, { customerId });
      const line = { orderId, name, unitPricePaise: 100, quantity: 1, position: 1 };
      await database.insert(orderItems).values(line);
      await database.insert(orderEvents).values({ orderId, type: name, actorType: 'system' });
    }
    const response = await get(customer(customerId), '/api/orders').expect(200);

    expect(response.body).toMatchObject({
      data: [
        { items: [{ name: 'Vada' }], timeline: [{ type: 'Vada' }] },
        { items: [{ name: 'Dosa' }], timeline: [{ type: 'Dosa' }] },
      ],
    });
  });

  it('returns every order once across pages, newest first, also with equal times', async () => {
    const { id: customerId } = await createUser(database, 'customer');
    const created = [];
    for (const minute of [1, 2, 2, 2, 3]) {
      const createdAt = new Date(Date.UTC(2026, 11, 21, 8, minute));
      created.push(await createOrder(database, { customerId, createdAt }));
    }
    const pages: string[][] = [];
    let cursor: string | null = null;
    do {
      const page = await readList(customer(customerId), { limit: 2, ...(cursor && { cursor }) });
      pages.push(page.ids);
      cursor = page.next_cursor;
    } while (cursor && pages.length < 10);

    expect(pages.map((page) => page.length)).toEqual([2, 2, 1]);
    const [oldest, ...equal] = created.map(({ id }) => id);
    const newest = equal.pop();
    expect(pages.flat()).toEqual([newest, ...equal.sort().reverse(), oldest]);
  });

  it('filters by status, and continues after an order that no longer has it', async () => {
    const { id: customerId } = await createUser(database, 'customer');
    const user = customer(customerId);
    const oldest = await createOrder(database, { customerId, status: 'READY' });
    const cancelled = await createOrder(database, { customerId, status: 'CANCELLED' });
    const newest = await createOrder(database, { customerId, status: 'READY' });

    expect((await readList(user, { status: 'READY' })).ids).toEqual([newest.id, oldest.id]);
    expect((await readList(user, { status: 'cancelled' })).ids).toEqual([cancelled.id]);
    expect((await readList(user, { status: 'DELIVERED' })).ids).toEqual([]);
    expect((await readList(user, { status: 'READY', cursor: cancelled.id })).ids).toEqual([
      oldest.id,
    ]);
  });

  it('has no page after an unknown cursor, nor after the order of someone else', async () => {
    const own = await createOrder(database);
    const foreign = await createOrder(database);

    for (const cursor of [randomUUID(), foreign.id]) {
      expect(await readList(customer(own.customerId), { cursor })).toEqual({
        ids: [],
        next_cursor: null,
      });
    }
  });

  it.each([
    ['status', 'COOKING'],
    ['status', ''],
    ['status', ['READY', 'PLACED']],
    ['limit', '0'],
    ['limit', '101'],
    ['cursor', 'abc'],
  ])('refuses %s = %j', async (field, value) => {
    expectInvalid(await get(admin, '/api/orders', { [field]: value }), field);
  });
});

describe('GET /api/restaurants/:id/orders', () => {
  const pathOf = (id: string) => `/api/restaurants/${id}/orders`;

  it('lists the orders of the restaurant for its owner and an admin', async () => {
    const older = await createOrder(database);
    const { restaurantId } = older;
    const newer = await createOrder(database, { restaurantId, status: 'READY' });
    await createOrder(database);

    for (const user of [staffOf(restaurantId), admin]) {
      const { ids } = await readList(user, {}, pathOf(restaurantId));
      expect(ids).toEqual([newer.id, older.id]);
      const ready = await readList(user, { status: 'ready' }, pathOf(restaurantId));
      expect(ready.ids).toEqual([newer.id]);
    }
  });

  it('has no page after the order of another restaurant, also for an admin', async () => {
    const { restaurantId } = await createOrder(database);
    const foreign = await createOrder(database);
    const { ids } = await readList(admin, { cursor: foreign.id }, pathOf(restaurantId));

    expect(ids).toEqual([]);
  });

  it('gives the same 404 for a foreign and for a missing restaurant', async () => {
    const { id } = await createRestaurant(database);
    const responses = [
      await get(staffOf(randomUUID()), pathOf(id)),
      await get(admin, pathOf(randomUUID())),
    ];

    for (const { status, body } of responses) {
      expect(status).toBe(404);
      expect(body).toMatchObject({
        error: { code: 'NOT_FOUND', message: 'Restaurant not found.' },
      });
    }
  });

  it('refuses customers and riders', async () => {
    const { id } = await createRestaurant(database);

    await get(customer(randomUUID()), pathOf(id)).expect(403);
    await get(rider(randomUUID()), pathOf(id)).expect(403);
  });
});

describe('the ETA of orders with a rider', () => {
  const locationOf = () => testApp.app.get(LocationService, { strict: false });
  const readOne = async (id: string) => (await getOrder(admin, id).expect(200)).body as OrderDto;
  const failures = () =>
    testApp.logLines.filter((line) => line.includes('"order.position_failed"'));

  /** The restaurant is about 1.55 km from the customer: 363.4 s, and 120 s for each handover. */
  async function createCarriedOrder(changes: Parameters<typeof createOrder>[1] = {}) {
    const { id: riderId } = await createRider(database);
    // Assigned long ago, so that no time is left for the ride without a position.
    const assignedAt = new Date('2026-12-21T08:00:00Z');
    const order = await createOrder(database, { status: 'READY', riderId, assignedAt, ...changes });
    return { ...order, riderId };
  }

  it('comes from the position, before and after the pickup', async () => {
    const before = await createCarriedOrder();
    const after = await createCarriedOrder({ status: 'PICKED_UP' });
    expect((await readOne(before.id)).eta).toMatchObject({ eta_seconds: 484 });

    // Standing 0.01 degrees (about 1.11 km, 261 s) north of the restaurant, and at the door.
    await locationOf().recordPing(before.riderId, { lat: 12.98, lng: 77.59, speed: 0 });
    await locationOf().recordPing(after.riderId, { lat: 12.98, lng: 77.6 });

    expect((await readOne(before.id)).eta).toMatchObject({
      eta_seconds: 744,
      stage: 'TO_RESTAURANT',
    });
    expect((await readOne(after.id)).eta).toMatchObject({ eta_seconds: 120, stage: 'TO_CUSTOMER' });

    // 36 km/h counts as 30, so both rides (about 2.67 km) take 156 s per km.
    await locationOf().recordPing(before.riderId, { lat: 12.98, lng: 77.59, speed: 10 });
    expect((await readOne(before.id)).eta).toMatchObject({ eta_seconds: 536 });
  });

  it('decides whether the order is late', async () => {
    const promisedDeliveryAt = new Date(Date.now() + 10 * 60_000);
    const { id, riderId } = await createCarriedOrder({ promisedDeliveryAt });
    expect(await readOne(id)).toMatchObject({ is_late: false });

    await locationOf().recordPing(riderId, { lat: 12.98, lng: 77.59 });
    expect(await readOne(id)).toMatchObject({ is_late: true });
  });

  it('comes from the own rider of each order in a list, with one round trip', async () => {
    const { id: restaurantId } = await createRestaurant(database);
    const created: { id: string; riderId: string }[] = [];
    for (let index = 0; index < 20; index++) {
      created.push(await createCarriedOrder({ restaurantId, status: 'PICKED_UP' }));
    }
    // Each one is further away from the customer.
    for (const [index, { riderId }] of created.entries()) {
      await locationOf().recordPing(riderId, { lat: 12.98 + index / 100, lng: 77.6 });
    }
    const pipeline = jest.spyOn(redis, 'pipeline');
    const responses = [
      await get(admin, `/api/restaurants/${restaurantId}/orders`).expect(200),
      await get(staffOf(restaurantId), '/api/orders').expect(200),
    ];

    expect(pipeline).toHaveBeenCalledTimes(2);
    for (const { body } of responses) {
      const { data } = body as OrdersResponse;
      expect(data.map(({ id }) => id)).toEqual(created.map(({ id }) => id).reverse());
      data.reverse().forEach(({ eta }, index) => {
        // 0.01 degrees are about 260 s.
        expect(Math.abs(eta!.eta_seconds - 120 - index * 260.2)).toBeLessThan(3);
      });
    }
  });

  it('reads no position for an order that has ended', async () => {
    const { id } = await createCarriedOrder({ status: 'DELIVERED', deliveredAt: new Date() });
    const latestPositions = jest.spyOn(locationOf(), 'latestPositions');

    expect((await readOne(id)).eta).toBeNull();
    expect(latestPositions).toHaveBeenCalledWith([]);
  });

  it.each([
    ['is not connected', (work: () => Promise<unknown>) => timeWhileDisconnected(redis, work), 900],
    [
      'does not answer',
      (work: () => Promise<unknown>) => timeWhileSilent(proxy, redis, work),
      2_000,
    ],
  ])('uses typical times when Redis %s', async (_name, whileFailing, limitMs) => {
    const { id, riderId, restaurantId } = await createCarriedOrder();
    await locationOf().recordPing(riderId, { lat: 12.98, lng: 77.59 });
    testApp.logLines.length = 0;

    let order: OrderDto | undefined;
    expect(await whileFailing(async () => (order = await readOne(id)))).toBeLessThan(limitMs);
    expect(order!.eta).toMatchObject({ eta_seconds: 484, stage: 'TO_RESTAURANT' });
    expect(failures()).toHaveLength(1);

    const path = `/api/restaurants/${restaurantId}/orders`;
    expect(await whileFailing(() => get(admin, path).expect(200))).toBeLessThan(limitMs);
    expect(failures()).toHaveLength(2);
    // The next request works again.
    expect((await readOne(id)).eta).toMatchObject({ eta_seconds: 744 });
  });
});
