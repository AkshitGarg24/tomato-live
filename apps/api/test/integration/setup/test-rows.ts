import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import { createLogger } from '../../../src/common/logger/logger';
import { connectDatabase, Database } from '../../../src/database/connect-database';
import { databaseTime } from '../../../src/database/database-time';
import { menuItems, restaurants, riders, users } from '../../../src/database/schema/actors';
import { offers } from '../../../src/database/schema/offers';
import { orders } from '../../../src/database/schema/orders';
import { createTestDatabase } from './test-database';

// Valid rows for tests of the tables. Each function also creates the rows that its row refers to.

export async function connectTestDatabase(): Promise<Database> {
  return connectDatabase(await createTestDatabase(), createLogger({ write: () => undefined }));
}

export type Role = (typeof users.$inferInsert)['role'];

export async function createUser(database: Database, role: Role) {
  const values = { email: `${randomUUID()}@example.com`, name: 'Test user', role };
  const [user] = await database.insert(users).values(values).returning();
  return user!;
}

export const restaurantOf = (ownerUserId: string) => ({
  ownerUserId,
  name: 'Test restaurant',
  lat: 12.97,
  lng: 77.59,
  isOpen: true,
});

export async function createRestaurant(database: Database) {
  const owner = await createUser(database, 'restaurant');
  const [restaurant] = await database
    .insert(restaurants)
    .values(restaurantOf(owner.id))
    .returning();
  return restaurant!;
}

export async function createMenuItem(
  database: Database,
  restaurantId: string,
  changes: Partial<typeof menuItems.$inferInsert> = {},
) {
  const values = { restaurantId, name: 'Dosa', pricePaise: 19_900, isAvailable: true };
  const [item] = await database
    .insert(menuItems)
    .values({ ...values, ...changes })
    .returning();
  return item!;
}

type Load = Pick<typeof riders.$inferInsert, 'capacity' | 'activeOrders'>;

export async function createRider(database: Database, load: Load = {}) {
  const { id } = await createUser(database, 'rider');
  const [rider] = await database
    .insert(riders)
    .values({ id, ...load })
    .returning();
  return rider!;
}

export async function createOrder(
  database: Database,
  changes: Partial<typeof orders.$inferInsert> = {},
) {
  const customer = await createUser(database, 'customer');
  const restaurant = await createRestaurant(database);
  const [order] = await database
    .insert(orders)
    .values({
      customerId: customer.id,
      restaurantId: restaurant.id,
      subtotalPaise: 39_800,
      deliveryFeePaise: 4_000,
      totalPaise: 43_800,
      pickupLat: restaurant.lat,
      pickupLng: restaurant.lng,
      dropoffLat: 12.98,
      dropoffLng: 77.6,
      promisedDeliveryAt: new Date('2026-12-21T09:00:00Z'),
      ...changes,
    })
    .returning();
  return order!;
}

/** An order that was created this many minutes ago, by the clock of Postgres. */
export async function createUnpaidOrder(database: Database, minutes: number) {
  const now = await databaseTime(database);
  return createOrder(database, { createdAt: new Date(now.getTime() - minutes * 60_000) });
}

type OfferStatus = (typeof offers.$inferInsert)['status'];

export const offerOf = (orderId: string, riderId: string, status: OfferStatus = 'PENDING') => ({
  orderId,
  riderId,
  status,
  attemptNo: 1,
  distanceM: 850,
  createdAt: sql`clock_timestamp()`,
  expiresAt: sql`clock_timestamp() + interval '30 seconds'`,
});

/**
 * Runs the work while all other connections are in use. A transaction that needs a second connection
 * then fails every time. Under load, such transactions would all wait for each other.
 */
export async function withOneConnection<T>(
  { $client: pool }: Database,
  work: () => PromiseLike<T>,
): Promise<T> {
  const others = await Promise.all(
    Array.from({ length: pool.options.max - 1 }, () => pool.connect()),
  );
  try {
    return await work();
  } finally {
    others.forEach((client) => client.release());
  }
}

/** Waits until this many queries on this database are waiting for a lock. */
export async function waitForLocks(database: Database, count: number): Promise<void> {
  const deadline = performance.now() + 4_000;
  const isWaiting = sql`datname = current_database() AND wait_event_type = 'Lock'`;
  while ((await database.$count(sql`pg_stat_activity`, isWaiting)) < count) {
    // Before the lock limit of 5 seconds ends the waiting queries.
    if (performance.now() > deadline) throw new Error('Waited too long');
    await sleep(20);
  }
}

/** Checks that Postgres itself rejects the query, and which rule rejected it. */
export async function expectRejected(
  query: PromiseLike<unknown>,
  constraint: string,
): Promise<void> {
  await expect(query).rejects.toMatchObject({ cause: { constraint } });
}

/** Checks that Postgres rejects the query because this column has no value. */
export async function expectMissing(query: PromiseLike<unknown>, column: string): Promise<void> {
  await expect(query).rejects.toMatchObject({ cause: { code: '23502', column } });
}
