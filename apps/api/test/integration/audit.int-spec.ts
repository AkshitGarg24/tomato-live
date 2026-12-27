import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import type { Database } from '../../src/database/connect-database';
import { riders } from '../../src/database/schema/actors';
import { offers } from '../../src/database/schema/offers';
import { idempotencyKeys } from '../../src/database/schema/orders';
import { payments, webhookEvents } from '../../src/database/schema/payments';
import {
  AUDIT_CHECKS,
  type AuditCheckName,
  type AuditResponse,
} from '../../src/modules/admin/audit.dto';
import { admin, customer, rider, staffOf } from '../support/callers';
import { bearerOf } from '../support/event-stream';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, TestApp } from '../support/test-app';
import { connectTestDatabase, createOrder, createRider, offerOf } from './setup/test-rows';

let testApp: TestApp;
let database: Database;

beforeAll(async () => {
  database = await connectTestDatabase();
  testApp = await createTestApp([], {}, { ...fakeStores(), database });
  // Without the rules of the tables, which would refuse the broken rows of these tests.
  await database.execute(sql`
    DROP INDEX offers_one_accepted_per_order, offers_one_pending_per_order;
    ALTER TABLE riders DROP CONSTRAINT riders_active_orders_range;
    ALTER TABLE orders DROP CONSTRAINT orders_picked_up_has_rider;
    ALTER TABLE payments DROP CONSTRAINT payments_provider_event_id_unique;
  `);
});
afterEach(() => database.execute(sql`TRUNCATE users, webhook_events CASCADE`));
afterAll(() => testApp.app.close());

const get = (user?: AuthUser) => {
  const sent = request(testApp.app.getHttpServer()).get('/api/admin/audit');
  return user ? sent.set('Authorization', bearerOf(testApp.app, user)) : sent;
};

/** The failed checks with their number of violations. */
async function failures() {
  const { ok, checks } = (await get(admin).expect(200)).body as AuditResponse;
  const failed = checks.filter((check) => !check.ok);
  expect(ok).toBe(failed.length === 0);
  return Object.fromEntries(failed.map(({ name, violations }) => [name, violations]));
}

type Changes = NonNullable<Parameters<typeof createOrder>[1]>;

/** An order that a rider has accepted, with a correct counter. */
async function createAssigned(changes: Changes = {}) {
  const { status = 'READY' } = changes;
  const isCarried = status === 'READY' || status === 'PICKED_UP';
  const { id: riderId } = await createRider(database, { activeOrders: isCarried ? 1 : 0 });
  const order = await createOrder(database, { status, riderId, ...changes });
  await database.insert(offers).values(accepted(order.id, riderId));
  return { order, riderId };
}

const accepted = (orderId: string, riderId: string) => ({
  ...offerOf(orderId, riderId, 'ACCEPTED'),
  respondedAt: sql`clock_timestamp()`,
});

const eventOf = (id: string) => ({
  id,
  type: 'payment.succeeded',
  signatureTimestamp: new Date(),
  processedAt: new Date(),
  result: 'processed' as const,
});

const paymentOf = (orderId: string, providerEventId: string) => ({
  orderId,
  providerEventId,
  amountPaise: 43_800,
  amountMismatch: false,
  raw: {},
});

const keyOf = (userId: string, orderId: string | null, answeredId = orderId) => ({
  userId,
  key: randomUUID(),
  requestHash: 'hash',
  responseStatus: 201,
  responseBody: { id: answeredId },
  orderId,
});

describe('GET /api/admin/audit', () => {
  it('needs an admin', async () => {
    await get().expect(401);
    for (const user of [customer(randomUUID()), rider(randomUUID()), staffOf(randomUUID())]) {
      expect((await get(user).expect(403)).body).toMatchObject({ error: { code: 'FORBIDDEN' } });
    }
  });

  it('passes all checks without any data', async () => {
    expect((await get(admin).expect(200)).body).toEqual({
      ok: true,
      checked_at: expect.any(String) as string,
      checks: AUDIT_CHECKS.map((name) => ({ name, ok: true, violations: 0 })),
    });
  });

  it('passes with correct orders in every status', async () => {
    const placed = await createOrder(database);
    await createOrder(database, { status: 'ACCEPTED' });
    const waiting = await createOrder(database, { status: 'READY' });
    const { id: free } = await createRider(database);
    await database
      .insert(offers)
      .values([offerOf(waiting.id, free, 'EXPIRED'), offerOf(waiting.id, free)]);
    await createAssigned();
    await createAssigned({ status: 'PICKED_UP' });
    const { order } = await createAssigned({ status: 'DELIVERED' });
    // Keeps its rider and the accepted offer.
    await createAssigned({ status: 'CANCELLED' });

    await database.insert(idempotencyKeys).values(keyOf(placed.customerId, placed.id));
    // The second one is a DUPLICATE_PAYMENT. The third has no payment, because its order is unknown.
    const unknown = { ...eventOf('evt_3'), result: 'ignored' as const };
    await database.insert(webhookEvents).values([eventOf('evt_1'), eventOf('evt_2'), unknown]);
    await database.insert(payments).values([
      { ...paymentOf(order.id, 'evt_1'), status: 'SUCCEEDED' },
      { ...paymentOf(order.id, 'evt_2'), status: 'DUPLICATE_PAYMENT' },
    ]);

    expect(await failures()).toEqual({});
  });

  const cases: [string, () => Promise<unknown>, Partial<Record<AuditCheckName, number>>][] = [
    [
      'two riders who accepted the same order',
      async () => {
        const { order } = await createAssigned();
        const { id } = await createRider(database);
        await database.insert(offers).values(accepted(order.id, id));
      },
      { no_double_assignment: 1, rider_matches_accepted_offer: 1 },
    ],
    [
      'a rider without an accepted offer',
      async () => {
        const { order } = await createAssigned();
        await database.delete(offers).where(eq(offers.orderId, order.id));
      },
      { rider_matches_accepted_offer: 1 },
    ],
    [
      'an accepted offer of an order without a rider',
      async () => {
        const order = await createOrder(database, { status: 'READY' });
        const { id } = await createRider(database);
        await database.insert(offers).values(accepted(order.id, id));
      },
      { rider_matches_accepted_offer: 1 },
    ],
    [
      'a counter above the capacity',
      () => createRider(database, { capacity: 1, activeOrders: 2 }),
      { no_rider_over_capacity: 1, rider_load_is_correct: 1 },
    ],
    [
      'more orders than the capacity, hidden by the counter',
      async () => {
        const { riderId } = await createAssigned();
        await database.update(riders).set({ capacity: 1 }).where(eq(riders.id, riderId));
        const order = await createOrder(database, { status: 'PICKED_UP', riderId });
        await database.insert(offers).values(accepted(order.id, riderId));
      },
      { no_rider_over_capacity_recounted: 1, rider_load_is_correct: 1 },
    ],
    [
      'counters that were not lowered',
      async () => {
        await createRider(database, { activeOrders: 1 });
        await createRider(database, { activeOrders: 2 });
      },
      { rider_load_is_correct: 2 },
    ],
    [
      'two open offers for one order',
      async () => {
        const order = await createOrder(database, { status: 'READY' });
        for (const { id } of [await createRider(database), await createRider(database)]) {
          await database.insert(offers).values(offerOf(order.id, id));
        }
      },
      { one_pending_offer_per_order: 1 },
    ],
    [
      'an accept exactly at the end of the offer, and one without a time',
      async () => {
        const { order } = await createAssigned();
        const { order: other } = await createAssigned();
        const change = (orderId: string, respondedAt: unknown) =>
          database.execute(
            sql`UPDATE offers SET responded_at = ${respondedAt} WHERE order_id = ${orderId}`,
          );
        await change(order.id, sql`expires_at`);
        await change(other.id, null);
      },
      { no_late_accept: 2 },
    ],
    [
      'keys without an order, or with the answer of another one',
      async () => {
        const { id, customerId } = await createOrder(database);
        await database
          .insert(idempotencyKeys)
          .values([keyOf(customerId, null), keyOf(customerId, id, randomUUID())]);
      },
      { one_order_per_idempotency_key: 2 },
    ],
    [
      'a delivered order without a rider',
      () => createOrder(database, { status: 'DELIVERED' }),
      { delivered_orders_have_a_rider: 1 },
    ],
    [
      'an event with two payments, and one without any',
      async () => {
        const [first, second] = [await createOrder(database), await createOrder(database)];
        await database.insert(webhookEvents).values([eventOf('evt_1'), eventOf('evt_2')]);
        await database.insert(payments).values([
          { ...paymentOf(first.id, 'evt_1'), status: 'SUCCEEDED' },
          { ...paymentOf(second.id, 'evt_1'), status: 'SUCCEEDED' },
        ]);
      },
      { webhook_events_processed_once: 2 },
    ],
  ];

  it.each(cases)('finds %s', async (_, create, expected) => {
    await create();
    expect(await failures()).toEqual(expected);
  });

  it('has a broken case for every check', () => {
    const found = new Set(cases.flatMap(([, , expected]) => Object.keys(expected)));
    expect([...found].sort()).toEqual([...AUDIT_CHECKS].sort());
  });
});
