import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import { ErrorResponse } from '../../src/common/errors/error-response.dto';
import { Database } from '../../src/database/connect-database';
import { orders } from '../../src/database/schema/orders';
import { payments, webhookEvents } from '../../src/database/schema/payments';
import { TokenService } from '../../src/modules/auth/token.service';
import { ANSWER_LIMIT_MS } from '../../src/modules/payments/mock-provider.service';
import { admin, customer, rider, staffOf } from '../support/callers';
import { fakeStores } from '../support/fake-stores';
import { paymentOf, sendWebhook } from '../support/signed-webhook';
import { createTestApp, TestApp } from '../support/test-app';
import { connectTestDatabase, createOrder, waitForLocks } from './setup/test-rows';

// The total of createOrder(), in rupees.
const TOTAL = 438;
const PROCESSED = { received: true, result: 'processed' };

let testApp: TestApp;
let database: Database;

beforeAll(async () => {
  database = await connectTestDatabase();
  testApp = await createTestApp([], { EVAL_HOOKS_ENABLED: 'true' }, { ...fakeStores(), database });
});
beforeEach(() => {
  testApp.logLines.length = 0;
});
afterEach(() => jest.restoreAllMocks());
// Also closes the database.
afterAll(() => testApp.app.close());

const http = ({ app } = testApp) => request(app.getHttpServer());
const authOf = (user: AuthUser, { app } = testApp) => ({
  Authorization: `Bearer ${app.get(TokenService).issue(user).token}`,
});

/** Async, so that the request is sent at once. */
async function pay(user: AuthUser, body: object, headers = {}): Promise<request.Response> {
  return http()
    .post('/api/mock-provider/pay')
    .set({ ...authOf(user), ...headers })
    .send(body);
}

const errorOf = ({ body }: request.Response) => (body as ErrorResponse).error;
const logsOf = (message: string) =>
  testApp.logLines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.message === message);

async function readOrder(id: string) {
  const [order] = await database.select().from(orders).where(eq(orders.id, id));
  return order!;
}
const readPayments = (id: string) =>
  database.select().from(payments).where(eq(payments.orderId, id)).orderBy(payments.createdAt);

describe('POST /api/mock-provider/pay', () => {
  it('pays the order with its total', async () => {
    const { id, customerId } = await createOrder(database);
    const response = await pay(customer(customerId), { order_id: id });

    expect(response.status).toBe(200);
    expect(response.body).toEqual(PROCESSED);
    expect(await readOrder(id)).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'SUCCEEDED' });
    const eventId = `evt_mock_${id}`;
    expect(await readPayments(id)).toMatchObject([
      {
        providerEventId: eventId,
        amountPaise: 43_800,
        amountMismatch: false,
        status: 'SUCCEEDED',
        raw: { id: eventId, type: 'payment.succeeded', data: { order_id: id, amount: TOTAL } },
      },
    ]);
  });

  it('pays only once, however the order id is written', async () => {
    const { id, customerId } = await createOrder(database);
    await pay(customer(customerId), { order_id: id.toUpperCase() });

    for (const order_id of [id, id.toUpperCase()]) {
      const response = await pay(customer(customerId), { order_id });
      expect(response.status).toBe(409);
      expect(errorOf(response).code).toBe('DUPLICATE_EVENT');
    }
    expect(await readPayments(id)).toHaveLength(1);
  });

  it('records a second payment if another event has paid the order', async () => {
    const { id, customerId } = await createOrder(database);
    await sendWebhook(testApp.app, paymentOf(id, TOTAL));
    const response = await pay(customer(customerId), { order_id: id });

    expect({ status: response.status, body: response.body as unknown }).toEqual({
      status: 200,
      body: PROCESSED,
    });
    expect((await readPayments(id)).map(({ status }) => status)).toEqual([
      'SUCCEEDED',
      'DUPLICATE_PAYMENT',
    ]);
  });

  it('starts the refund of a cancelled order', async () => {
    const { id, customerId } = await createOrder(database, { status: 'CANCELLED' });
    const response = await pay(customer(customerId), { order_id: id });

    expect(response.status).toBe(200);
    expect(await readOrder(id)).toMatchObject({
      status: 'CANCELLED',
      paymentStatus: 'REFUND_PENDING',
    });
  });
});

describe('a refused request', () => {
  let order: Awaited<ReturnType<typeof createOrder>>;
  let eventCount: number;
  beforeAll(async () => {
    order = await createOrder(database);
    eventCount = await database.$count(webhookEvents);
  });
  // None of them reaches the webhook.
  afterEach(async () => {
    expect(await readOrder(order.id)).toEqual(order);
    expect(await database.$count(webhookEvents)).toBe(eventCount);
  });

  it('gets the same answer for a foreign and an unknown order', async () => {
    const foreign = await pay(customer(randomUUID()), { order_id: order.id });
    const unknown = await pay(customer(order.customerId), { order_id: randomUUID() });

    for (const response of [foreign, unknown]) {
      expect(response.status).toBe(404);
      expect(errorOf(response)).toMatchObject({ code: 'NOT_FOUND', message: 'Order not found.' });
    }
  });

  it('has no token', async () => {
    await http().post('/api/mock-provider/pay').send({ order_id: order.id }).expect(401);
  });

  it('has another role', async () => {
    for (const user of [admin, rider(randomUUID()), staffOf(order.restaurantId)]) {
      expect((await pay(user, { order_id: order.id })).status).toBe(403);
    }
  });

  it.each([{}, { order_id: 'order-1' }, { order_id: null }])('has the body %j', async (body) => {
    const response = await pay(customer(order.customerId), body);

    expect(response.status).toBe(400);
    expect(errorOf(response)).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { fields: [{ field: 'order_id', issue: 'must be a UUID' }] },
    });
  });
});

it('is hidden without EVAL_HOOKS_ENABLED, but the webhook works', async () => {
  const { id, customerId } = await createOrder(database);
  // With fake stores: the token, the role and the signature are checked without a database.
  const disabled = await createTestApp();
  const response = await http(disabled)
    .post('/api/mock-provider/pay')
    .set(authOf(customer(customerId), disabled))
    .send({ order_id: id });
  const webhook = await sendWebhook(disabled.app, { id: 'evt_1' }, { signature: null });
  await disabled.app.close();

  expect(response.status).toBe(404);
  expect(errorOf(response).code).toBe('EVAL_DISABLED');
  expect(errorOf(webhook).code).toBe('INVALID_SIGNATURE');
});

it('both requests and the error have the same request id', async () => {
  const { id, customerId } = await createOrder(database);
  await pay(customer(customerId), { order_id: id });
  testApp.logLines.length = 0;
  const headers = { 'X-Request-Id': 'second-click' };
  const response = await pay(customer(customerId), { order_id: id }, headers);

  expect(errorOf(response).request_id).toBe('second-click');
  expect(logsOf('request completed')).toMatchObject([
    { path: '/api/payments/webhook', status: 409, request_id: 'second-click' },
    { path: '/api/mock-provider/pay', status: 409, request_id: 'second-click' },
  ]);
});

describe('when the webhook does not answer', () => {
  const expectUnknown = (response: request.Response) => {
    expect(response.status).toBe(500);
    expect(errorOf(response).code).toBe('INTERNAL_ERROR');
    expect(errorOf(response).message).toContain('unknown');
  };

  it('the client is told so, and the log has the reason', async () => {
    const { id, customerId } = await createOrder(database);
    const send = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('fetch failed', { cause: new Error('test reason') }));
    const headers = { 'X-Request-Id': 'no-answer' };
    expectUnknown(await pay(customer(customerId), { order_id: id }, headers));

    const [line] = logsOf('mock_provider.failed');
    expect(line).toMatchObject({ level: 'error', request_id: 'no-answer' });
    expect(JSON.stringify(line)).toContain('test reason');
    const sent = send.mock.calls[0]![1]!.headers as Record<string, string>;
    expect(sent['X-Signature']).toMatch(/v1=\w{64}$/);
    expect(testApp.logLines.join()).not.toContain(sent['X-Signature']!.split('v1=')[1]);
  });

  it('in time, the payment can still succeed', async () => {
    const { id, customerId } = await createOrder(database);
    const stop = new AbortController();
    const limit = jest.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(stop.signal);
    const locker = await database.$client.connect();
    try {
      await locker.query('BEGIN');
      await locker.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [id]);
      const response = pay(customer(customerId), { order_id: id });
      await waitForLocks(database, 1);
      stop.abort();
      expectUnknown(await response);
    } finally {
      await locker.query('ROLLBACK');
      locker.release();
    }
    expect(limit).toHaveBeenCalledWith(ANSWER_LIMIT_MS);
    expect(ANSWER_LIMIT_MS).toBe(20_000);

    const deadline = performance.now() + 4_000;
    while ((await readOrder(id)).status !== 'ACCEPTED' && performance.now() < deadline) {
      await sleep(20);
    }
    expect((await readOrder(id)).status).toBe('ACCEPTED');
    expect((await pay(customer(customerId), { order_id: id })).status).toBe(409);
  });
});
