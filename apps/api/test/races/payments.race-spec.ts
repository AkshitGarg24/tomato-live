import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import { ErrorResponse } from '../../src/common/errors/error-response.dto';
import { Database } from '../../src/database/connect-database';
import { orderEvents, orders } from '../../src/database/schema/orders';
import { payments } from '../../src/database/schema/payments';
import { TokenService } from '../../src/modules/auth/token.service';
import { OrderStatusService } from '../../src/modules/orders/order-status.service';
import type { OrderStatus } from '../../src/modules/orders/orders.dto';
import {
  connectTestDatabase,
  createOrder,
  createUnpaidOrder,
} from '../integration/setup/test-rows';
import { customer, staffOf } from '../support/callers';
import { fakeStores } from '../support/fake-stores';
import { paymentOf, sendWebhook } from '../support/signed-webhook';
import { createTestApp, TestApp } from '../support/test-app';

// The result of a race depends on timing, so each one runs many times (master plan §21).
const ROUNDS = 50;
// The total of createOrder(), in rupees.
const TOTAL = 438;

let testApp: TestApp;
let database: Database;

beforeAll(async () => {
  database = await connectTestDatabase();
  testApp = await createTestApp([], {}, { ...fakeStores(), database });
});
// Also closes the database.
afterAll(() => testApp.app.close());

const pay = (orderId: string) => sendWebhook(testApp.app, paymentOf(orderId, TOTAL));

async function changeStatus(user: AuthUser, id: string, status: OrderStatus) {
  return request(testApp.app.getHttpServer())
    .post(`/api/orders/${id}/status`)
    .set('Authorization', `Bearer ${testApp.app.get(TokenService).issue(user).token}`)
    .send({ status });
}

/** Starts both at the same time. Each side starts first in half of the rounds. */
async function race<A, B>(round: number, a: () => Promise<A>, b: () => Promise<B>) {
  if (round % 2) return Promise.all([a(), b()]);
  const [second, first] = await Promise.all([b(), a()]);
  return [first, second] as const;
}

/** The order, its events as short texts, and the status of its payments. */
async function readResult(id: string) {
  const [order] = await database.select().from(orders).where(eq(orders.id, id));
  const events = await database
    .select()
    .from(orderEvents)
    .where(eq(orderEvents.orderId, id))
    .orderBy(asc(orderEvents.id));
  const rows = await database.select().from(payments).where(eq(payments.orderId, id));
  return {
    state: [order!.status, order!.paymentStatus],
    events: events.map(({ type, payload }) =>
      type === 'STATUS_CHANGED' ? (payload as { to: string }).to : type,
    ),
    payments: rows.map(({ status }) => status).sort(),
  };
}

const PAID = {
  state: ['ACCEPTED', 'SUCCEEDED'],
  events: ['PAYMENT_SUCCEEDED', 'ACCEPTED'],
  payments: ['SUCCEEDED'],
};
const REFUND = ['CANCELLED', 'REFUND_PENDING'];
const LATE_PAYMENT = {
  state: REFUND,
  events: ['CANCELLED', 'PAYMENT_SUCCEEDED'],
  payments: ['SUCCEEDED'],
};

it('P1: the same event 20 times is processed once', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const { id } = await createOrder(database);
    const event = paymentOf(id, TOTAL);
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => sendWebhook(testApp.app, event)),
    );

    const refused = responses.filter(({ status }) => status !== 200);
    expect(refused).toHaveLength(19);
    for (const { status, body } of refused) {
      expect(status).toBe(409);
      expect((body as ErrorResponse).error.code).toBe('DUPLICATE_EVENT');
    }
    expect(await readResult(id)).toEqual(PAID);
  }
});

it('P2: of 10 different events for one order, one pays it', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const { id } = await createOrder(database);
    const responses = await Promise.all(Array.from({ length: 10 }, () => pay(id)));

    expect(responses.map(({ status }) => status)).toEqual(responses.map(() => 200));
    expect(await readResult(id)).toEqual({
      ...PAID,
      payments: [...Array.from({ length: 9 }, () => 'DUPLICATE_PAYMENT'), 'SUCCEEDED'],
    });
  }
});

it('P3: a payment against a cancellation by the customer always ends with a refund', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const { id, customerId } = await createOrder(database);
    const [paid, cancelled] = await race(
      round,
      () => pay(id),
      () => changeStatus(customer(customerId), id, 'CANCELLED'),
    );

    expect([paid.status, cancelled.status]).toEqual([200, 200]);
    const result = await readResult(id);
    expect(result).toEqual(
      result.events[0] === 'CANCELLED'
        ? LATE_PAYMENT
        : { ...PAID, state: REFUND, events: [...PAID.events, 'CANCELLED'] },
    );
  }
});

it('P4: a payment against the timeout of an unpaid order never loses the money', async () => {
  const orderStatus = testApp.app.get(OrderStatusService);
  for (let round = 1; round <= ROUNDS; round++) {
    const { id } = await createUnpaidOrder(database, 16);
    const [paid, timeout] = await race(
      round,
      () => pay(id),
      () => orderStatus.cancelUnpaid(id),
    );

    expect(paid.status).toBe(200);
    expect(await readResult(id)).toEqual(timeout ? LATE_PAYMENT : PAID);
  }
});

it('P5: a payment against the restaurant requesting ACCEPTED accepts the order once', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const { id, restaurantId } = await createOrder(database);
    const [paid, requested] = await race(
      round,
      () => pay(id),
      () => changeStatus(staffOf(restaurantId), id, 'ACCEPTED'),
    );

    expect(paid.status).toBe(200);
    if (requested.status !== 200) {
      expect(requested.status).toBe(409);
      expect((requested.body as ErrorResponse).error.code).toBe('PAYMENT_REQUIRED');
    }
    expect(await readResult(id)).toEqual(PAID);
  }
});
