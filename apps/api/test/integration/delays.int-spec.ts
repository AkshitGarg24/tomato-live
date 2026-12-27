import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import { createLogger } from '../../src/common/logger/logger';
import { connectDatabase, type Database } from '../../src/database/connect-database';
import { databaseTime } from '../../src/database/database-time';
import { orderEvents, orders } from '../../src/database/schema/orders';
import type { DelaysResponse } from '../../src/modules/admin/delays.dto';
import { LocationService } from '../../src/modules/location/location.service';
import { RiderStopsService } from '../../src/modules/location/rider-stops.service';
import { OrderDelayService } from '../../src/modules/orders/order-delay.service';
import type { OrderDto, OrdersResponse } from '../../src/modules/orders/orders.dto';
import { DELAY_CHECK_QUEUE, DelaySweeper } from '../../src/modules/support/delay-sweeper';
import { DelayModule } from '../../src/modules/support/delay.module';
import { DelayService } from '../../src/modules/support/delay.service';
import { TrackingTimes } from '../../src/modules/tracking/tracking-times';
import { admin, customer, rider, staffOf } from '../support/callers';
import { bearerOf, openStream } from '../support/event-stream';
import { createTestApp, createTestModule, createTestWorker, TestApp } from '../support/test-app';
import { createTestDatabase } from './setup/test-database';
import { connectTestRedis, recordMessages, testRedisUrl } from './setup/test-redis';
import { createOrder, createRider } from './setup/test-rows';

const DATABASE_NUMBER = 23;
// Between the restaurant and the customer of createOrder(), about 780 m away from both.
const HALFWAY = { lat: 12.975, lng: 77.595 };

type Changes = NonNullable<Parameters<typeof createOrder>[1]>;

let modules: TestingModule;
let testApp: TestApp;
let database: Database;
let redis: Redis;
let sweeper: DelaySweeper;
let messages: Awaited<ReturnType<typeof recordMessages>>;
let now: Date;
let log: jest.SpyInstance;
let warn: jest.SpyInstance;

const service = <T>(type: new (...args: never[]) => T): T => modules.get(type, { strict: false });
const silentLogger = createLogger({ write: () => undefined });

beforeAll(async () => {
  const url = await createTestDatabase();
  const connect = async () => ({
    database: await connectDatabase(url, silentLogger),
    redis: await connectTestRedis(DATABASE_NUMBER),
  });
  ({ database, redis } = await connect());
  await redis.flushdb();
  modules = await createTestModule(DelayModule, { database, redis });
  testApp = await createTestApp([], {}, await connect());
  // So long that a stream learns of a delay only from the message.
  Object.assign(testApp.app.get(TrackingTimes, { strict: false }), { checkEveryMs: 600_000 });
  await testApp.app.listen(0, '127.0.0.1');
  messages = await recordMessages();
  // The tests call process() themselves, so nothing is ever added to a queue.
  const queue = { name: 'test', on: () => undefined } as unknown as Queue;
  sweeper = new DelaySweeper(queue, redis, service(DelayService), service(OrderDelayService));
});
beforeEach(async () => {
  now = await databaseTime(database);
  log = jest.spyOn(Logger.prototype, 'log');
  warn = jest.spyOn(Logger.prototype, 'warn');
});
afterEach(async () => {
  jest.restoreAllMocks();
  // The orders of one test must not take part in the next one.
  await database
    .update(orders)
    .set({ status: 'CANCELLED' })
    .where(notInArray(orders.status, ['DELIVERED', 'CANCELLED']));
});
afterAll(async () => {
  messages.close();
  await testApp.app.close();
  // Also closes the stores.
  await modules.close();
});

const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const inMinutes = (minutes: number) => ago(-minutes);

/** Late, unpaid for 10 minutes. */
const unpaid = (changes: Changes = {}) =>
  createOrder(database, { createdAt: ago(10), promisedDeliveryAt: ago(1), ...changes });
const accepted = (changes: Changes = {}) =>
  unpaid({ status: 'ACCEPTED', createdAt: ago(30), acceptedAt: ago(30), ...changes });
const searching = (changes: Changes = {}) =>
  accepted({ status: 'READY', readyAt: ago(10), dispatchStatus: 'SEARCHING', ...changes });

interface RiderState {
  silentSeconds?: number;
  standingSeconds?: number;
}

/** A rider whose latest position is halfway to the customer. */
async function riderHalfway({ silentSeconds = 0, standingSeconds }: RiderState = {}) {
  const { id } = await createRider(database, { activeOrders: 1 });
  const ts = Date.now() - silentSeconds * 1_000;
  await redis.hset(`rider:${id}:loc`, { ...HALFWAY, ts });
  if (standingSeconds !== undefined) {
    await redis.hset(`rider:${id}:stop`, {
      ...HALFWAY,
      since: ts - standingSeconds * 1_000,
      seen: ts,
    });
  }
  return id;
}

/** As planned until the pickup, so only the ride can be the reason. */
const pickedUp = (riderId: string, changes: Changes = {}) =>
  searching({
    status: 'PICKED_UP',
    dispatchStatus: 'ASSIGNED',
    riderId,
    createdAt: ago(40),
    acceptedAt: ago(40),
    readyAt: ago(25),
    assignedAt: ago(23),
    pickedUpAt: ago(18),
    promisedDeliveryAt: ago(7),
    ...changes,
  });

const failedOffers = (orderId: string, count: number) =>
  database.insert(orderEvents).values(
    Array.from({ length: count }, (_, index) => ({
      orderId,
      type: index % 2 ? 'OFFER_DECLINED' : 'OFFER_EXPIRED',
      actorType: 'system' as const,
    })),
  );

async function orderOf(id: string) {
  const [order] = await database.select().from(orders).where(eq(orders.id, id));
  return order!;
}
const reasonOf = async (id: string) => (await orderOf(id)).delayReason;
const delayedEvents = (id: string) =>
  database
    .select()
    .from(orderEvents)
    .where(and(eq(orderEvents.orderId, id), eq(orderEvents.type, 'DELAYED')))
    .orderBy(asc(orderEvents.id));
const linesOf = (spy: jest.SpyInstance, message: string) =>
  (spy.mock.calls as [object, string][])
    .filter(([, text]) => text === message)
    .map(([fields]) => fields);

/** As if the last event of the order had been written this many minutes ago. */
const ageEvents = (id: string, minutes: number) =>
  database
    .update(orderEvents)
    .set({ createdAt: ago(minutes) })
    .where(eq(orderEvents.orderId, id));

async function call(user: AuthUser, method: 'get' | 'post', path: string, body?: object) {
  const response = await request(testApp.app.getHttpServer())
    [method](path)
    .set('Authorization', bearerOf(testApp.app, user))
    .send(body)
    .expect(200);
  return response.body as unknown;
}
const deliver = (riderId: string, id: string) =>
  call(rider(riderId), 'post', `/api/orders/${id}/status`, {
    status: 'DELIVERED',
  }) as Promise<OrderDto>;

describe('one run', () => {
  it('stores, records and publishes the reason of each late order', async () => {
    const offered = await searching({ readyAt: ago(1) });
    await failedOffers(offered.id, 3);
    const slowRider = await riderHalfway();
    const expected = {
      PAYMENT_PENDING: await unpaid(),
      KITCHEN_DELAY: await accepted(),
      OFFERS_NOT_ACCEPTED: offered,
      NO_RIDER_AVAILABLE: await searching(),
      RIDER_OFFLINE: await pickedUp(await riderHalfway({ silentSeconds: 90 })),
      RIDER_STATIONARY: await pickedUp(await riderHalfway({ standingSeconds: 200 })),
      RIDER_SLOW_TO_PICKUP: await searching({ riderId: slowRider, assignedAt: ago(16) }),
      TRAFFIC_OR_DISTANCE: await pickedUp(await riderHalfway()),
    };
    await sweeper.process();

    for (const [reason, { id }] of Object.entries(expected)) {
      const order = await orderOf(id);
      const events = await delayedEvents(id);
      expect(order.delayReason).toBe(reason);
      expect(events).toMatchObject([
        {
          payload: { reason_code: reason },
          actorType: 'system',
          actorId: null,
          createdAt: order.updatedAt,
        },
      ]);

      const at = order.updatedAt.toISOString();
      expect(await messages.about(id)).toEqual([
        {
          channel: `chan:order:${id}`,
          message: { type: 'delay', event_id: events[0]!.id, reason_code: reason, at },
        },
        {
          channel: 'chan:ops',
          message: { type: 'ORDER_DELAYED', order_id: id, reason_code: reason, at },
        },
      ]);
      expect(linesOf(log, 'order.delayed')).toContainEqual({ order_id: id, reason });
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('counts an assigned rider without any position as offline', async () => {
    const { id: riderId } = await createRider(database);
    const { id } = await pickedUp(riderId);
    await sweeper.process();

    expect(await reasonOf(id)).toBe('RIDER_OFFLINE');
  });

  it('notices that a rider stands still, although pings do not store it', async () => {
    const riderId = await riderHalfway();
    const { id } = await pickedUp(riderId);
    await sweeper.process();
    expect(await reasonOf(id)).toBe('TRAFFIC_OR_DISTANCE');

    const since = Number(await redis.hget(`rider:${riderId}:stop`, 'since'));
    await redis.hset(`rider:${riderId}:stop`, { since: since - 200_000 });
    await ageEvents(id, 3);
    await sweeper.process();
    expect(await reasonOf(id)).toBe('RIDER_STATIONARY');
  });

  it('changes nothing the second time', async () => {
    const { id } = await unpaid();
    await sweeper.process();
    const [order, sent] = [await orderOf(id), await messages.about(id)];
    await ageEvents(id, 3);
    await sweeper.process();

    expect(await orderOf(id)).toEqual(order);
    expect(await delayedEvents(id)).toHaveLength(1);
    expect(await messages.about(id)).toEqual(sent);
  });

  it('records another reason only 2 minutes after the last event', async () => {
    const { id } = await unpaid();
    await sweeper.process();
    await database
      .update(orders)
      .set({ status: 'ACCEPTED', acceptedAt: ago(30) })
      .where(eq(orders.id, id));
    await ageEvents(id, 1.9);
    await sweeper.process();
    expect(await reasonOf(id)).toBe('PAYMENT_PENDING');

    await ageEvents(id, 2);
    await sweeper.process();
    expect(await reasonOf(id)).toBe('KITCHEN_DELAY');
    expect(await delayedEvents(id)).toHaveLength(2);
  });

  it('removes the reason only when the order is on time by a minute', async () => {
    const { id } = await unpaid({ status: 'READY', readyAt: ago(1), dispatchStatus: 'SEARCHING' });
    await sweeper.process();
    const reason = await reasonOf(id);
    expect(reason).not.toBeNull();
    const sent = await messages.about(id);

    // Both a bit away from the limit, because the arrival moves with the clock.
    const eta = new Date(
      (
        (await call(
          customer((await orderOf(id)).customerId),
          'get',
          `/api/orders/${id}`,
        )) as OrderDto
      ).eta!.eta_at,
    );
    const promise = (seconds: number) =>
      database
        .update(orders)
        .set({ promisedDeliveryAt: new Date(eta.getTime() + seconds * 1_000) })
        .where(eq(orders.id, id));
    await promise(40);
    await sweeper.process();
    expect(await reasonOf(id)).toBe(reason);

    await promise(90);
    await sweeper.process();
    expect(await reasonOf(id)).toBeNull();
    expect(await delayedEvents(id)).toHaveLength(1);
    expect(await messages.about(id)).toEqual(sent);
  });

  it('leaves orders alone that have ended or are on time', async () => {
    const riderId = await riderHalfway();
    const others = [
      await unpaid({ promisedDeliveryAt: inMinutes(60) }),
      await unpaid({ status: 'CANCELLED' }),
      await pickedUp(riderId, { status: 'DELIVERED', deliveredAt: ago(1) }),
    ];
    await sweeper.process();

    for (const order of others) {
      expect(await orderOf(order.id)).toEqual(order);
      expect(await delayedEvents(order.id)).toEqual([]);
    }
  });

  it('skips an order that has changed since it was read', async () => {
    const [paid, other] = [await unpaid(), await unpaid()];
    const { changes } = await service(DelayService).findChanges();
    await database
      .update(orders)
      .set({ status: 'ACCEPTED', acceptedAt: now })
      .where(eq(orders.id, paid.id));
    const results = new Map<string, boolean>();
    for (const { order, reason } of changes) {
      results.set(order.id, await service(OrderDelayService).setReason(order, reason));
    }

    expect(Object.fromEntries(results)).toEqual({ [paid.id]: false, [other.id]: true });
    expect(await reasonOf(paid.id)).toBeNull();
    expect(await delayedEvents(paid.id)).toEqual([]);
  });

  it('publishes nothing if the commit fails, and goes on with the other orders', async () => {
    const [first, second] = [await unpaid(), await unpaid()];
    // Postgres checks it only at the commit.
    await database.execute(
      sql.raw(`
      CREATE FUNCTION refuse_event() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Test failure'; END $$;
      CREATE CONSTRAINT TRIGGER refuse_event AFTER INSERT ON order_events
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      WHEN (NEW.order_id = '${first.id}') EXECUTE FUNCTION refuse_event();
    `),
    );
    try {
      await sweeper.process();
    } finally {
      await database.execute(sql`DROP FUNCTION refuse_event CASCADE`);
    }

    expect(await reasonOf(first.id)).toBeNull();
    expect(await messages.about(first.id)).toEqual([]);
    expect(await reasonOf(second.id)).toBe('PAYMENT_PENDING');
    expect(linesOf(warn, 'sweeper.item_failed')).toMatchObject([{ order_id: first.id }]);
  });

  it('keeps the reason when it cannot be published', async () => {
    const { id } = await unpaid();
    jest.spyOn(redis, 'pipeline').mockImplementationOnce(() => {
      throw new Error('Test failure');
    });
    await sweeper.process();

    expect(await reasonOf(id)).toBe('PAYMENT_PENDING');
    expect(linesOf(warn, 'order.publish_failed')).toMatchObject([{ order_id: id }]);
  });

  const fails = () => Promise.reject(new Error('Test failure'));
  const staysSilent = () => new Promise<never>(() => undefined);
  it.each([
    ['the positions fail', LocationService, 'latestPositions', fails],
    ['the positions do not arrive', LocationService, 'latestPositions', staysSilent],
    ['the standing times fail', RiderStopsService, 'track', fails],
    ['the standing times do not arrive', RiderStopsService, 'track', staysSilent],
  ] as const)('leaves out orders with a rider when %s', async (_name, type, method, answer) => {
    const riderId = await riderHalfway();
    const carried = await pickedUp(riderId, { delayReason: 'KITCHEN_DELAY' });
    const { id } = await unpaid();
    const failing = service<object>(type) as Record<string, () => Promise<never>>;
    jest.spyOn(failing, method).mockImplementationOnce(answer);
    const startedAt = performance.now();
    await sweeper.process();

    expect(performance.now() - startedAt).toBeLessThan(2_000);
    expect(await orderOf(carried.id)).toEqual(carried);
    expect(await delayedEvents(carried.id)).toEqual([]);
    expect(await reasonOf(id)).toBe('PAYMENT_PENDING');
    expect(linesOf(warn, 'job.positions_failed')).toMatchObject([{ count: 1 }]);
  });

  it('checks more orders than fit into one group', async () => {
    const order = await unpaid();
    const rows = Array.from({ length: 500 }, () => ({ ...order, id: randomUUID() }));
    await database.insert(orders).values(rows);
    const findChanges = jest.spyOn(service(DelayService), 'findChanges');
    await sweeper.process();

    const isActive = inArray(orders.status, ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP']);
    expect(await database.$count(orders, isActive)).toBe(501);
    expect(
      await database.$count(orders, and(isActive, eq(orders.delayReason, 'PAYMENT_PENDING'))),
    ).toBe(501);
    expect(findChanges).toHaveBeenCalledTimes(2);
  });
});

describe('the delivery', () => {
  it('stores the stage that lost the most time, without an event', async () => {
    const riderId = await riderHalfway({ silentSeconds: 90 });
    // The kitchen needed 28 minutes instead of 15.
    const { id } = await pickedUp(riderId, {
      createdAt: ago(45),
      acceptedAt: ago(45),
      readyAt: ago(17),
      assignedAt: ago(15),
      pickedUpAt: ago(10),
    });
    await sweeper.process();
    expect(await reasonOf(id)).toBe('RIDER_OFFLINE');
    const sent = await messages.about(id);

    const answer = await deliver(riderId, id);
    expect(answer).toMatchObject({ is_late: true, delay_reason: 'KITCHEN_DELAY' });
    expect(await reasonOf(id)).toBe('KITCHEN_DELAY');
    expect(await delayedEvents(id)).toHaveLength(1);
    const types = (await messages.about(id)).slice(sent.length).map(({ message }) => message.type);
    expect(types).toEqual(['status', 'STATUS_CHANGED']);
  });

  it('counts failed offers', async () => {
    const riderId = await riderHalfway();
    const { id } = await pickedUp(riderId, {
      readyAt: ago(25),
      assignedAt: ago(8),
      pickedUpAt: ago(3),
    });
    await failedOffers(id, 3);

    expect(await deliver(riderId, id)).toMatchObject({ delay_reason: 'OFFERS_NOT_ACCEPTED' });
  });

  it('removes the reason of an order that arrives in time after all', async () => {
    const riderId = await riderHalfway();
    const { id } = await pickedUp(riderId, {
      promisedDeliveryAt: inMinutes(1),
      delayReason: 'TRAFFIC_OR_DISTANCE',
    });

    expect(await deliver(riderId, id)).toMatchObject({ is_late: false, delay_reason: null });
    expect(await reasonOf(id)).toBeNull();
  });
});

it('shows the reason only while the order is late, alone and in both lists', async () => {
  const { id, customerId, restaurantId } = await unpaid();
  await sweeper.process();
  const read = async () => [
    (await call(customer(customerId), 'get', `/api/orders/${id}`)) as OrderDto,
    ...((await call(customer(customerId), 'get', '/api/orders')) as OrdersResponse).data,
    ...(
      (await call(
        staffOf(restaurantId),
        'get',
        `/api/restaurants/${restaurantId}/orders`,
      )) as OrdersResponse
    ).data,
  ];
  const late = { id, is_late: true, delay_reason: 'PAYMENT_PENDING' };
  expect(await read()).toMatchObject([late, late, late]);
  expect((await read())[0]!.timeline).toEqual([
    { type: 'DELAYED', at: expect.any(String) as string },
  ]);

  await database
    .update(orders)
    .set({ promisedDeliveryAt: inMinutes(60) })
    .where(eq(orders.id, id));
  const onTime = { id, is_late: false, delay_reason: null };
  expect(await read()).toMatchObject([onTime, onTime, onTime]);
});

describe('the tracking stream', () => {
  const dataOf = async (id: string) =>
    (await delayedEvents(id)).map((event) => ({
      id: String(event.id),
      type: 'delay',
      data: {
        order_id: id,
        reason_code: (event.payload as { reason_code: string }).reason_code,
        at: event.createdAt.toISOString(),
      },
    }));

  it('sends each new reason', async () => {
    const { id, customerId } = await unpaid();
    const stream = await openStream(testApp.app, customer(customerId), id);
    try {
      await stream.next('snapshot');
      await sweeper.process();
      await stream.next('delay');

      await ageEvents(id, 3);
      await database
        .update(orders)
        .set({ status: 'ACCEPTED', acceptedAt: ago(30) })
        .where(eq(orders.id, id));
      await sweeper.process();
      const second = await stream.next('delay', 2);

      const [, expected] = await dataOf(id);
      expect(second).toEqual(expected);
      expect(stream.of('delay').map(({ data }) => data.reason_code)).toEqual([
        'PAYMENT_PENDING',
        'KITCHEN_DELAY',
      ]);
      expect(stream.types).toEqual(['snapshot', 'delay', 'delay']);
    } finally {
      stream.leave();
    }
  });

  it('sends a reason that the client has missed, before the snapshot', async () => {
    const { id, customerId } = await unpaid();
    const [placed] = await database
      .insert(orderEvents)
      .values({ orderId: id, type: 'ORDER_PLACED', actorType: 'customer' })
      .returning();
    await sweeper.process();
    const stream = await openStream(testApp.app, customer(customerId), id, {
      lastEventId: String(placed!.id),
    });
    try {
      const snapshot = await stream.next('snapshot');

      expect(stream.events).toEqual([...(await dataOf(id)), snapshot]);
      expect(snapshot.data).toMatchObject({ is_late: true, delay_reason: 'PAYMENT_PENDING' });
    } finally {
      stream.leave();
    }
  });
});

describe('GET /api/admin/delays', () => {
  // The orders of other tests must not be in the list.
  beforeEach(() => database.update(orders).set({ delayReason: null }));

  const get = (query: object = {}, user: AuthUser = admin) =>
    request(testApp.app.getHttpServer())
      .get('/api/admin/delays')
      .query(query)
      .set('Authorization', bearerOf(testApp.app, user));
  const list = async (query?: object) => (await get(query).expect(200)).body as DelaysResponse;
  const idsOf = ({ data }: DelaysResponse) => data.map(({ order_id }) => order_id);
  const delayed = (changes: Changes = {}) => unpaid({ delayReason: 'KITCHEN_DELAY', ...changes });

  it.each([customer(randomUUID()), staffOf(randomUUID()), rider(randomUUID())])(
    'refuses a $role',
    async (user) => {
      expect((await get({}, user).expect(403)).body).toMatchObject({
        error: { code: 'FORBIDDEN' },
      });
    },
  );

  it('shows active and ended orders with a reason, newest first', async () => {
    const { id: riderId } = await createRider(database);
    const cancelled = await delayed({
      status: 'CANCELLED',
      createdAt: ago(50),
      promisedDeliveryAt: ago(20),
      cancelledAt: ago(15),
    });
    const delivered = await delayed({
      status: 'DELIVERED',
      riderId,
      delayReason: 'TRAFFIC_OR_DISTANCE',
      createdAt: ago(40),
      promisedDeliveryAt: new Date(ago(10).getTime() - 1_000),
      deliveredAt: ago(10),
    });
    const active = await delayed({ createdAt: ago(30), promisedDeliveryAt: ago(8.5) });
    const expectedLate = await delayed({ createdAt: ago(20), promisedDeliveryAt: inMinutes(5) });
    await unpaid();

    const { counts, data, next_cursor } = await list();
    expect(counts).toEqual({ KITCHEN_DELAY: 3, TRAFFIC_OR_DISTANCE: 1 });
    expect(next_cursor).toBeNull();
    expect(data.map((item) => [item.order_id, item.minutes_past_promise])).toEqual([
      [expectedLate.id, 0],
      [active.id, 9],
      // 1 second.
      [delivered.id, 1],
      [cancelled.id, 5],
    ]);
    expect(data[2]).toEqual({
      order_id: delivered.id,
      status: 'DELIVERED',
      restaurant_id: delivered.restaurantId,
      rider_id: riderId,
      reason_code: 'TRAFFIC_OR_DISTANCE',
      minutes_past_promise: 1,
      promised_delivery_at: delivered.promisedDeliveryAt.toISOString(),
      created_at: delivered.createdAt.toISOString(),
    });
  });

  it('is empty without late orders', async () => {
    expect(await list()).toEqual({ counts: {}, data: [], next_cursor: null });
  });

  it('returns every order once across pages, with the counts of all pages', async () => {
    const created = [];
    for (const minutes of [30, 20, 20, 20, 10]) {
      created.push(await delayed({ createdAt: ago(minutes) }));
    }
    const pages: DelaysResponse[] = [];
    let cursor: string | null = null;
    do {
      const page = await list({ limit: 2, ...(cursor && { cursor }) });
      pages.push(page);
      cursor = page.next_cursor;
    } while (cursor && pages.length < 10);

    expect(pages.map(({ data }) => data.length)).toEqual([2, 2, 1]);
    for (const { counts } of pages) expect(counts).toEqual({ KITCHEN_DELAY: 5 });
    const [oldest, ...equal] = created.map(({ id }) => id);
    const newest = equal.pop();
    expect(pages.flatMap(idsOf)).toEqual([newest, ...equal.sort().reverse(), oldest]);
  });

  it('continues after an order that is no longer late, and has no page after an unknown one', async () => {
    const older = await delayed({ createdAt: ago(30) });
    const onTime = await unpaid({ createdAt: ago(20) });
    await delayed({ createdAt: ago(10) });

    expect(idsOf(await list({ cursor: onTime.id }))).toEqual([older.id]);
    expect(await list({ cursor: randomUUID() })).toMatchObject({ data: [], next_cursor: null });
  });

  it('covers the last 24 hours, or the time since the given one', async () => {
    const dayOld = await delayed({ createdAt: ago(25 * 60) });
    const recent = await delayed({ createdAt: ago(23 * 60) });
    expect(idsOf(await list())).toEqual([recent.id]);

    const since = dayOld.createdAt.toISOString();
    const both = await list({ since });
    expect(idsOf(both)).toEqual([recent.id, dayOld.id]);
    expect(both.counts).toEqual({ KITCHEN_DELAY: 2 });

    const inIndia = new Date(dayOld.createdAt.getTime() + 330 * 60_000).toISOString();
    expect(idsOf(await list({ since: inIndia.replace('Z', '+05:30') }))).toEqual(idsOf(both));
    expect(idsOf(await list({ since: inMinutes(1).toISOString() }))).toEqual([]);
  });

  it.each([
    ['since', '2026-12-27T08:00:00'],
    ['since', '2026-12-27'],
    ['since', '2026-02-31T08:00:00Z'],
    ['since', '2026-12-27T23:59:60Z'],
    ['since', '2026-W52-1T08:00:00Z'],
    ['since', ''],
    ['since', ['2026-12-27T08:00:00Z', '2026-12-26T08:00:00Z']],
    ['limit', '0'],
    ['cursor', 'abc'],
  ])('refuses %s = %j', async (field, value) => {
    const { body } = (await get({ [field]: value }).expect(400)) as {
      body: { error: { code: string; details: { fields: { field: string }[] } } };
    };

    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(new Set(body.error.details.fields.map((problem) => problem.field))).toEqual(
      new Set([field]),
    );
  });
});

it('runs every 30 seconds in the worker, and not in the API', async () => {
  const { id } = await unpaid();
  const ownRedis = await connectTestRedis(DATABASE_NUMBER);
  const ownDatabase = await connectDatabase(
    database.$client.options.connectionString!,
    silentLogger,
  );
  const worker = await createTestWorker(
    { REDIS_URL: testRedisUrl(DATABASE_NUMBER) },
    { database: ownDatabase, redis: ownRedis },
    { checksDelays: true },
  );
  await worker.init();
  try {
    const deadline = performance.now() + 10_000;
    while ((await reasonOf(id)) !== 'PAYMENT_PENDING') {
      if (performance.now() > deadline) throw new Error('Waited too long');
      await sleep(20);
    }
    const queue = worker.get<Queue>(getQueueToken(DELAY_CHECK_QUEUE), { strict: false });
    expect(await queue.getJobSchedulers()).toMatchObject([{ every: 30_000 }]);
  } finally {
    await worker.close();
  }
  expect(() => testApp.app.get<unknown>(DelaySweeper, { strict: false })).toThrow();
});
