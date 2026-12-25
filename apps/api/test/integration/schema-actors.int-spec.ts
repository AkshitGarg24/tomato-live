import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Database } from '../../src/database/connect-database';
import { menuItems, restaurants, riders, users } from '../../src/database/schema/actors';
import {
  connectTestDatabase,
  createRestaurant,
  createRider,
  createUser,
  expectRejected,
  restaurantOf,
  Role,
} from './setup/test-rows';

let database: Database;

beforeAll(async () => {
  database = await connectTestDatabase();
});
afterAll(() => database.$client.end());

describe('users', () => {
  it('fills in the defaults', async () => {
    expect(await createUser(database, 'customer')).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      passwordHash: null,
      defaultLat: null,
      defaultLng: null,
      isEval: false,
      createdAt: expect.any(Date) as Date,
    });
  });

  it('rejects a second user with the same email', async () => {
    const { email } = await createUser(database, 'customer');
    const copy = database.insert(users).values({ email, name: 'Copy', role: 'rider' });

    await expectRejected(copy, 'users_email_unique');
  });

  it('rejects an email with capital letters', async () => {
    const user = { email: 'Asha@example.com', name: 'Asha', role: 'customer' } as const;

    await expectRejected(database.insert(users).values(user), 'users_email_lowercase');
  });

  it('rejects an unknown role', async () => {
    await expect(createUser(database, 'chef' as Role)).rejects.toMatchObject({
      cause: { message: 'invalid input value for enum user_role: "chef"' },
    });
  });
});

describe('restaurants', () => {
  it('fills in the defaults', async () => {
    expect(await createRestaurant(database)).toMatchObject({ avgPrepMinutes: 15 });
  });

  it('rejects a second restaurant of one owner', async () => {
    const { ownerUserId } = await createRestaurant(database);
    const second = database.insert(restaurants).values(restaurantOf(ownerUserId));

    await expectRejected(second, 'restaurants_owner_user_id_unique');
  });

  it('keeps an owner who still has a restaurant', async () => {
    const { ownerUserId } = await createRestaurant(database);
    const deletion = database.delete(users).where(eq(users.id, ownerUserId));

    await expectRejected(deletion, 'restaurants_owner_user_id_users_id_fk');
  });
});

describe('menu_items', () => {
  const addItem = async (pricePaise: number) => {
    const { id: restaurantId } = await createRestaurant(database);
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
  it('fills in the defaults', async () => {
    expect(await createRider(database)).toMatchObject({
      capacity: 2,
      activeOrders: 0,
      vehicle: 'bike',
    });
  });

  it('accepts the smallest and largest capacity, and a full rider', async () => {
    await createRider(database, { capacity: 1 });
    await createRider(database, { capacity: 5, activeOrders: 5 });
  });

  it.each([0, 6])('rejects a capacity of %i', async (capacity) => {
    await expectRejected(createRider(database, { capacity }), 'riders_capacity_range');
  });

  it.each([-1, 3])('rejects %i active orders for a capacity of 2', async (activeOrders) => {
    const { id } = await createRider(database, { capacity: 2 });
    const update = database.update(riders).set({ activeOrders }).where(eq(riders.id, id));

    await expectRejected(update, 'riders_active_orders_range');
  });

  it('rejects a rider without a user', async () => {
    const orphan = database.insert(riders).values({ id: randomUUID() });

    await expectRejected(orphan, 'riders_id_users_id_fk');
  });
});
