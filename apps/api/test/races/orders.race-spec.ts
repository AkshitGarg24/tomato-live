import { and, asc, eq } from 'drizzle-orm';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import { ErrorResponse } from '../../src/common/errors/error-response.dto';
import { Database } from '../../src/database/connect-database';
import { riders } from '../../src/database/schema/actors';
import { orderEvents, orders } from '../../src/database/schema/orders';
import { inTransaction } from '../../src/database/transaction';
import { TokenService } from '../../src/modules/auth/token.service';
import { OrderStatusService } from '../../src/modules/orders/order-status.service';
import { OrderDto, OrderStatus } from '../../src/modules/orders/orders.dto';
import { OrdersService } from '../../src/modules/orders/orders.service';
import {
  connectTestDatabase,
  createOrder,
  createRestaurant,
  createRider,
  createUnpaidOrder,
  createUser,
} from '../integration/setup/test-rows';
import { admin, customer, rider, staffOf } from '../support/callers';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, TestApp } from '../support/test-app';

// The result of a race depends on timing, so each one runs many times (master plan §21).
const ROUNDS = 50;

let testApp: TestApp;
let database: Database;
let restaurantId: string;

beforeAll(async () => {
  database = await connectTestDatabase();
  testApp = await createTestApp([], {}, { ...fakeStores(), database });
  restaurantId = (await createRestaurant(database)).id;
});
// Also closes the database.
afterAll(() => testApp.app.close());

/** Sends one order per total at the same time, all from one new customer with one key. */
async function sendTogether(totals: number[]) {
  const { id } = await createUser(database, 'customer');
  const { token } = testApp.app
    .get(TokenService)
    .issue({ id, role: 'customer', restaurantId: null });
  const responses = await Promise.all(
    totals.map((total) =>
      request(testApp.app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', 'key-1')
        .send({ restaurant_id: restaurantId, total, delivery: { lat: 12.98, lng: 77.6 } }),
    ),
  );
  const saved = await database.select().from(orders).where(eq(orders.customerId, id));
  return { responses, saved };
}

const isReplay = ({ headers }: request.Response) => headers['idempotent-replayed'] === 'true';

it('R1: 20 identical requests with one key create one order', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const { responses, saved } = await sendTogether(Array.from({ length: 20 }, () => 100));

    expect(responses.map(({ status }) => status)).toEqual(responses.map(() => 201));
    expect(new Set(responses.map(({ text }) => text)).size).toBe(1);
    expect(responses.filter(isReplay)).toHaveLength(19);
    expect(saved.map(({ id }) => id)).toEqual([(responses[0]!.body as OrderDto).id]);
  }
});

it('R2: of two bodies with one key, only one creates an order', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const totals = Array.from({ length: 10 }, (_, index) => (index % 2 ? 100 : 200));
    const { responses, saved } = await sendTogether(totals);

    expect(saved).toHaveLength(1);
    const { id, totalPaise } = saved[0]!;
    responses.forEach(({ status, body }, index) => {
      if (totals[index]! * 100 === totalPaise) {
        expect(status).toBe(201);
        expect((body as OrderDto).id).toBe(id);
      } else {
        expect(status).toBe(422);
        expect((body as ErrorResponse).error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      }
    });
    expect(responses.filter(isReplay)).toHaveLength(4);
  }
});

/**
 * Requests the statuses at the same time. Checks that every 200 has the requested status, and that
 * there is one event per change. Returns the status codes and the order afterwards.
 */
async function changeTogether(id: string, requests: [AuthUser, OrderStatus][]) {
  const responses = await Promise.all(
    requests.map(([user, status]) =>
      request(testApp.app.getHttpServer())
        .post(`/api/orders/${id}/status`)
        .set('Authorization', `Bearer ${testApp.app.get(TokenService).issue(user).token}`)
        .send({ status }),
    ),
  );
  responses.forEach(({ status, body }, index) => {
    if (status === 200) expect((body as OrderDto).status).toBe(requests[index]![1]);
    else expect(status).toBe(409);
  });
  const [order] = await database.select().from(orders).where(eq(orders.id, id));
  const events = await database.$count(
    orderEvents,
    and(eq(orderEvents.orderId, id), eq(orderEvents.type, 'STATUS_CHANGED')),
  );
  return { codes: responses.map(({ status }) => status), order: order!, events };
}

// Two orders, so that releasing the rider twice gives a wrong number and not only an error.
async function createPickedUpOrder() {
  const { id: riderId } = await createRider(database, { activeOrders: 2 });
  const { id } = await createOrder(database, { status: 'PICKED_UP', riderId });
  return { id, riderId };
}

async function loadOf(riderId: string): Promise<number> {
  const [row] = await database.select().from(riders).where(eq(riders.id, riderId));
  return row!.activeOrders;
}

it('R3: READY against a cancellation by the customer has one winner', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const { id, customerId, restaurantId } = await createOrder(database, { status: 'ACCEPTED' });
    const { codes, order, events } = await changeTogether(id, [
      [staffOf(restaurantId), 'READY'],
      [customer(customerId), 'CANCELLED'],
    ]);

    expect([...codes].sort()).toEqual([200, 409]);
    expect(order.status).toBe(codes[0] === 200 ? 'READY' : 'CANCELLED');
    expect(events).toBe(1);
  }
});

it('R4: READY against a cancellation by an admin always ends as CANCELLED', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const { id, restaurantId } = await createOrder(database, { status: 'ACCEPTED' });
    const { codes, order, events } = await changeTogether(id, [
      [staffOf(restaurantId), 'READY'],
      [admin, 'CANCELLED'],
    ]);

    expect(codes[1]).toBe(200);
    expect(order).toMatchObject({ status: 'CANCELLED', dispatchStatus: 'NOT_STARTED' });
    expect(events).toBe(codes[0] === 200 ? 2 : 1);
  }
});

it('R5: DELIVERED 10 times at once releases the rider once', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const { id, riderId } = await createPickedUpOrder();
    const { codes, events } = await changeTogether(
      id,
      Array.from({ length: 10 }, () => [rider(riderId), 'DELIVERED']),
    );

    expect(codes).toEqual(codes.map(() => 200));
    expect(events).toBe(1);
    expect(await loadOf(riderId)).toBe(1);
  }
});

it('R6: DELIVERED against a cancellation by an admin has one winner', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const { id, riderId } = await createPickedUpOrder();
    const { codes, order, events } = await changeTogether(id, [
      [rider(riderId), 'DELIVERED'],
      [admin, 'CANCELLED'],
    ]);

    expect([...codes].sort()).toEqual([200, 409]);
    expect(order.status).toBe(codes[0] === 200 ? 'DELIVERED' : 'CANCELLED');
    expect(events).toBe(1);
    expect(await loadOf(riderId)).toBe(1);
  }
});

it('R7: a payment against the timeout of an unpaid order has one winner', async () => {
  const orderStatus = testApp.app.get(OrderStatusService);
  // As the webhook of Section 5 will do it.
  const pay = (id: string) =>
    inTransaction(database, async (tx) => {
      const locked = await testApp.app.get(OrdersService).lock(tx, id);
      return locked!.order.status === 'PLACED' ? orderStatus.acceptPaid(tx, locked!) : undefined;
    });

  for (let round = 1; round <= ROUNDS; round++) {
    const { id } = await createUnpaidOrder(database, 16);
    // Each side starts first in half of the rounds.
    const racers = [() => pay(id), () => orderStatus.cancelUnpaid(id)];
    if (round % 2) racers.reverse();
    const changes = (await Promise.all(racers.map((race) => race()))).filter(Boolean);
    const [order] = await database.select().from(orders).where(eq(orders.id, id));
    const events = await database
      .select()
      .from(orderEvents)
      .where(eq(orderEvents.orderId, id))
      .orderBy(asc(orderEvents.id));

    const isPaid = order!.status === 'ACCEPTED';
    expect(order).toMatchObject(
      isPaid
        ? { paymentStatus: 'SUCCEEDED', cancelledAt: null }
        : { status: 'CANCELLED', paymentStatus: 'PENDING', acceptedAt: null },
    );
    expect(events.map(({ type }) => type)).toEqual(
      isPaid ? ['PAYMENT_SUCCEEDED', 'STATUS_CHANGED'] : ['STATUS_CHANGED'],
    );
    expect(changes).toMatchObject([{ to: order!.status, eventIds: events.map((e) => e.id) }]);
  }
});
