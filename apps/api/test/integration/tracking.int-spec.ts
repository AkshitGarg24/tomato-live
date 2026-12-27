import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { eq, sql } from 'drizzle-orm';
import { EventSource } from 'eventsource';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import { createLogger } from '../../src/common/logger/logger';
import { connectDatabase, type Database } from '../../src/database/connect-database';
import { offers } from '../../src/database/schema/offers';
import { orderEvents, orders } from '../../src/database/schema/orders';
import { OfferResponseService } from '../../src/modules/dispatch/offer-response.service';
import { LocationService } from '../../src/modules/location/location.service';
import { OrderStatusService } from '../../src/modules/orders/order-status.service';
import type { OrderStatus } from '../../src/modules/orders/orders.dto';
import { OrdersService } from '../../src/modules/orders/orders.service';
import { OrderStream } from '../../src/modules/tracking/order-stream';
import { TrackingTimes } from '../../src/modules/tracking/tracking-times';
import { ChannelListener } from '../../src/redis/channel-listener';
import { orderChannel } from '../../src/redis/channels';
import { admin, customer, rider, staffOf } from '../support/callers';
import {
  bearerOf,
  type EventStream,
  openStream,
  requestStream,
  trackUrl,
} from '../support/event-stream';
import { paymentOf, sendWebhook } from '../support/signed-webhook';
import { createTestApp, createTestWorker, TestApp } from '../support/test-app';
import { createTestDatabase } from './setup/test-database';
import { connectTestRedis, testRedisUrl } from './setup/test-redis';
import { createOrder, createRider, createUnpaidOrder, offerOf } from './setup/test-rows';

const DATABASE_NUMBER = 21;
const ISO = expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) as string;

type Order = typeof orders.$inferSelect;

let testApp: TestApp;
let databaseUrl: string;
let database: Database;
let redis: Redis;
let streams: EventStream[] = [];

/** Connections of their own to the same Postgres and Redis. */
const connect = async () => ({
  database: await connectDatabase(databaseUrl, createLogger({ write: () => undefined })),
  redis: await connectTestRedis(DATABASE_NUMBER),
});

async function startApp(): Promise<TestApp> {
  const started = await createTestApp([], {}, await connect());
  await started.app.listen(0, '127.0.0.1');
  return started;
}

beforeAll(async () => {
  databaseUrl = await createTestDatabase();
  ({ database, redis } = await connect());
  testApp = await startApp();
});
beforeEach(() => {
  testApp.logLines.length = 0;
});
afterEach(async () => {
  jest.restoreAllMocks();
  streams.forEach((stream) => stream.leave());
  streams = [];
  await until(async () => (await gauge()) === 0);
});
afterAll(async () => {
  await testApp.app.close();
  await database.$client.end();
  redis.disconnect();
});

const service = <T>(type: new (...args: never[]) => T): T =>
  testApp.app.get(type, { strict: false });
const http = () => request(testApp.app.getHttpServer());
const subscriptions = async (orderId: string) =>
  Number((await redis.pubsub('NUMSUB', orderChannel(orderId)))[1]);

async function until(condition: () => Promise<boolean>): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (!(await condition())) {
    if (performance.now() > deadline) throw new Error('Waited too long');
    await sleep(20);
  }
}

async function gauge(): Promise<number> {
  const { text } = await http().get('/metrics');
  return Number(/^sse_connections (\d+)$/m.exec(text)![1]);
}

/** Opens a stream that is closed after the test. */
async function track(
  user: AuthUser,
  orderId: string,
  options: Parameters<typeof openStream>[3] = {},
): Promise<EventStream> {
  const stream = await openStream(testApp.app, user, orderId, options);
  streams.push(stream);
  return stream;
}

/** Also waits for the snapshot. */
async function trackOwn(order: Order, lastEventId?: string): Promise<EventStream> {
  const stream = await track(customer(order.customerId), order.id, { lastEventId });
  expect(stream.status).toBe(200);
  await stream.next('snapshot');
  return stream;
}

async function get(user: AuthUser, path: string): Promise<Record<string, unknown>> {
  const response = await http()
    .get(path)
    .set('Authorization', bearerOf(testApp.app, user))
    .expect(200);
  return response.body as Record<string, unknown>;
}

async function change(user: AuthUser, orderId: string, status: OrderStatus): Promise<void> {
  await http()
    .post(`/api/orders/${orderId}/status`)
    .set('Authorization', bearerOf(testApp.app, user))
    .send({ status })
    .expect(200);
}

async function pay(order: Order): Promise<void> {
  const response = await sendWebhook(testApp.app, paymentOf(order.id, order.totalPaise / 100));
  expect(response.status).toBe(200);
}

const accept = (riderId: string, offerId: string) =>
  http()
    .post(`/api/riders/${riderId}/offers/${offerId}/accept`)
    .set('Authorization', bearerOf(testApp.app, rider(riderId)));

/** Offers the order without the search for a rider. */
async function offerTo(riderId: string, orderId: string, seconds = 30): Promise<string> {
  const [offer] = await database
    .insert(offers)
    .values({
      ...offerOf(orderId, riderId),
      expiresAt: sql`clock_timestamp() + ${seconds} * interval '1 second'`,
    })
    .returning();
  return offer!.id;
}

/** An order that is READY and has a rider. */
async function assignedOrder(): Promise<{ order: Order; riderId: string }> {
  const { id: riderId } = await createRider(database, { activeOrders: 1 });
  const order = await createOrder(database, {
    status: 'READY',
    riderId,
    dispatchStatus: 'ASSIGNED',
    readyAt: new Date(),
    assignedAt: new Date(),
  });
  return { order, riderId };
}

const addEvent = async (orderId: string, type: string, payload: unknown = {}): Promise<number> => {
  const [row] = await database
    .insert(orderEvents)
    .values({ orderId, type, payload, actorType: 'system' })
    .returning();
  return row!.id;
};

const signal = (orderId: string) => redis.publish(orderChannel(orderId), '{"type":"status"}');

describe('connecting', () => {
  it('is allowed for everyone who may read the order', async () => {
    const { order, riderId } = await assignedOrder();
    const allowed = [
      customer(order.customerId),
      staffOf(order.restaurantId),
      rider(riderId),
      admin,
    ];
    const refused = [customer(randomUUID()), staffOf(randomUUID()), rider(randomUUID())];

    for (const user of allowed) {
      const stream = await track(user, order.id);
      expect(stream.status).toBe(200);
      expect((await stream.next('snapshot')).data.id).toBe(order.id);
      stream.leave();
    }
    await until(async () => (await subscriptions(order.id)) === 0);
    for (const user of refused) {
      const stream = await track(user, order.id);
      await stream.closed();
      expect(stream.status).toBe(404);
      expect(JSON.parse(stream.text)).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
    await until(async () => (await subscriptions(order.id)) === 0);
  });

  it('refuses a missing token, a token in the URL, a malformed id and an unknown order', async () => {
    const order = await createOrder(database);
    const owner = bearerOf(testApp.app, customer(order.customerId));
    const url = trackUrl(testApp.app, order.id);
    const cases = [
      { url, headers: {}, status: 401, code: 'UNAUTHENTICATED' },
      {
        url: `${url}?token=${owner.slice(7)}&access_token=${owner.slice(7)}`,
        headers: {},
        status: 401,
        code: 'UNAUTHENTICATED',
      },
      {
        url: trackUrl(testApp.app, 'abc'),
        headers: { Authorization: owner },
        status: 400,
        code: 'VALIDATION_FAILED',
      },
      {
        url: trackUrl(testApp.app, randomUUID()),
        headers: { Authorization: owner },
        status: 404,
        code: 'NOT_FOUND',
      },
    ];

    for (const { url, headers, status, code } of cases) {
      const stream = await requestStream(url, headers as Record<string, string>).opened;
      await stream.closed();
      expect(stream.status).toBe(status);
      expect(JSON.parse(stream.text)).toMatchObject({ error: { code } });
    }
    expect(await subscriptions(order.id)).toBe(0);
  });

  it('sends the headers of the plan, and the Order JSON with two more fields', async () => {
    const order = await createOrder(database);
    const newest = await addEvent(order.id, 'ORDER_PLACED');
    const stream = await trackOwn(order);
    const { id, data } = await stream.next('snapshot');

    expect(stream.headers).toMatchObject({
      'content-type': 'text/event-stream',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    for (const part of ['no-cache', 'no-store', 'no-transform']) {
      expect(stream.headers['cache-control']).toContain(part);
    }
    expect(id).toBe(String(newest));
    const json = await get(customer(order.customerId), `/api/orders/${order.id}`);
    // The time goes on between the two answers.
    const eta = {
      eta_at: ISO,
      eta_seconds: expect.any(Number) as number,
      stage: 'BEFORE_ASSIGNMENT',
    };
    expect(data).toEqual({ ...json, eta, order_id: order.id, rider_location: null });
  });

  it('shows the latest position of the rider, also of one who is offline', async () => {
    const { order, riderId } = await assignedOrder();
    expect((await (await trackOwn(order)).next('snapshot')).data.rider_location).toBeNull();

    await service(LocationService).recordPing(riderId, { lat: 12.96, lng: 77.58, heading: 90 });
    const location = { lat: 12.96, lng: 77.58, heading: 90, at: ISO };
    expect((await (await trackOwn(order)).next('snapshot')).data).toMatchObject({
      rider_location: location,
      eta: { stage: 'TO_RESTAURANT' },
    });

    await redis.zrem('riders:last_seen', riderId);
    await redis.zrem('geo:riders', riderId);
    const snapshot = await (await trackOwn(order)).next('snapshot');
    expect(snapshot.data.rider_location).toEqual(location);
  });

  it.each(['DELIVERED', 'CANCELLED'] as const)(
    'ends at once for an order that is %s, without the position of the rider',
    async (status) => {
      const { order, riderId } = await assignedOrder();
      const endedAt = new Date('2026-12-27T09:00:00Z');
      await database
        .update(orders)
        .set(
          status === 'DELIVERED'
            ? { status, pickedUpAt: endedAt, deliveredAt: endedAt }
            : { status, cancelledAt: endedAt, cancelledBy: 'admin', cancelReason: 'x' },
        )
        .where(eq(orders.id, order.id));
      await service(LocationService).recordPing(riderId, { lat: 12.96, lng: 77.58 });
      const stream = await trackOwn(order);
      await stream.closed();

      expect(stream.isComplete).toBe(true);
      expect(stream.types).toEqual(['snapshot', 'end']);
      expect(stream.events[0]!.data).toMatchObject({ status, rider_location: null, eta: null });
      expect(stream.events[1]!.data).toEqual({
        order_id: order.id,
        status,
        at: endedAt.toISOString(),
      });
    },
  );

  it('answers with an error also when it comes late', async () => {
    const { order } = await assignedOrder();
    const owner = customer(order.customerId);
    const orThrow = async (error?: Error) => {
      await sleep(300);
      if (error) throw error;
      return undefined;
    };
    const expectError = async (status: number, code: string) => {
      const stream = await track(owner, order.id);
      await stream.closed();
      expect(stream.status).toBe(status);
      expect(JSON.parse(stream.text)).toMatchObject({ error: { code } });
      await until(async () => (await subscriptions(order.id)) === 0);
    };

    jest.spyOn(service(OrdersService), 'findVisible').mockImplementationOnce(() => orThrow());
    await expectError(404, 'NOT_FOUND');
    jest
      .spyOn(service(LocationService), 'latestPositions')
      .mockImplementationOnce(() => orThrow(new Error('lost')) as never);
    await expectError(503, 'SERVICE_UNAVAILABLE');
    jest
      .spyOn(service(ChannelListener), 'listen')
      .mockImplementationOnce(() => orThrow(new Error('lost')) as never);
    await expectError(503, 'SERVICE_UNAVAILABLE');
  });

  it('waits at most a second for the position', async () => {
    const { order } = await assignedOrder();
    jest
      .spyOn(service(LocationService), 'latestPositions')
      .mockReturnValueOnce(new Promise(() => undefined));
    const startedAt = performance.now();
    const stream = await track(customer(order.customerId), order.id);

    expect(stream.status).toBe(503);
    expect(performance.now() - startedAt).toBeLessThan(1_500);
    await until(async () => (await subscriptions(order.id)) === 0);
  });
});

describe('live events', () => {
  it('shows the whole life of an order', async () => {
    await redis.flushdb();
    const worker = await createTestWorker(
      { REDIS_URL: testRedisUrl(DATABASE_NUMBER) },
      await connect(),
      { dispatches: true },
    );
    await worker.init();
    try {
      const order = await createOrder(database);
      const { id: riderId } = await createRider(database);
      const [{ name }] = (await database.execute(sql`SELECT name FROM users WHERE id = ${riderId}`))
        .rows as [{ name: string }];
      await service(LocationService).putOnline([{ id: riderId, lat: 12.971, lng: 77.591 }]);

      const stream = await trackOwn(order);
      await pay(order);
      await stream.next('eta', 1);
      await change(staffOf(order.restaurantId), order.id, 'READY');
      await stream.next('dispatch');
      await stream.next('eta', 2);
      const [offer] = await database.select().from(offers).where(eq(offers.orderId, order.id));
      await accept(riderId, offer!.id).expect(200);
      await stream.next('eta', 3);
      await change(rider(riderId), order.id, 'PICKED_UP');
      await stream.next('eta', 4);
      await change(rider(riderId), order.id, 'DELIVERED');
      await stream.closed();

      const common = { order_id: order.id, at: ISO };
      const eta = (stage: string) => ({
        type: 'eta',
        data: { ...common, eta: { eta_at: ISO, eta_seconds: expect.any(Number) as number, stage } },
      });
      const status = (status: string) => ({ type: 'status', data: { ...common, status } });
      const sent = stream.events.slice(1).map(({ type, data }) => ({ type, data }));
      const dispatchAt = sent.findIndex(({ type }) => type === 'dispatch');
      const [dispatch] = sent.splice(dispatchAt, 1);
      expect(dispatch).toEqual({
        type: 'dispatch',
        data: { ...common, dispatch_status: 'OFFERED', attempt: 1 },
      });
      // One reading can find READY and the offer together, so the ETA comes before or after it.
      expect([3, 4]).toContain(dispatchAt);
      expect(sent).toEqual([
        status('ACCEPTED'),
        eta('BEFORE_ASSIGNMENT'),
        status('READY'),
        eta('BEFORE_ASSIGNMENT'),
        {
          type: 'assignment',
          data: { ...common, rider: { id: riderId, name, vehicle: 'bike' } },
        },
        eta('TO_RESTAURANT'),
        status('PICKED_UP'),
        eta('TO_CUSTOMER'),
        status('DELIVERED'),
        { type: 'end', data: { ...common, status: 'DELIVERED' } },
      ]);

      let last = Number(stream.events[0]!.id);
      for (const { id, type } of stream.events.slice(1)) {
        if (type === 'eta' || type === 'end') expect(Number(id)).toBe(last);
        else expect(Number(id)).toBeGreaterThan(last);
        last = Number(id);
      }
    } finally {
      await worker.close();
    }
  });

  it.each(['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP'] as const)(
    'ends after a cancellation of an order that is %s, without an ETA',
    async (status) => {
      const { order } = await assignedOrder();
      const isEarly = status === 'PLACED' || status === 'ACCEPTED';
      await database
        .update(orders)
        .set({
          status,
          ...(isEarly && { riderId: null, dispatchStatus: 'NOT_STARTED' as const }),
          ...(status === 'PICKED_UP' && { pickedUpAt: new Date() }),
        })
        .where(eq(orders.id, order.id));
      const stream = await trackOwn(order);
      await change(admin, order.id, 'CANCELLED');
      await stream.closed();

      expect(stream.isComplete).toBe(true);
      expect(stream.types).toEqual(['snapshot', 'status', 'end']);
      expect(stream.events[2]!.data).toMatchObject({ status: 'CANCELLED' });
      expect(stream.events[2]!.data.at).toBe(stream.events[1]!.data.at);
    },
  );

  it('shows a payment as one status', async () => {
    const order = await createOrder(database);
    const stream = await trackOwn(order);
    await pay(order);
    await stream.next('eta');

    expect(stream.types).toEqual(['snapshot', 'status', 'eta']);
    const events = await database
      .select()
      .from(orderEvents)
      .where(eq(orderEvents.orderId, order.id));
    expect(events).toHaveLength(2);
    expect(Number(stream.events[1]!.id)).toBe(Math.max(...events.map(({ id }) => id)));
  });

  it('shows a cancellation by the system', async () => {
    const order = await createUnpaidOrder(database, 20);
    const stream = await trackOwn(order);
    await service(OrderStatusService).cancelUnpaid(order.id);
    await stream.closed();

    expect(stream.types).toEqual(['snapshot', 'status', 'end']);
  });

  it('sends one ETA for two changes that one reading finds', async () => {
    const order = await createOrder(database);
    const stream = await trackOwn(order);
    await addEvent(order.id, 'STATUS_CHANGED', { from: 'PLACED', to: 'ACCEPTED' });
    await addEvent(order.id, 'STATUS_CHANGED', { from: 'ACCEPTED', to: 'READY' });
    await signal(order.id);
    await stream.next('eta');

    expect(stream.types).toEqual(['snapshot', 'status', 'status', 'eta']);
  });

  it('closes the stream of a rider whose offer has expired', async () => {
    const order = await createOrder(database, { status: 'READY', dispatchStatus: 'OFFERED' });
    const { id: riderId } = await createRider(database);
    const offerId = await offerTo(riderId, order.id, 1);
    const stream = await track(rider(riderId), order.id);
    await stream.next('snapshot');
    await sleep(1_100);
    await service(OfferResponseService).expire(offerId);
    await stream.closed();

    expect(stream.isComplete).toBe(true);
    expect(stream.types).toEqual(['snapshot']);
    expect((await track(rider(riderId), order.id)).status).toBe(404);
  });

  it('keeps the stream of a rider who accepts', async () => {
    const order = await createOrder(database, { status: 'READY', dispatchStatus: 'OFFERED' });
    const { id: riderId } = await createRider(database);
    const offerId = await offerTo(riderId, order.id);
    const stream = await track(rider(riderId), order.id);
    await stream.next('snapshot');
    await accept(riderId, offerId).expect(200);
    await stream.next('assignment');
    await change(rider(riderId), order.id, 'PICKED_UP');

    expect((await stream.next('status')).data.status).toBe('PICKED_UP');
  });

  it('sends a comment regularly', async () => {
    expect(new TrackingTimes()).toEqual({ heartbeatMs: 15_000, turnWithinMs: 5_000 });
    const times = service(TrackingTimes);
    const order = await createOrder(database);
    Object.assign(times, { heartbeatMs: 50 });
    try {
      const stream = await trackOwn(order);
      await stream.until(() => stream.comments >= 3);
      expect(stream.text).toContain('\n: ping\n\n');
      expect(stream.types).toEqual(['snapshot']);
    } finally {
      Object.assign(times, { heartbeatMs: 15_000 });
    }
  });
});

describe('missed events', () => {
  const missedBy = async (order: Order, lastEventId: string) => {
    const stream = await trackOwn(order, lastEventId);
    stream.leave();
    return stream.events.map(({ id, type }) => [type, Number(id)]);
  };

  it('come before the snapshot', async () => {
    const order = await createOrder(database);
    const first = await trackOwn(order);
    await pay(order);
    const { id: lastId } = await first.next('eta');
    first.leave();
    await change(staffOf(order.restaurantId), order.id, 'READY');
    const noRider = await addEvent(order.id, 'DISPATCH_NO_RIDER', {
      attempt: 0,
      dispatch_status: 'NO_RIDER_AVAILABLE',
    });
    await change(admin, order.id, 'CANCELLED');
    const second = await trackOwn(order, lastId);
    await second.closed();

    expect(second.types).toEqual(['status', 'dispatch', 'status', 'snapshot', 'end']);
    expect(second.events[1]!.id).toBe(String(noRider));
    expect(second.events[0]!.data.status).toBe('READY');
    expect(second.events[2]!.data.status).toBe('CANCELLED');
  });

  it('depend on a Last-Event-ID that makes sense', async () => {
    const order = await createOrder(database);
    const ids = [
      await addEvent(order.id, 'ORDER_PLACED'),
      await addEvent(order.id, 'STATUS_CHANGED', { from: 'PLACED', to: 'ACCEPTED' }),
      await addEvent(order.id, 'STATUS_CHANGED', { from: 'ACCEPTED', to: 'READY' }),
    ];
    const newest = ids[2]!;
    const onlySnapshot = [['snapshot', newest]];

    for (const id of ['', 'abc', '-1', '0', '1.5', '9'.repeat(30), `${newest + 1}`, `${newest}`]) {
      expect(await missedBy(order, id)).toEqual(onlySnapshot);
    }
    expect(await missedBy(order, `${ids[1]}`)).toEqual([['status', newest], ...onlySnapshot]);
    // The id of another, older order.
    expect(await missedBy(order, `${ids[0]! - 1}`)).toEqual([
      ['status', ids[1]],
      ['status', newest],
      ...onlySnapshot,
    ]);
  });

  it('reach a normal client that connects again by itself', async () => {
    const order = await createOrder(database);
    const headers = { Authorization: bearerOf(testApp.app, customer(order.customerId)) };
    let connections = 0;
    const client = new EventSource(trackUrl(testApp.app, order.id), {
      fetch: (url, init) => {
        connections++;
        return fetch(url, { ...init, headers: { ...init.headers, ...headers } });
      },
    });
    const received: string[] = [];
    let ended = false;
    client.addEventListener('status', ({ data }) =>
      received.push((JSON.parse(data as string) as { status: string }).status),
    );
    client.addEventListener('end', () => {
      ended = true;
      client.close();
    });

    try {
      await until(() => Promise.resolve(connections === 1 && client.readyState === client.OPEN));
      await pay(order);
      await until(() => Promise.resolve(received.length === 1));
      testApp.app.getHttpServer().closeAllConnections();
      await change(staffOf(order.restaurantId), order.id, 'READY');
      await until(() => Promise.resolve(received.length === 2));
      await change(admin, order.id, 'CANCELLED');
      await until(() => Promise.resolve(ended));
    } finally {
      client.close();
    }
    expect(connections).toBe(2);
    expect(received).toEqual(['ACCEPTED', 'READY', 'CANCELLED']);
  });
});

describe('clients and connections', () => {
  it('forgets a client that leaves', async () => {
    const order = await createOrder(database);
    const first = await trackOwn(order);
    const second = await trackOwn(order);
    expect(await gauge()).toBe(2);
    expect(await subscriptions(order.id)).toBe(1);

    first.leave();
    await until(async () => (await gauge()) === 1);
    await pay(order);
    await second.next('status');
    second.leave();
    await until(async () => (await gauge()) === 0);
    await until(async () => (await subscriptions(order.id)) === 0);
  });

  it('forgets a client that leaves while the stream is opening', async () => {
    const order = await createOrder(database);
    const ordersService = service(OrdersService);
    const findVisible = ordersService.findVisible.bind(ordersService);
    let goOn!: () => void;
    let arrived!: () => void;
    const reading = new Promise<void>((resolve) => (arrived = resolve));
    jest.spyOn(ordersService, 'findVisible').mockImplementationOnce(async (user, id) => {
      arrived();
      await new Promise<void>((resolve) => (goOn = resolve));
      return findVisible(user, id);
    });
    const { opened, abort } = requestStream(trackUrl(testApp.app, order.id), {
      Authorization: bearerOf(testApp.app, customer(order.customerId)),
    });
    opened.catch(() => undefined);
    await reading;
    expect(await subscriptions(order.id)).toBe(1);
    abort();
    await sleep(100);
    goOn();

    await until(async () => (await subscriptions(order.id)) === 0);
    expect(await gauge()).toBe(0);
  });

  it('starts no timer for a client that is lost while the first events are sent', async () => {
    const order = await createOrder(database);
    const found = await service(OrdersService).findVisible(admin, order.id);
    const nothing = () => undefined;
    const stream = new OrderStream({
      orderId: order.id,
      heartbeatMs: 15_000,
      read: () => Promise.resolve(undefined),
      onEnd: nothing,
      onStop: nothing,
      cut: nothing,
    });
    const setTimer = jest.spyOn(global, 'setInterval');
    const types: unknown[] = [];
    stream.start(found!, undefined).subscribe(({ type }) => {
      types.push(type);
      stream.stop();
    });

    expect(types).toEqual(['snapshot']);
    expect(setTimer).not.toHaveBeenCalled();
  });

  it('disconnects a client that does not read, and serves the others', async () => {
    const order = await createOrder(database);
    const silent = await track(customer(order.customerId), order.id, { paused: true });
    const other = await trackOwn(order);
    await database.execute(sql`
      INSERT INTO order_events (order_id, type, payload, actor_type)
      SELECT ${order.id}, 'OFFER_EXPIRED', '{"attempt":1,"dispatch_status":"SEARCHING"}', 'system'
      FROM generate_series(1, 60000)`);
    await signal(order.id);
    await other.next('dispatch', 60_000);
    // Nest looks at the limit when the next event is sent, at the latest with the heartbeat.
    await addEvent(order.id, 'OFFER_EXPIRED', { attempt: 1, dispatch_status: 'SEARCHING' });
    await signal(order.id);
    await other.next('dispatch', 60_001);
    await until(async () => (await gauge()) === 1);

    silent.resume();
    await silent.closed();
    expect(silent.isComplete).toBe(false);
    expect(silent.of('dispatch').length).toBeLessThan(60_000);
  });

  it('cuts only the stream in which something unexpected happens', async () => {
    const broken = await createOrder(database);
    const healthy = await createOrder(database);
    const stream = await trackOwn(broken);
    const other = await trackOwn(healthy);
    // Our code never writes such an event.
    await addEvent(broken.id, 'STATUS_CHANGED', sql`'null'::jsonb`);
    await signal(broken.id);
    await stream.closed();

    expect(stream.isComplete).toBe(false);
    expect(stream.types).toEqual(['snapshot']);
    expect(testApp.logLines.join()).toContain('tracking.stream_failed');
    expect(await subscriptions(broken.id)).toBe(0);
    await pay(healthy);
    await other.next('status');
  });

  it('stays open when a reading fails, and sends everything with the next one', async () => {
    const order = await createOrder(database);
    const stream = await trackOwn(order);
    jest.spyOn(service(OrdersService), 'findVisible').mockRejectedValueOnce(new Error('lost'));
    await pay(order);
    await until(() => Promise.resolve(testApp.logLines.join().includes('tracking.read_failed')));
    expect(stream.types).toEqual(['snapshot']);
    await change(staffOf(order.restaurantId), order.id, 'READY');
    await stream.next('eta');

    expect(stream.of('status').map(({ data }) => data.status)).toEqual(['ACCEPTED', 'READY']);
  });
});

describe('turns to read from Postgres', () => {
  /** Reads wait until release() is called. */
  function holdReads(testApp: TestApp) {
    const ordersService = testApp.app.get(OrdersService, { strict: false });
    const findVisible = ordersService.findVisible.bind(ordersService);
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const spy = jest.spyOn(ordersService, 'findVisible').mockImplementation(async (user, id) => {
      await released;
      return findVisible(user, id);
    });
    return { spy, release };
  }

  it('are given to three streams at a time, also after failures', async () => {
    const order = await createOrder(database);
    const ordersService = service(OrdersService);
    const findVisible = ordersService.findVisible.bind(ordersService);
    let running = 0;
    let most = 0;
    let count = 0;
    jest.spyOn(ordersService, 'findVisible').mockImplementation(async (user, id) => {
      const fails = ++count % 3 === 0;
      most = Math.max(most, ++running);
      await sleep(30);
      running--;
      if (fails) throw new Error('lost');
      return findVisible(user, id);
    });
    const opened = await Promise.all(
      Array.from({ length: 12 }, () => track(customer(order.customerId), order.id)),
    );

    expect(most).toBe(3);
    expect(opened.filter(({ status }) => status === 200)).toHaveLength(8);
    expect(opened.filter(({ status }) => status === 500)).toHaveLength(4);
  });

  it('are refused after a while, and not used by a client that has left', async () => {
    const order = await createOrder(database);
    const owner = customer(order.customerId);
    const times = service(TrackingTimes);
    const { spy, release } = holdReads(testApp);
    const first = [1, 2, 3].map(() => track(owner, order.id));
    await until(() => Promise.resolve(spy.mock.calls.length === 3));

    const leaving = requestStream(trackUrl(testApp.app, order.id), {
      Authorization: bearerOf(testApp.app, owner),
    });
    leaving.opened.catch(() => undefined);
    await sleep(100);
    leaving.abort();
    Object.assign(times, { turnWithinMs: 100 });
    try {
      const refused = await track(owner, order.id);
      await refused.closed();
      expect(refused.status).toBe(503);
      expect(JSON.parse(refused.text)).toMatchObject({ error: { code: 'SERVICE_UNAVAILABLE' } });
    } finally {
      Object.assign(times, { turnWithinMs: 5_000 });
    }
    release();
    for (const stream of await Promise.all(first)) expect(stream.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(3);
    expect((await track(owner, order.id)).status).toBe(200);
  });

  it('are refused at once when the shutdown starts', async () => {
    const other = await startApp();
    const order = await createOrder(database);
    const owner = customer(order.customerId);
    const { spy, release } = holdReads(other);
    const first = [1, 2, 3].map(() => openStream(other.app, owner, order.id));
    await until(() => Promise.resolve(spy.mock.calls.length === 3));
    const waiting = openStream(other.app, owner, order.id);
    await until(async () => (await subscriptions(order.id)) === 1);
    await sleep(100);
    const closed = other.app.close();

    // Before the others have finished to read.
    expect((await waiting).status).toBe(503);
    release();
    for (const stream of await Promise.all(first)) expect(stream.status).toBe(503);
    await closed;
    expect(spy).toHaveBeenCalledTimes(3);
  });
});

describe('shutdown', () => {
  it('ends all streams with their connections, and refuses one that is opening', async () => {
    const { app } = await startApp();
    const order = await createOrder(database);
    const owner = customer(order.customerId);
    const silent = await openStream(app, owner, order.id, { paused: true });
    const open = [await openStream(app, owner, order.id), await openStream(app, owner, order.id)];
    await Promise.all(open.map((stream) => stream.next('snapshot')));
    // So much that the last events wait for the silent client.
    await database.execute(sql`
      INSERT INTO order_events (order_id, type, payload, actor_type)
      SELECT ${order.id}, 'OFFER_EXPIRED', '{"attempt":1,"dispatch_status":"SEARCHING"}', 'system'
      FROM generate_series(1, 5000)`);
    await signal(order.id);
    await Promise.all(open.map((stream) => stream.next('dispatch', 5_000)));

    const ordersService = app.get(OrdersService, { strict: false });
    const findVisible = ordersService.findVisible.bind(ordersService);
    let goOn!: () => void;
    let arrived!: () => void;
    const reading = new Promise<void>((resolve) => (arrived = resolve));
    jest.spyOn(ordersService, 'findVisible').mockImplementationOnce(async (user, id) => {
      const found = await findVisible(user, id);
      arrived();
      await new Promise<void>((resolve) => (goOn = resolve));
      return found;
    });
    const opening = openStream(app, owner, order.id);
    await reading;

    const startedAt = performance.now();
    const closed = app.close();
    // The shutdown has reached the streams.
    await Promise.all(open.map((stream) => stream.closed()));
    goOn();
    const refused = await opening;
    await closed;

    expect(performance.now() - startedAt).toBeLessThan(3_000);
    expect(refused.status).toBe(503);
    for (const stream of open) {
      expect(stream.isComplete).toBe(true);
      expect(stream.types).not.toContain('end');
    }
    silent.leave();
  });
});
