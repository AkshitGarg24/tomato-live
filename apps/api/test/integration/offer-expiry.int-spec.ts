import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import { asc, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { Database } from '../../src/database/connect-database';
import { riders } from '../../src/database/schema/actors';
import { offers } from '../../src/database/schema/offers';
import { orderEvents, orders } from '../../src/database/schema/orders';
import { TokenService } from '../../src/modules/auth/token.service';
import { DispatchModule } from '../../src/modules/dispatch/dispatch.module';
import { DispatchService } from '../../src/modules/dispatch/dispatch.service';
import { OfferResponseService } from '../../src/modules/dispatch/offer-response.service';
import { LocationService } from '../../src/modules/location/location.service';
import { JobsService } from '../../src/queue/jobs.service';
import { rider } from '../support/callers';
import { createTestApp, createTestModule, TestApp } from '../support/test-app';
import { connectTestRedis, testRedisUrl } from './setup/test-redis';
import {
  connectTestDatabase,
  createOrder,
  createRider,
  offerOf,
  withOneConnection,
} from './setup/test-rows';

const DATABASE_NUMBER = 11;
const RESTAURANT = { lat: 12.97, lng: 77.59 };

let database: Database;
let redis: Redis;
let location: LocationService;

/** Puts an online rider at this distance from the restaurant and returns the id. */
async function riderAt(km: number) {
  const { id } = await createRider(database);
  const lat = RESTAURANT.lat + km / 111.2;
  await location.putOnline([{ id, lat, lng: RESTAURANT.lng }]);
  return id;
}

const readyOrder = () =>
  createOrder(database, { status: 'READY', dispatchStatus: 'SEARCHING', readyAt: new Date() });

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

async function waitUntil(condition: () => boolean | Promise<boolean>, limitMs = 5_000) {
  const deadline = performance.now() + limitMs;
  while (!(await condition())) {
    if (performance.now() > deadline) throw new Error('Waited too long');
    await sleep(10);
  }
}

describe('called directly', () => {
  let modules: TestingModule;
  let subscriber: Redis;
  let received: { channel: string; message: Record<string, unknown> }[] = [];
  let dispatch: DispatchService;
  let offerResponse: OfferResponseService;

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
    offerResponse = modules.get(OfferResponseService, { strict: false });
    location = modules.get(LocationService, { strict: false });
  });
  beforeEach(async () => {
    await redis.flushdb();
    received = [];
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    subscriber.disconnect();
    // Also closes both stores.
    await modules.close();
  });

  /** All database numbers share the channels, so only messages about this order count. */
  const messagesAbout = (orderId: string) =>
    received.filter(
      ({ channel, message }) =>
        channel === `chan:order:${orderId}` ||
        (channel === 'chan:ops' && message.order_id === orderId),
    );

  /** The content of all waiting jobs. */
  const waitingJobs = async () => {
    const jobs: unknown[] = [];
    for (const queue of ['dispatch', 'match-rider']) {
      for (const id of await redis.lrange(`bull:${queue}:wait`, 0, -1)) {
        jobs.push(JSON.parse((await redis.hget(`bull:${queue}:${id}`, 'data'))!));
      }
    }
    return jobs;
  };

  /** Offers a new order to a new rider. By default, the time is over. */
  async function offer(changes: Partial<typeof offers.$inferInsert> = {}, secondsLeft = -0.2) {
    const { id: riderId } = await createRider(database);
    const { id: orderId } = await readyOrder();
    const [row] = await database
      .insert(offers)
      .values({
        ...offerOf(orderId, riderId),
        createdAt: sql`clock_timestamp() - interval '31 seconds'`,
        expiresAt: sql`clock_timestamp() + ${secondsLeft} * interval '1 second'`,
        ...changes,
      })
      .returning();
    return row!;
  }

  it('saves everything with one time, announces it once, and starts the next search', async () => {
    const { id, orderId, riderId } = await offer({ attemptNo: 2 });
    const log = jest.spyOn(Logger.prototype, 'log');
    await offerResponse.expire(id);
    await waitUntil(() => messagesAbout(orderId).length === 2);
    const jobs = await waitingJobs();
    // While the first job waits, a second one would be ignored, and the test would not see it.
    await redis.flushdb();
    const first = await saved(orderId);
    await offerResponse.expire(id);
    await sleep(100);

    expect(await saved(orderId)).toEqual(first);
    expect(jobs).toEqual([{ order_id: orderId }, { rider_id: riderId }]);
    expect(await waitingJobs()).toEqual([]);
    const { order, offers: rows, events } = first;
    const now = order.updatedAt;
    expect(order).toMatchObject({ status: 'READY', riderId: null, dispatchStatus: 'SEARCHING' });
    expect(rows).toMatchObject([{ status: 'EXPIRED', respondedAt: now }]);
    expect(events).toEqual([
      {
        id: expect.any(Number) as number,
        orderId,
        type: 'OFFER_EXPIRED',
        payload: { offer_id: id, rider_id: riderId, attempt: 2, dispatch_status: 'SEARCHING' },
        actorType: 'system',
        actorId: null,
        createdAt: now,
      },
    ]);
    const at = now.toISOString();
    expect(messagesAbout(orderId)).toEqual([
      {
        channel: `chan:order:${orderId}`,
        message: {
          type: 'dispatch',
          event_id: events[0]!.id,
          dispatch_status: 'SEARCHING',
          attempt: 2,
          at,
        },
      },
      {
        channel: 'chan:ops',
        message: {
          type: 'OFFER_EXPIRED',
          order_id: orderId,
          offer_id: id,
          rider_id: riderId,
          attempt: 2,
          at,
        },
      },
    ]);
    expect(log.mock.calls).toEqual([
      [{ order_id: orderId, offer_id: id, rider_id: riderId, attempt: 2 }, 'offer.expired'],
    ]);
  });

  it.each([
    ['accepted', { status: 'ACCEPTED' }, -0.2],
    ['declined', { status: 'DECLINED' }, -0.2],
    ['cancelled', { status: 'CANCELLED' }, -0.2],
    ['not over yet', {}, 5],
  ] as const)('changes nothing if the offer is %s', async (_name, changes, secondsLeft) => {
    const { id, orderId } = await offer(changes, secondsLeft);
    const before = await saved(orderId);
    await offerResponse.expire(id);
    await sleep(100);

    expect(await saved(orderId)).toEqual(before);
    expect(messagesAbout(orderId)).toEqual([]);
    expect(await waitingJobs()).toEqual([]);
  });

  it('ignores an offer that does not exist', async () => {
    await offerResponse.expire(randomUUID());

    expect(await waitingJobs()).toEqual([]);
  });

  it('works although only one database connection is free', async () => {
    const { id, orderId } = await offer();
    await withOneConnection(database, () => offerResponse.expire(id));

    expect((await saved(orderId)).offers).toMatchObject([{ status: 'EXPIRED' }]);
  });

  it('two riders who never answer get the order in turns, never both at once', async () => {
    const [near, far] = [await riderAt(1), await riderAt(1.5)];
    const { id } = await readyOrder();
    for (let round = 1; round <= 4; round++) {
      const created = await dispatch.dispatch(id);
      const open = (await saved(id)).offers.filter(({ status }) => status === 'PENDING');
      expect(open).toMatchObject([{ id: created!.id }]);

      // As if 31 seconds had passed, also since the earlier answers.
      const earlier = (column: typeof offers.createdAt | typeof offers.respondedAt) =>
        sql`${column} - interval '31 seconds'`;
      await database
        .update(offers)
        .set({
          createdAt: earlier(offers.createdAt),
          expiresAt: sql`${offers.expiresAt} - interval '31 seconds'`,
          respondedAt: earlier(offers.respondedAt),
        })
        .where(eq(offers.orderId, id));
      await offerResponse.expire(created!.id);
    }

    expect((await saved(id)).offers.map(({ riderId }) => riderId)).toEqual([near, far, near, far]);
  });
});

describe('with a running worker', () => {
  let testApp: TestApp;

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
  afterEach(async () => {
    await redis.del('geo:riders');
    // Otherwise the next test would get the orders of this one.
    await database.update(offers).set({ status: 'CANCELLED' }).where(eq(offers.status, 'PENDING'));
    await database.update(orders).set({ status: 'CANCELLED' });
  });
  afterAll(() => testApp.app.close());

  const answer = (riderId: string, offerId: string, action: 'accept' | 'decline') =>
    request(testApp.app.getHttpServer())
      .post(`/api/riders/${riderId}/offers/${offerId}/${action}`)
      .set('Authorization', `Bearer ${testApp.app.get(TokenService).issue(rider(riderId)).token}`);

  async function startDispatch() {
    const { id } = await readyOrder();
    await testApp.app.get(JobsService, { strict: false }).dispatchOrder(id);
    await waitForOffers(id, 1);
    return id;
  }

  const waitForOffers = (orderId: string, count: number) =>
    waitUntil(async () => (await database.$count(offers, eq(offers.orderId, orderId))) === count);

  it('nobody answers: the next rider gets the offer, and the first one does not return', async () => {
    const [first, second] = [await riderAt(1), await riderAt(1.5)];
    const id = await startDispatch();
    await waitForOffers(id, 2);
    const { offers: rows } = await saved(id);
    expect(rows).toMatchObject([
      { riderId: first, status: 'EXPIRED' },
      { riderId: second, status: 'PENDING', attemptNo: 2 },
    ]);

    const late = await answer(first, rows[0]!.id, 'accept').expect(409);
    expect(late.body).toMatchObject({ error: { code: 'OFFER_EXPIRED' } });

    await waitUntil(async () => (await saved(id)).order.dispatchStatus === 'NO_RIDER_AVAILABLE');
    const { offers: all, events } = await saved(id);
    expect(all.map(({ status }) => status)).toEqual(['EXPIRED', 'EXPIRED']);
    expect(events.map(({ type }) => type)).toEqual([
      'OFFER_CREATED',
      'OFFER_EXPIRED',
      'OFFER_CREATED',
      'OFFER_EXPIRED',
      'DISPATCH_NO_RIDER',
    ]);
    expect(await database.$count(riders, sql`${riders.activeOrders} > 0`)).toBe(0);
  });

  it('a rider declines: the next one has the offer within 2 seconds', async () => {
    const [first, second] = [await riderAt(1), await riderAt(1.5)];
    const id = await startDispatch();
    const [offer] = (await saved(id)).offers;
    const startedAt = performance.now();
    await answer(first, offer!.id, 'decline').expect(200);
    await waitForOffers(id, 2);
    const duration = performance.now() - startedAt;

    expect(duration).toBeLessThan(2_000);
    expect((await saved(id)).offers).toMatchObject([
      { riderId: first, status: 'DECLINED' },
      { riderId: second, status: 'PENDING' },
    ]);
  });
});
