import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import type { ErrorResponse } from '../../src/common/errors/error-response.dto';
import type { Database } from '../../src/database/connect-database';
import { databaseTime } from '../../src/database/database-time';
import { riders, users } from '../../src/database/schema/actors';
import { offers } from '../../src/database/schema/offers';
import { orderEvents, orders } from '../../src/database/schema/orders';
import { TokenService } from '../../src/modules/auth/token.service';
import { DispatchService } from '../../src/modules/dispatch/dispatch.service';
import { MatcherService } from '../../src/modules/dispatch/matcher.service';
import { OfferResponseService } from '../../src/modules/dispatch/offer-response.service';
import { OrderStatusService } from '../../src/modules/orders/order-status.service';
import { LocationService } from '../../src/modules/location/location.service';
import { connectTestRedis, testRedisUrl } from '../integration/setup/test-redis';
import {
  connectTestDatabase,
  createOrder,
  createRider,
  offerOf,
} from '../integration/setup/test-rows';
import { admin, customer, rider, staffOf } from '../support/callers';
import { createTestApp, TestApp } from '../support/test-app';

// The result of a race depends on timing, so each one runs many times (master plan §21).
const ROUNDS = 50;
const DATABASE_NUMBER = 9;
// The jobs of the other tests must not reach the worker.
const WORKER_DATABASE_NUMBER = 13;
const RESTAURANT = { lat: 12.97, lng: 77.59 };

let database: Database;
let redis: Redis;
let testApp: TestApp;
let dispatch: DispatchService;
let location: LocationService;

beforeAll(async () => {
  database = await connectTestDatabase();
  redis = await connectTestRedis(DATABASE_NUMBER);
  testApp = await createTestApp([], {}, { database, redis });
  dispatch = testApp.app.get(DispatchService, { strict: false });
  location = testApp.app.get(LocationService, { strict: false });
});
beforeEach(() => redis.flushdb());
// Also closes both stores.
afterAll(() => testApp.app.close());

/** Puts new online riders at growing distances, starting here. Returns their ids, nearest first. */
async function createRiders(count: number, firstKm = 0.1, target = { database, location }) {
  const ids = Array.from({ length: count }, () => randomUUID());
  const role = 'rider' as const;
  await target.database
    .insert(users)
    .values(ids.map((id) => ({ id, email: `${id}@example.com`, name: 'R', role })));
  await target.database.insert(riders).values(ids.map((id) => ({ id })));
  await target.location.putOnline(
    ids.map((id, index) => ({
      id,
      lat: RESTAURANT.lat + (firstKm + index / 1_000) / 111.2,
      lng: RESTAURANT.lng,
    })),
  );
  return ids;
}

const readyOrder = () =>
  createOrder(database, { status: 'READY', dispatchStatus: 'SEARCHING', readyAt: new Date() });

it('D4: 20 dispatch attempts for one order create one offer', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    await redis.flushdb();
    await createRiders(5);
    const { id } = await readyOrder();
    const results = await Promise.all(Array.from({ length: 20 }, () => dispatch.dispatch(id)));
    const saved = await database.select().from(offers).where(eq(offers.orderId, id));
    const [order] = await database.select().from(orders).where(eq(orders.id, id));
    const events = await database.select().from(orderEvents).where(eq(orderEvents.orderId, id));

    expect(saved).toMatchObject([{ status: 'PENDING', attemptNo: 1 }]);
    expect(results.filter(Boolean)).toMatchObject([{ id: saved[0]!.id }]);
    expect(order).toMatchObject({ dispatchStatus: 'OFFERED', dispatchAttempts: 1 });
    expect(events.map(({ type }) => type)).toEqual(['OFFER_CREATED']);
  }
});

it.each([60, 250])(
  'D10: a free rider behind %d riders with open offers gets the offer',
  async (count) => {
    const occupied = await createRiders(count);
    const waiting = await Promise.all(occupied.map(() => createOrder(database)));
    await database
      .insert(offers)
      .values(occupied.map((id, index) => offerOf(waiting[index]!.id, id)));

    for (let round = 1; round <= ROUNDS; round++) {
      const [free] = await createRiders(1, 1.5);
      const { id } = await readyOrder();

      expect(await dispatch.dispatch(id)).toMatchObject({ riderId: free });
      await redis.zrem('geo:riders', free!);
    }
  },
);

it('D14: 20 orders with the same nearest rider get 20 different riders', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    await redis.flushdb();
    const riderIds = await createRiders(20);
    const waiting = await Promise.all(riderIds.map(() => readyOrder()));
    const orderIds = waiting.map(({ id }) => id);
    await Promise.all(orderIds.map((id) => dispatch.dispatch(id)));
    const saved = await database.select().from(offers).where(inArray(offers.orderId, orderIds));

    expect(saved.map(({ status }) => status)).toEqual(orderIds.map(() => 'PENDING'));
    expect(saved.map(({ orderId }) => orderId).sort()).toEqual([...orderIds].sort());
    expect(saved.map(({ riderId }) => riderId).sort()).toEqual([...riderIds].sort());
  }
});

interface Answer {
  riderId: string;
  offerId: string;
}

const post = ({ app }: TestApp, user: AuthUser, path: string, body?: object) =>
  request(app.getHttpServer())
    .post(path)
    .set('Authorization', `Bearer ${app.get(TokenService).issue(user).token}`)
    .send(body);

const accept = ({ riderId, offerId }: Answer, app = testApp) =>
  post(app, rider(riderId), `/api/riders/${riderId}/offers/${offerId}/accept`);

const decline = ({ riderId, offerId }: Answer) =>
  post(testApp, rider(riderId), `/api/riders/${riderId}/offers/${offerId}/decline`);

/** 200, or the code of the error. */
const resultOf = ({ status, body }: request.Response) =>
  status === 200 ? 200 : ((body as ErrorResponse).error?.code ?? status);

/** Sends all accepts at the same time. Returns how often each result came. */
async function acceptTogether(accepts: Answer[], app = testApp) {
  const responses = await Promise.all(accepts.map((one) => accept(one, app)));
  const results = responses.map(resultOf);
  const counts: Record<string, number> = {};
  for (const result of results) counts[result] = (counts[result] ?? 0) + 1;
  return { results, counts };
}

/** Adds an open offer. */
async function offerTo(riderId: string, orderId: string, target = database): Promise<Answer> {
  const [row] = await target.insert(offers).values(offerOf(orderId, riderId)).returning();
  return { riderId, offerId: row!.id };
}

async function loadsOf(ids: string[], target = database) {
  const rows = await target.select().from(riders).where(inArray(riders.id, ids));
  return new Map(rows.map(({ id, activeOrders }) => [id, activeOrders]));
}

async function stateOf(orderId: string, target = database) {
  const [order] = await target.select().from(orders).where(eq(orders.id, orderId));
  const events = await target
    .select()
    .from(orderEvents)
    .where(eq(orderEvents.orderId, orderId))
    .orderBy(asc(orderEvents.id));
  return { order: order!, types: events.map(({ type }) => type) };
}

it('D1a: of 50 riders who accept one offer, only its rider gets the order', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const { id: riderId } = await createRider(database);
    const { id } = await readyOrder();
    const { offerId } = await offerTo(riderId, id);
    const others = Array.from({ length: 49 }, () => ({ riderId: randomUUID(), offerId }));
    const { results, counts } = await acceptTogether([...others, { riderId, offerId }]);

    expect(counts).toEqual({ 200: 1, NOT_FOUND: 49 });
    expect(results.at(-1)).toBe(200);
    expect(await stateOf(id)).toMatchObject({ order: { riderId }, types: ['RIDER_ASSIGNED'] });
    expect((await loadsOf([riderId])).get(riderId)).toBe(1);
  }
});

it('D1b: a rider who accepts 50 times at once gets the order once', async () => {
  const subscriber = await connectTestRedis(DATABASE_NUMBER);
  const messages: string[] = [];
  subscriber.on('pmessage', (_pattern, channel, text) => {
    const { order_id } = JSON.parse(text) as { order_id?: string };
    messages.push(channel === 'chan:ops' ? `ops ${order_id}` : channel);
  });
  await subscriber.psubscribe('chan:*');
  const expected: string[] = [];
  try {
    for (let round = 1; round <= ROUNDS; round++) {
      const { id: riderId } = await createRider(database);
      const { id } = await readyOrder();
      const offer = await offerTo(riderId, id);
      const { counts } = await acceptTogether(Array.from({ length: 50 }, () => offer));
      expected.push(`chan:order:${id}`, `ops ${id}`);

      expect(counts).toEqual({ 200: 50 });
      expect(await stateOf(id)).toMatchObject({ order: { riderId }, types: ['RIDER_ASSIGNED'] });
      expect((await loadsOf([riderId])).get(riderId)).toBe(1);
    }
    // Other test files use the same channels.
    await sleep(200);
    const own = new Set(expected);
    expect(messages.filter((message) => own.has(message)).sort()).toEqual([...expected].sort());
  } finally {
    subscriber.disconnect();
  }
});

// Postgres refuses a second open offer for an order or a rider. Without these two indexes, the tests
// show that the accept is safe on its own.
describe('without the indexes for open offers', () => {
  let ownApp: TestApp;
  let ownDatabase: Database;

  beforeAll(async () => {
    ownDatabase = await connectTestDatabase();
    await ownDatabase.execute(
      sql`DROP INDEX offers_one_pending_per_order, offers_one_pending_per_rider`,
    );
    const stores = { database: ownDatabase, redis: await connectTestRedis(DATABASE_NUMBER) };
    ownApp = await createTestApp([], {}, stores);
  });
  afterAll(() => ownApp.app.close());

  const waitingOrder = () =>
    createOrder(ownDatabase, {
      status: 'READY',
      dispatchStatus: 'SEARCHING',
      readyAt: new Date(),
    });

  it('D1c: of 50 riders with an offer for the same order, one gets it', async () => {
    const riderIds = await Promise.all(
      Array.from({ length: 50 }, async () => (await createRider(ownDatabase)).id),
    );
    for (let round = 1; round <= ROUNDS; round++) {
      await ownDatabase.update(riders).set({ activeOrders: 0 });
      const { id } = await waitingOrder();
      const accepts = await Promise.all(riderIds.map((one) => offerTo(one, id, ownDatabase)));
      const { results, counts } = await acceptTogether(accepts, ownApp);

      expect(counts).toEqual({ 200: 1, ORDER_ALREADY_ASSIGNED: 49 });
      const winner = riderIds[results.indexOf(200)]!;
      expect(await stateOf(id, ownDatabase)).toMatchObject({
        order: { riderId: winner },
        types: ['RIDER_ASSIGNED'],
      });
      const loads = await loadsOf(riderIds, ownDatabase);
      expect(riderIds.filter((one) => loads.get(one) !== 0)).toEqual([winner]);
      expect(loads.get(winner)).toBe(1);
    }
  });

  it('D2: a rider with room for 2 orders who accepts 5 offers gets 2', async () => {
    for (let round = 1; round <= ROUNDS; round++) {
      const { id: riderId } = await createRider(ownDatabase, { capacity: 2 });
      const waiting = await Promise.all(Array.from({ length: 5 }, waitingOrder));
      const accepts = await Promise.all(waiting.map(({ id }) => offerTo(riderId, id, ownDatabase)));
      const { results, counts } = await acceptTogether(accepts, ownApp);

      expect(counts).toEqual({ 200: 2, RIDER_AT_CAPACITY: 3 });
      expect((await loadsOf([riderId], ownDatabase)).get(riderId)).toBe(2);
      const states = await Promise.all(waiting.map(({ id }) => stateOf(id, ownDatabase)));
      expect(states.map(({ order }) => order.riderId)).toEqual(
        results.map((result) => (result === 200 ? riderId : null)),
      );
    }
  });
});

/**
 * Makes two sides of a race reach the lock at almost the same time. After each round, the first side
 * gets less advantage if it won and more if it lost. The step grows until the other side wins, also on a
 * slow computer.
 */
class Balance {
  /** The advantage of the first side. Below 0, the other side has it. */
  ms = 0;
  private stepMs = 1;
  private readonly winners: boolean[] = [];

  add(hasFirstWon: boolean) {
    this.stepMs = hasFirstWon === this.winners.at(-1) ? this.stepMs * 2 : 1;
    this.ms += hasFirstWon ? -this.stepMs : this.stepMs;
    this.winners.push(hasFirstWon);
  }

  /** Otherwise the two never really raced. */
  expectBothWon() {
    expect(new Set(this.winners).size).toBe(2);
  }

  /** Starts both sides, one of them later. */
  start<T, U>(first: () => PromiseLike<T>, other: () => PromiseLike<U>) {
    return Promise.all([
      sleep(Math.max(0, -this.ms)).then(first),
      sleep(Math.max(0, this.ms)).then(other),
    ]);
  }
}

async function offerOfId(id: string) {
  const [row] = await database.select().from(offers).where(eq(offers.id, id));
  return row!;
}

it('D3: an accept against the expiry of the offer never leaves both', async () => {
  const offerResponse = testApp.app.get(OfferResponseService, { strict: false });
  // Here the advantage is the time that is left when both start.
  const balance = new Balance();
  for (let round = 1; round <= ROUNDS; round++) {
    const { id: riderId } = await createRider(database);
    const { id } = await readyOrder();
    const [row] = await database
      .insert(offers)
      .values({
        ...offerOf(id, riderId),
        createdAt: sql`clock_timestamp() - interval '30 seconds'`,
        expiresAt: sql`clock_timestamp() + ${balance.ms} * interval '1 millisecond'`,
      })
      .returning();
    const offerId = row!.id;
    const [accepted] = await Promise.all([
      accept({ riderId, offerId }),
      offerResponse.expire(offerId),
    ]);

    const result = resultOf(accepted);
    expect([200, 'OFFER_EXPIRED']).toContain(result);
    balance.add(result === 200);
    if (result !== 200 && (await offerOfId(offerId)).status === 'PENDING') {
      // The expiry came just too early, and the accept just too late.
      expect(await stateOf(id)).toMatchObject({ order: { riderId: null }, types: [] });
      await sleep(2);
      await offerResponse.expire(offerId);
    }

    const offer = await offerOfId(offerId);
    const { order, types } = await stateOf(id);
    const load = (await loadsOf([riderId])).get(riderId);
    if (result === 200) {
      expect(offer.status).toBe('ACCEPTED');
      expect(offer.respondedAt! < offer.expiresAt).toBe(true);
      expect(order).toMatchObject({ riderId, dispatchStatus: 'ASSIGNED' });
      expect(types).toEqual(['RIDER_ASSIGNED']);
      expect(load).toBe(1);
    } else {
      expect(offer.status).toBe('EXPIRED');
      expect(offer.respondedAt! >= offer.expiresAt).toBe(true);
      expect(order).toMatchObject({ riderId: null, dispatchStatus: 'SEARCHING' });
      expect(types).toEqual(['OFFER_EXPIRED']);
      expect(load).toBe(0);
    }
  }
  balance.expectBothWon();
});

it('D11: of an accept and a decline of the same offer, the first one counts', async () => {
  const balance = new Balance();
  for (let round = 1; round <= ROUNDS; round++) {
    const { id: riderId } = await createRider(database);
    const { id } = await readyOrder();
    const offer = await offerTo(riderId, id);
    const responses = await balance.start(
      () => accept(offer),
      () => decline(offer),
    );

    const results = responses.map(resultOf);
    const hasAcceptWon = results[0] === 200;
    expect(results).toEqual(hasAcceptWon ? [200, 'OFFER_NOT_PENDING'] : ['OFFER_NOT_PENDING', 200]);
    balance.add(hasAcceptWon);
    expect((await offerOfId(offer.offerId)).status).toBe(hasAcceptWon ? 'ACCEPTED' : 'DECLINED');
    expect(await stateOf(id)).toMatchObject({
      order: hasAcceptWon
        ? { riderId, dispatchStatus: 'ASSIGNED' }
        : { riderId: null, dispatchStatus: 'SEARCHING' },
      types: [hasAcceptWon ? 'RIDER_ASSIGNED' : 'OFFER_DECLINED'],
    });
    expect((await loadsOf([riderId])).get(riderId)).toBe(hasAcceptWon ? 1 : 0);
  }
  balance.expectBothWon();
});

it('D9: a cancellation by an admin against an accept always wins and leaves no load', async () => {
  // The accept reads the offer before it locks the order, so it needs a head start.
  const balance = new Balance();
  for (let round = 1; round <= ROUNDS; round++) {
    const { id: riderId } = await createRider(database, { activeOrders: 1 });
    const { id } = await readyOrder();
    const offer = await offerTo(riderId, id);
    const [accepted, cancelled] = await balance.start(
      () => accept(offer),
      () => post(testApp, admin, `/api/orders/${id}/status`, { status: 'CANCELLED' }),
    );

    expect(cancelled.status).toBe(200);
    const result = resultOf(accepted);
    balance.add(result === 200);
    expect([200, 'OFFER_NOT_PENDING']).toContain(result);
    const { order, types } = await stateOf(id);
    expect(order).toMatchObject({
      status: 'CANCELLED',
      riderId: result === 200 ? riderId : null,
    });
    expect(types).toEqual(
      result === 200 ? ['RIDER_ASSIGNED', 'STATUS_CHANGED'] : ['STATUS_CHANGED'],
    );
    expect((await loadsOf([riderId])).get(riderId)).toBe(1);
  }
  balance.expectBothWon();
});

it('D13: an accept against the limit of 30 minutes assigns or cancels the order', async () => {
  const orderStatus = testApp.app.get(OrderStatusService, { strict: false });
  const balance = new Balance();
  for (let round = 1; round <= ROUNDS; round++) {
    const { id: riderId } = await createRider(database);
    const { id } = await createOrder(database, {
      status: 'READY',
      paymentStatus: 'SUCCEEDED',
      dispatchStatus: 'OFFERED',
      readyAt: new Date((await databaseTime(database)).getTime() - 31 * 60_000),
    });
    const offer = await offerTo(riderId, id);
    const [accepted, cancelled] = await balance.start(
      () => accept(offer),
      () => orderStatus.cancelUnassigned(id),
    );

    const result = resultOf(accepted);
    const hasAcceptWon = result === 200;
    balance.add(hasAcceptWon);
    const { order, types } = await stateOf(id);
    const { status } = await offerOfId(offer.offerId);
    const load = (await loadsOf([riderId])).get(riderId);
    if (hasAcceptWon) {
      expect(cancelled).toBeUndefined();
      expect(order).toMatchObject({ status: 'READY', riderId, paymentStatus: 'SUCCEEDED' });
      expect({ status, types, load }).toEqual({
        status: 'ACCEPTED',
        types: ['RIDER_ASSIGNED'],
        load: 1,
      });
    } else {
      expect(result).toBe('OFFER_NOT_PENDING');
      expect(order).toMatchObject({
        status: 'CANCELLED',
        riderId: null,
        paymentStatus: 'REFUND_PENDING',
        cancelReason: 'NO_RIDER_AVAILABLE',
      });
      expect({ status, types, load }).toEqual({
        status: 'CANCELLED',
        types: ['STATUS_CHANGED'],
        load: 0,
      });
    }
  }
  balance.expectBothWon();
});

describe('with a matcher', () => {
  let matcher: MatcherService;

  beforeAll(async () => {
    matcher = testApp.app.get(MatcherService, { strict: false });
    // It would also find the orders that the tests above have left.
    await database
      .update(orders)
      .set({ status: 'CANCELLED' })
      .where(and(eq(orders.status, 'READY'), isNull(orders.riderId)));
  });

  it('D12: dispatch and matcher for the same order and rider create one offer', async () => {
    for (let round = 1; round <= ROUNDS; round++) {
      await redis.flushdb();
      const [riderId] = await createRiders(1);
      const { id } = await readyOrder();
      await Promise.all([dispatch.dispatch(id), matcher.match(riderId!)]);
      const saved = await database.select().from(offers).where(eq(offers.orderId, id));

      expect(saved).toMatchObject([{ riderId, status: 'PENDING', attemptNo: 1 }]);
      expect((await stateOf(id)).types).toEqual(['OFFER_CREATED']);
    }
  });

  it('D15: the matcher of a rider far away never passes over a nearer one', async () => {
    for (let round = 1; round <= ROUNDS; round++) {
      await redis.flushdb();
      const [near] = await createRiders(1);
      const [far] = await createRiders(1, 6.5);
      const { id } = await readyOrder();
      await Promise.all([matcher.match(far!), dispatch.dispatch(id)]);
      const saved = await database.select().from(offers).where(eq(offers.orderId, id));

      expect(saved).toMatchObject([{ riderId: near, status: 'PENDING' }]);
    }
  });
});

describe('with a running worker', () => {
  let ownApp: TestApp;
  let own: { database: Database; location: LocationService };
  let ownRedis: Redis;

  beforeAll(async () => {
    ownRedis = await connectTestRedis(WORKER_DATABASE_NUMBER);
    await ownRedis.flushdb();
    const ownDatabase = await connectTestDatabase();
    const env = { PROCESS_ROLE: 'all', REDIS_URL: testRedisUrl(WORKER_DATABASE_NUMBER) };
    ownApp = await createTestApp([], env, { database: ownDatabase, redis: ownRedis });
    own = { database: ownDatabase, location: ownApp.app.get(LocationService, { strict: false }) };
  });
  // The orders and riders of one round must not take part in the next one.
  afterEach(endRound);
  afterAll(() => ownApp.app.close());

  async function endRound() {
    await own.database
      .update(offers)
      .set({ status: 'CANCELLED' })
      .where(eq(offers.status, 'PENDING'));
    await own.database.update(orders).set({ status: 'CANCELLED' });
    await ownRedis.del('geo:riders', 'riders:last_seen');
  }

  const waitUntil = async (condition: () => Promise<boolean>) => {
    const deadline = performance.now() + 20_000;
    while (!(await condition())) {
      if (performance.now() > deadline) throw new Error('Waited too long');
      await sleep(10);
    }
  };

  /** Waits until the worker has finished all jobs, except those that end an offer later. */
  const waitUntilIdle = () =>
    waitUntil(async () => {
      const counting = ownRedis.multi();
      for (const queue of ['dispatch', 'match-rider']) {
        counting.llen(`bull:${queue}:wait`).llen(`bull:${queue}:active`);
        counting.zcard(`bull:${queue}:delayed`);
      }
      return (await counting.exec())!.every(([, count]) => count === 0);
    });

  const failedJobs = async () =>
    (await ownRedis.zcard('bull:dispatch:failed')) +
    (await ownRedis.zcard('bull:match-rider:failed'));

  const acceptedOrder = () => createOrder(own.database, { status: 'ACCEPTED' });

  const setStatus = (user: AuthUser, id: string, status: string) =>
    post(ownApp, user, `/api/orders/${id}/status`, { status });

  /** Accepts every offer until the rider is full. */
  async function acceptAll(riderId: string) {
    let accepted = 0;
    await waitUntil(async () => {
      const response = await request(ownApp.app.getHttpServer())
        .get(`/api/riders/${riderId}/offers`)
        .set('Authorization', `Bearer ${ownApp.app.get(TokenService).issue(rider(riderId)).token}`);
      expect(response.status).toBe(200);
      const open = (response.body as { offers: { offer_id: string }[] }).offers;
      expect(open.length).toBeLessThanOrEqual(1);
      for (const { offer_id } of open) {
        expect(resultOf(await accept({ riderId, offerId: offer_id }, ownApp))).toBe(200);
        accepted++;
      }
      return accepted === 2;
    });
  }

  it('D5: 100 orders READY at once fill 10 riders, and nobody gets too many', async () => {
    for (let round = 1; round <= 10; round++) {
      const riderIds = await createRiders(10, 0.1, own);
      const created = await Promise.all(Array.from({ length: 100 }, acceptedOrder));
      const orderIds = created.map(({ id }) => id);
      const [responses] = await Promise.all([
        Promise.all(created.map((o) => setStatus(staffOf(o.restaurantId), o.id, 'READY'))),
        ...riderIds.map(acceptAll),
      ]);
      await waitUntilIdle();

      expect(responses.map(resultOf)).toEqual(orderIds.map(() => 200));
      const saved = await own.database.select().from(orders).where(inArray(orders.id, orderIds));
      const assigned = saved.filter(({ riderId }) => riderId);
      expect(assigned.map(({ riderId }) => riderId).sort()).toEqual(
        [...riderIds, ...riderIds].sort(),
      );
      const others = saved.filter(({ riderId }) => !riderId);
      expect(others.map(({ status, dispatchStatus }) => `${status} ${dispatchStatus}`)).toEqual(
        others.map(() => 'READY NO_RIDER_AVAILABLE'),
      );
      expect([...(await loadsOf(riderIds, own.database)).values()]).toEqual(riderIds.map(() => 2));

      const all = await own.database
        .select()
        .from(offers)
        .where(inArray(offers.riderId, riderIds))
        .orderBy(asc(offers.createdAt));
      expect(all.map(({ status }) => status)).toEqual(all.map(() => 'ACCEPTED'));
      for (const riderId of riderIds) {
        const [first, second] = all.filter((offer) => offer.riderId === riderId);
        expect(second!.createdAt >= first!.respondedAt!).toBe(true);
      }
      expect(await failedJobs()).toBe(0);
      await endRound();
    }
  }, 120_000);

  it.each(['customer', 'admin'] as const)(
    'R3 and R4: an order that the %s cancels while it becomes READY keeps no open offer',
    async (role) => {
      // The advantage of the cancellation.
      const balance = new Balance();
      for (let round = 1; round <= ROUNDS; round++) {
        await createRiders(1, 0.1, own);
        const { id, customerId, restaurantId } = await acceptedOrder();
        const user = role === 'admin' ? admin : customer(customerId);
        const [cancelled, ready] = await balance.start(
          () => setStatus(user, id, 'CANCELLED'),
          () => setStatus(staffOf(restaurantId), id, 'READY'),
        );
        await waitUntilIdle();

        expect([200, 'INVALID_TRANSITION']).toContain(resultOf(ready));
        const saved = await own.database.select().from(offers).where(eq(offers.orderId, id));
        const { order } = await stateOf(id, own.database);
        balance.add(saved.length === 0);
        if (role === 'admin') {
          expect(resultOf(cancelled)).toBe(200);
          expect(order.status).toBe('CANCELLED');
          expect(saved.map(({ status }) => status)).toEqual(saved.map(() => 'CANCELLED'));
        } else if (cancelled.status === 200) {
          expect(order.status).toBe('CANCELLED');
          expect(saved).toEqual([]);
        } else {
          expect(resultOf(cancelled)).toBe('CANCELLATION_NOT_ALLOWED');
          expect(order.status).toBe('READY');
          expect(saved).toMatchObject([{ status: 'PENDING' }]);
        }
        await endRound();
      }
      balance.expectBothWon();
      expect(await failedJobs()).toBe(0);
    },
  );
});
