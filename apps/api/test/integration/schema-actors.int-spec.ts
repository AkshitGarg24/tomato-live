import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { createLogger } from '../../src/common/logger/logger';
import { connectDatabase, Database } from '../../src/database/connect-database';
import { menuItems, restaurants, riders, users } from '../../src/database/schema/actors';
import { createTestDatabase } from './setup/test-database';

let database: Database;

beforeAll(async () => {
  const logger = createLogger({ write: () => undefined });
  database = await connectDatabase(await createTestDatabase(), logger);
});
afterAll(() => database.$client.end());

type Role = (typeof users.$inferInsert)['role'];

async function createUser(role: Role) {
  const values = { email: `${randomUUID()}@example.com`, name: 'Test user', role };
  const [user] = await database.insert(users).values(values).returning();
  return user!;
}

async function createRestaurant() {
  const owner = await createUser('restaurant');
  const [restaurant] = await database
    .insert(restaurants)
    .values(restaurantOf(owner.id))
    .returning();
  return restaurant!;
}

const restaurantOf = (ownerUserId: string) => ({
  ownerUserId,
  name: 'Test restaurant',
  lat: 12.97,
  lng: 77.59,
  isOpen: true,
});

/** Checks that Postgres itself rejects the query, and which rule rejected it. */
async function expectRejected(query: PromiseLike<unknown>, constraint: string): Promise<void> {
  await expect(query).rejects.toMatchObject({ cause: { constraint } });
}

describe('users', () => {
  it('fills in the defaults', async () => {
    expect(await createUser('customer')).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      passwordHash: null,
      defaultLat: null,
      defaultLng: null,
      isEval: false,
      createdAt: expect.any(Date) as Date,
    });
  });

  it('rejects a second user with the same email', async () => {
    const { email } = await createUser('customer');
    const copy = database.insert(users).values({ email, name: 'Copy', role: 'rider' });

    await expectRejected(copy, 'users_email_unique');
  });

  it('rejects an unknown role', async () => {
    await expect(createUser('chef' as Role)).rejects.toMatchObject({
      cause: { message: 'invalid input value for enum user_role: "chef"' },
    });
  });
});

describe('restaurants', () => {
  it('fills in the defaults', async () => {
    expect(await createRestaurant()).toMatchObject({ avgPrepMinutes: 15 });
  });

  it('rejects a second restaurant of one owner', async () => {
    const { ownerUserId } = await createRestaurant();
    const second = database.insert(restaurants).values(restaurantOf(ownerUserId));

    await expectRejected(second, 'restaurants_owner_user_id_unique');
  });

  it('keeps an owner who still has a restaurant', async () => {
    const { ownerUserId } = await createRestaurant();
    const deletion = database.delete(users).where(eq(users.id, ownerUserId));

    await expectRejected(deletion, 'restaurants_owner_user_id_users_id_fk');
  });
});

describe('menu_items', () => {
  const addItem = async (pricePaise: number) => {
    const { id: restaurantId } = await createRestaurant();
    return database
      .insert(menuItems)
      .values({ restaurantId, name: 'Dosa', pricePaise, isAvailable: true });
  };

  it('accepts a price of 1 paisa and rejects 0', async () => {
    await addItem(1);
    await expectRejected(addItem(0), 'menu_items_price_positive');
  });
});

describe('riders', () => {
  type Load = Pick<typeof riders.$inferInsert, 'capacity' | 'activeOrders'>;

  const createRider = async (load: Load = {}) => {
    const { id } = await createUser('rider');
    const [rider] = await database
      .insert(riders)
      .values({ id, ...load })
      .returning();
    return rider!;
  };

  it('fills in the defaults', async () => {
    expect(await createRider()).toMatchObject({ capacity: 2, activeOrders: 0, vehicle: 'bike' });
  });

  it('accepts the smallest and largest capacity, and a full rider', async () => {
    await createRider({ capacity: 1 });
    await createRider({ capacity: 5, activeOrders: 5 });
  });

  it.each([0, 6])('rejects a capacity of %i', async (capacity) => {
    await expectRejected(createRider({ capacity }), 'riders_capacity_range');
  });

  it.each([-1, 3])('rejects %i active orders for a capacity of 2', async (activeOrders) => {
    const { id } = await createRider({ capacity: 2 });
    const update = database.update(riders).set({ activeOrders }).where(eq(riders.id, id));

    await expectRejected(update, 'riders_active_orders_range');
  });

  it('rejects a rider without a user', async () => {
    const orphan = database.insert(riders).values({ id: randomUUID() });

    await expectRejected(orphan, 'riders_id_users_id_fk');
  });
});
