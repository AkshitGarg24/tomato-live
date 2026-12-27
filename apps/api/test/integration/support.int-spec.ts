import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import type { ErrorResponse } from '../../src/common/errors/error-response.dto';
import { createLogger } from '../../src/common/logger/logger';
import { connectDatabase, type Database } from '../../src/database/connect-database';
import { databaseTime } from '../../src/database/database-time';
import { orderEvents, orders } from '../../src/database/schema/orders';
import { supportInteractions } from '../../src/database/schema/support';
import type { OrderDto } from '../../src/modules/orders/orders.dto';
import type { SupportResponse } from '../../src/modules/support/support.dto';
import { connectRedis } from '../../src/redis/connect-redis';
import { admin as someAdmin, customer, rider, staffOf } from '../support/callers';
import { bearerOf } from '../support/event-stream';
import { calls, FakeGemini, isSilent, says } from '../support/fake-gemini';
import { createTestApp, TestApp } from '../support/test-app';
import { RedisProxy, timeWhileDisconnected, timeWhileSilent } from './setup/redis-proxy';
import { createTestDatabase } from './setup/test-database';
import { connectTestRedis, testRedisUrl } from './setup/test-redis';
import {
  createOrder,
  createRestaurant,
  createRider,
  createUser,
  waitForLocks,
  withOneConnection,
} from './setup/test-rows';

const DATABASE_NUMBER = 26;
const QUESTION = 'Where is my order?';
// Between the restaurant and the customer of createOrder(), about 780 m away from both.
const HALFWAY = { lat: 12.975, lng: 77.595 };

type Changes = NonNullable<Parameters<typeof createOrder>[1]>;

let testApp: TestApp;
let databaseUrl: string;
let database: Database;
/** Between the app and Redis. */
let proxy: RedisProxy;
let proxyUrl: string;
let redis: Redis;
let now: Date;
/** With rows of their own, because each question is stored with its user. */
let admin: AuthUser;

const silentLogger = createLogger({ write: () => undefined });

beforeAll(async () => {
  databaseUrl = await createTestDatabase();
  database = await connectDatabase(databaseUrl, silentLogger);
  proxy = new RedisProxy(new URL(testRedisUrl(DATABASE_NUMBER)));
  proxyUrl = await proxy.listen();
  redis = await connectRedis(proxyUrl, silentLogger);
  await redis.flushdb();
  testApp = await createTestApp([], {}, { database, redis });
  admin = { ...someAdmin, id: (await createUser(database, 'admin')).id };
});
beforeEach(async () => {
  now = await databaseTime(database);
  testApp.logLines.length = 0;
});
afterAll(async () => {
  // Also closes the database and Redis.
  await testApp.app.close();
  proxy.close();
});

const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const inMinutes = (minutes: number) => ago(-minutes);

const post = (user: AuthUser, body: object, { app } = testApp) =>
  request(app.getHttpServer())
    .post('/api/support/ask')
    .set('Authorization', bearerOf(app, user))
    .send(body);
async function ask(user: AuthUser, body: object = {}, app = testApp): Promise<SupportResponse> {
  const response = await post(user, { question: QUESTION, ...body }, app).expect(200);
  return response.body as SupportResponse;
}
async function getOrder(user: AuthUser, id: string): Promise<OrderDto> {
  const response = await request(testApp.app.getHttpServer())
    .get(`/api/orders/${id}`)
    .set('Authorization', bearerOf(testApp.app, user))
    .expect(200);
  return response.body as OrderDto;
}

const onTime = (changes: Changes = {}) =>
  createOrder(database, { createdAt: ago(1), promisedDeliveryAt: inMinutes(60), ...changes });
/** Late, in the kitchen for 30 minutes. */
const late = (changes: Changes = {}) =>
  createOrder(database, {
    status: 'ACCEPTED',
    paymentStatus: 'SUCCEEDED',
    createdAt: ago(31),
    acceptedAt: ago(30),
    promisedDeliveryAt: ago(1),
    ...changes,
  });

/** An order on its way, whose rider is halfway to the customer. */
async function pickedUp(changes: Changes = {}, silentSeconds = 0) {
  const { id: riderId } = await createRider(database, { activeOrders: 1 });
  await redis.hset(`rider:${riderId}:loc`, { ...HALFWAY, ts: Date.now() - silentSeconds * 1_000 });
  return late({
    status: 'PICKED_UP',
    dispatchStatus: 'ASSIGNED',
    riderId,
    readyAt: ago(12),
    assignedAt: ago(11),
    pickedUpAt: ago(6),
    ...changes,
  });
}

const rowsOf = (user: AuthUser) =>
  database.select().from(supportInteractions).where(eq(supportInteractions.userId, user.id));
const linesWith = (message: string) =>
  testApp.logLines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.message === message);

describe('access', () => {
  it('answers the customer, the restaurant and an admin', async () => {
    const { id, customerId, restaurantId, ...order } = await onTime();
    const owner = { ...staffOf(restaurantId), id: await ownerOf(restaurantId) };

    expect(order.status).toBe('PLACED');
    for (const user of [customer(customerId), owner, admin]) {
      expect(await ask(user, { order_id: id })).toMatchObject({ order_id: id, status: 'PLACED' });
    }
    expect((await ask(owner, { order_id: id })).answer).toMatch(/^The order is placed/);
  });

  it('gives the same 404 for a foreign and an unknown order, and stores nothing', async () => {
    const { id } = await onTime();
    const stranger = customer((await createUser(database, 'customer')).id);
    const otherStaff = staffOf((await createRestaurant(database)).id);

    for (const [user, orderId] of [
      [stranger, id],
      [stranger, randomUUID()],
      [otherStaff, id],
      [admin, randomUUID()],
    ] as const) {
      const response = await post(user, { question: QUESTION, order_id: orderId }).expect(404);
      expect(response.body).toMatchObject({
        error: { code: 'NOT_FOUND', message: 'Order not found.' },
      });
    }
    expect(await rowsOf(stranger)).toEqual([]);
  });

  it('refuses riders, and callers without a token', async () => {
    const { id, riderId } = await pickedUp();

    await post(rider(riderId!), { question: QUESTION, order_id: id }).expect(403);
    await request(testApp.app.getHttpServer()).post('/api/support/ask').send({}).expect(401);
  });
});

describe('the body', () => {
  it.each([
    [{}, 'question'],
    [{ question: '   ' }, 'question'],
    [{ question: null, message: '' }, 'question'],
    [{ question: 'x'.repeat(501) }, 'question'],
    [{ question: 5 }, 'question'],
    [{ question: { text: 'x' } }, 'question'],
    [{ question: 'zero \0' }, 'question'],
    [{ question: QUESTION, order_id: 'abc' }, 'order_id'],
    [{ question: QUESTION, order_id: 7 }, 'order_id'],
  ])('is refused: %j', async (body, field) => {
    const response = await post(customer(randomUUID()), body).expect(400);
    const { error } = response.body as ErrorResponse;
    const fields = error.details.fields as { field: string }[];

    expect(error.code).toBe('VALIDATION_FAILED');
    expect(new Set(fields.map((problem) => problem.field))).toEqual(new Set([field]));
  });

  it('needs an order_id from an admin', async () => {
    const response = await post(admin, { question: QUESTION, order_id: null }).expect(400);

    expect(response.body).toMatchObject({
      error: { details: { fields: [{ field: 'order_id', issue: 'is required for an admin' }] } },
    });
  });

  it('may use other names, and the first one with a value wins', async () => {
    const order = await onTime();
    await onTime({ customerId: order.customerId, createdAt: now });
    const user = customer(order.customerId);
    const bodies = [
      { message: 'First', orderId: order.id },
      { query: ' First ', order_id: '', orderId: order.id.toUpperCase() },
      { question: null, message: 'First', query: 'Second', order_id: order.id },
      { question: 'First', message: 'Second', order_id: order.id, orderId: randomUUID() },
    ];

    for (const body of bodies) {
      const response = await post(user, body).expect(200);
      expect((response.body as SupportResponse).order_id).toBe(order.id);
    }
    expect((await rowsOf(user)).map(({ question }) => question)).toEqual(bodies.map(() => 'First'));
  });
});

describe('without an order_id', () => {
  it('takes the newest active order, otherwise the newest one', async () => {
    const { id: older, customerId } = await onTime({ createdAt: ago(9) });
    const { id: active } = await onTime({ customerId, createdAt: ago(5) });
    const { id: ended } = await onTime({ customerId, createdAt: ago(2), status: 'CANCELLED' });
    // Of somebody else.
    await onTime({ createdAt: now });
    const user = customer(customerId);

    expect((await ask(user)).order_id).toBe(active);
    await database.update(orders).set({ status: 'CANCELLED' }).where(eq(orders.id, active));
    expect((await ask(user)).order_id).toBe(older);
    await database.update(orders).set({ status: 'CANCELLED' }).where(eq(orders.id, older));
    expect((await ask(user)).order_id).toBe(ended);
  });

  it('takes the orders of the restaurant for its owner', async () => {
    const { restaurantId } = await onTime({ createdAt: ago(5) });
    const { id } = await onTime({ restaurantId, createdAt: ago(3) });
    await onTime({ createdAt: now });

    const owner = { ...staffOf(restaurantId), id: await ownerOf(restaurantId) };
    expect((await ask(owner)).order_id).toBe(id);
  });

  it('answers a caller who has no order at all', async () => {
    const newCustomer = customer((await createUser(database, 'customer')).id);
    const restaurant = await createRestaurant(database);
    const newStaff = { ...staffOf(restaurant.id), id: restaurant.ownerUserId };

    for (const user of [newCustomer, newStaff]) {
      expect(await ask(user)).toEqual({
        answer: 'You have no order yet.',
        order_id: null,
        status: null,
        eta: null,
        delay: null,
        sources: [],
        mode: 'fallback',
        fallback_reason: 'NO_ORDER',
      });
      expect(await rowsOf(user)).toMatchObject([
        { orderId: null, delayReason: null, fallbackReason: 'NO_ORDER', toolsCalled: [] },
      ]);
    }
  });
});

describe('the facts', () => {
  const makers: [string, () => Promise<{ id: string; customerId: string }>][] = [
    ['PLACED', () => onTime()],
    ['ACCEPTED', () => late()],
    ['READY', () => late({ status: 'READY', readyAt: ago(1), dispatchStatus: 'SEARCHING' })],
    ['PICKED_UP', () => pickedUp()],
    ['PICKED_UP', () => pickedUp({ promisedDeliveryAt: inMinutes(60) })],
    ['DELIVERED', () => pickedUp({ status: 'DELIVERED', deliveredAt: ago(2) })],
    ['CANCELLED', () => late({ status: 'CANCELLED', cancelledAt: ago(1) })],
  ];

  it.each(makers)('are those of the Order JSON (%s, %#)', async (status, create) => {
    const { id, customerId } = await create();
    const answer = await ask(customer(customerId));
    const order = await getOrder(customer(customerId), id);

    expect(answer).toMatchObject({ order_id: id, status, delay: { is_late: order.is_late } });
    expect(order.status).toBe(status);
    expect(answer.delay!.minutes_late > 0).toBe(order.is_late);
    if (!order.eta) return expect(answer.eta).toBeNull();
    expect(answer.eta!.stage).toBe(order.eta.stage);
    // Calculated a moment earlier.
    expect(Math.abs(answer.eta!.eta_seconds - order.eta.eta_seconds)).toBeLessThanOrEqual(2);
  });

  it('have a fresh reason, although no check has stored one', async () => {
    const { id, customerId } = await late();
    const answer = await ask(customer(customerId), { question: 'Why is it late?' });

    expect(answer.delay).toMatchObject({ is_late: true, reason_code: 'KITCHEN_DELAY' });
    expect(answer.answer).toMatch(/late because the restaurant needs longer than planned/);
    const [order] = await database.select().from(orders).where(eq(orders.id, id));
    expect(order!.delayReason).toBeNull();
    expect(await database.$count(orderEvents, eq(orderEvents.orderId, id))).toBe(0);
  });

  it('count the failed offers in the timeline', async () => {
    const { id, customerId } = await late({ status: 'READY', readyAt: ago(1) });
    const types = ['OFFER_DECLINED', 'OFFER_EXPIRED', 'OFFER_EXPIRED'];
    await database
      .insert(orderEvents)
      .values(types.map((type) => ({ orderId: id, type, actorType: 'system' as const })));

    expect((await ask(customer(customerId))).delay!.reason_code).toBe('OFFERS_NOT_ACCEPTED');
  });

  it('know when the rider is silent or stands still', async () => {
    const silent = await pickedUp({}, 90);
    const standing = await pickedUp();
    const since = Date.now() - 200_000;
    await redis.hset(`rider:${standing.riderId}:stop`, { ...HALFWAY, since, seen: Date.now() });

    for (const [order, reason_code] of [
      [silent, 'RIDER_OFFLINE'],
      [standing, 'RIDER_STATIONARY'],
    ] as const) {
      expect(await ask(customer(order.customerId))).toMatchObject({
        delay: { reason_code },
        sources: ['get_order', 'get_rider_location'],
      });
    }
  });

  it('of a delivered order have the reason that the delivery has stored', async () => {
    const { id, customerId, riderId } = await pickedUp();
    await request(testApp.app.getHttpServer())
      .post(`/api/orders/${id}/status`)
      .set('Authorization', bearerOf(testApp.app, rider(riderId!)))
      .send({ status: 'DELIVERED' })
      .expect(200);

    const { delay_reason } = await getOrder(customer(customerId), id);
    expect(delay_reason).not.toBeNull();
    expect((await ask(customer(customerId))).delay!.reason_code).toBe(delay_reason);
  });
});

it('stores, counts and logs each question', async () => {
  const { id, customerId } = await late();
  const count = async () => {
    const { text } = await request(testApp.app.getHttpServer()).get('/metrics').expect(200);
    const line = /^support_answers_total\{(?=.*mode="fallback")(?=.*"NO_API_KEY").*\} (\d+)$/m;
    return Number(line.exec(text)?.[1] ?? 0);
  };
  const before = await count();
  const { answer } = await ask(customer(customerId), { question: ' Why so SECRET late? ' });

  expect(await rowsOf(customer(customerId))).toEqual([
    {
      id: expect.any(String) as string,
      userId: customerId,
      orderId: id,
      question: 'Why so SECRET late?',
      answer,
      mode: 'fallback',
      fallbackReason: 'NO_API_KEY',
      toolsCalled: [],
      delayReason: 'KITCHEN_DELAY',
      latencyMs: expect.any(Number) as number,
      createdAt: expect.any(Date) as Date,
    },
  ]);
  expect(await count()).toBe(before + 1);
  expect(linesWith('support.answered')).toMatchObject([
    { order_id: id, question_type: 'WHY_LATE', mode: 'fallback', fallback_reason: 'NO_API_KEY' },
  ]);
  expect(testApp.logLines.join()).not.toContain('SECRET');
  expect(testApp.logLines.join()).not.toContain(answer);
});

describe('failures', () => {
  it('needs only one database connection', async () => {
    const { id, customerId } = await onTime();

    const answer = await withOneConnection(database, () => ask(customer(customerId)));
    expect(answer.order_id).toBe(id);
  });

  it('answers after a second while the order is locked, and stores the row later', async () => {
    const { id, customerId } = await onTime();
    const user = customer(customerId);
    await database.transaction(async (tx) => {
      await tx.select().from(orders).where(eq(orders.id, id)).for('update');
      const startedAt = performance.now();
      const asking = ask(user, { question: 'SECRET?' });
      await waitForLocks(database, 1);
      expect((await asking).order_id).toBe(id);
      expect(performance.now() - startedAt).toBeLessThan(2_500);
      expect(await rowsOf(user)).toEqual([]);
    });

    expect(linesWith('support.save_failed')).toHaveLength(1);
    expect(testApp.logLines.join()).not.toContain('SECRET');
    for (let i = 0; i < 50 && (await rowsOf(user)).length === 0; i++) await sleep(20);
    expect(await rowsOf(user)).toHaveLength(1);
  });

  it('answers although the row cannot be stored', async () => {
    const { id, customerId } = await onTime();
    // Its token is valid, but the user does not exist.
    const ghost = { ...admin, id: randomUUID() };

    expect(customerId).not.toBe(ghost.id);
    expect(await ask(ghost, { question: 'SECRET?', order_id: id })).toMatchObject({ order_id: id });
    expect(linesWith('support.save_failed')).toHaveLength(1);
    expect(testApp.logLines.join()).not.toContain('SECRET');
  });

  it.each([
    ['is not connected', (work: () => Promise<unknown>) => timeWhileDisconnected(redis, work), 900],
    [
      'does not answer',
      (work: () => Promise<unknown>) => timeWhileSilent(proxy, redis, work),
      2_000,
    ],
  ])('does not call the rider offline when Redis %s', async (_name, whileFailing, limitMs) => {
    const { customerId } = await pickedUp({}, 90);

    let answer: SupportResponse | undefined;
    const time = await whileFailing(async () => (answer = await ask(customer(customerId))));
    expect(time).toBeLessThan(limitMs);
    expect(answer!.delay).toMatchObject({ is_late: true, reason_code: 'TRAFFIC_OR_DISTANCE' });
    expect(linesWith('order.position_failed')).toHaveLength(1);
  });

  it('is a 503 without Postgres', async () => {
    const { customerId } = await onTime();
    const toPostgres = new RedisProxy(new URL(databaseUrl));
    const other = await createTestApp(
      [],
      {},
      {
        database: await connectDatabase(await toPostgres.listen(), silentLogger),
        redis: await connectTestRedis(DATABASE_NUMBER),
      },
    );
    try {
      toPostgres.close();
      await sleep(50);
      const response = await post(customer(customerId), { question: QUESTION }, other);
      expect(response.status).toBe(503);
    } finally {
      await other.app.close();
    }
  });
});

describe('with Gemini', () => {
  const LIMIT_MS = 1_500;
  const gemini = new FakeGemini();
  let geminiApp: TestApp;
  let stores: { database: Database; redis: Redis };

  beforeAll(async () => {
    stores = {
      database: await connectDatabase(databaseUrl, silentLogger),
      redis: await connectRedis(proxyUrl, silentLogger),
    };
    geminiApp = await createTestApp([], {}, stores, {
      url: await gemini.listen(),
      limitMs: LIMIT_MS,
    });
  });
  afterAll(async () => {
    await geminiApp.app.close();
    gemini.close();
  });

  it('returns, stores and counts the answer of the model', async () => {
    const { id, customerId } = await late();
    const user = customer(customerId);
    const text = 'Your order is being prepared. The restaurant needs longer than planned.';
    gemini.willReply(calls('get_order'), calls('get_rider_location'), says(text));

    expect(await ask(user, {}, geminiApp)).toMatchObject({
      answer: text,
      order_id: id,
      sources: ['get_order', 'get_rider_location'],
      mode: 'llm',
      fallback_reason: null,
    });
    expect(await rowsOf(user)).toMatchObject([
      {
        answer: text,
        mode: 'llm',
        fallbackReason: null,
        toolsCalled: ['get_order', 'get_rider_location'],
      },
    ]);
    const { text: metrics } = await request(geminiApp.app.getHttpServer()).get('/metrics');
    expect(metrics).toMatch(/^support_answers_total\{(?=.*mode="llm")(?=.*"none").*\} 1$/m);
  });

  it('keeps the facts of the database when the model says something else', async () => {
    const { id, customerId } = await late();
    const user = customer(customerId);
    gemini.willReply(calls('get_order'), says('Your order was delivered on time.'));
    const answer = await ask(user, {}, geminiApp);
    const order = await getOrder(user, id);

    expect(answer).toMatchObject({
      answer: expect.stringMatching(/^Your order is accepted/) as string,
      status: order.status,
      eta: { stage: order.eta!.stage },
      delay: { is_late: true, reason_code: 'KITCHEN_DELAY' },
      sources: ['get_order'],
      mode: 'fallback',
      fallback_reason: 'GUARD_REJECTED',
    });
    expect(await rowsOf(user)).toMatchObject([
      { answer: answer.answer, fallbackReason: 'GUARD_REJECTED', toolsCalled: ['get_order'] },
    ]);
  });

  it('holds no database connection while it waits', async () => {
    const { id, customerId } = await onTime();
    const user = customer(customerId);
    gemini.willReply(isSilent);

    await withOneConnection(stores.database, async () => {
      let isAnswered = false;
      const asking = ask(user, {}, geminiApp).finally(() => (isAnswered = true));
      while (gemini.requests.length === 0) await sleep(10);
      await request(geminiApp.app.getHttpServer())
        .get(`/api/orders/${id}`)
        .set('Authorization', bearerOf(geminiApp.app, user))
        .expect(200);
      expect(isAnswered).toBe(false);
      expect((await asking).fallback_reason).toBe('LLM_ERROR');
    });
  });

  it('has one time limit for Redis and Gemini together', async () => {
    const { customerId } = await pickedUp();
    gemini.willReply(isSilent);

    let answer: SupportResponse | undefined;
    const time = await timeWhileSilent(proxy, stores.redis, async () => {
      answer = await ask(customer(customerId), {}, geminiApp);
    });
    expect(answer!.fallback_reason).toBe('LLM_ERROR');
    expect(gemini.requests).toHaveLength(1);
    // Redis alone takes 1 s.
    expect(time).toBeLessThan(LIMIT_MS + 700);
  });
});

/** Each question is stored with its user, who must exist. */
async function ownerOf(restaurantId: string): Promise<string> {
  const { rows } = await database.$client.query<{ owner_user_id: string }>(
    'SELECT owner_user_id FROM restaurants WHERE id = $1',
    [restaurantId],
  );
  return rows[0]!.owner_user_id;
}
