import { sql } from 'drizzle-orm';
import { index, integer, pgEnum, pgTable, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { riders } from './actors';
import { orders } from './orders';

// Master plan §8.2 and §12.

export const offerStatus = pgEnum('offer_status', [
  'PENDING',
  'ACCEPTED',
  'DECLINED',
  'EXPIRED',
  'CANCELLED',
]);

/** An order offered to one rider. The unique indexes below prevent double assignment. */
export const offers = pgTable(
  'offers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    riderId: uuid('rider_id')
      .notNull()
      .references(() => riders.id),
    status: offerStatus('status').notNull(),
    // 1 for the first rider who gets this order, then 2, 3, …
    attemptNo: integer('attempt_no').notNull(),
    // From the rider to the restaurant.
    distanceM: integer('distance_m').notNull(),
    // No defaults: the insert must set both from clock_timestamp(). now() is the start of the
    // transaction, and a transaction that waited for a lock would shorten the rider's 30 seconds.
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('offers_one_pending_per_order')
      .on(table.orderId)
      .where(sql`${table.status} = 'PENDING'`),
    uniqueIndex('offers_one_accepted_per_order')
      .on(table.orderId)
      .where(sql`${table.status} = 'ACCEPTED'`),
    // Stricter than the capacity: a rider gets one offer at a time (D5).
    uniqueIndex('offers_one_pending_per_rider')
      .on(table.riderId)
      .where(sql`${table.status} = 'PENDING'`),
    index('offers_pending_expiry')
      .on(table.expiresAt)
      .where(sql`${table.status} = 'PENDING'`),
    index('offers_order_rider').on(table.orderId, table.riderId),
  ],
);
