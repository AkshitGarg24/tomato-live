import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { orders } from './orders';

// Master plan §8.2 and §15.

/** Every verified message from the payment provider. */
export const webhookEvents = pgTable(
  'webhook_events',
  {
    // The provider's event id. As the primary key, it stops an event from being processed twice.
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    // The "t" value of the signature.
    signatureTimestamp: timestamp('signature_timestamp', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    // Both are set at the end of the transaction that inserts the event.
    processedAt: timestamp('processed_at', { withTimezone: true }),
    result: text('result', { enum: ['processed', 'ignored'] }),
  },
  (table) => [check('webhook_events_result', sql`${table.result} IN ('processed', 'ignored')`)],
);

export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    providerEventId: text('provider_event_id')
      .notNull()
      .unique()
      .references(() => webhookEvents.id),
    amountPaise: integer('amount_paise').notNull(),
    // True when the amount is not the order's total. The order still counts as paid (D26).
    amountMismatch: boolean('amount_mismatch').notNull(),
    // DUPLICATE_PAYMENT: a second payment for an order that was already paid.
    status: text('status', { enum: ['SUCCEEDED', 'DUPLICATE_PAYMENT'] }).notNull(),
    raw: jsonb('raw').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('payments_status', sql`${table.status} IN ('SUCCEEDED', 'DUPLICATE_PAYMENT')`),
    index('payments_order').on(table.orderId),
    uniqueIndex('payments_one_succeeded_per_order')
      .on(table.orderId)
      .where(sql`${table.status} = 'SUCCEEDED'`),
  ],
);
