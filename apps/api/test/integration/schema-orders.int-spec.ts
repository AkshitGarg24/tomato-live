import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { Database } from '../../src/database/connect-database';
import { menuItems } from '../../src/database/schema/actors';
import { idempotencyKeys, orderEvents, orderItems, orders } from '../../src/database/schema/orders';
import {
  connectTestDatabase,
  createOrder,
  createRider,
  createUser,
  expectMissing,
  expectRejected,
} from './setup/test-rows';

let database: Database;

beforeAll(async () => {
  database = await connectTestDatabase();
});
afterAll(() => database.$client.end());

describe('orders', () => {
  it('fills in the defaults', async () => {
    expect(await createOrder(database)).toMatchObject({
      riderId: null,
      status: 'PLACED',
      paymentStatus: 'PENDING',
      dispatchStatus: 'NOT_STARTED',
      currency: 'INR',
      dispatchAttempts: 0,
      createdAt: expect.any(Date) as Date,
      acceptedAt: null,
      updatedAt: expect.any(Date) as Date,
    });
  });

  it.each([43_799, 43_801])('rejects a total of %i for 39800 + 4000', async (totalPaise) => {
    await expectRejected(createOrder(database, { totalPaise }), 'orders_total_is_sum');
  });

  it('accepts a delivery fee of 0', async () => {
    await createOrder(database, { subtotalPaise: 1, deliveryFeePaise: 0, totalPaise: 1 });
  });

  it.each([
    { subtotalPaise: 0, deliveryFeePaise: 4_000, totalPaise: 4_000 },
    { subtotalPaise: -100, deliveryFeePaise: 4_000, totalPaise: 3_900 },
    { subtotalPaise: 4_000, deliveryFeePaise: -100, totalPaise: 3_900 },
  ])('rejects $subtotalPaise + $deliveryFeePaise although the sum is right', async (amounts) => {
    await expectRejected(createOrder(database, amounts), 'orders_amounts_range');
  });

  it.each(['PICKED_UP', 'DELIVERED'] as const)('accepts %s only with a rider', async (status) => {
    const { id: riderId } = await createRider(database);
    await createOrder(database, { status, riderId });

    await expectRejected(createOrder(database, { status }), 'orders_picked_up_has_rider');
  });

  it.each(['READY', 'CANCELLED'] as const)('accepts %s without a rider', async (status) => {
    expect(await createOrder(database, { status })).toMatchObject({ status, riderId: null });
  });

  it('rejects a rider who does not exist', async () => {
    const order = createOrder(database, { riderId: randomUUID() });

    await expectRejected(order, 'orders_rider_id_riders_id_fk');
  });

  it.each([
    { list: 'a customer', index: 'orders_customer_newest', owner: sql`customer_id = ` },
    { list: 'a restaurant', index: 'orders_restaurant_newest', owner: sql`restaurant_id = ` },
    { list: 'a rider', index: 'orders_rider_newest', owner: sql`rider_id = ` },
    { list: 'an admin', index: 'orders_newest', owner: undefined },
  ])('can read the newest orders of $list from an index without sorting', async (list) => {
    const condition = list.owner ? sql`WHERE ${list.owner}${randomUUID()}` : sql``;
    const { rows } = await database.transaction(async (tx) => {
      // Postgres reads a small table completely unless this is off.
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      await tx.execute(sql`SET LOCAL enable_bitmapscan = off`);
      return tx.execute(sql`
        EXPLAIN SELECT * FROM orders ${condition} ORDER BY created_at DESC LIMIT 20`);
    });
    const plan = JSON.stringify(rows);

    expect(plan).toContain(list.index);
    expect(plan).not.toContain('Sort');
  });
});

describe('order_items', () => {
  const addItem = async (changes: Partial<typeof orderItems.$inferInsert> = {}) => {
    const orderId = changes.orderId ?? (await createOrder(database)).id;
    const values = { orderId, name: 'Dosa', unitPricePaise: 1, quantity: 1, position: 1 };
    return database
      .insert(orderItems)
      .values({ ...values, ...changes })
      .returning();
  };

  it('rejects an item without a line number', async () => {
    await expectMissing(addItem({ position: sql`NULL` as unknown as number }), 'position');
  });

  it('rejects a line number of 0', async () => {
    await expectRejected(addItem({ position: 0 }), 'order_items_position_positive');
  });

  it('rejects the same line number twice in one order', async () => {
    const { id: orderId } = await createOrder(database);
    await addItem({ orderId, position: 1 });
    await addItem({ orderId, position: 2 });

    await expectRejected(addItem({ orderId, position: 2 }), 'order_items_order_position');
  });

  it('accepts an item that is not on the menu', async () => {
    expect(await addItem()).toMatchObject([{ menuItemId: null }]);
  });

  it('rejects a quantity of 0', async () => {
    await expectRejected(addItem({ quantity: 0 }), 'order_items_quantity_positive');
  });

  it('rejects a price of 0', async () => {
    await expectRejected(addItem({ unitPricePaise: 0 }), 'order_items_price_positive');
  });

  it('rejects a menu item that does not exist, and keeps one that was ordered', async () => {
    const foreignKey = 'order_items_menu_item_id_menu_items_id_fk';
    await expectRejected(addItem({ menuItemId: randomUUID() }), foreignKey);

    const { restaurantId } = await createOrder(database);
    const [menuItem] = await database
      .insert(menuItems)
      .values({ restaurantId, name: 'Dosa', pricePaise: 100, isAvailable: true })
      .returning();
    await addItem({ menuItemId: menuItem!.id });

    await expectRejected(
      database.delete(menuItems).where(eq(menuItems.id, menuItem!.id)),
      foreignKey,
    );
  });
});

describe('order_events', () => {
  const addEvent = (orderId: string, actorType: 'system' | 'customer' = 'system') =>
    database.insert(orderEvents).values({ orderId, type: 'ORDER_PLACED', actorType }).returning();

  it('fills in the defaults and gives increasing ids', async () => {
    const { id } = await createOrder(database);
    const [first] = await addEvent(id);
    const [second] = await addEvent(id);

    expect(first).toMatchObject({
      payload: {},
      actorId: null,
      createdAt: expect.any(Date) as Date,
    });
    expect(second!.id).toBeGreaterThan(first!.id);
  });

  it('rejects an event without an order', async () => {
    await expectRejected(addEvent(randomUUID()), 'order_events_order_id_orders_id_fk');
  });

  it('rejects an unknown actor type', async () => {
    const { id } = await createOrder(database);

    await expectRejected(addEvent(id, 'robot' as 'system'), 'order_events_actor_type');
  });

  it('keeps an order that has events', async () => {
    const { id } = await createOrder(database);
    await addEvent(id);

    await expectRejected(
      database.delete(orders).where(eq(orders.id, id)),
      'order_events_order_id_orders_id_fk',
    );
  });
});

describe('idempotency_keys', () => {
  const addKey = (userId: string, key: string) =>
    database.insert(idempotencyKeys).values({ userId, key, requestHash: 'hash' }).returning();

  it('accepts a key before its order and response exist', async () => {
    const { id } = await createUser(database, 'customer');

    expect(await addKey(id, 'key-1')).toMatchObject([
      { responseStatus: null, responseBody: null, orderId: null },
    ]);
  });

  it('rejects the same key twice for one user, and accepts it for another user', async () => {
    const first = await createUser(database, 'customer');
    const second = await createUser(database, 'customer');
    await addKey(first.id, 'key-1');
    await addKey(second.id, 'key-1');

    await expectRejected(addKey(first.id, 'key-1'), 'idempotency_keys_user_id_key_pk');
  });

  it('keeps the key order of the stored response', async () => {
    const { id } = await createUser(database, 'customer');
    await addKey(id, 'key-1');
    // jsonb would return the shorter key first.
    const responseBody = { status: 'PLACED', id: 'order-1' };
    const [row] = await database
      .update(idempotencyKeys)
      .set({ responseStatus: 201, responseBody })
      .where(eq(idempotencyKeys.userId, id))
      .returning();

    expect(JSON.stringify(row!.responseBody)).toBe(JSON.stringify(responseBody));
  });
});
