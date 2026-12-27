import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { asc, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import { ErrorResponse } from '../../src/common/errors/error-response.dto';
import { Database } from '../../src/database/connect-database';
import { orderEvents, orders } from '../../src/database/schema/orders';
import { payments, webhookEvents } from '../../src/database/schema/payments';
import { createLogger } from '../../src/common/logger/logger';
import { connectRedis } from '../../src/redis/connect-redis';
import { TokenService } from '../../src/modules/auth/token.service';
import type { OrderStatus } from '../../src/modules/orders/orders.dto';
import { customer, staffOf } from '../support/callers';
import { paymentOf, sendWebhook, signatureOf, unixNow } from '../support/signed-webhook';
import { createTestApp, TestApp } from '../support/test-app';
import {
  connectTestDatabase,
  createOrder,
  createRider,
  waitForLocks,
  withOneConnection,
} from './setup/test-rows';
import { RedisProxy, timeWhileDisconnected, timeWhileSilent } from './setup/redis-proxy';
import { recordMessages, testRedisUrl } from './setup/test-redis';

const DATABASE_NUMBER = 19;

// The total of createOrder(), in rupees.
const TOTAL = 438;
const PROCESSED = { received: true, result: 'processed' };
const FORGED = `t=${unixNow()},v1=${'0'.repeat(64)}`;

let testApp: TestApp;
let database: Database;
/** Between the app and Redis. */
let proxy: RedisProxy;
let redis: Redis;
let messages: Awaited<ReturnType<typeof recordMessages>>;

beforeAll(async () => {
  database = await connectTestDatabase();
  proxy = new RedisProxy(new URL(testRedisUrl(DATABASE_NUMBER)));
  redis = await connectRedis(await proxy.listen(), createLogger({ write: () => undefined }));
  testApp = await createTestApp([], {}, { database, redis });
  messages = await recordMessages();
});
afterAll(async () => {
  messages.close();
  // Also closes the database and Redis.
  await testApp.app.close();
  proxy.close();
});

const send = (body: object | string, options?: Parameters<typeof sendWebhook>[2]) =>
  sendWebhook(testApp.app, body, options);

async function changeStatus(user: AuthUser, id: string, status: OrderStatus) {
  return request(testApp.app.getHttpServer())
    .post(`/api/orders/${id}/status`)
    .set('Authorization', `Bearer ${testApp.app.get(TokenService).issue(user).token}`)
    .send({ status });
}

const codeOf = ({ body }: request.Response) => (body as ErrorResponse).error.code;

/** Everything that a webhook can write for this order. */
async function readRows(id: string) {
  const [order] = await database.select().from(orders).where(eq(orders.id, id));
  return {
    order: order!,
    timeline: await database
      .select()
      .from(orderEvents)
      .where(eq(orderEvents.orderId, id))
      .orderBy(asc(orderEvents.id)),
    payments: await database
      .select()
      .from(payments)
      .where(eq(payments.orderId, id))
      .orderBy(asc(payments.createdAt)),
  };
}

const readEvents = (id: string) =>
  database.select().from(webhookEvents).where(eq(webhookEvents.id, id));

/** The whole content of these tables, to prove that a request changed nothing. */
const readAll = async () => [
  await database.select().from(webhookEvents).orderBy(webhookEvents.id),
  await database.select().from(payments).orderBy(payments.id),
  await database.select().from(orders).orderBy(orders.id),
  await database.select().from(orderEvents).orderBy(orderEvents.id),
];

async function expectRefused(
  work: () => Promise<request.Response>,
  status: number,
  code: string,
): Promise<ErrorResponse['error']> {
  const before = await readAll();
  const response = await work();

  expect({ status: response.status, code: codeOf(response) }).toEqual({ status, code });
  expect(await readAll()).toEqual(before);
  return (response.body as ErrorResponse).error;
}

async function expectPaid(orderId: string, response: request.Response): Promise<void> {
  expect({ status: response.status, body: response.body as unknown }).toEqual({
    status: 200,
    body: PROCESSED,
  });
  const { order } = await readRows(orderId);
  expect(order).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'SUCCEEDED' });
}

describe('a payment', () => {
  it('pays and accepts the order, and records everything', async () => {
    const { id } = await createOrder(database);
    const event = { ...paymentOf(id, TOTAL), created: 1_766_300_000 };
    const t = unixNow() - 60;
    const response = await send(event, { signature: signatureOf(JSON.stringify(event), t) });

    await expectPaid(id, response);
    const { order, timeline, payments: rows } = await readRows(id);
    expect(order.acceptedAt).toEqual(order.updatedAt);
    expect(timeline).toMatchObject([
      { type: 'PAYMENT_SUCCEEDED', actorType: 'system' },
      { type: 'STATUS_CHANGED', payload: { from: 'PLACED', to: 'ACCEPTED' } },
    ]);
    expect(rows).toEqual([
      {
        id: expect.any(String) as string,
        orderId: id,
        providerEventId: event.id,
        amountPaise: 43_800,
        amountMismatch: false,
        status: 'SUCCEEDED',
        raw: event,
        createdAt: order.updatedAt,
      },
    ]);
    const [saved] = await readEvents(event.id);
    expect(saved).toMatchObject({ type: 'payment.succeeded', result: 'processed' });
    expect(saved!.signatureTimestamp).toEqual(new Date(t * 1000));
    expect(saved!.processedAt!.getTime()).toBeGreaterThanOrEqual(saved!.receivedAt.getTime());
  });

  it('lets the restaurant continue', async () => {
    const { id, restaurantId } = await createOrder(database);
    const staff = staffOf(restaurantId);

    expect(codeOf(await changeStatus(staff, id, 'ACCEPTED'))).toBe('PAYMENT_REQUIRED');
    await expectPaid(id, await send(paymentOf(id, TOTAL)));
    const paid = await readRows(id);
    expect((await changeStatus(staff, id, 'ACCEPTED')).status).toBe(200);
    expect(await readRows(id)).toEqual(paid);
    expect((await changeStatus(staff, id, 'READY')).status).toBe(200);
  });

  it.each([
    [437.99, 43_799],
    [0.01, 1],
    [21_474_836.47, 2_147_483_647],
  ])('of another amount (%d) is flagged, and still pays the order', async (amount, paise) => {
    const { id } = await createOrder(database);

    await expectPaid(id, await send(paymentOf(id, amount)));
    expect((await readRows(id)).payments).toMatchObject([
      { amountPaise: paise, amountMismatch: true, status: 'SUCCEEDED' },
    ]);
  });

  it('is recorded as a second one if the order is already paid', async () => {
    const { id } = await createOrder(database);
    await send(paymentOf(id, TOTAL));
    const before = await readRows(id);
    const response = await send(paymentOf(id, TOTAL));
    const after = await readRows(id);

    expect(response.body).toEqual(PROCESSED);
    expect(after).toMatchObject({ order: before.order, timeline: before.timeline });
    expect(after.payments.map(({ status }) => status)).toEqual(['SUCCEEDED', 'DUPLICATE_PAYMENT']);
  });

  it.each([
    { status: 'DELIVERED', paymentStatus: 'SUCCEEDED' },
    { status: 'CANCELLED', paymentStatus: 'REFUND_PENDING' },
    { status: 'CANCELLED', paymentStatus: 'REFUNDED' },
  ] as const)('changes nothing if the order is $status and $paymentStatus', async (state) => {
    const { id: riderId } = await createRider(database);
    const { id } = await createOrder(database, { ...state, riderId });
    const before = await readRows(id);
    const response = await send(paymentOf(id, TOTAL));

    expect(response.body).toEqual(PROCESSED);
    expect(await readRows(id)).toMatchObject({
      order: before.order,
      timeline: [],
      payments: [{ status: 'DUPLICATE_PAYMENT' }],
    });
  });

  it('for a cancelled order starts the refund', async () => {
    const { id, customerId } = await createOrder(database);
    await changeStatus(customer(customerId), id, 'CANCELLED');
    const before = await readRows(id);
    const response = await send(paymentOf(id, TOTAL));
    const after = await readRows(id);

    expect(response.body).toEqual(PROCESSED);
    expect(after.order).toEqual({
      ...before.order,
      paymentStatus: 'REFUND_PENDING',
      updatedAt: after.payments[0]!.createdAt,
    });
    expect(after.timeline).toMatchObject([...before.timeline, { type: 'PAYMENT_SUCCEEDED' }]);
    expect(after.payments).toMatchObject([{ status: 'SUCCEEDED' }]);
  });
});

describe('the messages about a payment', () => {
  it('tell once that the order is accepted', async () => {
    const { id } = await createOrder(database);
    const event = paymentOf(id, TOTAL);
    await send(event);
    // The same event again, and a second payment.
    await send(event);
    await send(paymentOf(id, TOTAL));

    const { timeline } = await readRows(id);
    const { id: event_id, type, createdAt } = timeline.at(-1)!;
    const at = createdAt.toISOString();
    expect(type).toBe('STATUS_CHANGED');
    expect(await messages.about(id)).toEqual([
      {
        channel: `chan:order:${id}`,
        message: { type: 'status', event_id, status: 'ACCEPTED', at },
      },
      {
        channel: 'chan:ops',
        message: { type: 'STATUS_CHANGED', order_id: id, from: 'PLACED', to: 'ACCEPTED', at },
      },
    ]);
  });

  it('are not sent for a late payment and an unknown order', async () => {
    const { id } = await createOrder(database, { status: 'CANCELLED' });
    const unknown = randomUUID();
    await send(paymentOf(id, TOTAL));
    await send(paymentOf(unknown, TOTAL));

    expect((await readRows(id)).order.paymentStatus).toBe('REFUND_PENDING');
    expect(await messages.about(id)).toEqual([]);
    expect(await messages.about(unknown)).toEqual([]);
  });

  it.each([
    ['is not connected', (work: () => Promise<unknown>) => timeWhileDisconnected(redis, work), 900],
    [
      'does not answer',
      (work: () => Promise<unknown>) => timeWhileSilent(proxy, redis, work),
      1_500,
    ],
  ])('do not hold back the payment when Redis %s', async (_name, whileFailing, limitMs) => {
    const { id } = await createOrder(database);
    const failures = () =>
      testApp.logLines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line.message === 'order.publish_failed' && line.order_id === id);
    const duration = await whileFailing(async () =>
      expectPaid(id, await send(paymentOf(id, TOTAL))),
    );

    expect(duration).toBeLessThan(limitMs);
    // The command fails later than the request ends.
    while (failures().length === 0) await sleep(10);
    expect(failures()).toMatchObject([{ level: 'warn', status: 'ACCEPTED' }]);
  });
});

describe('an ignored event', () => {
  it.each([randomUUID(), 'order-1', 'x'.repeat(5_000)])(
    'is stored without a payment: order %.40s',
    async (orderId) => {
      const event = paymentOf(orderId, TOTAL);
      const count = await database.$count(payments);
      const response = await send(event);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        received: true,
        result: 'ignored',
        reason: 'ORDER_NOT_FOUND',
      });
      expect(await readEvents(event.id)).toMatchObject([
        { result: 'ignored', processedAt: expect.any(Date) as Date },
      ]);
      expect(await database.$count(payments)).toBe(count);
    },
  );

  it.each(['payment.failed', 'Payment.Succeeded'])('can have the type %s', async (type) => {
    const { id } = await createOrder(database);
    const before = await readRows(id);
    const event = { ...paymentOf(id, TOTAL), type };
    const response = await send(event);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ received: true, result: 'ignored' });
    expect(await readEvents(event.id)).toMatchObject([{ type, result: 'ignored' }]);
    expect(await readRows(id)).toEqual(before);
  });
});

describe('a repeated event', () => {
  it('is refused, however it is sent', async () => {
    const { id } = await createOrder(database);
    const other = await createOrder(database);
    const event = paymentOf(id, TOTAL);
    const signature = signatureOf(JSON.stringify(event), unixNow() - 10);
    await expectPaid(id, await send(event, { signature }));

    const error = await expectRefused(() => send(event, { signature }), 409, 'DUPLICATE_EVENT');
    expect(error.details).toEqual({});
    await expectRefused(() => send(event), 409, 'DUPLICATE_EVENT');
    const changed = paymentOf(other.id, 1, event.id);
    await expectRefused(() => send(changed), 409, 'DUPLICATE_EVENT');
  });

  it('is refused if the first one was ignored', async () => {
    const unknownType = { id: `evt_${randomUUID()}`, type: 'payment.failed' };
    const unknownOrder = paymentOf(randomUUID(), TOTAL);

    for (const event of [unknownType, unknownOrder]) {
      expect((await send(event)).status).toBe(200);
      await expectRefused(() => send(event), 409, 'DUPLICATE_EVENT');
    }
  });

  it('is processed if the first one was invalid', async () => {
    const { id } = await createOrder(database);
    const event = paymentOf(id, TOTAL);

    await expectRefused(() => send(paymentOf(id, 0, event.id)), 400, 'VALIDATION_FAILED');
    await expectPaid(id, await send(event));
  });
});

describe('a refused request', () => {
  let event: ReturnType<typeof paymentOf>;
  let text: string;
  beforeAll(async () => {
    event = paymentOf((await createOrder(database)).id, TOTAL);
    text = JSON.stringify(event);
  });

  it.each<[string, () => string | null]>([
    ['is missing', () => null],
    ['is empty', () => ''],
    ['is wrong', () => FORGED],
    ['was made with another secret', () => signatureOf(text, unixNow(), 'other')],
    ['belongs to another body', () => signatureOf(`${text} `)],
    ['belongs to another time', () => signatureOf(text).replace(/t=\d+/, `t=${unixNow() - 9}`)],
  ])('has a signature that %s', async (_name, signature) => {
    await expectRefused(() => send(event, { signature: signature() }), 400, 'INVALID_SIGNATURE');
  });

  it.each([-310, 310])('was signed %d s from now', async (seconds) => {
    const signature = signatureOf(text, unixNow() + seconds);

    await expectRefused(() => send(event, { signature }), 400, 'SIGNATURE_EXPIRED');
  });

  it('has an invalid field', async () => {
    const invalid = { ...event, data: { ...event.data, amount: '438' } };
    const error = await expectRefused(() => send(invalid), 400, 'VALIDATION_FAILED');

    expect(error.details).toMatchObject({ fields: [{ field: 'data.amount' }] });
  });

  it.each(['{"id":', ''])('has no valid JSON: "%s"', async (body) => {
    await expectRefused(() => send(body, { signature: FORGED }), 400, 'INVALID_SIGNATURE');
    await expectRefused(() => send(body), 400, 'VALIDATION_FAILED');
  });

  it('is too large', async () => {
    const large = { ...event, note: 'x'.repeat(1024 * 1024) };

    await expectRefused(() => send(large), 413, 'PAYLOAD_TOO_LARGE');
  });

  it('is compressed', async () => {
    const body = gzipSync(text);
    const options = { headers: { 'Content-Encoding': 'gzip' } };

    await expectRefused(() => send(body, options), 415, 'UNSUPPORTED_MEDIA_TYPE');
  });

  it('is older than WEBHOOK_TOLERANCE_SECONDS', async () => {
    const strict = await createTestApp([], { WEBHOOK_TOLERANCE_SECONDS: '60' });
    const signature = signatureOf(text, unixNow() - 90);
    const response = await sendWebhook(strict.app, event, { signature });
    await strict.app.close();

    expect(codeOf(response)).toBe('SIGNATURE_EXPIRED');
    expect((response.body as ErrorResponse).error.message).toContain('60 seconds');
  });
});

describe('the bytes', () => {
  it('are signed as they are, whatever the JSON looks like', async () => {
    const { id } = await createOrder(database);
    const body = `\n{ "data": {\t"amount": 438.0,\r\n "order_id": "${id}" },
      "note": "भुगतान ✓ \\u00e9", "type": "payment.succeeded",  "id": "evt_${randomUUID()}" }\n`;

    await expectPaid(id, await send(body));
    expect((await readRows(id)).payments).toMatchObject([{ raw: { note: 'भुगतान ✓ é' } }]);
  });

  it.each(['text/plain', 'application/x-www-form-urlencoded', 'not a type'])(
    'are read with the Content-Type "%s"',
    async (type) => {
      const { id } = await createOrder(database);

      const headers = { 'Content-Type': type };
      await expectPaid(id, await send(paymentOf(id, TOTAL), { headers }));
    },
  );

  it('are read without a Content-Type', async () => {
    const { id } = await createOrder(database);
    const bytes = Buffer.from(JSON.stringify(paymentOf(id, TOTAL)));
    const response = await request(testApp.app.getHttpServer())
      .post('/api/payments/webhook')
      .set('X-Signature', signatureOf(bytes))
      .send(bytes);

    await expectPaid(id, response);
  });

  it.each(['/api/payments/webhook/', '/API/Payments/Webhook'])('are read at %s', async (path) => {
    const { id } = await createOrder(database);

    await expectPaid(id, await send(paymentOf(id, TOTAL), { path }));
  });

  it('may be more than in the other endpoints', async () => {
    const { id, customerId } = await createOrder(database);
    const note = 'x'.repeat(200_000);

    await expectPaid(id, await send({ ...paymentOf(id, TOTAL), note }));
    const { token } = testApp.app.get(TokenService).issue(customer(customerId));
    const response = await request(testApp.app.getHttpServer())
      .post('/api/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({ note });
    expect(response.status).toBe(413);
  });
});

it('a user token is ignored, also an invalid one', async () => {
  const { id } = await createOrder(database);
  const headers = { Authorization: 'Bearer invalid' };

  await expectPaid(id, await send(paymentOf(id, TOTAL), { headers }));
});

describe('at the same time', () => {
  /**
   * Sends the requests one after the other while a transaction with this statement is open, then ends
   * it. All of them wait for the same row, and Postgres lets them continue in the same order.
   */
  async function sendDuring(
    [statement, values]: [string, unknown[]],
    requests: (() => Promise<request.Response>)[],
    end: 'COMMIT' | 'ROLLBACK' = 'COMMIT',
  ): Promise<request.Response[]> {
    const client = await database.$client.connect();
    try {
      await client.query('BEGIN');
      await client.query(statement, values);
      const responses: Promise<request.Response>[] = [];
      for (const sendRequest of requests) {
        responses.push(sendRequest());
        await waitForLocks(database, responses.length);
      }
      await client.query(end);
      return await Promise.all(responses);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  const lockOrder = (id: string): [string, unknown[]] => [
    'SELECT 1 FROM orders WHERE id = $1 FOR UPDATE',
    [id],
  ];
  const insertEvent = (id: string): [string, unknown[]] => [
    `INSERT INTO webhook_events (id, type, signature_timestamp) VALUES ($1, 'test', now())`,
    [id],
  ];

  it('an equal event waits, and is refused when the first one is saved', async () => {
    const { id } = await createOrder(database);
    const event = paymentOf(id, TOTAL);
    const [response] = await sendDuring(insertEvent(event.id), [() => send(event)]);

    expect(codeOf(response!)).toBe('DUPLICATE_EVENT');
    expect((await readRows(id)).payments).toEqual([]);
  });

  it('an equal event waits, and is processed when the first one fails', async () => {
    const { id } = await createOrder(database);
    const event = paymentOf(id, TOTAL);
    const [response] = await sendDuring(insertEvent(event.id), [() => send(event)], 'ROLLBACK');

    await expectPaid(id, response!);
  });

  it('a payment after a cancellation is a late one', async () => {
    const { id, customerId } = await createOrder(database);
    const responses = await sendDuring(lockOrder(id), [
      () => changeStatus(customer(customerId), id, 'CANCELLED'),
      () => send(paymentOf(id, TOTAL)),
    ]);
    const { order, timeline } = await readRows(id);

    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    expect(order).toMatchObject({ status: 'CANCELLED', paymentStatus: 'REFUND_PENDING' });
    expect(timeline).toMatchObject([
      { payload: { from: 'PLACED', to: 'CANCELLED' } },
      { type: 'PAYMENT_SUCCEEDED' },
    ]);
    expect(timeline[1]!.createdAt.getTime()).toBeGreaterThanOrEqual(
      timeline[0]!.createdAt.getTime(),
    );
  });

  it('a cancellation after a payment starts the refund', async () => {
    const { id, customerId } = await createOrder(database);
    const responses = await sendDuring(lockOrder(id), [
      () => send(paymentOf(id, TOTAL)),
      () => changeStatus(customer(customerId), id, 'CANCELLED'),
    ]);
    const { order, timeline } = await readRows(id);

    expect(responses.map(({ status }) => status)).toEqual([200, 200]);
    expect(order).toMatchObject({ status: 'CANCELLED', paymentStatus: 'REFUND_PENDING' });
    expect(timeline).toMatchObject([
      { type: 'PAYMENT_SUCCEEDED' },
      { payload: { from: 'PLACED', to: 'ACCEPTED' } },
      { payload: { from: 'ACCEPTED', to: 'CANCELLED' } },
    ]);
  });

  it('a payment for an order that stays locked can be sent again', async () => {
    const { id } = await createOrder(database);
    const event = paymentOf(id, TOTAL);
    const locker = await database.$client.connect();
    await locker.query('BEGIN');
    await locker.query(...lockOrder(id));
    try {
      await expectRefused(() => send(event), 503, 'SERVICE_UNAVAILABLE');
    } finally {
      await locker.query('ROLLBACK');
      locker.release();
    }

    await expectPaid(id, await send(event));
  });

  it('one free connection is enough', async () => {
    const paid = await createOrder(database);
    const cancelled = await createOrder(database, { status: 'CANCELLED' });
    const [first, second] = await withOneConnection(database, async () => [
      await send(paymentOf(paid.id, TOTAL)),
      await send(paymentOf(cancelled.id, TOTAL)),
    ]);

    await expectPaid(paid.id, first);
    expect(second.status).toBe(200);
  });
});

/** The value of the counter for every result that has occurred. */
async function readCounts(): Promise<Record<string, number>> {
  const { text } = await request(testApp.app.getHttpServer()).get('/metrics').expect(200);
  const lines = text.matchAll(/^payment_webhooks_total\{result="(\w+)"\} (\d+)$/gm);
  return Object.fromEntries([...lines].map(([, result, count]) => [result!, Number(count)]));
}

/** What the work adds to the counter. */
async function countDuring(work: () => Promise<unknown>): Promise<Record<string, number>> {
  const before = await readCounts();
  await work();
  const added = Object.entries(await readCounts()).map(
    ([result, count]) => [result, count - (before[result] ?? 0)] as const,
  );
  return Object.fromEntries(added.filter(([, count]) => count > 0));
}

describe('when the last write of the transaction fails', () => {
  beforeAll(async () => {
    await database.execute(sql`CREATE SEQUENCE attempts`);
    // A rollback does not reset a sequence, so only the first attempt fails.
    await database.execute(sql`
      CREATE FUNCTION fail_once() RETURNS trigger AS $$
      BEGIN
        IF nextval('attempts') = 1 THEN
          RAISE EXCEPTION 'test' USING ERRCODE = TG_ARGV[0];
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
  });
  afterEach(() => database.execute(sql`DROP TRIGGER fail_once ON webhook_events`));

  async function failOnceWith(code: string): Promise<void> {
    await database.execute(sql`ALTER SEQUENCE attempts RESTART`);
    await database.execute(
      sql.raw(`CREATE TRIGGER fail_once BEFORE UPDATE ON webhook_events
        FOR EACH ROW EXECUTE FUNCTION fail_once('${code}')`),
    );
  }

  it('nothing is saved, and the event can be sent again', async () => {
    const { id } = await createOrder(database);
    const event = paymentOf(id, TOTAL);
    await failOnceWith('P0001');

    const added = await countDuring(() => expectRefused(() => send(event), 500, 'INTERNAL_ERROR'));
    expect(added).toEqual({});
    await expectPaid(id, await send(event));
  });

  it('a repeated transaction is saved and counted once', async () => {
    const { id } = await createOrder(database);
    await failOnceWith('40001');

    const added = await countDuring(async () => expectPaid(id, await send(paymentOf(id, TOTAL))));
    expect(added).toEqual({ processed: 1 });
    const { payments: rows, timeline } = await readRows(id);
    expect([rows.length, timeline.length]).toEqual([1, 2]);
    expect(await messages.about(id)).toHaveLength(2);
  });
});

describe('the metric', () => {
  it('counts every result once', async () => {
    const { id } = await createOrder(database);
    const event = paymentOf(id, TOTAL);
    const old = signatureOf(JSON.stringify(event), unixNow() - 400);

    const added = await countDuring(async () => {
      await send(event);
      await send(event);
      await send(event, { signature: FORGED });
      await send(event, { signature: old });
      await send({});
      await send({ ...event, id: `evt_${randomUUID()}`, type: 'other' });
      await send(paymentOf(randomUUID(), TOTAL));
    });
    expect(added).toEqual({
      processed: 1,
      duplicate_event: 1,
      invalid_signature: 1,
      signature_expired: 1,
      invalid_body: 1,
      unknown_type: 1,
      unknown_order: 1,
    });
  });
});

describe('the log', () => {
  beforeEach(() => {
    testApp.logLines.length = 0;
  });

  const logsOf = (message: string) =>
    testApp.logLines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line.message === message);

  it('has a line for each rejection, without the signature and the body', async () => {
    const event = { ...paymentOf(randomUUID(), TOTAL), note: 'hidden-note' };
    const text = JSON.stringify(event);
    const invalid = { ...event, data: { order_id: 'hidden-order' } };
    const signatures = [FORGED, signatureOf(text, unixNow() - 400), signatureOf(text)];
    await send(event, { signature: signatures[2] });
    testApp.logLines.length = 0;

    const headers = (requestId: string) => ({ 'X-Request-Id': requestId });
    await send(event, { signature: signatures[0], headers: headers('forged') });
    await send(event, { signature: signatures[1], headers: headers('old') });
    await send(invalid, { headers: headers('invalid') });
    await send(event, { signature: signatures[2], headers: headers('repeated') });

    const lines = logsOf('webhook.rejected');
    expect(lines).toMatchObject([
      { level: 'warn', reason: 'INVALID_SIGNATURE', request_id: 'forged' },
      { level: 'warn', reason: 'SIGNATURE_EXPIRED', request_id: 'old' },
      { level: 'warn', reason: 'VALIDATION_FAILED', request_id: 'invalid' },
      { level: 'warn', reason: 'DUPLICATE_EVENT', request_id: 'repeated', event_id: event.id },
    ]);
    expect(lines.map((line) => 'event_id' in line)).toEqual([false, false, false, true]);
    const log = testApp.logLines.join();
    expect(log).not.toContain('hidden');
    for (const signature of signatures) expect(log).not.toContain(signature.split('v1=')[1]);
  });

  it('has a line for a payment of an unknown order', async () => {
    const event = paymentOf('x'.repeat(5_000), 12.5);
    await send(event, { headers: { 'X-Request-Id': 'unknown' } });

    expect(logsOf('webhook.ignored')).toMatchObject([
      {
        level: 'warn',
        reason: 'ORDER_NOT_FOUND',
        request_id: 'unknown',
        event_id: event.id,
        order_id: 'x'.repeat(100),
        amount: 12.5,
      },
    ]);
  });

  it('has only the normal line for a processed payment and an unknown type', async () => {
    const { id } = await createOrder(database);
    await send(paymentOf(id, TOTAL));
    await send({ id: `evt_${randomUUID()}`, type: 'other' });

    expect(testApp.logLines).toHaveLength(2);
    expect(logsOf('request completed')).toHaveLength(2);
  });
});
