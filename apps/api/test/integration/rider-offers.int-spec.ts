import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import type { ErrorResponse } from '../../src/common/errors/error-response.dto';
import { createLogger } from '../../src/common/logger/logger';
import type { Database } from '../../src/database/connect-database';
import { riders } from '../../src/database/schema/actors';
import { offers } from '../../src/database/schema/offers';
import { orderEvents, orders } from '../../src/database/schema/orders';
import { TokenService } from '../../src/modules/auth/token.service';
import { OffersService } from '../../src/modules/dispatch/offers.service';
import type {
  AcceptedOfferResponse,
  DeclinedOfferResponse,
  OffersResponse,
} from '../../src/modules/dispatch/rider-offers.dto';
import { LocationService } from '../../src/modules/location/location.service';
import { OrderDispatchService } from '../../src/modules/orders/order-dispatch.service';
import type { OrderDto, OrderStatus } from '../../src/modules/orders/orders.dto';
import { RidersService } from '../../src/modules/riders/riders.service';
import { connectRedis } from '../../src/redis/connect-redis';
import { admin, customer, rider, staffOf } from '../support/callers';
import { createTestApp, TestApp } from '../support/test-app';
import { RedisProxy, timeWhileDisconnected, timeWhileSilent } from './setup/redis-proxy';
import { connectTestRedis, testRedisUrl } from './setup/test-redis';
import {
  connectTestDatabase,
  createOrder,
  createRider,
  createUser,
  offerOf,
  withOneConnection,
} from './setup/test-rows';

const DATABASE_NUMBER = 10;

let testApp: TestApp;
let database: Database;
/** Between the app and Redis. The tests themselves use `redis`. */
let proxy: RedisProxy;
let appRedis: Redis;
let redis: Redis;
let subscriber: Redis;
let received: { channel: string; message: Record<string, unknown> }[] = [];
let riderId: string;

beforeAll(async () => {
  database = await connectTestDatabase();
  redis = await connectTestRedis(DATABASE_NUMBER);
  subscriber = await connectTestRedis(DATABASE_NUMBER);
  subscriber.on('pmessage', (_pattern, channel, message) =>
    received.push({ channel, message: JSON.parse(message) as Record<string, unknown> }),
  );
  await subscriber.psubscribe('chan:*');
  proxy = new RedisProxy(new URL(testRedisUrl(DATABASE_NUMBER)));
  appRedis = await connectRedis(await proxy.listen(), createLogger({ write: () => undefined }));
  testApp = await createTestApp([], {}, { database, redis: appRedis });
});
beforeEach(async () => {
  riderId = (await createRider(database)).id;
  received = [];
  testApp.logLines.length = 0;
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  // Also closes the database.
  await testApp.app.close();
  proxy.close();
  subscriber.disconnect();
  redis.disconnect();
});

const http = () => request(testApp.app.getHttpServer());
const tokenOf = (user: AuthUser) => `Bearer ${testApp.app.get(TokenService).issue(user).token}`;
const listAs = (user: AuthUser, id: string) =>
  http().get(`/api/riders/${id}/offers`).set('Authorization', tokenOf(user));
const answerAs =
  (answer: 'accept' | 'decline') => (user: AuthUser, id: string, offerId: string, body?: object) =>
    http()
      .post(`/api/riders/${id}/offers/${offerId}/${answer}`)
      .set('Authorization', tokenOf(user))
      .send(body);
const acceptAs = answerAs('accept');
const declineAs = answerAs('decline');

async function accept(offerId: string) {
  const response = await acceptAs(rider(riderId), riderId, offerId).expect(200);
  return response.body as AcceptedOfferResponse;
}

async function decline(offerId: string) {
  const response = await declineAs(rider(riderId), riderId, offerId).expect(200);
  return response.body as DeclinedOfferResponse;
}

async function changeStatus(user: AuthUser, orderId: string, status: OrderStatus) {
  const response = await http()
    .post(`/api/orders/${orderId}/status`)
    .set('Authorization', tokenOf(user))
    .send({ status })
    .expect(200);
  return response.body as OrderDto;
}

async function offersOf(id = riderId) {
  const response = await listAs(rider(id), id).expect(200);
  return (response.body as OffersResponse).offers;
}

/** Offers a new order to the rider. */
async function offer(changes: Partial<Record<keyof typeof offers.$inferInsert, unknown>> = {}) {
  const order = await createOrder(database, { status: 'READY' });
  const values = { ...offerOf(order.id, riderId), ...changes };
  const [row] = await database
    .insert(offers)
    .values(values as typeof offers.$inferInsert)
    .returning();
  return row!;
}

const endingIn = (seconds: number) => ({
  createdAt: sql`clock_timestamp() - interval '29 seconds'`,
  expiresAt: sql`clock_timestamp() + ${seconds} * interval '1 second'`,
});

describe('GET /api/riders/:id/offers', () => {
  it('returns exactly the documented fields', async () => {
    const { id, orderId, expiresAt } = await offer();

    const response = await listAs(rider(riderId), riderId).expect(200);
    expect(response.body).toEqual({
      offers: [
        {
          offer_id: id,
          order_id: orderId,
          expires_at: expiresAt.toISOString(),
          expires_in_seconds: 30,
          pickup: { lat: 12.97, lng: 77.59, restaurant_name: 'Test restaurant' },
          dropoff: { lat: 12.98, lng: 77.6 },
          distance_to_pickup_m: 850,
        },
      ],
    });
  });

  it('rounds the remaining time up', async () => {
    await offer(endingIn(0.9));

    expect(await offersOf()).toMatchObject([{ expires_in_seconds: 1 }]);
  });

  it('is empty without an offer, and when the time is over', async () => {
    expect(await offersOf()).toEqual([]);
    await offer(endingIn(-0.1));

    expect(await offersOf()).toEqual([]);
  });

  it('leaves out ended offers and those of other riders', async () => {
    for (const status of ['ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED'] as const) {
      await offer({ status });
    }
    await offer({ riderId: (await createRider(database)).id });

    expect(await offersOf()).toEqual([]);
  });

  it('is visible to the rider and to admins', async () => {
    const { id } = await offer();

    for (const [user, path] of [
      [rider(riderId), riderId.toUpperCase()],
      [admin, riderId],
    ] as const) {
      const response = await listAs(user, path).expect(200);
      expect(response.body).toMatchObject({ offers: [{ offer_id: id }] });
    }
  });

  it('is empty for an admin if the rider has no offer', async () => {
    const response = await listAs(admin, riderId).expect(200);

    expect(response.body).toEqual({ offers: [] });
  });

  it('refuses everybody else', async () => {
    const { id: customerId } = await createUser(database, 'customer');
    for (const [user, id] of [
      [rider(randomUUID()), riderId],
      [admin, randomUUID()],
      [admin, customerId],
    ] as const) {
      const response = await listAs(user, id).expect(404);
      expect(response.body).toMatchObject({
        error: { code: 'NOT_FOUND', message: 'Rider not found.' },
      });
    }
    for (const user of [customer(riderId), staffOf(riderId)]) {
      await listAs(user, riderId).expect(403);
    }
    await http().get(`/api/riders/${riderId}/offers`).expect(401);
    await listAs(rider(riderId), 'me').expect(400);
  });
});

/** Everything that an answer can write to Postgres. */
async function saved(orderId: string) {
  const [order] = await database.select().from(orders).where(eq(orders.id, orderId));
  const [row] = await database.select().from(riders).where(eq(riders.id, riderId));
  return {
    order: order!,
    load: row!.activeOrders,
    offers: await database.select().from(offers).where(eq(offers.orderId, orderId)),
    events: await database
      .select()
      .from(orderEvents)
      .where(eq(orderEvents.orderId, orderId))
      .orderBy(asc(orderEvents.id)),
  };
}

const setLoad = (activeOrders: number) =>
  database.update(riders).set({ activeOrders }).where(eq(riders.id, riderId));

const carried = () => redis.smembers(`rider:${riderId}:orders`);

/** All database numbers share the channels, so only messages about this order count. */
const messagesAbout = (orderId: string) =>
  received.filter(
    ({ channel, message }) =>
      channel === `chan:order:${orderId}` ||
      (channel === 'chan:ops' && message.order_id === orderId),
  );

/** Without those about a change of the status. */
const dispatchMessagesAbout = (orderId: string) =>
  messagesAbout(orderId).filter(
    ({ message }) => !['status', 'STATUS_CHANGED'].includes(message.type as string),
  );

const logsOf = (message: string) =>
  testApp.logLines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.message === message);

/** The content of the jobs that wait in this queue. */
async function jobsIn(queue: 'dispatch' | 'match-rider') {
  const ids = await redis.lrange(`bull:${queue}:wait`, 0, -1);
  const jobs = await Promise.all(ids.map((id) => redis.hget(`bull:${queue}:${id}`, 'data')));
  return jobs.map((data) => JSON.parse(data!) as unknown);
}

const whileDisconnected = (work: () => Promise<unknown>) => timeWhileDisconnected(appRedis, work);
const whileSilent = (work: () => Promise<unknown>) => timeWhileSilent(proxy, appRedis, work);

async function waitUntil(condition: () => boolean) {
  const deadline = performance.now() + 5_000;
  while (!condition()) {
    if (performance.now() > deadline) throw new Error('Waited too long');
    await sleep(10);
  }
}

describe('POST /api/riders/:id/offers/:offerId/accept', () => {
  it('assigns the order, saves everything with one time, and announces it', async () => {
    const { id, orderId } = await offer({ attemptNo: 3 });
    const answer = await accept(id);
    await waitUntil(() => messagesAbout(orderId).length === 2);
    const { order, load, offers: rows, events } = await saved(orderId);

    const now = order.assignedAt!;
    expect(order).toMatchObject({
      status: 'READY',
      riderId,
      dispatchStatus: 'ASSIGNED',
      updatedAt: now,
    });
    expect(rows).toMatchObject([{ id, status: 'ACCEPTED', respondedAt: now }]);
    expect(now < rows[0]!.expiresAt).toBe(true);
    expect(load).toBe(1);
    expect(events).toEqual([
      {
        id: expect.any(Number) as number,
        orderId,
        type: 'RIDER_ASSIGNED',
        payload: { offer_id: id, rider_id: riderId, attempt: 3, dispatch_status: 'ASSIGNED' },
        actorType: 'rider',
        actorId: riderId,
        createdAt: now,
      },
    ]);

    const at = now.toISOString();
    const assigned = { id: riderId, name: 'Test user', vehicle: 'bike' };
    const read = await http()
      .get(`/api/orders/${orderId}`)
      .set('Authorization', tokenOf(rider(riderId)))
      .expect(200);
    expect(answer).toEqual({
      offer_id: id,
      order_id: orderId,
      status: 'ACCEPTED',
      order: {
        ...(read.body as OrderDto),
        // It moves with the clock.
        eta: expect.objectContaining({ stage: 'TO_RESTAURANT' }) as OrderDto['eta'],
      },
    });
    expect(answer.order).toMatchObject({
      rider_id: riderId,
      rider: assigned,
      timeline: [{ type: 'RIDER_ASSIGNED', at }],
    });

    expect(await carried()).toEqual([orderId]);
    expect(messagesAbout(orderId)).toEqual([
      {
        channel: `chan:order:${orderId}`,
        message: { type: 'assignment', event_id: events[0]!.id, rider: assigned, at },
      },
      {
        channel: 'chan:ops',
        message: {
          type: 'RIDER_ASSIGNED',
          order_id: orderId,
          offer_id: id,
          rider_id: riderId,
          attempt: 3,
          at,
        },
      },
    ]);
    expect(await offersOf()).toEqual([]);
  });

  it.each([
    [0, 'a search for another order'],
    [1, 'nothing, because they are full now'],
  ])('starts for a rider with %d other orders %s', async (load) => {
    await redis.flushdb();
    await setLoad(load);
    await accept((await offer()).id);

    expect(await jobsIn('match-rider')).toEqual(load === 0 ? [{ rider_id: riderId }] : []);
  });

  it('writes one log line, also when it is repeated', async () => {
    const { id, orderId } = await offer();
    const log = jest.spyOn(Logger.prototype, 'log');
    await accept(id);
    await accept(id);

    const lines = log.mock.calls.filter(([, message]) => message === 'rider.assigned');
    expect(lines).toEqual([
      [{ order_id: orderId, offer_id: id, rider_id: riderId, attempt: 1 }, 'rider.assigned'],
    ]);
  });

  it('calculates the ETA from the position of the rider', async () => {
    const { id: unknown } = await offer();
    // The typical ride of 300 s, 120 s for the food, and about 1.55 km to the customer.
    expect((await accept(unknown)).order.eta!.eta_seconds).toBe(784);

    const { id: known } = await offer();
    // At the restaurant.
    await redis.hset(`rider:${riderId}:loc`, { lat: 12.97, lng: 77.59, ts: Date.now() });
    expect((await accept(known)).order.eta!.eta_seconds).toBe(484);
  });

  it('does not keep the order locked while it reads the position', async () => {
    const { id, orderId } = await offer();
    const seen: unknown[] = [];
    jest
      .spyOn(testApp.app.get(LocationService, { strict: false }), 'latestPositions')
      .mockImplementation(async () => {
        // On another connection. NOWAIT fails if the order is locked.
        const rows = await database
          .select({ riderId: orders.riderId })
          .from(orders)
          .where(eq(orders.id, orderId))
          .for('update', { noWait: true });
        seen.push(...rows);
        return new Map();
      });
    await accept(id);

    expect(seen).toEqual([{ riderId }]);
  });

  it('sends the next pings of the rider to the order', async () => {
    const { id, orderId } = await offer();
    await accept(id);
    await http()
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', tokenOf(rider(riderId)))
      .send({ lat: 12.97, lng: 77.59 })
      .expect(202);
    await waitUntil(() => messagesAbout(orderId).length === 3);

    expect(messagesAbout(orderId)[2]).toMatchObject({
      channel: `chan:order:${orderId}`,
      message: { type: 'location', lat: 12.97, lng: 77.59 },
    });
  });

  it.each<[string, string, Parameters<typeof offer>[0], number]>([
    ['over, but not marked yet', 'OFFER_EXPIRED', endingIn(-0.1), 0],
    ['expired', 'OFFER_EXPIRED', { ...endingIn(-5), status: 'EXPIRED' }, 0],
    ['declined', 'OFFER_NOT_PENDING', { status: 'DECLINED' }, 0],
    // Its time can end after the cancellation. The code stays the same.
    ['cancelled', 'OFFER_NOT_PENDING', { ...endingIn(-5), status: 'CANCELLED' }, 0],
    ['for a rider who is full', 'RIDER_AT_CAPACITY', {}, 2],
  ])('refuses an offer that is %s with %s', async (_name, code, changes, load) => {
    await setLoad(load);
    const { id, orderId } = await offer(changes);

    await expectRefused(id, orderId, code);
  });

  it('refuses an order that has a rider or is not READY', async () => {
    const assigned = await offer();
    const { id: other } = await createRider(database);
    await database.update(orders).set({ riderId: other }).where(eq(orders.id, assigned.orderId));
    await expectRefused(assigned.id, assigned.orderId, 'ORDER_ALREADY_ASSIGNED');
    // A rider has only one open offer.
    await database.update(offers).set({ status: 'EXPIRED' }).where(eq(offers.id, assigned.id));

    const { id, orderId } = await offer();
    await database.update(orders).set({ status: 'CANCELLED' }).where(eq(orders.id, orderId));
    await expectRefused(id, orderId, 'ORDER_ALREADY_ASSIGNED');
  });

  /** Checks the error, and that nothing was saved or announced. */
  async function expectRefused(id: string, orderId: string, code: string) {
    const before = await saved(orderId);
    const response = await acceptAs(rider(riderId), riderId, id).expect(409);

    expect((response.body as ErrorResponse).error.code).toBe(code);
    expect(await saved(orderId)).toEqual(before);
    expect(await carried()).toEqual([]);
    expect(messagesAbout(orderId)).toEqual([]);
  }

  it('works after the full rider has delivered another order', async () => {
    await setLoad(2);
    const { id, orderId } = await offer();
    await acceptAs(rider(riderId), riderId, id).expect(409);
    await setLoad(1);
    await accept(id);

    expect(await saved(orderId)).toMatchObject({ load: 2, order: { riderId } });
  });

  it('returns the order as it is now when it is repeated, and does nothing else', async () => {
    const { id, orderId } = await offer();
    const first = await accept(id);
    expect(await accept(id)).toMatchObject({
      offer_id: id,
      status: 'ACCEPTED',
      order: { ...first.order, eta: { stage: 'TO_RESTAURANT' } },
    });

    await changeStatus(rider(riderId), orderId, 'PICKED_UP');
    await changeStatus(rider(riderId), orderId, 'DELIVERED');
    expect(await carried()).toEqual([]);
    await redis.flushdb();
    const before = await saved(orderId);

    expect(await accept(id)).toMatchObject({ status: 'ACCEPTED', order: { status: 'DELIVERED' } });
    expect(await saved(orderId)).toEqual(before);
    expect(before.load).toBe(0);
    expect(await carried()).toEqual([]);
    expect(await jobsIn('match-rider')).toEqual([]);
    await sleep(100);
    expect(dispatchMessagesAbout(orderId)).toHaveLength(2);
  });

  it('can also be repeated after a cancellation', async () => {
    const { id, orderId } = await offer();
    await accept(id);
    await changeStatus(admin, orderId, 'CANCELLED');

    expect(await accept(id)).toMatchObject({ status: 'ACCEPTED', order: { status: 'CANCELLED' } });
    expect((await saved(orderId)).load).toBe(0);
  });

  it('ignores the body, and works for ids in capital letters and riders who are offline', async () => {
    const { id, orderId } = await offer();
    expect(await redis.zscore('riders:last_seen', riderId)).toBeNull();
    const response = await acceptAs(rider(riderId), riderId.toUpperCase(), id.toUpperCase(), {
      status: 'DECLINED',
      order_id: 5,
    }).expect(200);

    expect(response.body).toMatchObject({ offer_id: id, order_id: orderId, status: 'ACCEPTED' });
  });

  it('refuses everybody else', async () => {
    const { id, orderId } = await offer();
    const { id: other } = await createRider(database);
    const before = await saved(orderId);

    for (const [ownId, path, offerId, message] of [
      [other, riderId, id, 'Rider not found.'],
      [other, other, id, 'Offer not found.'],
      [riderId, riderId, randomUUID(), 'Offer not found.'],
    ] as const) {
      const response = await acceptAs(rider(ownId), path, offerId).expect(404);
      expect(response.body).toMatchObject({ error: { code: 'NOT_FOUND', message } });
    }
    for (const user of [customer(riderId), staffOf(riderId), admin]) {
      await acceptAs(user, riderId, id).expect(403);
    }
    await http().post(`/api/riders/${riderId}/offers/${id}/accept`).expect(401);
    for (const [path, offerId, field] of [
      ['me', id, 'id'],
      [riderId, '1', 'offerId'],
    ] as const) {
      const response = await acceptAs(rider(riderId), path, offerId).expect(400);
      expect(response.body).toMatchObject({ error: { details: { fields: [{ field }] } } });
    }
    expect(await saved(orderId)).toEqual(before);
  });

  it('works although only one database connection is free', async () => {
    const { id } = await offer();

    await withOneConnection(database, () => accept(id));
  });

  it.each(['offer', 'rider'])('saves nothing when the change of the %s fails', async (part) => {
    const { id, orderId } = await offer();
    const before = await saved(orderId);
    if (part === 'offer') {
      jest.spyOn(testApp.app.get(OffersService, { strict: false }), 'end').mockResolvedValue(false);
    } else {
      jest
        .spyOn(testApp.app.get(RidersService, { strict: false }), 'claim')
        .mockRejectedValue(new Error('Test failure'));
    }

    await acceptAs(rider(riderId), riderId, id).expect(500);
    expect(await saved(orderId)).toEqual(before);
  });

  describe('without Redis', () => {
    const failures = () => ({
      list: logsOf('location.carried_failed'),
      messages: logsOf('dispatch.publish_failed'),
    });

    it('succeeds at once if the connection is lost', async () => {
      const { id, orderId } = await offer();
      expect(await whileDisconnected(() => accept(id))).toBeLessThan(900);

      expect(await saved(orderId)).toMatchObject({ load: 1, order: { riderId } });
      expect(failures()).toMatchObject({
        list: [{ level: 'warn', rider_id: riderId, order_id: orderId }],
        messages: [{ level: 'warn', order_id: orderId, type: 'RIDER_ASSIGNED' }],
      });
    });

    it('succeeds after 1 second if Redis does not answer', async () => {
      const { id, orderId } = await offer();
      expect(await whileSilent(() => accept(id))).toBeLessThan(1_500);

      expect(await saved(orderId)).toMatchObject({ load: 1, order: { riderId } });
      await waitUntil(() => failures().list.length === 1 && failures().messages.length === 1);
    });
  });
});

describe('POST /api/riders/:id/offers/:offerId/decline', () => {
  beforeEach(() => redis.flushdb());

  it('saves everything with one time, announces it, and starts the next search', async () => {
    const { id, orderId } = await offer({ attemptNo: 3 });
    await setLoad(1);
    await database.update(orders).set({ dispatchAttempts: 3 }).where(eq(orders.id, orderId));
    expect(await decline(id)).toEqual({ offer_id: id, order_id: orderId, status: 'DECLINED' });
    await waitUntil(() => messagesAbout(orderId).length === 2);
    const { order, load, offers: rows, events } = await saved(orderId);

    const now = order.updatedAt;
    expect(order).toMatchObject({
      status: 'READY',
      riderId: null,
      dispatchStatus: 'SEARCHING',
      dispatchAttempts: 3,
      assignedAt: null,
    });
    expect(rows).toMatchObject([{ id, status: 'DECLINED', respondedAt: now }]);
    expect(load).toBe(1);
    expect(events).toEqual([
      {
        id: expect.any(Number) as number,
        orderId,
        type: 'OFFER_DECLINED',
        payload: { offer_id: id, rider_id: riderId, attempt: 3, dispatch_status: 'SEARCHING' },
        actorType: 'rider',
        actorId: riderId,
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
          attempt: 3,
          at,
        },
      },
      {
        channel: 'chan:ops',
        message: {
          type: 'OFFER_DECLINED',
          order_id: orderId,
          offer_id: id,
          rider_id: riderId,
          attempt: 3,
          at,
        },
      },
    ]);
    expect(await jobsIn('dispatch')).toEqual([{ order_id: orderId }]);
    expect(await jobsIn('match-rider')).toEqual([{ rider_id: riderId }]);
    expect(await offersOf()).toEqual([]);
  });

  it('changes nothing when it is repeated, also after a cancellation', async () => {
    const { id, orderId } = await offer();
    const first = await decline(id);
    await waitUntil(() => messagesAbout(orderId).length === 2);
    // While the first job waits, a second one would be ignored, and the test would not see it.
    await redis.flushdb();
    const declined = await saved(orderId);
    expect(await decline(id)).toEqual(first);
    expect(await saved(orderId)).toEqual(declined);

    await changeStatus(admin, orderId, 'CANCELLED');
    const cancelled = await saved(orderId);
    expect(await decline(id)).toEqual(first);
    expect(await saved(orderId)).toEqual(cancelled);

    await sleep(100);
    expect(dispatchMessagesAbout(orderId)).toHaveLength(2);
    expect(await jobsIn('dispatch')).toEqual([]);
    expect(await jobsIn('match-rider')).toEqual([]);
  });

  it.each<[string, string, Parameters<typeof offer>[0]]>([
    ['over, but not marked yet', 'OFFER_EXPIRED', endingIn(-0.1)],
    ['expired', 'OFFER_EXPIRED', { ...endingIn(-5), status: 'EXPIRED' }],
    ['accepted', 'OFFER_NOT_PENDING', { status: 'ACCEPTED' }],
    ['cancelled', 'OFFER_NOT_PENDING', { ...endingIn(-5), status: 'CANCELLED' }],
  ])('refuses an offer that is %s with %s', async (_name, code, changes) => {
    const { id, orderId } = await offer(changes);
    const before = await saved(orderId);
    const response = await declineAs(rider(riderId), riderId, id).expect(409);

    expect((response.body as ErrorResponse).error.code).toBe(code);
    expect(await saved(orderId)).toEqual(before);
    expect(await jobsIn('dispatch')).toEqual([]);
    expect(await jobsIn('match-rider')).toEqual([]);
    expect(messagesAbout(orderId)).toEqual([]);
  });

  it('is final: the first answer counts', async () => {
    const declined = await offer();
    await decline(declined.id);
    const tooLate = await acceptAs(rider(riderId), riderId, declined.id).expect(409);
    const accepted = await offer();
    await accept(accepted.id);
    const alsoTooLate = await declineAs(rider(riderId), riderId, accepted.id).expect(409);

    expect(tooLate.body).toMatchObject({ error: { code: 'OFFER_NOT_PENDING' } });
    expect(alsoTooLate.body).toMatchObject({
      error: { code: 'OFFER_NOT_PENDING', message: 'You have already accepted this offer.' },
    });
    expect(await saved(declined.orderId)).toMatchObject({ order: { riderId: null }, load: 1 });
    expect(await saved(accepted.orderId)).toMatchObject({ order: { riderId } });
  });

  it('works for a rider who is full', async () => {
    await setLoad(2);
    const { id, orderId } = await offer();
    await decline(id);

    expect(await saved(orderId)).toMatchObject({ load: 2, offers: [{ status: 'DECLINED' }] });
  });

  it('ignores the body, and works for ids in capital letters and riders who are offline', async () => {
    const { id, orderId } = await offer();
    expect(await redis.zscore('riders:last_seen', riderId)).toBeNull();
    const response = await declineAs(rider(riderId), riderId.toUpperCase(), id.toUpperCase(), {
      status: 'ACCEPTED',
      order_id: 5,
    }).expect(200);

    expect(response.body).toEqual({ offer_id: id, order_id: orderId, status: 'DECLINED' });
  });

  it('refuses everybody else', async () => {
    const { id, orderId } = await offer();
    const { id: other } = await createRider(database);
    const before = await saved(orderId);

    for (const [ownId, path, offerId, message] of [
      [other, riderId, id, 'Rider not found.'],
      [other, other, id, 'Offer not found.'],
      [riderId, riderId, randomUUID(), 'Offer not found.'],
    ] as const) {
      const response = await declineAs(rider(ownId), path, offerId).expect(404);
      expect(response.body).toMatchObject({ error: { code: 'NOT_FOUND', message } });
    }
    for (const user of [customer(riderId), staffOf(riderId), admin]) {
      await declineAs(user, riderId, id).expect(403);
    }
    await http().post(`/api/riders/${riderId}/offers/${id}/decline`).expect(401);
    for (const [path, offerId, field] of [
      ['me', id, 'id'],
      [riderId, '1', 'offerId'],
    ] as const) {
      const response = await declineAs(rider(riderId), path, offerId).expect(400);
      expect(response.body).toMatchObject({ error: { details: { fields: [{ field }] } } });
    }
    expect(await saved(orderId)).toEqual(before);
  });

  it('works although only one database connection is free', async () => {
    const { id } = await offer();

    await withOneConnection(database, () => decline(id));
  });

  it('saves nothing when the change of the offer or of the order fails', async () => {
    const { id, orderId } = await offer();
    const before = await saved(orderId);
    const end = jest
      .spyOn(testApp.app.get(OffersService, { strict: false }), 'end')
      .mockResolvedValue(false);
    await declineAs(rider(riderId), riderId, id).expect(500);
    end.mockRestore();
    jest
      .spyOn(testApp.app.get(OrderDispatchService, { strict: false }), 'searching')
      .mockRejectedValue(new Error('Test failure'));
    await declineAs(rider(riderId), riderId, id).expect(500);

    expect(await saved(orderId)).toEqual(before);
    expect(await jobsIn('dispatch')).toEqual([]);
    expect(await jobsIn('match-rider')).toEqual([]);
  });

  describe('without Redis', () => {
    const failures = () => ({
      jobs: logsOf('job.add_failed'),
      messages: logsOf('dispatch.publish_failed'),
    });

    it('succeeds at once if the connection is lost', async () => {
      const { id, orderId } = await offer();
      expect(await whileDisconnected(() => decline(id))).toBeLessThan(900);

      expect(await saved(orderId)).toMatchObject({ offers: [{ status: 'DECLINED' }] });
      expect(failures()).toMatchObject({
        jobs: [
          { level: 'warn', queue: 'dispatch', order_id: orderId },
          { level: 'warn', queue: 'match-rider', rider_id: riderId },
        ],
        messages: [{ level: 'warn', order_id: orderId, type: 'OFFER_DECLINED' }],
      });
    });

    it('succeeds after 1 second if Redis does not answer', async () => {
      const { id, orderId } = await offer();
      expect(await whileSilent(() => decline(id))).toBeLessThan(2_000);

      expect(await saved(orderId)).toMatchObject({ offers: [{ status: 'DECLINED' }] });
      await waitUntil(() => failures().jobs.length === 2 && failures().messages.length === 1);
    });
  });
});

describe('POST /api/orders/:id/status without Redis', () => {
  it.each([
    ['at once if the connection is lost', whileDisconnected, 900],
    ['after 1 second if Redis does not answer', whileSilent, 1_500],
  ])('PICKED_UP succeeds %s, with an ETA', async (_name, whileFailing, limitMs) => {
    const { id } = await createOrder(database, { status: 'READY', riderId });
    let order: OrderDto | undefined;
    const duration = await whileFailing(async () => {
      order = await changeStatus(admin, id, 'PICKED_UP');
    });

    expect(duration).toBeLessThan(limitMs);
    expect(order).toMatchObject({ status: 'PICKED_UP', eta: { stage: 'TO_CUSTOMER' } });
    expect(logsOf('order.position_failed')).toMatchObject([{ level: 'warn', count: 1 }]);
    await waitUntil(() => logsOf('order.publish_failed').length === 1);
    expect(logsOf('order.publish_failed')).toMatchObject([
      { level: 'warn', order_id: id, status: 'PICKED_UP' },
    ]);
  });

  const createOrderFor = {
    READY: () => createOrder(database, { status: 'ACCEPTED' }),
    DELIVERED: () => createOrder(database, { status: 'PICKED_UP', riderId }),
  };

  describe.each(['READY', 'DELIVERED'] as const)('%s', (status) => {
    it.each([
      ['at once if the connection is lost', whileDisconnected, 900],
      ['after 1 second if Redis does not answer', whileSilent, 2_000],
    ])('succeeds %s', async (_name, whileFailing, limitMs) => {
      await setLoad(1);
      const { id } = await createOrderFor[status]();
      const duration = await whileFailing(() => changeStatus(admin, id, status));

      expect(duration).toBeLessThan(limitMs);
      expect((await saved(id)).order.status).toBe(status);
      const failure =
        status === 'READY'
          ? { queue: 'dispatch', order_id: id }
          : { queue: 'match-rider', rider_id: riderId };
      await waitUntil(() => logsOf('job.add_failed').length === 1);
      expect(logsOf('job.add_failed')).toMatchObject([failure]);
    });
  });
});
