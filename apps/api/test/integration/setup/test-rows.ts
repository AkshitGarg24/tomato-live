import { randomUUID } from 'node:crypto';
import { createLogger } from '../../../src/common/logger/logger';
import { connectDatabase, Database } from '../../../src/database/connect-database';
import { restaurants, riders, users } from '../../../src/database/schema/actors';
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
