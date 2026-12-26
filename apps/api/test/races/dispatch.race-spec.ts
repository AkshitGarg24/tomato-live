import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import type { ErrorResponse } from '../../src/common/errors/error-response.dto';
import type { Database } from '../../src/database/connect-database';
import { riders, users } from '../../src/database/schema/actors';
import { offers } from '../../src/database/schema/offers';
import { orderEvents, orders } from '../../src/database/schema/orders';
import { TokenService } from '../../src/modules/auth/token.service';
import { DispatchService } from '../../src/modules/dispatch/dispatch.service';
import { OfferResponseService } from '../../src/modules/dispatch/offer-response.service';
import { LocationService } from '../../src/modules/location/location.service';
import { connectTestRedis } from '../integration/setup/test-redis';
import {
  connectTestDatabase,
  createOrder,
  createRider,
  offerOf,
} from '../integration/setup/test-rows';
import { admin, rider } from '../support/callers';
import { createTestApp, TestApp } from '../support/test-app';

// The result of a race depends on timing, so each one runs many times (master plan §21).
const ROUNDS = 50;
const DATABASE_NUMBER = 9;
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
async function createRiders(count: number, firstKm = 0.1) {
  const ids = Array.from({ length: count }, () => randomUUID());
  const role = 'rider' as const;
  await database
    .insert(users)
    .values(ids.map((id) => ({ id, email: `${id}@example.com`, name: 'R', role })));
  await database.insert(riders).values(ids.map((id) => ({ id })));
  await location.putOnline(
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
 * Makes two sides of a race reach the lock at almost the same time. After each round, the accept gets
 * less advantage if it won and more if it lost. The step grows until the other side wins, also on a
 * slow computer.
 */
class Balance {
  /** The advantage of the accept. Below 0, the other side has it. */
  ms = 0;
  private stepMs = 1;
  private readonly winners: boolean[] = [];

  add(hasAcceptWon: boolean) {
    this.stepMs = hasAcceptWon === this.winners.at(-1) ? this.stepMs * 2 : 1;
    this.ms += hasAcceptWon ? -this.stepMs : this.stepMs;
    this.winners.push(hasAcceptWon);
  }

  /** Otherwise the two never really raced. */
  expectBothWon() {
    expect(new Set(this.winners).size).toBe(2);
  }

  /** Starts both sides, one of them later. */
  start<T, U>(accept: () => PromiseLike<T>, other: () => PromiseLike<U>) {
    return Promise.all([
      sleep(Math.max(0, -this.ms)).then(accept),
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
