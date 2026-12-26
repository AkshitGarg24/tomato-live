import { setTimeout as sleep } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import type { Database } from '../../src/database/connect-database';
import { databaseTime } from '../../src/database/database-time';
import { offers } from '../../src/database/schema/offers';
import { orders } from '../../src/database/schema/orders';
import { TokenService } from '../../src/modules/auth/token.service';
import { DispatchModule } from '../../src/modules/dispatch/dispatch.module';
import { MatcherService } from '../../src/modules/dispatch/matcher.service';
import { LocationService } from '../../src/modules/location/location.service';
import { OrderDispatchService } from '../../src/modules/orders/order-dispatch.service';
import { JobsService } from '../../src/queue/jobs.service';
import { admin, rider } from '../support/callers';
import { createTestApp, createTestModule, TestApp } from '../support/test-app';
import { connectTestRedis, testRedisUrl } from './setup/test-redis';
import {
  connectTestDatabase,
  createOrder,
  createRider,
  offerOf,
  withOneConnection,
} from './setup/test-rows';

const DATABASE_NUMBER = 12;
const RESTAURANT = { lat: 12.97, lng: 77.59 };

let database: Database;
let redis: Redis;
let location: LocationService;

/** 1 degree of latitude is about 111.2 km. */
const north = (km: number) => ({ lat: RESTAURANT.lat + km / 111.2, lng: RESTAURANT.lng });

type Load = Parameters<typeof createRider>[1];

/** Puts an online rider at this distance from the restaurant and returns the id. */
async function riderAt(km: number, load: Load = {}) {
  const { id } = await createRider(database, load);
  await location.putOnline([{ id, ...north(km) }]);
  return id;
}

/** An order that found no rider when it became READY, this many minutes ago. Returns its id. */
async function waitingOrder(minutes = 0, changes: Parameters<typeof createOrder>[1] = {}) {
  const now = await databaseTime(database);
  const { id } = await createOrder(database, {
    status: 'READY',
    dispatchStatus: 'NO_RIDER_AVAILABLE',
    readyAt: new Date(now.getTime() - minutes * 60_000),
    ...changes,
  });
  return id;
}

const waitingAt = (km: number) => {
  const { lat: pickupLat, lng: pickupLng } = north(km);
  return waitingOrder(0, { pickupLat, pickupLng });
};

async function offerTo(
  riderId: string,
  orderId: string,
  changes: Partial<Record<keyof typeof offers.$inferInsert, unknown>> = {},
) {
  const values = { ...offerOf(orderId, riderId), ...changes } as typeof offers.$inferInsert;
  const [row] = await database.insert(offers).values(values).returning();
  return row!.id;
}

/** Which rider has an open offer for the order. */
async function offeredTo(orderId: string) {
  const rows = await database.select().from(offers).where(eq(offers.orderId, orderId));
  return rows.find(({ status }) => status === 'PENDING')?.riderId;
}

/** The orders and riders of one test must not take part in the next one. */
async function endTest() {
  jest.restoreAllMocks();
  await database.update(offers).set({ status: 'CANCELLED' }).where(eq(offers.status, 'PENDING'));
  await database.update(orders).set({ status: 'CANCELLED' });
  await redis.del('geo:riders', 'riders:last_seen');
}

describe('called directly', () => {
  let modules: TestingModule;
  let matcher: MatcherService;
  let orderDispatch: OrderDispatchService;

  beforeAll(async () => {
    database = await connectTestDatabase();
    redis = await connectTestRedis(DATABASE_NUMBER);
    await redis.flushdb();
    modules = await createTestModule(DispatchModule, { database, redis });
    matcher = modules.get(MatcherService, { strict: false });
    orderDispatch = modules.get(OrderDispatchService, { strict: false });
    location = modules.get(LocationService, { strict: false });
  });
  afterEach(endTest);
  // Also closes both stores.
  afterAll(() => modules.close());

  const findWaiting = (limit = 50) => orderDispatch.findWaiting({ near: RESTAURANT, limit });

  describe('the waiting orders', () => {
    it('are those of the last 2 minutes first, then the others, each group oldest first', async () => {
      const [three, one, five, zero] = [
        await waitingOrder(3),
        await waitingOrder(1),
        await waitingOrder(5),
        await waitingOrder(0),
      ];

      expect(await findWaiting()).toEqual([one, zero, five, three]);
      expect(await findWaiting(2)).toEqual([one, zero]);
    });

    it('are at most 7 km away, and farther ones do not hide them', async () => {
      const far = north(20);
      const positions = { pickupLat: far.lat, pickupLng: far.lng };
      for (let count = 0; count < 60; count++) await waitingOrder(1, positions);
      await waitingAt(8);
      const near = await waitingAt(6.9);

      expect(await findWaiting()).toEqual([near]);
    });

    it('are READY, and have neither a rider nor an open offer', async () => {
      const riderId = (await createRider(database)).id;
      await waitingOrder(0, { riderId });
      await waitingOrder(0, { status: 'ACCEPTED' });
      await offerTo(riderId, await waitingOrder());
      // Not marked as EXPIRED yet, so Postgres would refuse another offer.
      await offerTo((await createRider(database)).id, await waitingOrder(), {
        expiresAt: sql`clock_timestamp()`,
      });
      const declined = await waitingOrder();
      await offerTo(riderId, declined, { status: 'DECLINED' });

      expect(await findWaiting()).toEqual([declined]);
    });
  });

  it('offers one order to the rider and leaves the others', async () => {
    const id = await riderAt(1);
    const [first, second] = [await waitingOrder(1), await waitingOrder(0)];
    await matcher.match(id);

    expect(await offeredTo(first)).toBe(id);
    expect(await offeredTo(second)).toBeUndefined();
  });

  it('gives an order to a nearer rider first, and the next one to this rider', async () => {
    const [near, far] = [await riderAt(0.5), await riderAt(3)];
    const [first, second] = [await waitingOrder(1), await waitingOrder(0)];
    await matcher.match(far);

    expect(await offeredTo(first)).toBe(near);
    expect(await offeredTo(second)).toBe(far);
  });

  it('gives an order that the rider declined 30 seconds ago to another free rider', async () => {
    const [id, other] = [await riderAt(0.5), await riderAt(1.5)];
    const orderId = await waitingOrder();
    const respondedAt = sql`clock_timestamp() - interval '30 seconds'`;
    await offerTo(id, orderId, { status: 'DECLINED', respondedAt });
    await matcher.match(id);

    expect(await offeredTo(orderId)).toBe(other);
  });

  it('does nothing for a rider who is offline, full or has an open offer', async () => {
    const offline = (await createRider(database)).id;
    const full = await riderAt(1, { capacity: 1, activeOrders: 1 });
    const occupied = await riderAt(1);
    await offerTo(occupied, (await createOrder(database)).id);
    // Somebody who could get the order.
    await riderAt(1);
    const orderId = await waitingOrder();
    for (const id of [offline, full, occupied]) await matcher.match(id);

    expect(await offeredTo(orderId)).toBeUndefined();
  });

  it('fails when Redis cannot be asked, so that the job is repeated', async () => {
    const id = await riderAt(1);
    jest.spyOn(redis, 'multi').mockImplementation(() => {
      throw new Error('Test failure');
    });

    await expect(matcher.match(id)).rejects.toThrow('Test failure');
  });

  it('works although only one database connection is free', async () => {
    const id = await riderAt(1);
    const orderId = await waitingOrder();
    await withOneConnection(database, () => matcher.match(id));

    expect(await offeredTo(orderId)).toBe(id);
  });
});

// No sweeper runs here, so only the jobs can bring an order to a rider.
describe('with a running worker', () => {
  let testApp: TestApp;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeAll(async () => {
    // Other tables than above, where riders are left. The app closes both stores.
    database = await connectTestDatabase();
    redis = await connectTestRedis(DATABASE_NUMBER);
    await redis.flushdb();
    const env = {
      PROCESS_ROLE: 'all',
      OFFER_TIMEOUT_SECONDS: '2',
      REDIS_URL: testRedisUrl(DATABASE_NUMBER),
    };
    testApp = await createTestApp([], env, { database, redis });
    location = testApp.app.get(LocationService, { strict: false });
  });
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn');
    error = jest.spyOn(Logger.prototype, 'error');
  });
  afterEach(async () => {
    const lines: unknown[] = [warn, error].flatMap(({ mock }) => mock.calls as unknown[]);
    await endTest();
    expect(lines).toEqual([]);
  });
  afterAll(() => testApp.app.close());

  const post = (user: AuthUser, path: string, body?: object) =>
    request(testApp.app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${testApp.app.get(TokenService).issue(user).token}`)
      .send(body);

  const setStatus = (id: string, status: string) =>
    post(admin, `/api/orders/${id}/status`, { status }).expect(200);

  async function waitForOffer(orderId: string, riderId: string) {
    const deadline = performance.now() + 5_000;
    while ((await offeredTo(orderId)) !== riderId) {
      if (performance.now() > deadline) throw new Error('Waited too long');
      await sleep(10);
    }
  }

  it('READY: the nearest rider has the offer within 1 second', async () => {
    const [nearest] = [await riderAt(1), await riderAt(1.5)];
    const { id } = await createOrder(database, { status: 'ACCEPTED' });
    const startedAt = performance.now();
    await setStatus(id, 'READY');
    await waitForOffer(id, nearest);

    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });

  it.each([
    ['DELIVERED', 'PICKED_UP'],
    ['CANCELLED', 'READY'],
  ] as const)('%s: the rider gets a waiting order', async (to, from) => {
    const riderId = await riderAt(1, { capacity: 1, activeOrders: 1 });
    const { id } = await createOrder(database, { status: from, riderId });
    const waiting = await waitingOrder();
    await setStatus(id, to);

    await waitForOffer(waiting, riderId);
  });

  it.each(['accept', 'decline'])('%s: the rider gets another waiting order', async (answer) => {
    const riderId = await riderAt(1, { capacity: 2 });
    const offerId = await offerTo(riderId, await waitingOrder(1));
    const waiting = await waitingOrder();
    await post(rider(riderId), `/api/riders/${riderId}/offers/${offerId}/${answer}`).expect(200);

    await waitForOffer(waiting, riderId);
  });

  it('expiry: the rider gets another waiting order', async () => {
    const riderId = await riderAt(1);
    const first = await waitingOrder(1);
    await testApp.app.get(JobsService, { strict: false }).dispatchOrder(first);
    await waitForOffer(first, riderId);
    const waiting = await waitingOrder();

    await waitForOffer(waiting, riderId);
    expect(await offeredTo(first)).toBeUndefined();
  });

  it('first ping after being offline: the rider gets a waiting order', async () => {
    const { id } = await createRider(database);
    const waiting = await waitingOrder();
    await post(rider(id), `/api/riders/${id}/location`, north(1)).expect(202);

    await waitForOffer(waiting, id);
  });
});
