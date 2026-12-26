import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import { asc, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Database } from '../../src/database/connect-database';
import { riders } from '../../src/database/schema/actors';
import { offers } from '../../src/database/schema/offers';
import { orderEvents, orders } from '../../src/database/schema/orders';
import { inTransaction } from '../../src/database/transaction';
import { Candidates } from '../../src/modules/dispatch/candidates';
import { DispatchModule } from '../../src/modules/dispatch/dispatch.module';
import { DispatchService } from '../../src/modules/dispatch/dispatch.service';
import { OffersService } from '../../src/modules/dispatch/offers.service';
import { LocationService } from '../../src/modules/location/location.service';
import { OrdersService } from '../../src/modules/orders/orders.service';
import { JobsService } from '../../src/queue/jobs.service';
import { createTestModule, createTestWorker, workerLogLines } from '../support/test-app';
import { connectTestRedis, testRedisUrl } from './setup/test-redis';
import {
  connectTestDatabase,
  createOrder,
  createRider,
  offerOf,
  waitForLocks,
  withOneConnection,
} from './setup/test-rows';

const DATABASE_NUMBER = 8;
const RESTAURANT = { lat: 12.97, lng: 77.59 };

let database: Database;
let redis: Redis;
let subscriber: Redis;
let received: { channel: string; message: Record<string, unknown> }[] = [];
let modules: TestingModule;
let dispatch: DispatchService;
let candidates: Candidates;
let location: LocationService;

beforeAll(async () => {
  database = await connectTestDatabase();
  redis = await connectTestRedis(DATABASE_NUMBER);
  subscriber = await connectTestRedis(DATABASE_NUMBER);
  subscriber.on('pmessage', (_pattern, channel, message) =>
    received.push({ channel, message: JSON.parse(message) as Record<string, unknown> }),
  );
  await subscriber.psubscribe('chan:*');
  modules = await createTestModule(DispatchModule, { database, redis });
  dispatch = modules.get(DispatchService, { strict: false });
  candidates = modules.get(Candidates, { strict: false });
  location = modules.get(LocationService, { strict: false });
});
// Riders of earlier tests stay in Postgres. Without a position, nobody finds them.
beforeEach(async () => {
  await redis.flushdb();
  received = [];
  workerLogLines.length = 0;
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  subscriber.disconnect();
  // Also closes both stores.
  await modules.close();
});

/** Puts an online rider at this distance from the restaurant and returns the id. */
async function riderAt(km: number, load: Parameters<typeof createRider>[1] = {}) {
  const { id } = await createRider(database, load);
  const lat = RESTAURANT.lat + km / 111.2;
  await location.putOnline([{ id, lat, lng: RESTAURANT.lng }]);
  return id;
}

const readyOrder = (changes: Parameters<typeof createOrder>[1] = {}) =>
  createOrder(database, {
    status: 'READY',
    dispatchStatus: 'SEARCHING',
    readyAt: new Date(),
    ...changes,
  });

/** Gives the rider an open offer for another order. */
async function occupy(riderId: string) {
  await database.insert(offers).values(offerOf((await createOrder(database)).id, riderId));
}

/** Everything that Postgres stores about dispatching the order. */
async function saved(orderId: string) {
  const [order] = await database.select().from(orders).where(eq(orders.id, orderId));
  return {
    order: order!,
    offers: await database
      .select()
      .from(offers)
      .where(eq(offers.orderId, orderId))
      .orderBy(asc(offers.attemptNo)),
    events: await database
      .select()
      .from(orderEvents)
      .where(eq(orderEvents.orderId, orderId))
      .orderBy(asc(orderEvents.id)),
  };
}

/** All database numbers share the channels, so only messages about this order count. */
const messagesAbout = (orderId: string) =>
  received.filter(
    ({ channel, message }) =>
      channel === `chan:order:${orderId}` ||
      (channel === 'chan:ops' && message.order_id === orderId),
  );

async function waitUntil(condition: () => boolean | Promise<boolean>) {
  const deadline = performance.now() + 5_000;
  while (!(await condition())) {
    if (performance.now() > deadline) throw new Error('Waited too long');
    await sleep(10);
  }
}

/** Runs the action after each search, before the transaction starts. */
function afterEachSearch(action: (found: string[], search: number) => Promise<unknown>) {
  const find = candidates.find.bind(candidates);
  let searches = 0;
  return jest.spyOn(candidates, 'find').mockImplementation(async (order) => {
    const found = await find(order);
    await action(
      found.map(({ riderId }) => riderId),
      ++searches,
    );
    return found;
  });
}

const offerJobs = () => redis.zrange('bull:expire-offer:delayed', 0, -1);

describe('an available rider', () => {
  it('gets the offer if nobody is nearer, and everything is saved and announced', async () => {
    const nearest = await riderAt(1);
    await riderAt(1.5);
    const log = jest.spyOn(Logger.prototype, 'log');
    const { id } = await readyOrder();
    const created = await dispatch.dispatch(id);
    await waitUntil(() => messagesAbout(id).length === 2);
    const { order, offers: rows, events } = await saved(id);

    expect(rows).toHaveLength(1);
    const offer = rows[0]!;
    expect(offer).toMatchObject({
      riderId: nearest,
      status: 'PENDING',
      attemptNo: 1,
      respondedAt: null,
    });
    expect(offer.distanceM).toBeGreaterThan(990);
    expect(offer.distanceM).toBeLessThan(1_010);
    expect(created).toEqual({
      id: offer.id,
      riderId: nearest,
      attemptNo: 1,
      distanceM: offer.distanceM,
    });
    // In Postgres, because a Date has no microseconds.
    const lasts30Seconds = sql`${offers.id} = ${offer.id}
      AND ${offers.expiresAt} - ${offers.createdAt} = interval '30 seconds'`;
    expect(await database.$count(offers, lasts30Seconds)).toBe(1);

    expect(order).toMatchObject({ dispatchStatus: 'OFFERED', dispatchAttempts: 1, riderId: null });
    expect(events).toEqual([
      {
        id: expect.any(Number) as number,
        orderId: id,
        type: 'OFFER_CREATED',
        payload: {
          offer_id: offer.id,
          rider_id: nearest,
          attempt: 1,
          dispatch_status: 'OFFERED',
        },
        actorType: 'system',
        actorId: null,
        createdAt: order.updatedAt,
      },
    ]);

    const at = order.updatedAt.toISOString();
    expect(messagesAbout(id)).toEqual([
      {
        channel: `chan:order:${id}`,
        message: {
          type: 'dispatch',
          event_id: events[0]!.id,
          dispatch_status: 'OFFERED',
          attempt: 1,
          at,
        },
      },
      {
        channel: 'chan:ops',
        message: {
          type: 'OFFER_CREATED',
          order_id: id,
          offer_id: offer.id,
          rider_id: nearest,
          attempt: 1,
          at,
        },
      },
    ]);
    expect(await offerJobs()).toEqual([`expire-${offer.id}`]);
    expect(log.mock.calls).toEqual([
      [
        {
          order_id: id,
          offer_id: offer.id,
          rider_id: nearest,
          attempt: 1,
          distance_m: offer.distanceM,
        },
        'offer.created',
      ],
    ]);
  });

  it('gets the second offer of an order after the first one was declined', async () => {
    await riderAt(0.1, { capacity: 1, activeOrders: 1 });
    await occupy(await riderAt(0.2));
    const silent = await riderAt(0.3);
    await redis.zadd('riders:last_seen', Date.now() - 60_000, silent);
    const declined = await riderAt(0.4);
    const free = await riderAt(1);
    const { id } = await readyOrder({ dispatchAttempts: 1 });
    await database
      .insert(offers)
      .values({ ...offerOf(id, declined, 'DECLINED'), respondedAt: sql`clock_timestamp()` });

    expect(await dispatch.dispatch(id)).toMatchObject({ riderId: free, attemptNo: 2 });
    expect((await saved(id)).order.dispatchAttempts).toBe(2);
  });

  it('gets the offer although only one database connection is free', async () => {
    const riderId = await riderAt(1);
    const { id } = await readyOrder();

    const created = await withOneConnection(database, () => dispatch.dispatch(id));
    expect(created).toMatchObject({ riderId });
  });
});

describe('an order that needs no offer', () => {
  it.each(['PLACED', 'ACCEPTED', 'CANCELLED'] as const)('is ignored if %s', async (status) => {
    await riderAt(1);
    const search = jest.spyOn(candidates, 'find');
    const { id } = await createOrder(database, { status });

    expect(await dispatch.dispatch(id)).toBeUndefined();
    expect(search).not.toHaveBeenCalled();
    expect(await saved(id)).toMatchObject({ offers: [], events: [] });
  });

  it('is ignored if it has a rider, has an open offer, or does not exist', async () => {
    await riderAt(1);
    const assigned = await readyOrder({ riderId: (await createRider(database)).id });
    const offered = await readyOrder();
    // Its time is over, but it has not been ended yet.
    await database.insert(offers).values({
      ...offerOf(offered.id, (await createRider(database)).id),
      createdAt: new Date(Date.now() - 40_000),
      expiresAt: new Date(Date.now() - 10_000),
    });

    for (const id of [assigned.id, offered.id, randomUUID()]) {
      expect(await dispatch.dispatch(id)).toBeUndefined();
    }
    expect((await saved(assigned.id)).offers).toEqual([]);
    expect((await saved(offered.id)).offers).toHaveLength(1);
    expect(await offerJobs()).toEqual([]);
  });

  it.each([
    ['cancelled', (id: string) => setOrder(id, { status: 'CANCELLED' })],
    ['assigned', async (id: string) => setOrder(id, { riderId: (await createRider(database)).id })],
    [
      'offered',
      async (id: string) =>
        database.insert(offers).values(offerOf(id, (await createRider(database)).id)),
    ],
  ])('is ignored if it is %s after the search', async (_name, change) => {
    const riderId = await riderAt(1);
    const { id } = await readyOrder();
    afterEachSearch(() => change(id));

    expect(await dispatch.dispatch(id)).toBeUndefined();
    const { events, offers: rows } = await saved(id);
    expect(events).toEqual([]);
    expect(rows.filter((row) => row.riderId === riderId)).toEqual([]);
  });
});

const setOrder = (id: string, changes: Partial<typeof orders.$inferInsert>) =>
  database.update(orders).set(changes).where(eq(orders.id, id));

describe('without an available rider', () => {
  it('the order becomes NO_RIDER_AVAILABLE once, and later jobs take no lock', async () => {
    const { id } = await readyOrder({ dispatchAttempts: 3 });
    const lock = jest.spyOn(modules.get(OrdersService, { strict: false }), 'lock');
    for (let count = 0; count < 6; count++) expect(await dispatch.dispatch(id)).toBeUndefined();
    await waitUntil(() => messagesAbout(id).length === 2);
    await sleep(100);
    const { order, offers: rows, events } = await saved(id);

    expect(lock).toHaveBeenCalledTimes(1);
    expect(rows).toEqual([]);
    expect(order).toMatchObject({ dispatchStatus: 'NO_RIDER_AVAILABLE', dispatchAttempts: 3 });
    expect(events).toMatchObject([
      {
        type: 'DISPATCH_NO_RIDER',
        payload: { attempt: 3, dispatch_status: 'NO_RIDER_AVAILABLE' },
        actorType: 'system',
        actorId: null,
        createdAt: order.updatedAt,
      },
    ]);
    const at = order.updatedAt.toISOString();
    expect(messagesAbout(id).map(({ message }) => message)).toEqual([
      {
        type: 'dispatch',
        event_id: events[0]!.id,
        dispatch_status: 'NO_RIDER_AVAILABLE',
        attempt: 3,
        at,
      },
      {
        type: 'DISPATCH_NO_RIDER',
        order_id: id,
        offer_id: null,
        rider_id: null,
        attempt: 3,
        at,
      },
    ]);
    expect(await offerJobs()).toEqual([]);
  });

  it('a rider who comes later still gets the order', async () => {
    const { id } = await readyOrder({ dispatchStatus: 'NO_RIDER_AVAILABLE' });
    const riderId = await riderAt(1);

    expect(await dispatch.dispatch(id)).toMatchObject({ riderId, attemptNo: 1 });
    expect((await saved(id)).order.dispatchStatus).toBe('OFFERED');
  });
});

describe('riders who are taken after the search', () => {
  it('are replaced by the next rider of a new search', async () => {
    const near = await riderAt(1);
    // In the second ring, so the first search does not return this rider.
    const far = await riderAt(3);
    const { id } = await readyOrder();
    const search = afterEachSearch((found) =>
      found.includes(near) ? occupy(near) : Promise.resolve(),
    );

    expect(await dispatch.dispatch(id)).toMatchObject({ riderId: far, attemptNo: 1 });
    expect(search).toHaveBeenCalledTimes(2);
    expect((await saved(id)).events).toHaveLength(1);
  });

  it('are searched four times, then the order becomes NO_RIDER_AVAILABLE', async () => {
    const riderId = await riderAt(1);
    const { id } = await readyOrder();
    const search = afterEachSearch(async () => {
      // Another order takes the rider, and is over before the next search.
      await occupy(riderId);
    });
    const find = search.getMockImplementation()!;
    search.mockImplementation(async (order) => {
      await database.delete(offers).where(eq(offers.riderId, riderId));
      return find(order);
    });

    expect(await dispatch.dispatch(id)).toBeUndefined();
    expect(search).toHaveBeenCalledTimes(4);
    const { order, events } = await saved(id);
    expect(order.dispatchStatus).toBe('NO_RIDER_AVAILABLE');
    expect(events.map(({ type }) => type)).toEqual(['DISPATCH_NO_RIDER']);
  });

  it('get no offer if they became full, and the next one gets it', async () => {
    const [full, next] = [await riderAt(1), await riderAt(1.5)];
    const { id } = await readyOrder();
    afterEachSearch(() =>
      database.update(riders).set({ activeOrders: 2, capacity: 2 }).where(eq(riders.id, full)),
    );

    expect(await dispatch.dispatch(id)).toMatchObject({ riderId: next, attemptNo: 1 });
    expect((await saved(id)).offers.map(({ riderId }) => riderId)).toEqual([next]);
  });

  it('get no offer if an accept fills them up while the INSERT waits', async () => {
    const [full, next] = [await riderAt(1, { capacity: 1, activeOrders: 0 }), await riderAt(1.5)];
    const { id } = await readyOrder();
    const other = await readyOrder();
    let dispatched: Promise<unknown>;
    // The search must see the rider as free, so their other offer comes after it.
    let isSearched = () => {};
    const searched = new Promise<void>((resolve) => (isSearched = resolve));
    let isAccepting = () => {};
    const accepting = new Promise<void>((resolve) => (isAccepting = resolve));
    afterEachSearch(async () => {
      isSearched();
      await accepting;
    });

    await Promise.all([
      (dispatched = dispatch.dispatch(id)),
      (async () => {
        await searched;
        await database.insert(offers).values(offerOf(other.id, full));
        await inTransaction(database, async (tx) => {
          await tx
            .update(offers)
            .set({ status: 'ACCEPTED', respondedAt: sql`clock_timestamp()` })
            .where(eq(offers.orderId, other.id));
          await tx.update(riders).set({ activeOrders: 1 }).where(eq(riders.id, full));
          isAccepting();
          await waitForLocks(database, 1);
        });
      })(),
    ]);

    expect(await dispatched).toMatchObject({ riderId: next });
    expect((await saved(id)).offers.map(({ riderId }) => riderId)).toEqual([next]);
  });
});

describe('failures', () => {
  it('a deadlock of two orders with the same full riders is repeated', async () => {
    const full = { capacity: 1, activeOrders: 1 };
    const [first, second] = [await riderAt(1, full), await riderAt(1.5, full)];
    const [one, other] = [await readyOrder(), await readyOrder()];
    // As if both riders became full after the search. Later searches are real and find nobody.
    const candidate = (riderId: string) => ({ riderId, distanceM: 1_000, isBusy: false });
    const found = new Map([
      [one.id, [candidate(first), candidate(second)]],
      [other.id, [candidate(second), candidate(first)]],
    ]);
    const find = candidates.find.bind(candidates);
    jest.spyOn(candidates, 'find').mockImplementation((order) => {
      const forced = found.get(order.orderId);
      found.delete(order.orderId);
      return forced ? Promise.resolve(forced) : find(order);
    });
    // Each transaction continues only when both hold the deleted offer of their first rider.
    const service = modules.get(OffersService, { strict: false });
    const create = service.create.bind(service);
    const codes: unknown[] = [];
    let holding = 0;
    let continueBoth = () => {};
    const bothHold = new Promise<void>((resolve) => (continueBoth = resolve));
    jest.spyOn(service, 'create').mockImplementation(async (tx, offer) => {
      try {
        const id = await create(tx, offer);
        if (++holding === 2) continueBoth();
        await bothHold;
        return id;
      } catch (error) {
        codes.push((error as { cause?: { code?: string } }).cause?.code);
        throw error;
      }
    });

    expect(await Promise.all([dispatch.dispatch(one.id), dispatch.dispatch(other.id)])).toEqual([
      undefined,
      undefined,
    ]);
    // Without a deadlock, this test would prove nothing.
    expect(codes).toEqual(['40P01']);
    for (const { id } of [one, other]) {
      const { order, offers: rows, events } = await saved(id);
      expect(order.dispatchStatus).toBe('NO_RIDER_AVAILABLE');
      expect(rows).toEqual([]);
      expect(events.map(({ type }) => type)).toEqual(['DISPATCH_NO_RIDER']);
    }
  });

  it('a search without Redis throws and leaves the order unchanged', async () => {
    const { id } = await readyOrder();
    const before = await saved(id);
    jest.spyOn(redis, 'geosearch').mockRejectedValue(new Error('Test failure'));

    await expect(dispatch.dispatch(id)).rejects.toThrow('Test failure');
    expect(await saved(id)).toEqual(before);
  });

  it('messages that cannot be sent are logged, and the offer stays', async () => {
    await riderAt(1);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { id } = await readyOrder();
    const error = new Error('Test failure');
    jest.spyOn(redis, 'pipeline').mockImplementation(() => {
      throw error;
    });

    expect(await dispatch.dispatch(id)).toBeDefined();
    expect((await saved(id)).offers).toHaveLength(1);
    expect(warn.mock.calls).toEqual([
      [{ err: error, order_id: id, type: 'OFFER_CREATED' }, 'dispatch.publish_failed'],
    ]);
  });

  it('messages that never end hold the job for only 1 second', async () => {
    await riderAt(1);
    const { id } = await readyOrder();
    const endless = { publish: () => undefined, exec: () => new Promise(() => undefined) };
    jest.spyOn(redis, 'pipeline').mockReturnValue(endless as never);
    const startedAt = performance.now();

    expect(await dispatch.dispatch(id)).toBeDefined();
    expect(performance.now() - startedAt).toBeLessThan(2_000);
    expect(await offerJobs()).toHaveLength(1);
  });
});

it('a running worker takes the job and creates the offer', async () => {
  // Its own connections, because the worker closes them.
  const stores = {
    database: await connectTestDatabase(),
    redis: await connectTestRedis(DATABASE_NUMBER),
  };
  const worker = await createTestWorker({ REDIS_URL: testRedisUrl(DATABASE_NUMBER) }, stores, {
    dispatches: true,
  });
  try {
    await worker.init();
    const { id: riderId } = await createRider(stores.database);
    await location.putOnline([{ id: riderId, ...RESTAURANT }]);
    const { id } = await createOrder(stores.database, { status: 'READY' });
    await worker.get(JobsService, { strict: false }).dispatchOrder(id);
    await waitUntil(async () => (await stores.database.$count(offers)) > 0);

    expect(await stores.database.select().from(offers)).toMatchObject([
      { orderId: id, riderId, status: 'PENDING' },
    ]);
  } finally {
    await worker.close();
  }
  const failures = workerLogLines.filter((line) => /job\.(retried|failed)/.test(line));
  expect(failures).toEqual([]);
});
