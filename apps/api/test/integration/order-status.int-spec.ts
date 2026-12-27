import { randomUUID } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import { ErrorResponse } from '../../src/common/errors/error-response.dto';
import { Database } from '../../src/database/connect-database';
import { databaseTime } from '../../src/database/database-time';
import { riders } from '../../src/database/schema/actors';
import { offers } from '../../src/database/schema/offers';
import { orderEvents, orders } from '../../src/database/schema/orders';
import { inTransaction } from '../../src/database/transaction';
import { TokenService } from '../../src/modules/auth/token.service';
import { OrderStatusService } from '../../src/modules/orders/order-status.service';
import { OrderDto, OrderStatus } from '../../src/modules/orders/orders.dto';
import { OrdersService } from '../../src/modules/orders/orders.service';
import { StatusMessages } from '../../src/modules/orders/status-messages';
import { LocationService } from '../../src/modules/location/location.service';
import { JobsService } from '../../src/queue/jobs.service';
import { admin, customer, rider, staffOf } from '../support/callers';
import { createTestApp, TestApp } from '../support/test-app';
import {
  connectTestDatabase,
  createOrder,
  createRestaurant,
  createRider,
  createUnpaidOrder,
  offerOf,
  waitForLocks,
  withOneConnection,
} from './setup/test-rows';
import { connectTestRedis, recordMessages } from './setup/test-redis';

const DATABASE_NUMBER = 18;

let testApp: TestApp;
let database: Database;
let messages: Awaited<ReturnType<typeof recordMessages>>;

beforeAll(async () => {
  database = await connectTestDatabase();
  // Not the default of 15 minutes, to prove that the setting is used.
  const env = { UNPAID_ORDER_TIMEOUT_MINUTES: '10' };
  testApp = await createTestApp([], env, {
    database,
    redis: await connectTestRedis(DATABASE_NUMBER),
  });
  messages = await recordMessages();
});
afterAll(async () => {
  messages.close();
  // Also closes the database and Redis.
  await testApp.app.close();
});

/** Sends the request at once, also when nobody waits for the response yet. */
async function send(user: AuthUser, id: string, body?: object) {
  return request(testApp.app.getHttpServer())
    .post(`/api/orders/${id}/status`)
    .set('Authorization', `Bearer ${testApp.app.get(TokenService).issue(user).token}`)
    .send(body);
}

async function change(user: AuthUser, id: string, status: OrderStatus, reason?: string) {
  const response = await send(user, id, { status, reason });
  expect(response.status).toBe(200);
  return response.body as OrderDto;
}

/** Accepts the order as the payment webhook does it: lock, change, then the caller's work. */
function pay(id: string, after = () => Promise.resolve()) {
  return inTransaction(database, async (tx) => {
    const locked = await testApp.app.get(OrdersService).lock(tx, id);
    const change = await testApp.app.get(OrderStatusService).acceptPaid(tx, locked!);
    await after();
    return change;
  });
}

const cancelUnpaid = (id: string) => testApp.app.get(OrderStatusService).cancelUnpaid(id);
const cancelUnassigned = (id: string) => testApp.app.get(OrderStatusService).cancelUnassigned(id);

/** A paid order that is READY for this many minutes, by the clock of Postgres. */
async function waitingFor(minutes: number, changes: Parameters<typeof createOrder>[1] = {}) {
  const readyAt = new Date((await databaseTime(database)).getTime() - minutes * 60_000);
  return createOrder(database, {
    status: 'READY',
    paymentStatus: 'SUCCEEDED',
    readyAt,
    ...changes,
  });
}

/** Everything that a status change can write. */
async function readRows(id: string) {
  const [order] = await database.select().from(orders).where(eq(orders.id, id));
  return {
    order: order!,
    events: await database
      .select()
      .from(orderEvents)
      .where(eq(orderEvents.orderId, id))
      .orderBy(asc(orderEvents.id)),
    offers: await database
      .select()
      .from(offers)
      .where(eq(offers.orderId, id))
      .orderBy(asc(offers.id)),
    riders: await database
      .select({ activeOrders: riders.activeOrders })
      .from(riders)
      .innerJoin(orders, eq(orders.riderId, riders.id))
      .where(eq(orders.id, id)),
  };
}

/** Checks the error, and that nothing was saved. */
async function expectRefused(
  user: AuthUser,
  id: string,
  body: object | undefined,
  status: number,
  code: string,
) {
  const before = await readRows(id);
  const response = await send(user, id, body);
  const { error } = response.body as ErrorResponse;

  expect({ status: response.status, code: error.code }).toEqual({ status, code });
  expect(await readRows(id)).toEqual(before);
  return error;
}

async function createAssignedOrder(changes: Parameters<typeof createOrder>[1] = {}) {
  const { id: riderId } = await createRider(database, { activeOrders: 1 });
  const order = await createOrder(database, {
    status: 'READY',
    paymentStatus: 'SUCCEEDED',
    dispatchStatus: 'ASSIGNED',
    riderId,
    ...changes,
  });
  await database.insert(offers).values(offerOf(order.id, riderId, 'ACCEPTED'));
  return { ...order, riderId };
}

async function createOfferedOrder() {
  const { id: riderId } = await createRider(database);
  const order = await createOrder(database, { status: 'READY', dispatchStatus: 'OFFERED' });
  await database.insert(offers).values(offerOf(order.id, riderId));
  return { ...order, riderId };
}

describe('POST /api/orders/:id/status', () => {
  it('marks an accepted order as READY', async () => {
    const { id, restaurantId } = await createOrder(database, { status: 'ACCEPTED' });
    const staff = staffOf(restaurantId);
    const response = await change(staff, id, 'READY');
    const { order, events } = await readRows(id);

    expect(response).toMatchObject({ id, status: 'READY', dispatch_status: 'SEARCHING' });
    expect(response.timeline).toEqual([
      { type: 'STATUS_CHANGED', status: 'READY', at: response.updated_at },
    ]);
    expect(order).toMatchObject({ status: 'READY', dispatchStatus: 'SEARCHING' });
    expect(order.readyAt).toEqual(order.updatedAt);
    expect(events).toMatchObject([
      {
        type: 'STATUS_CHANGED',
        payload: { from: 'ACCEPTED', to: 'READY' },
        actorType: 'restaurant',
        actorId: staff.id,
        createdAt: order.updatedAt,
      },
    ]);
  });

  it.each(['rider', 'admin'] as const)('delivers an order, requested by the %s', async (role) => {
    const { id, riderId } = await createAssignedOrder();
    const user = role === 'admin' ? admin : rider(riderId);

    expect(await change(user, id, 'PICKED_UP')).toMatchObject({
      status: 'PICKED_UP',
      eta: { stage: 'TO_CUSTOMER' },
    });
    const pickedUp = await readRows(id);
    expect(pickedUp.order.pickedUpAt).toEqual(pickedUp.order.updatedAt);
    expect(pickedUp.riders).toEqual([{ activeOrders: 1 }]);

    expect(await change(user, id, 'DELIVERED')).toMatchObject({ status: 'DELIVERED', eta: null });
    const delivered = await readRows(id);
    expect(delivered.order.deliveredAt).toEqual(delivered.order.updatedAt);
    expect(delivered.order).toMatchObject({
      dispatchStatus: 'ASSIGNED',
      paymentStatus: 'SUCCEEDED',
    });
    expect(delivered.riders).toEqual([{ activeOrders: 0 }]);
    expect(delivered.events).toMatchObject([
      { payload: { from: 'READY', to: 'PICKED_UP' }, actorType: role, actorId: user.id },
      { payload: { from: 'PICKED_UP', to: 'DELIVERED' }, actorType: role, actorId: user.id },
    ]);
  });

  it('changes nothing when the order already has the status', async () => {
    const { id, riderId } = await createAssignedOrder({ status: 'PICKED_UP' });
    const first = await change(rider(riderId), id, 'DELIVERED');
    const rows = await readRows(id);

    expect(await change(rider(riderId), id, 'DELIVERED')).toEqual(first);
    expect(await readRows(id)).toEqual(rows);
  });

  it('refuses ACCEPTED before the payment, and changes nothing after it', async () => {
    const unpaid = await createOrder(database);
    const paid = await createOrder(database);
    await pay(paid.id);
    const body = { status: 'ACCEPTED' };

    for (const user of [staffOf(unpaid.restaurantId), admin]) {
      const error = await expectRefused(user, unpaid.id, body, 409, 'PAYMENT_REQUIRED');
      expect(error.details).toEqual({ from: 'PLACED', to: 'ACCEPTED' });
    }
    const before = await readRows(paid.id);
    for (const user of [staffOf(paid.restaurantId), admin]) {
      expect(await change(user, paid.id, 'ACCEPTED')).toMatchObject({ status: 'ACCEPTED' });
    }
    expect(await readRows(paid.id)).toEqual(before);
  });

  it('refuses an illegal change, and lists the allowed ones', async () => {
    const { id, customerId } = await createOrder(database);

    const error = await expectRefused(
      admin,
      id,
      { status: 'DELIVERED' },
      409,
      'INVALID_TRANSITION',
    );
    expect(error).toMatchObject({
      message: 'Cannot move order from PLACED to DELIVERED.',
      details: { from: 'PLACED', to: 'DELIVERED', allowed: ['CANCELLED'] },
    });
    const body = { status: 'PLACED' };
    await expectRefused(customer(customerId), id, body, 409, 'INVALID_TRANSITION');
  });

  it('changes nothing after the end of an order', async () => {
    const delivered = await createAssignedOrder({ status: 'DELIVERED' });
    const cancelled = await createAssignedOrder({ status: 'CANCELLED' });

    for (const [{ id }, status] of [
      [delivered, 'CANCELLED'],
      [cancelled, 'DELIVERED'],
    ] as const) {
      const error = await expectRefused(admin, id, { status }, 409, 'INVALID_TRANSITION');
      expect(error.details).toMatchObject({ allowed: [] });
    }
  });

  it('refuses the pickup while no rider is assigned', async () => {
    const { id, riderId } = await createOfferedOrder();

    for (const user of [rider(riderId), admin]) {
      const body = { status: 'PICKED_UP' };
      const error = await expectRefused(user, id, body, 409, 'RIDER_NOT_ASSIGNED');
      expect(error.details).toEqual({ from: 'READY', to: 'PICKED_UP' });
    }
  });

  it('refuses a role that may never request the status, also for a missing order', async () => {
    const { id, customerId, riderId, restaurantId } = await createAssignedOrder();

    await expectRefused(customer(customerId), id, { status: 'READY' }, 403, 'FORBIDDEN');
    await expectRefused(staffOf(restaurantId), id, { status: 'DELIVERED' }, 403, 'FORBIDDEN');
    await expectRefused(rider(riderId), id, { status: 'CANCELLED' }, 403, 'FORBIDDEN');
    expect((await send(rider(riderId), randomUUID(), { status: 'READY' })).status).toBe(403);
  });

  it('gives the 404 of a missing order to everyone who does not see it', async () => {
    const { id } = await createAssignedOrder();
    const strangers: [AuthUser, OrderStatus][] = [
      [customer(randomUUID()), 'CANCELLED'],
      [staffOf((await createRestaurant(database)).id), 'READY'],
      [staffOf(null), 'READY'],
      [rider((await createRider(database)).id), 'PICKED_UP'],
    ];

    for (const [user, status] of strangers) {
      const foreign = await expectRefused(user, id, { status }, 404, 'NOT_FOUND');
      const missing = (await send(user, randomUUID(), { status })).body as ErrorResponse;
      expect(missing.error).toMatchObject({ code: 'NOT_FOUND', message: foreign.message });
    }
    expect((await send(admin, randomUUID(), { status: 'READY' })).status).toBe(404);
  });

  it('undoes everything when the rider has no order to release', async () => {
    const { id, riderId } = await createAssignedOrder({ status: 'PICKED_UP' });
    await database.update(riders).set({ activeOrders: 0 }).where(eq(riders.id, riderId));

    await expectRefused(rider(riderId), id, { status: 'DELIVERED' }, 500, 'INTERNAL_ERROR');
  });
});

describe('the work after the commit', () => {
  afterEach(() => jest.restoreAllMocks());

  /** Every job and every change in Redis, in the order of their start. */
  function recordWork() {
    const work: unknown[] = [];
    const jobs = testApp.app.get(JobsService, { strict: false });
    const location = testApp.app.get(LocationService, { strict: false });
    jest.spyOn(jobs, 'dispatchOrder').mockImplementation(async (id) => {
      // On another connection, so it sees only what is committed.
      work.push(['dispatch', id, (await readRows(id)).order.status]);
    });
    const record =
      (step: string) =>
      (...ids: string[]) => {
        work.push([step, ...ids]);
        return Promise.resolve();
      };
    jest.spyOn(jobs, 'matchRider').mockImplementation(record('match'));
    jest.spyOn(location, 'removeCarried').mockImplementation(record('remove'));
    return work;
  }

  it('reads the position of the rider while the order is not locked', async () => {
    const { id, riderId } = await createAssignedOrder();
    const seen: unknown[] = [];
    jest
      .spyOn(testApp.app.get(LocationService, { strict: false }), 'latestPositions')
      .mockImplementation(async (riderIds) => {
        // On another connection. NOWAIT fails if the order is locked.
        const [order] = await database
          .select({ status: orders.status })
          .from(orders)
          .where(eq(orders.id, id))
          .for('update', { noWait: true });
        seen.push([riderIds, order!.status]);
        return new Map();
      });
    await change(admin, id, 'PICKED_UP');

    expect(seen).toEqual([[[riderId], 'PICKED_UP']]);
  });

  it('dispatches an order once when it is READY', async () => {
    const { id } = await createOrder(database, { status: 'ACCEPTED' });
    const work = recordWork();
    await change(admin, id, 'READY');
    await change(admin, id, 'READY');

    expect(work).toEqual([['dispatch', id, 'READY']]);
  });

  it('does nothing when the change is refused or undone', async () => {
    const { id } = await createOrder(database, { status: 'ACCEPTED' });
    const work = recordWork();
    await expectRefused(admin, id, { status: 'DELIVERED' }, 409, 'INVALID_TRANSITION');
    jest
      .spyOn(testApp.app.get(OrdersService), 'read')
      .mockRejectedValueOnce(new Error('Test failure'));
    await expectRefused(admin, id, { status: 'READY' }, 500, 'INTERNAL_ERROR');

    expect(work).toEqual([]);
  });

  it.each([
    ['DELIVERED', 'PICKED_UP'],
    ['CANCELLED', 'READY'],
    ['CANCELLED', 'PICKED_UP'],
  ] as const)('%s after %s frees the rider for another order, once', async (to, from) => {
    const { id, riderId } = await createAssignedOrder({ status: from });
    const work = recordWork();
    await change(admin, id, to);
    await change(admin, id, to);

    expect(work).toEqual([
      ['remove', riderId, id],
      ['match', riderId],
    ]);
  });

  it('does nothing after a pickup, or when no rider carries the cancelled order', async () => {
    const assigned = await createAssignedOrder();
    const offered = await createOfferedOrder();
    const unpaid = await createUnpaidOrder(database, 11);
    const work = recordWork();
    await change(admin, assigned.id, 'PICKED_UP');
    await change(admin, offered.id, 'CANCELLED');
    await cancelUnpaid(unpaid.id);

    expect(work).toEqual([]);
  });
});

describe('the messages about a change', () => {
  afterEach(() => jest.restoreAllMocks());

  /** One for the customer and one for ops, with the id and the time of the event. */
  async function expectAnnounced(id: string, from: OrderStatus, to: OrderStatus) {
    const event = (await readRows(id)).events.at(-1)!;
    const at = event.createdAt.toISOString();
    expect(event).toMatchObject({ type: 'STATUS_CHANGED', payload: { from, to } });
    expect(await messages.about(id)).toEqual([
      {
        channel: `chan:order:${id}`,
        message: { type: 'status', event_id: event.id, status: to, at },
      },
      {
        channel: 'chan:ops',
        message: { type: 'STATUS_CHANGED', order_id: id, from, to, at },
      },
    ]);
  }

  it.each([
    ['ACCEPTED', 'READY'],
    ['READY', 'PICKED_UP'],
    ['PICKED_UP', 'DELIVERED'],
    ['READY', 'CANCELLED'],
  ] as const)('are sent once for %s to %s', async (from, to) => {
    const { id } = await createAssignedOrder({ status: from });
    await change(admin, id, to);
    await change(admin, id, to);

    await expectAnnounced(id, from, to);
  });

  it('are sent when the system cancels an order', async () => {
    const unpaid = await createUnpaidOrder(database, 11);
    const unassigned = await waitingFor(31);
    await cancelUnpaid(unpaid.id);
    await cancelUnassigned(unassigned.id);

    await expectAnnounced(unpaid.id, 'PLACED', 'CANCELLED');
    await expectAnnounced(unassigned.id, 'READY', 'CANCELLED');
  });

  it('are sent after the commit and before the job', async () => {
    const { id } = await createOrder(database, { status: 'ACCEPTED' });
    const started: string[] = [];
    let committed: OrderStatus | undefined;
    jest
      .spyOn(testApp.app.get(StatusMessages, { strict: false }), 'send')
      .mockImplementation(async () => {
        started.push('messages');
        // On another connection, so it sees only what is committed.
        committed = (await readRows(id)).order.status;
      });
    jest
      .spyOn(testApp.app.get(JobsService, { strict: false }), 'dispatchOrder')
      .mockImplementation(() => {
        started.push('job');
        return Promise.resolve();
      });
    await change(admin, id, 'READY');

    expect(started).toEqual(['messages', 'job']);
    expect(committed).toBe('READY');
  });

  it('are not sent when the change is refused or undone', async () => {
    const { id } = await createOrder(database, { status: 'ACCEPTED' });
    await expectRefused(admin, id, { status: 'DELIVERED' }, 409, 'INVALID_TRANSITION');
    jest
      .spyOn(testApp.app.get(OrdersService), 'read')
      .mockRejectedValueOnce(new Error('Test failure'));
    await expectRefused(admin, id, { status: 'READY' }, 500, 'INTERNAL_ERROR');

    expect(await messages.about(id)).toEqual([]);
  });
});

describe('cancelling', () => {
  it.each(['PLACED', 'ACCEPTED'] as const)('is open to all three roles while %s', async (from) => {
    for (const role of ['customer', 'restaurant', 'admin'] as const) {
      const { id, customerId, restaurantId } = await createOrder(database, { status: from });
      const user = { customer: customer(customerId), restaurant: staffOf(restaurantId), admin };
      const response = await change(user[role], id, 'CANCELLED');
      const { order, events } = await readRows(id);
      const reason = `CANCELLED_BY_${role.toUpperCase()}`;

      expect(response).toMatchObject({
        status: 'CANCELLED',
        payment_status: 'PENDING',
        cancel_reason: reason,
        cancelled_by: role,
      });
      expect(order.cancelledAt).toEqual(order.updatedAt);
      expect(events).toMatchObject([
        { payload: { from, to: 'CANCELLED', reason }, actorType: role, actorId: user[role].id },
      ]);
    }
  });

  it.each(['READY', 'PICKED_UP'] as const)('is only open to an admin once %s', async (status) => {
    const { id, customerId, restaurantId } = await createAssignedOrder({ status });

    for (const user of [customer(customerId), staffOf(restaurantId)]) {
      const body = { status: 'CANCELLED' };
      const error = await expectRefused(user, id, body, 409, 'CANCELLATION_NOT_ALLOWED');
      expect(error.details).toEqual({ from: status, to: 'CANCELLED' });
    }
    expect(await change(admin, id, 'CANCELLED')).toMatchObject({ status: 'CANCELLED' });
  });

  it('releases the rider, keeps the accepted offer and starts the refund', async () => {
    const { id, riderId } = await createAssignedOrder();
    const before = await readRows(id);
    const response = await change(admin, id, 'CANCELLED');
    const after = await readRows(id);

    expect(response).toMatchObject({
      payment_status: 'REFUND_PENDING',
      dispatch_status: 'ASSIGNED',
      rider_id: riderId,
    });
    expect(after.riders).toEqual([{ activeOrders: 0 }]);
    expect(after.offers).toEqual(before.offers);
  });

  it('withdraws a pending offer, also one whose time has passed', async () => {
    const open = await createOfferedOrder();
    const expired = await createOfferedOrder();
    const other = await createOfferedOrder();
    await database
      .update(offers)
      .set({ expiresAt: sql`clock_timestamp()` })
      .where(eq(offers.orderId, expired.id));

    for (const { id } of [open, expired]) {
      expect(await change(admin, id, 'CANCELLED')).toMatchObject({
        dispatch_status: 'NOT_STARTED',
      });
      const { order, offers: saved } = await readRows(id);
      expect(saved).toMatchObject([{ status: 'CANCELLED', respondedAt: order.cancelledAt }]);
    }
    expect((await readRows(other.id)).offers).toMatchObject([{ status: 'PENDING' }]);
  });

  it('saves the given reason, and keeps the first one', async () => {
    const { id, customerId } = await createOrder(database);
    const user = customer(customerId);

    const first = await change(user, id, 'CANCELLED', ' Wrong address ');
    expect(first.cancel_reason).toBe('Wrong address');
    expect((await readRows(id)).events).toMatchObject([{ payload: { reason: 'Wrong address' } }]);
    expect(await change(user, id, 'CANCELLED', 'Other')).toEqual(first);
  });

  it('uses the default for a blank reason', async () => {
    const { id } = await createOrder(database);

    expect(await change(admin, id, 'CANCELLED', ' ')).toMatchObject({
      cancel_reason: 'CANCELLED_BY_ADMIN',
    });
  });
});

describe('the body', () => {
  it.each([
    { to: 'ready' },
    { status: 'Ready', reason: 'Not used' },
    { status: null, to: 'READY' },
    { status: 'READY', to: 'CANCELLED' },
  ])('%j requests READY', async (body) => {
    const { id } = await createOrder(database, { status: 'ACCEPTED' });
    const response = await send(admin, id, body);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: 'READY', cancel_reason: null });
    expect((await readRows(id)).events[0]!.payload).toEqual({ from: 'ACCEPTED', to: 'READY' });
  });

  it.each([
    ['status', undefined],
    ['status', {}],
    ['status', { status: 'COOKING' }],
    ['status', { status: 5 }],
    ['status', { to: ['READY'] }],
    ['status', { status: 'COOKING', to: 'READY' }],
    ['reason', { status: 'CANCELLED', reason: 'x'.repeat(201) }],
    ['reason', { status: 'CANCELLED', reason: '\ud800' }],
    ['reason', { status: 'CANCELLED', reason: 5 }],
  ])('is refused because of its %s: %j', async (field, body) => {
    const { id } = await createOrder(database, { status: 'ACCEPTED' });
    const error = await expectRefused(admin, id, body, 400, 'VALIDATION_FAILED');

    const { fields } = error.details as { fields: { field: string }[] };
    expect(new Set(fields.map((problem) => problem.field))).toEqual(new Set([field]));
  });

  it('is refused if it is a list', async () => {
    const { id } = await createOrder(database, { status: 'ACCEPTED' });

    await expectRefused(admin, id, [], 400, 'VALIDATION_FAILED');
    await expectRefused(admin, id, [{ status: 'READY' }], 400, 'VALIDATION_FAILED');
  });

  it('is not read for a malformed id', async () => {
    const response = await send(admin, 'abc', { status: 'READY' });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ error: { details: { fields: [{ field: 'id' }] } } });
  });
});

describe('acceptPaid', () => {
  it('marks the order as paid and accepts it', async () => {
    const { id, customerId } = await createOrder(database);
    const change = await pay(id);
    const { order, events } = await readRows(id);

    expect(order).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'SUCCEEDED' });
    expect(order.acceptedAt).toEqual(order.updatedAt);
    const bySystem = { actorType: 'system', actorId: null, createdAt: order.updatedAt };
    expect(events).toMatchObject([
      { type: 'PAYMENT_SUCCEEDED', payload: {}, ...bySystem },
      { type: 'STATUS_CHANGED', payload: { from: 'PLACED', to: 'ACCEPTED' }, ...bySystem },
    ]);
    expect(change).toEqual({
      order,
      from: 'PLACED',
      to: 'ACCEPTED',
      eventIds: events.map((event) => event.id),
      releasedRiderId: null,
    });

    const at = order.updatedAt.toISOString();
    const response = await testApp.app.get(OrdersService).getVisible(customer(customerId), id);
    expect(response).toMatchObject({ status: 'ACCEPTED', payment_status: 'SUCCEEDED' });
    expect(response.timeline).toEqual([
      { type: 'PAYMENT_SUCCEEDED', at },
      { type: 'STATUS_CHANGED', status: 'ACCEPTED', at },
    ]);
  });

  it.each([
    { status: 'ACCEPTED', paymentStatus: 'SUCCEEDED' },
    { status: 'CANCELLED', paymentStatus: 'PENDING' },
    { status: 'PLACED', paymentStatus: 'SUCCEEDED' },
  ] as const)('refuses an order that is $status and $paymentStatus', async (state) => {
    const { id } = await createOrder(database, state);
    const before = await readRows(id);

    await expect(pay(id)).rejects.toThrow('is not waiting for a payment');
    expect(await readRows(id)).toEqual(before);
  });

  it('saves nothing if the transaction of the caller fails', async () => {
    const { id } = await createOrder(database);
    const before = await readRows(id);

    await expect(pay(id, () => Promise.reject(new Error('later')))).rejects.toThrow('later');
    expect(await readRows(id)).toEqual(before);
  });
});

describe('refundLatePayment', () => {
  const refund = (id: string) =>
    inTransaction(database, async (tx) => {
      const locked = await testApp.app.get(OrdersService).lock(tx, id);
      await testApp.app.get(OrderStatusService).refundLatePayment(tx, locked!);
    });

  it('marks a cancelled order for the refund, and nothing else', async () => {
    const { id } = await createOrder(database);
    await change(admin, id, 'CANCELLED');
    const before = await readRows(id);
    await refund(id);
    const { order, events } = await readRows(id);

    expect(order).toEqual({
      ...before.order,
      paymentStatus: 'REFUND_PENDING',
      updatedAt: order.updatedAt,
    });
    expect(order.updatedAt.getTime()).toBeGreaterThan(before.order.updatedAt.getTime());
    expect(events).toMatchObject([
      ...before.events,
      {
        type: 'PAYMENT_SUCCEEDED',
        payload: {},
        actorType: 'system',
        actorId: null,
        createdAt: order.updatedAt,
      },
    ]);
  });

  it.each([
    { status: 'PLACED', paymentStatus: 'PENDING' },
    { status: 'CANCELLED', paymentStatus: 'SUCCEEDED' },
    { status: 'CANCELLED', paymentStatus: 'REFUND_PENDING' },
    { status: 'CANCELLED', paymentStatus: 'REFUNDED' },
  ] as const)('refuses an order that is $status and $paymentStatus', async (state) => {
    const { id } = await createOrder(database, state);
    const before = await readRows(id);

    await expect(refund(id)).rejects.toThrow('is not cancelled and unpaid');
    expect(await readRows(id)).toEqual(before);
  });
});

describe('cancelUnpaid', () => {
  it('cancels an order that nobody has paid in time', async () => {
    const { id } = await createUnpaidOrder(database, 11);
    const change = await cancelUnpaid(id);
    const { order, events } = await readRows(id);

    expect(order).toMatchObject({
      status: 'CANCELLED',
      paymentStatus: 'PENDING',
      dispatchStatus: 'NOT_STARTED',
      cancelReason: 'PAYMENT_TIMEOUT',
      cancelledBy: 'system',
    });
    expect(order.cancelledAt).toEqual(order.updatedAt);
    expect(events).toMatchObject([
      {
        type: 'STATUS_CHANGED',
        payload: { from: 'PLACED', to: 'CANCELLED', reason: 'PAYMENT_TIMEOUT' },
        actorType: 'system',
        actorId: null,
        createdAt: order.updatedAt,
      },
    ]);
    expect(change).toEqual({
      order,
      from: 'PLACED',
      to: 'CANCELLED',
      eventIds: [events[0]!.id],
      releasedRiderId: null,
    });
  });

  it('keeps an order that can still be paid', async () => {
    const { id } = await createUnpaidOrder(database, 9);
    const before = await readRows(id);

    expect(await cancelUnpaid(id)).toBeUndefined();
    expect(await readRows(id)).toEqual(before);
  });

  it('does nothing for a paid, a cancelled and a missing order', async () => {
    const paid = await createUnpaidOrder(database, 11);
    await pay(paid.id);
    const cancelled = await createUnpaidOrder(database, 11);
    await change(admin, cancelled.id, 'CANCELLED');

    for (const { id } of [paid, cancelled]) {
      const before = await readRows(id);
      expect(await cancelUnpaid(id)).toBeUndefined();
      expect(await readRows(id)).toEqual(before);
    }
    expect(await cancelUnpaid(randomUUID())).toBeUndefined();
  });

  it('does nothing for an order that is READY, although the system may cancel it', async () => {
    const now = await databaseTime(database);
    const { id } = await createOrder(database, {
      status: 'READY',
      createdAt: new Date(now.getTime() - 60 * 60_000),
    });

    expect(await cancelUnpaid(id)).toBeUndefined();
    expect((await readRows(id)).order.status).toBe('READY');
  });
});

describe('cancelUnassigned', () => {
  it('does nothing for a missing, an assigned, a cancelled and a younger order', async () => {
    const riderId = (await createRider(database, { activeOrders: 1 })).id;
    const others = [
      await waitingFor(31, { riderId }),
      await waitingFor(31, { status: 'CANCELLED' }),
      await waitingFor(29),
    ];

    for (const { id } of others) {
      const before = await readRows(id);
      expect(await cancelUnassigned(id)).toBeUndefined();
      expect(await readRows(id)).toEqual(before);
    }
    expect(await cancelUnassigned(randomUUID())).toBeUndefined();
  });
});

describe('a change that waits for another change of the order', () => {
  /** Starts the work while the order is locked, then saves the changes and ends the lock. */
  async function runDuring<T>(id: string, work: () => Promise<T>, changes: string[]): Promise<T> {
    const client = await database.$client.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [id]);
      const result = work();
      await waitForLocks(database, 1);
      for (const statement of changes) await client.query(statement, [id]);
      await client.query('COMMIT');
      return await result;
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  const sendDuring = (user: AuthUser, id: string, status: OrderStatus, changes: string[]) =>
    runDuring(id, () => send(user, id, { status }), changes);

  it('does not cancel an order that is paid in the meantime', async () => {
    const { id } = await createUnpaidOrder(database, 11);
    const result = await runDuring(id, () => cancelUnpaid(id), [
      `UPDATE orders SET status = 'ACCEPTED', payment_status = 'SUCCEEDED' WHERE id = $1`,
    ]);

    expect(result).toBeUndefined();
    expect((await readRows(id)).order.status).toBe('ACCEPTED');
  });

  it('does not cancel an order that gets a rider in the meantime', async () => {
    const { id } = await waitingFor(31);
    const { id: riderId } = await createRider(database);
    const result = await runDuring(id, () => cancelUnassigned(id), [
      `UPDATE orders SET rider_id = '${riderId}', dispatch_status = 'ASSIGNED' WHERE id = $1`,
    ]);

    expect(result).toBeUndefined();
    expect((await readRows(id)).order).toMatchObject({ status: 'READY', riderId });
  });

  it('saves a later time than that change', async () => {
    const { id } = await createOrder(database, { status: 'ACCEPTED' });
    const response = await sendDuring(admin, id, 'CANCELLED', [
      `UPDATE orders SET status = 'READY', ready_at = clock_timestamp() WHERE id = $1`,
    ]);
    const { order } = await readRows(id);

    expect(response.status).toBe(200);
    expect(order.cancelledAt!.getTime()).toBeGreaterThanOrEqual(order.readyAt!.getTime());
  });

  it('does not see the order any more if it went to another rider', async () => {
    const { id, riderId } = await createOfferedOrder();
    const { id: otherId } = await createRider(database, { activeOrders: 1 });
    const response = await sendDuring(rider(riderId), id, 'PICKED_UP', [
      `UPDATE offers SET status = 'DECLINED' WHERE order_id = $1`,
      `UPDATE orders SET rider_id = '${otherId}' WHERE id = $1`,
    ]);

    expect(response.status).toBe(404);
    expect((await readRows(id)).order.status).toBe('READY');
  });
});

describe('with only one free connection', () => {
  it('checks the offer of a rider', async () => {
    const { id, riderId } = await createOfferedOrder();
    const response = await withOneConnection(database, () =>
      send(rider(riderId), id, { status: 'PICKED_UP' }),
    );

    expect(response.status).toBe(409);
  });

  it('cancels with all side effects', async () => {
    const { id } = await createAssignedOrder();
    const response = await withOneConnection(database, () =>
      send(admin, id, { status: 'CANCELLED' }),
    );

    expect(response.status).toBe(200);
  });

  it('accepts a paid order, and cancels an unpaid one', async () => {
    const paid = await createOrder(database);
    const unpaid = await createUnpaidOrder(database, 11);

    expect(await withOneConnection(database, () => pay(paid.id))).toMatchObject({ to: 'ACCEPTED' });
    expect(await withOneConnection(database, () => cancelUnpaid(unpaid.id))).toMatchObject({
      to: 'CANCELLED',
    });
  });
});
