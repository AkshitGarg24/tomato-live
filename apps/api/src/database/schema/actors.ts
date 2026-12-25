import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

// Master plan §8.2. After a change here, run "npm run db:generate" to write the migration.

export const userRole = pgEnum('user_role', ['customer', 'restaurant', 'rider', 'admin']);

/** Every login. Riders and restaurants have a second row in their own table. */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull().unique(),
    // Null for users created by the eval hook: they only get a token.
    passwordHash: text('password_hash'),
    name: text('name').notNull(),
    role: userRole('role').notNull(),
    // A customer's default delivery address.
    defaultLat: doublePrecision('default_lat'),
    defaultLng: doublePrecision('default_lng'),
    isEval: boolean('is_eval').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Otherwise one person could register twice, as A@x.com and a@x.com (D38).
    check('users_email_lowercase', sql`${table.email} = lower(${table.email})`),
  ],
);

export const restaurants = pgTable('restaurants', {
  id: uuid('id').primaryKey().defaultRandom(),
  // Unique: the owner's token holds only one restaurant (D35).
  ownerUserId: uuid('owner_user_id')
    .notNull()
    .unique()
    .references(() => users.id),
  name: text('name').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  avgPrepMinutes: integer('avg_prep_minutes').notNull().default(15),
  isOpen: boolean('is_open').notNull(),
});

export const menuItems = pgTable(
  'menu_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    restaurantId: uuid('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    name: text('name').notNull(),
    pricePaise: integer('price_paise').notNull(),
    isAvailable: boolean('is_available').notNull(),
  },
  (table) => [
    check('menu_items_price_positive', sql`${table.pricePaise} > 0`),
    index('menu_items_restaurant').on(table.restaurantId),
  ],
);

export const riders = pgTable(
  'riders',
  {
    // No default: a rider's id is the id of the user (D1).
    id: uuid('id')
      .primaryKey()
      .references(() => users.id),
    capacity: integer('capacity').notNull().default(2),
    // Changed only when an order is accepted, delivered, or cancelled after its assignment.
    activeOrders: integer('active_orders').notNull().default(0),
    vehicle: text('vehicle').notNull().default('bike'),
  },
  (table) => [
    check('riders_capacity_range', sql`${table.capacity} BETWEEN 1 AND 5`),
    // The last protection against giving a rider too many orders.
    check(
      'riders_active_orders_range',
      sql`${table.activeOrders} >= 0 AND ${table.activeOrders} <= ${table.capacity}`,
    ),
  ],
);
