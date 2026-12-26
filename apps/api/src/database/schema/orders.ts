import { sql } from 'drizzle-orm';
import {
  bigserial,
  check,
  doublePrecision,
  index,
  integer,
  json,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { menuItems, restaurants, riders, users } from './actors';

// Master plan §8.2. Money is stored in paise.

export const orderStatus = pgEnum('order_status', [
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
]);
export const paymentStatus = pgEnum('payment_status', [
  'PENDING',
  'SUCCEEDED',
  'REFUND_PENDING',
  'REFUNDED',
]);
export const dispatchStatus = pgEnum('dispatch_status', [
  'NOT_STARTED',
  'SEARCHING',
  'OFFERED',
  'ASSIGNED',
  'NO_RIDER_AVAILABLE',
]);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => users.id),
    restaurantId: uuid('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    // Set once, when a rider accepts, and never cleared.
    riderId: uuid('rider_id').references(() => riders.id),
    status: orderStatus('status').notNull().default('PLACED'),
    paymentStatus: paymentStatus('payment_status').notNull().default('PENDING'),
    dispatchStatus: dispatchStatus('dispatch_status').notNull().default('NOT_STARTED'),
    subtotalPaise: integer('subtotal_paise').notNull(),
    deliveryFeePaise: integer('delivery_fee_paise').notNull(),
    totalPaise: integer('total_paise').notNull(),
    currency: text('currency').notNull().default('INR'),
    pickupLat: doublePrecision('pickup_lat').notNull(),
    pickupLng: doublePrecision('pickup_lng').notNull(),
    dropoffLat: doublePrecision('dropoff_lat').notNull(),
    dropoffLng: doublePrecision('dropoff_lng').notNull(),
    dropoffAddress: text('dropoff_address'),
    notes: text('notes'),
    // Fixed at creation. The order is late after this time.
    promisedDeliveryAt: timestamp('promised_delivery_at', { withTimezone: true }).notNull(),
    delayReason: text('delay_reason'),
    dispatchAttempts: integer('dispatch_attempts').notNull().default(0),
    cancelReason: text('cancel_reason'),
    cancelledBy: text('cancelled_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    assignedAt: timestamp('assigned_at', { withTimezone: true }),
    pickedUpAt: timestamp('picked_up_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    // Every update must set it; the default is only for new orders.
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'orders_total_is_sum',
      sql`${table.totalPaise} = ${table.subtotalPaise} + ${table.deliveryFeePaise}`,
    ),
    // The fee is 0 when the client sends only a total (D17).
    check(
      'orders_amounts_range',
      sql`${table.subtotalPaise} > 0 AND ${table.deliveryFeePaise} >= 0`,
    ),
    check(
      'orders_picked_up_has_rider',
      sql`${table.status} NOT IN ('PICKED_UP', 'DELIVERED') OR ${table.riderId} IS NOT NULL`,
    ),
    index('orders_status').on(table.status),
    // Drizzle writes NULLS LAST by default. Postgres cannot use that for ORDER BY created_at DESC.
    index('orders_customer_newest').on(table.customerId, table.createdAt.desc().nullsFirst()),
    index('orders_restaurant_newest').on(table.restaurantId, table.createdAt.desc().nullsFirst()),
    index('orders_rider_newest').on(table.riderId, table.createdAt.desc().nullsFirst()),
    index('orders_newest').on(table.createdAt.desc().nullsFirst()),
    index('orders_restaurant_status').on(table.restaurantId, table.status),
    index('orders_active_per_rider')
      .on(table.riderId)
      .where(sql`${table.status} IN ('READY', 'PICKED_UP')`),
    // Orders that wait for a rider, oldest first.
    index('orders_waiting')
      .on(table.readyAt)
      .where(sql`${table.status} = 'READY' AND ${table.riderId} IS NULL`),
    index('orders_refund_pending')
      .on(table.id)
      .where(sql`${table.paymentStatus} = 'REFUND_PENDING'`),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    // Null for an item that the client described by name and price.
    menuItemId: uuid('menu_item_id').references(() => menuItems.id),
    // Copied from the menu, so that later menu changes do not change old orders.
    name: text('name').notNull(),
    unitPricePaise: integer('unit_price_paise').notNull(),
    quantity: integer('quantity').notNull(),
    // The line number within the order, from 1. Rows have no order of their own.
    position: integer('position').notNull(),
  },
  (table) => [
    check('order_items_price_positive', sql`${table.unitPricePaise} > 0`),
    check('order_items_quantity_positive', sql`${table.quantity} > 0`),
    check('order_items_position_positive', sql`${table.position} > 0`),
    // Also the index for reading the lines of an order.
    unique('order_items_order_position').on(table.orderId, table.position),
  ],
);

/** The timeline of an order. Each row is written in the same transaction as the change itself. */
export const orderEvents = pgTable(
  'order_events',
  {
    // Increasing numbers: the tracking stream continues after the last id a client received.
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    // Free text, because later sections add types.
    type: text('type').notNull(),
    payload: jsonb('payload').notNull().default({}),
    actorType: text('actor_type', {
      enum: ['customer', 'restaurant', 'rider', 'admin', 'system'],
    }).notNull(),
    // Null for the system.
    actorId: text('actor_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'order_events_actor_type',
      sql`${table.actorType} IN ('customer', 'restaurant', 'rider', 'admin', 'system')`,
    ),
    index('order_events_order').on(table.orderId, table.id),
  ],
);

/** One row per "create order" request with an Idempotency-Key. */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    // Null until the order exists: the key is inserted first (§9.5).
    responseStatus: integer('response_status'),
    // json keeps the order of the keys, jsonb does not. A replay must return the same body.
    responseBody: json('response_body'),
    orderId: uuid('order_id').references(() => orders.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.key] }),
    index('idempotency_keys_created').on(table.createdAt),
  ],
);
