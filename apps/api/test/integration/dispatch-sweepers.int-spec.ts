import { setTimeout as sleep } from 'node:timers/promises';
import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { asc, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { createLogger } from '../../src/common/logger/logger';
import type { Database } from '../../src/database/connect-database';
import { databaseTime } from '../../src/database/database-time';
import { offers } from '../../src/database/schema/offers';
import { idempotencyKeys, orderEvents, orders } from '../../src/database/schema/orders';
import { DispatchModule } from '../../src/modules/dispatch/dispatch.module';
import { DispatchService } from '../../src/modules/dispatch/dispatch.service';
import { OfferResponseService } from '../../src/modules/dispatch/offer-response.service';
import { OffersService } from '../../src/modules/dispatch/offers.service';
import {
  EXPIRED_OFFERS_QUEUE,
  ExpiredOffersSweeper,
} from '../../src/modules/dispatch/sweepers/expired-offers.sweeper';
import {
  HOUSEKEEPING_QUEUE,
  HousekeepingSweeper,
} from '../../src/modules/dispatch/sweepers/housekeeping.sweeper';
import {
  ORDER_TIMEOUTS_QUEUE,
  OrderTimeoutsSweeper,
} from '../../src/modules/dispatch/sweepers/order-timeouts.sweeper';
import {
  STUCK_ORDERS_QUEUE,
  StuckOrdersSweeper,
} from '../../src/modules/dispatch/sweepers/stuck-orders.sweeper';
import { LocationService } from '../../src/modules/location/location.service';
import { CreateOrderService } from '../../src/modules/orders/create-order.service';
import { OrderDispatchService } from '../../src/modules/orders/order-dispatch.service';
import { OrderStatusService } from '../../src/modules/orders/order-status.service';
import { JobsService } from '../../src/queue/jobs.service';
import { connectRedis } from '../../src/redis/connect-redis';
import { admin } from '../support/callers';
import { createTestModule, createTestWorker } from '../support/test-app';
import { redisUrl, startRedis } from './setup/containers';
import { connectTestRedis, testRedisUrl } from './setup/test-redis';
import {
  connectTestDatabase,
  createOrder,
  createRider,
  createUnpaidOrder,
  createUser,
  offerOf,
  withOneConnection,
} from './setup/test-rows';

const DATABASE_NUMBER = 14;
const QUEUES = [EXPIRED_OFFERS_QUEUE, STUCK_ORDERS_QUEUE, ORDER_TIMEOUTS_QUEUE, HOUSEKEEPING_QUEUE];
const RESTAURANT = { lat: 12.97, lng: 77.59 };

let database: Database;
let redis: Redis;
let location: LocationService;

/** By the clock of Postgres. */
const minutesAgo = async (minutes: number) =>
  new Date((await databaseTime(database)).getTime() - minutes * 60_000);

/** Puts an online rider at this distance from the restaurant and returns the id. */
async function riderAt(km: number) {
  const { id } = await createRider(database);
  await location.putOnline([{ id, lat: RESTAURANT.lat + km / 111.2, lng: RESTAURANT.lng }]);
  return id;
}

/** A paid order that is READY for this many minutes. Returns its id. */
async function waitingOrder(minutes: number, changes: Parameters<typeof createOrder>[1] = {}) {
  const { id } = await createOrder(database, {
    status: 'READY',
    paymentStatus: 'SUCCEEDED',
    dispatchStatus: 'NO_RIDER_AVAILABLE',
    readyAt: await minutesAgo(minutes),
    ...changes,
  });
  return id;
}

/** Adds an open offer whose time ends in this many seconds. Returns its id. */
async function offerTo(riderId: string, orderId: string, secondsLeft = 30) {
  const [row] = await database
    .insert(offers)
    .values({
      ...offerOf(orderId, riderId),
      createdAt: sql`clock_timestamp() - interval '31 seconds'`,
      expiresAt: sql`clock_timestamp() + ${secondsLeft} * interval '1 second'`,
    })
    .returning();
  return row!.id;
}

/** An offer that ended this many seconds ago, for a new order and a new rider. */
const overdueOffer = async (seconds: number) =>
  offerTo((await createRider(database)).id, await waitingOrder(1), -seconds);

async function orderOf(id: string) {
  const [order] = await database.select().from(orders).where(eq(orders.id, id));
  return order!;
}
async function offerOfId(id: string) {
  const [offer] = await database.select().from(offers).where(eq(offers.id, id));
  return offer!;
}
const eventsOf = (id: string) =>
  database
    .select()
    .from(orderEvents)
    .where(eq(orderEvents.orderId, id))
    .orderBy(asc(orderEvents.id));

async function waitUntil(condition: () => boolean | Promise<boolean>, limitMs: number) {
  const deadline = performance.now() + limitMs;
  while (!(await condition())) {
    if (performance.now() > deadline) throw new Error('Waited too long');
    await sleep(20);
  }
}

describe('one run', () => {
  let modules: TestingModule;
  let orderStatus: OrderStatusService;
  let offerResponse: OfferResponseService;
  let expiredOffers: ExpiredOffersSweeper;
  let stuckOrders: StuckOrdersSweeper;
  let orderTimeouts: OrderTimeoutsSweeper;
  let housekeeping: HousekeepingSweeper;
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;

  beforeAll(async () => {
    database = await connectTestDatabase();
    redis = await connectTestRedis(DATABASE_NUMBER);
    modules = await createTestModule(DispatchModule, { database, redis });
    const get = <T>(type: new (...args: never[]) => T): T => modules.get(type, { strict: false });
    location = get(LocationService);
    orderStatus = get(OrderStatusService);
    offerResponse = get(OfferResponseService);
    const jobs = get(JobsService);
    const orderDispatch = get(OrderDispatchService);
    // The tests call process() themselves, so nothing is ever added to a queue.
    const queue = { name: 'test', on: () => undefined } as unknown as Queue;
    expiredOffers = new ExpiredOffersSweeper(queue, redis, get(OffersService), offerResponse);
    stuckOrders = new StuckOrdersSweeper(queue, redis, orderDispatch, location, jobs);
    orderTimeouts = new OrderTimeoutsSweeper(queue, redis, orderStatus, orderDispatch, jobs);
    housekeeping = new HousekeepingSweeper(queue, redis, orderStatus, get(CreateOrderService));
  });
  beforeEach(async () => {
    await redis.flushdb();
    log = jest.spyOn(Logger.prototype, 'log');
    warn = jest.spyOn(Logger.prototype, 'warn');
  });
  // The rows of one test must not take part in the next one.
  afterEach(async () => {
    jest.restoreAllMocks();
    await database.update(offers).set({ status: 'CANCELLED' }).where(eq(offers.status, 'PENDING'));
    await database.update(orders).set({ status: 'CANCELLED', paymentStatus: 'REFUNDED' });
    await database.delete(idempotencyKeys);
  });
  // Also closes both stores.
  afterAll(() => modules.close());

  /** The orders for which a dispatch job waits. */
  async function dispatchJobs() {
    const ids = await redis.lrange('bull:dispatch:wait', 0, -1);
    const jobs = await Promise.all(ids.map((id) => redis.hget(`bull:dispatch:${id}`, 'data')));
    return jobs.map((data) => (JSON.parse(data!) as { order_id: string }).order_id).sort();
  }

  const linesOf = (spy: jest.SpyInstance, message: string) =>
    (spy.mock.calls as [object, string][])
      .filter((call) => call[1] === message)
      .map(([fields]) => fields);

  /** Runs the work while somebody else has locked the order. */
  async function whileLocked(orderId: string, work: () => Promise<void>) {
    const client = await database.$client.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
      await work();
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  describe('expired offers', () => {
    it('ends an offer that is over for 2 seconds, but not for 0.5 seconds', async () => {
      const [late, recent] = [await overdueOffer(2), await overdueOffer(0.5)];
      await expiredOffers.process();

      expect((await offerOfId(late)).status).toBe('EXPIRED');
      expect((await offerOfId(recent)).status).toBe('PENDING');
      expect(await dispatchJobs()).toEqual([(await offerOfId(late)).orderId]);
    });

    it('logs an offer whose order is locked, and ends the others', async () => {
      const [locked, other] = [await overdueOffer(5), await overdueOffer(3)];
      await whileLocked((await offerOfId(locked)).orderId, () => expiredOffers.process());

      expect((await offerOfId(locked)).status).toBe('PENDING');
      expect((await offerOfId(other)).status).toBe('EXPIRED');
      expect(linesOf(warn, 'sweeper.item_failed')).toEqual([
        { err: expect.any(Error) as Error, queue: 'test', offer_id: locked },
      ]);
    });

    it('starts no further offer during a shutdown', async () => {
      const [first, second] = [await overdueOffer(5), await overdueOffer(3)];
      const state = expiredOffers as unknown as { isClosing: boolean };
      const expire = offerResponse.expire.bind(offerResponse);
      jest.spyOn(offerResponse, 'expire').mockImplementation(async (id) => {
        state.isClosing = true;
        await expire(id);
      });
      await expiredOffers.process().finally(() => (state.isClosing = false));

      expect((await offerOfId(first)).status).toBe('EXPIRED');
      expect((await offerOfId(second)).status).toBe('PENDING');
    });
  });

  describe('waiting orders', () => {
    it('get a job from one sweeper only: before or after 2 minutes', async () => {
      const [fresh, old] = [await waitingOrder(1), await waitingOrder(3)];
      // Neither of them waits for a rider.
      await offerTo((await createRider(database)).id, await waitingOrder(1));
      await waitingOrder(3, { riderId: (await createRider(database)).id });

      await stuckOrders.process();
      expect(await dispatchJobs()).toEqual([fresh]);
      await redis.flushdb();
      await orderTimeouts.process();
      expect(await dispatchJobs()).toEqual([old]);
    });

    it('of an earlier test do not take the riders of a new one', async () => {
      const leftover = await waitingOrder(3);
      const [near] = [await riderAt(0.5), await riderAt(1)];
      await stuckOrders.process();
      expect(await dispatchJobs()).toEqual([]);
      const { id } = await createOrder(database, { status: 'ACCEPTED' });
      await orderStatus.change(admin, id, { status: 'READY', reason: null });
      expect(await dispatchJobs()).toEqual([id]);
      const offer = await modules.get(DispatchService, { strict: false }).dispatch(id);

      expect(offer).toMatchObject({ riderId: near });
      expect((await orderOf(leftover)).dispatchStatus).toBe('NO_RIDER_AVAILABLE');
    });
  });

  it('writes the orders that each rider carries again', async () => {
    const [busy, idle] = [await riderAt(1), await riderAt(1)];
    const offline = (await createRider(database)).id;
    const carried = (riderId: string) => redis.smembers(`rider:${riderId}:orders`);
    const [ready, pickedUp, other] = [
      await waitingOrder(1, { riderId: busy }),
      await waitingOrder(1, { riderId: busy, status: 'PICKED_UP' }),
      await waitingOrder(1, { riderId: offline }),
    ];
    const ended = await waitingOrder(1, { riderId: busy, status: 'DELIVERED' });
    await redis.sadd(`rider:${busy}:orders`, ready, ended);
    await redis.sadd(`rider:${idle}:orders`, ended);
    await stuckOrders.process();

    expect((await carried(busy)).sort()).toEqual([ready, pickedUp].sort());
    expect(await carried(offline)).toEqual([other]);
    expect(await redis.exists(`rider:${idle}:orders`)).toBe(0);
  });

  describe('time limits', () => {
    it('cancel an order that is unpaid for 16 minutes, but not for 14', async () => {
      const [late, recent] = [
        await createUnpaidOrder(database, 16),
        await createUnpaidOrder(database, 14),
      ];
      await orderTimeouts.process();

      expect(await orderOf(late.id)).toMatchObject({
        status: 'CANCELLED',
        paymentStatus: 'PENDING',
        cancelReason: 'PAYMENT_TIMEOUT',
      });
      expect((await orderOf(recent.id)).status).toBe('PLACED');
      expect(linesOf(log, 'order.timed_out')).toEqual([
        { order_id: late.id, reason: 'PAYMENT_TIMEOUT' },
      ]);
    });

    it('cancel and refund an order that waits for a rider for 31 minutes, but not for 29', async () => {
      const [late, recent] = [await waitingOrder(31), await waitingOrder(29)];
      const offerId = await offerTo((await createRider(database)).id, late);
      const riderId = (await createRider(database, { activeOrders: 1 })).id;
      const assigned = await waitingOrder(31, { riderId });
      await orderTimeouts.process();

      const order = await orderOf(late);
      const now = order.updatedAt;
      expect(order).toMatchObject({
        status: 'CANCELLED',
        paymentStatus: 'REFUND_PENDING',
        dispatchStatus: 'NOT_STARTED',
        cancelReason: 'NO_RIDER_AVAILABLE',
        cancelledBy: 'system',
        cancelledAt: now,
      });
      expect(await offerOfId(offerId)).toMatchObject({ status: 'CANCELLED', respondedAt: now });
      expect(await eventsOf(late)).toMatchObject([
        {
          type: 'STATUS_CHANGED',
          payload: { from: 'READY', to: 'CANCELLED', reason: 'NO_RIDER_AVAILABLE' },
          actorType: 'system',
          actorId: null,
          createdAt: now,
        },
      ]);
      expect((await orderOf(recent)).status).toBe('READY');
      expect((await orderOf(assigned)).status).toBe('READY');
      expect(linesOf(log, 'order.timed_out')).toEqual([
        { order_id: late, reason: 'NO_RIDER_AVAILABLE' },
      ]);
      // The younger one is tried again instead.
      expect(await dispatchJobs()).toEqual([recent]);
    });

    it('log an order that is locked, and cancel the others', async () => {
      const [locked, other] = [await waitingOrder(40), await waitingOrder(31)];
      await whileLocked(locked, () => orderTimeouts.process());

      expect((await orderOf(locked)).status).toBe('READY');
      expect((await orderOf(other)).status).toBe('CANCELLED');
      expect(linesOf(warn, 'sweeper.item_failed')).toEqual([
        { err: expect.any(Error) as Error, queue: 'test', order_id: locked },
      ]);
    });

    it('need only one database connection', async () => {
      const id = await waitingOrder(31);
      await withOneConnection(database, () => orderTimeouts.process());

      expect((await orderOf(id)).status).toBe('CANCELLED');
    });
  });

  describe('housekeeping', () => {
    const cancelledOrder = async () =>
      (await createOrder(database, { status: 'CANCELLED', paymentStatus: 'REFUND_PENDING' })).id;
    const statusesOf = (ids: string[]) =>
      Promise.all(ids.map(async (id) => (await orderOf(id)).paymentStatus));

    it('refunds each order once, also in several groups', async () => {
      const ids = [];
      for (let count = 0; count < 5; count++) ids.push(await cancelledOrder());
      const refundPending = orderStatus.refundPending.bind(orderStatus);
      const spy = jest
        .spyOn(orderStatus, 'refundPending')
        .mockImplementation(() => refundPending(2));
      await housekeeping.process();
      // Three groups, and one call that finds nothing.
      expect(spy).toHaveBeenCalledTimes(4);
      await housekeeping.process();

      for (const id of ids) {
        const order = await orderOf(id);
        expect(order).toMatchObject({ status: 'CANCELLED', paymentStatus: 'REFUNDED' });
        expect(await eventsOf(id)).toMatchObject([
          {
            type: 'PAYMENT_REFUNDED',
            payload: {},
            actorType: 'system',
            actorId: null,
            createdAt: order.updatedAt,
          },
        ]);
      }
      expect(linesOf(log, 'housekeeping.done')).toEqual([{ refunded: 5, deleted_keys: 0 }]);
    });

    it('saves nothing of a group that fails, and the next run works', async () => {
      const ids = [await cancelledOrder(), await cancelledOrder()];
      await database.execute(sql`ALTER TABLE order_events
        ADD CONSTRAINT test_failure CHECK (type <> 'PAYMENT_REFUNDED') NOT VALID`);
      try {
        await expect(housekeeping.process()).rejects.toMatchObject({
          cause: { constraint: 'test_failure' },
        });
        expect(await statusesOf(ids)).toEqual(['REFUND_PENDING', 'REFUND_PENDING']);
      } finally {
        await database.execute(sql`ALTER TABLE order_events DROP CONSTRAINT test_failure`);
      }
      await housekeeping.process();

      expect(await statusesOf(ids)).toEqual(['REFUNDED', 'REFUNDED']);
    });

    it('leaves an order that is locked for the next run', async () => {
      const [locked, other] = [await cancelledOrder(), await cancelledOrder()];
      await whileLocked(locked, () => housekeeping.process());

      expect(await statusesOf([locked, other])).toEqual(['REFUND_PENDING', 'REFUNDED']);
    });

    it('deletes keys after 24 hours, and needs only one database connection', async () => {
      const { id: userId } = await createUser(database, 'customer');
      for (const hours of [23, 25]) {
        const createdAt = await minutesAgo(hours * 60);
        const values = { userId, key: `${hours} hours`, requestHash: 'hash', createdAt };
        await database.insert(idempotencyKeys).values(values);
      }
      const id = await cancelledOrder();
      await withOneConnection(database, () => housekeeping.process());

      const keys = await database.select().from(idempotencyKeys);
      expect(keys.map(({ key }) => key)).toEqual(['23 hours']);
      expect(await statusesOf([id])).toEqual(['REFUNDED']);
      expect(linesOf(log, 'housekeeping.done')).toEqual([{ refunded: 1, deleted_keys: 1 }]);
    });
  });
});

describe('a running worker', () => {
  const workers: TestingModule[] = [];
  afterEach(() => Promise.all(workers.splice(0).map((worker) => worker.close())));

  /** Each worker closes its own two stores. */
  async function startWorker(url: string, ownDatabase: Database) {
    const shared = await connectRedis(url, createLogger({ write: () => undefined }));
    const stores = { database: ownDatabase, redis: shared };
    const options = { dispatches: true, sweeps: true };
    const worker = await createTestWorker({ REDIS_URL: url }, stores, options);
    await worker.init();
    workers.push(worker);
    const queues = QUEUES.map((name) => worker.get<Queue>(getQueueToken(name), { strict: false }));
    return {
      worker,
      shared,
      countSchedulers: () => Promise.all(queues.map((queue) => queue.getJobSchedulersCount())),
    };
  }

  it('brings orders to a rider although no job was ever added', async () => {
    const cleaner = await connectTestRedis(DATABASE_NUMBER);
    await cleaner.flushdb();
    cleaner.disconnect();
    database = await connectTestDatabase();
    const { worker, countSchedulers } = await startWorker(testRedisUrl(DATABASE_NUMBER), database);
    location = worker.get(LocationService, { strict: false });
    // After the first run, which starts at once.
    await sleep(1_000);
    const silent = await riderAt(0.5);
    await riderAt(1);
    await riderAt(1.5);
    const [waiting, offered] = [await waitingOrder(0), await waitingOrder(1)];
    const missed = await offerTo(silent, offered, -1);

    const hasOpenOffer = (id: string) =>
      database.$count(offers, sql`${offers.orderId} = ${id} AND ${offers.status} = 'PENDING'`);
    await waitUntil(
      async () =>
        (await offerOfId(missed)).status === 'EXPIRED' &&
        (await hasOpenOffer(waiting)) === 1 &&
        (await hasOpenOffer(offered)) === 1,
      15_000,
    );
    expect(await countSchedulers()).toEqual([1, 1, 1, 1]);
  });

  it('shares each sweeper with other workers, and registers it again after Redis lost its data', async () => {
    const container = await startRedis();
    const own = await connectRedis(redisUrl(container), createLogger({ write: () => undefined }));
    try {
      const started = [
        await startWorker(redisUrl(container), await connectTestDatabase()),
        await startWorker(redisUrl(container), await connectTestDatabase()),
      ];
      const { countSchedulers } = started[0]!;
      expect(await countSchedulers()).toEqual([1, 1, 1, 1]);

      const areBack = started.map(
        ({ shared }) => new Promise((resolve) => shared.once('ready', resolve)),
      );
      await own.flushall();
      // Like a restart of a Redis that keeps nothing.
      await own.call('CLIENT', 'KILL', 'TYPE', 'normal', 'SKIPME', 'yes');
      await Promise.all(areBack);
      await waitUntil(async () => (await countSchedulers()).every((count) => count === 1), 12_000);
      await Promise.all(workers.splice(0).map((worker) => worker.close()));
    } finally {
      own.disconnect();
      await container.stop();
    }
  });
});
