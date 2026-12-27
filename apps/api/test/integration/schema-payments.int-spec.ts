import { randomUUID } from 'node:crypto';
import { Database } from '../../src/database/connect-database';
import { payments, webhookEvents } from '../../src/database/schema/payments';
import { supportInteractions } from '../../src/database/schema/support';
import { connectTestDatabase, createOrder, createUser, expectRejected } from './setup/test-rows';

let database: Database;

beforeAll(async () => {
  database = await connectTestDatabase();
});
afterAll(() => database.$client.end());

const addEvent = (changes: Partial<typeof webhookEvents.$inferInsert> = {}) =>
  database
    .insert(webhookEvents)
    .values({
      id: `evt_${randomUUID()}`,
      type: 'payment.succeeded',
      signatureTimestamp: new Date(1_766_300_000_000),
      ...changes,
    })
    .returning();

async function createEvent() {
  const [event] = await addEvent();
  return event!;
}

type PaymentStatus = (typeof payments.$inferInsert)['status'];

const addPayment = (
  orderId: string,
  providerEventId: string,
  status: PaymentStatus = 'SUCCEEDED',
) =>
  database.insert(payments).values({
    orderId,
    providerEventId,
    amountPaise: 43_800,
    amountMismatch: false,
    status,
    raw: { id: providerEventId },
  });

describe('webhook_events', () => {
  it('accepts an event before its result is known', async () => {
    expect(await createEvent()).toMatchObject({
      signatureTimestamp: new Date(1_766_300_000_000),
      receivedAt: expect.any(Date) as Date,
      processedAt: null,
      result: null,
    });
  });

  it('rejects the same event twice', async () => {
    const { id } = await createEvent();

    await expectRejected(addEvent({ id }), 'webhook_events_pkey');
  });

  it('rejects an unknown result', async () => {
    await addEvent({ result: 'processed' });
    await addEvent({ result: 'ignored' });

    await expectRejected(addEvent({ result: 'done' as 'ignored' }), 'webhook_events_result');
  });
});

describe('payments', () => {
  it('rejects two payments for one event', async () => {
    const event = await createEvent();
    await addPayment((await createOrder(database)).id, event.id);
    const second = addPayment((await createOrder(database)).id, event.id);

    await expectRejected(second, 'payments_provider_event_id_unique');
  });

  it('accepts one successful payment per order, and any number of duplicates', async () => {
    const { id } = await createOrder(database);
    await addPayment(id, (await createEvent()).id);
    await addPayment(id, (await createEvent()).id, 'DUPLICATE_PAYMENT');
    await addPayment(id, (await createEvent()).id, 'DUPLICATE_PAYMENT');
    const second = addPayment(id, (await createEvent()).id);

    await expectRejected(second, 'payments_one_succeeded_per_order');
  });

  it('rejects an unknown status', async () => {
    const { id } = await createOrder(database);
    const payment = addPayment(id, (await createEvent()).id, 'PAID' as PaymentStatus);

    await expectRejected(payment, 'payments_status');
  });

  it('rejects a payment without an event', async () => {
    const { id } = await createOrder(database);

    await expectRejected(
      addPayment(id, 'evt_unknown'),
      'payments_provider_event_id_webhook_events_id_fk',
    );
  });

  it('rejects a payment for an unknown order', async () => {
    const payment = addPayment(randomUUID(), (await createEvent()).id);

    await expectRejected(payment, 'payments_order_id_orders_id_fk');
  });
});

describe('support_interactions', () => {
  const addInteraction = async (changes: Partial<typeof supportInteractions.$inferInsert> = {}) => {
    const { id: userId } = await createUser(database, 'customer');
    return database
      .insert(supportInteractions)
      .values({
        userId,
        question: 'Where is my order?',
        answer: 'You have no order yet.',
        mode: 'llm',
        toolsCalled: [],
        latencyMs: 900,
        ...changes,
      })
      .returning();
  };

  it('accepts a question without an order', async () => {
    expect(await addInteraction()).toMatchObject([{ orderId: null, fallbackReason: null }]);
  });

  it.each(['NO_API_KEY', 'LLM_ERROR', 'GUARD_REJECTED', 'NO_ORDER'] as const)(
    'accepts the fallback reason %s',
    async (fallbackReason) => {
      await addInteraction({ mode: 'fallback', fallbackReason });
    },
  );

  it('rejects an unknown mode and an unknown fallback reason', async () => {
    await expectRejected(addInteraction({ mode: 'human' as 'llm' }), 'support_interactions_mode');
    await expectRejected(
      addInteraction({ mode: 'fallback', fallbackReason: 'TIMEOUT' as 'LLM_ERROR' }),
      'support_interactions_fallback_reason',
    );
  });

  it('rejects a fallback without a reason, and a model answer with one', async () => {
    const rule = 'support_interactions_reason_only_for_fallback';

    await expectRejected(addInteraction({ mode: 'fallback' }), rule);
    await expectRejected(addInteraction({ mode: 'llm', fallbackReason: 'LLM_ERROR' }), rule);
  });
});
