import { randomUUID } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import type { Role } from '../../src/common/auth/auth-user';
import { ErrorResponse } from '../../src/common/errors/error-response.dto';
import { Database } from '../../src/database/connect-database';
import { restaurants, users } from '../../src/database/schema/actors';
import { orderEvents, orderItems, orders } from '../../src/database/schema/orders';
import { TokenService } from '../../src/modules/auth/token.service';
import { OrderDto } from '../../src/modules/orders/orders.dto';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, TestApp } from '../support/test-app';
import {
  connectTestDatabase,
  createMenuItem,
  createRestaurant,
  createUser,
  withOneConnection,
} from './setup/test-rows';

// The restaurants of test-rows.ts are at 12.97, 77.59. This place is 1.55 km away.
const DELIVERY = { lat: 12.98, lng: 77.6 };
const UUID = expect.stringMatching(/^[0-9a-f-]{36}$/) as string;

let testApp: TestApp;
let database: Database;
let customerId: string;
let restaurantId: string;

beforeAll(async () => {
  database = await connectTestDatabase();
  testApp = await createTestApp([], {}, { ...fakeStores(), database });
});
// Also closes the database.
afterAll(() => testApp.app.close());
beforeEach(async () => {
  customerId = (await createUser(database, 'customer')).id;
  restaurantId = (await createRestaurant(database)).id;
});

const tokenOf = (id: string, role: Role = 'customer') =>
  testApp.app.get(TokenService).issue({ id, role, restaurantId: null }).token;
const http = () => request(testApp.app.getHttpServer());
const send = (body: object, token = tokenOf(customerId)) =>
  http().post('/api/orders').set('Authorization', `Bearer ${token}`).send(body);

async function create(body: object): Promise<OrderDto> {
  const response = await send({ restaurant_id: restaurantId, ...body }).expect(201);
  return response.body as OrderDto;
}

const countRows = async () => [
  await database.$count(orders),
  await database.$count(orderItems),
  await database.$count(orderEvents),
];

/** Checks the error, and that nothing was saved. */
async function expectRefused(body: object, status: number, code: string, token?: string) {
  const before = await countRows();
  const response = await send({ restaurant_id: restaurantId, ...body }, token).expect(status);
  const { error } = response.body as ErrorResponse;

  expect(error.code).toBe(code);
  expect(await countRows()).toEqual(before);
  return error;
}

describe('POST /api/orders', () => {
  it('creates an order with its lines and first event', async () => {
    const dosa = await createMenuItem(database, restaurantId);
    const order = await create({
      items: [{ menu_item_id: dosa.id, quantity: 2 }],
      delivery: { ...DELIVERY, address: '12 Main St' },
      notes: 'Ring twice',
    });

    // 1.55 km: 20 + 2 × 8 rupees. 15 + 2 + 5 minutes, and 1.3 × 1.55 km at 20 km/h.
    expect(order).toEqual({
      id: UUID,
      status: 'PLACED',
      total: 434,
      currency: 'INR',
      payment_status: 'PENDING',
      dispatch_status: 'NOT_STARTED',
      customer_id: customerId,
      restaurant_id: restaurantId,
      rider_id: null,
      items: [{ menu_item_id: dosa.id, name: 'Dosa', quantity: 2, unit_price: 199 }],
      pricing: { subtotal: 398, delivery_fee: 36, total: 434 },
      pickup: { lat: 12.97, lng: 77.59 },
      dropoff: { ...DELIVERY, address: '12 Main St' },
      notes: 'Ring twice',
      eta: {
        eta_at: expect.any(String) as string,
        eta_seconds: expect.any(Number) as number,
        stage: 'BEFORE_ASSIGNMENT',
      },
      promised_delivery_at: expect.any(String) as string,
      is_late: false,
      delay_reason: null,
      rider: null,
      cancel_reason: null,
      cancelled_by: null,
      timeline: [{ type: 'ORDER_PLACED', at: order.created_at }],
      created_at: expect.any(String) as string,
      updated_at: order.created_at,
    });

    const [row] = await database.select().from(orders).where(eq(orders.id, order.id));
    expect(row).toMatchObject({
      customerId,
      restaurantId,
      subtotalPaise: 39_800,
      deliveryFeePaise: 3_600,
      totalPaise: 43_400,
      dropoffAddress: '12 Main St',
      createdAt: new Date(order.created_at),
    });
    expect(
      await database.select().from(orderEvents).where(eq(orderEvents.orderId, order.id)),
    ).toMatchObject([
      { type: 'ORDER_PLACED', payload: {}, actorType: 'customer', actorId: customerId },
    ]);
  });

  it('returns the same order as GET', async () => {
    const created = await create({ items: [{ name: 'Tea', price: 20 }], delivery: DELIVERY });
    const response = await http()
      .get(`/api/orders/${created.id}`)
      .set('Authorization', `Bearer ${tokenOf(customerId)}`)
      .expect(200);

    // The ETA of an unpaid order moves with the clock.
    expect({ ...(response.body as OrderDto), eta: null }).toEqual({ ...created, eta: null });
  });

  it('needs only one connection', async () => {
    const { id } = await createMenuItem(database, restaurantId);
    const order = { items: [{ menu_item_id: id }], delivery: DELIVERY };

    await withOneConnection(database, () => create(order));
  });

  it('saves nothing when the last write fails', async () => {
    // The event is written after the order and its lines.
    await database.execute(
      sql`ALTER TABLE order_events ADD CONSTRAINT refuse_all CHECK (false) NOT VALID`,
    );
    try {
      await expectRefused({ total: 100, delivery: DELIVERY }, 500, 'INTERNAL_ERROR');
    } finally {
      await database.execute(sql`ALTER TABLE order_events DROP CONSTRAINT refuse_all`);
    }
  });

  it('promises the first ETA plus 5 minutes', async () => {
    const { eta, created_at, promised_delivery_at } = await create({
      total: 250,
      delivery: DELIVERY,
    });
    const seconds = (time: string) => (Date.parse(time) - Date.parse(created_at)) / 1_000;

    // 22 minutes, and about 6 for the way to the customer.
    expect(eta!.eta_seconds).toBeGreaterThan(27.5 * 60);
    expect(eta!.eta_seconds).toBeLessThan(28.5 * 60);
    expect(seconds(eta!.eta_at)).toBe(eta!.eta_seconds);
    expect(seconds(promised_delivery_at)).toBe(eta!.eta_seconds + 300);
  });

  it('takes prices from the menu and keeps the lines as they were sent', async () => {
    const dosa = await createMenuItem(database, restaurantId);
    const vada = await createMenuItem(database, restaurantId, { name: 'Vada', pricePaise: 4_950 });
    const { id, items } = await create({
      items: [
        { menu_item_id: vada.id.toUpperCase(), name: 'Free', price: 0.01 },
        { menu_item_id: dosa.id, qty: 3 },
        { name: 'Bag', price: 5.5 },
        { menu_item_id: vada.id },
      ],
      delivery: DELIVERY,
    });

    expect(items).toEqual([
      { menu_item_id: vada.id, name: 'Vada', quantity: 1, unit_price: 49.5 },
      { menu_item_id: dosa.id, name: 'Dosa', quantity: 3, unit_price: 199 },
      { menu_item_id: null, name: 'Bag', quantity: 1, unit_price: 5.5 },
      { menu_item_id: vada.id, name: 'Vada', quantity: 1, unit_price: 49.5 },
    ]);
    const lines = await database
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, id))
      .orderBy(asc(orderItems.position));
    expect(lines.map(({ position, name }) => [position, name])).toEqual([
      [1, 'Vada'],
      [2, 'Dosa'],
      [3, 'Bag'],
      [4, 'Vada'],
    ]);
  });

  it('charges exactly a total that is sent without items', async () => {
    expect(await create({ total: 250.75, delivery: DELIVERY })).toMatchObject({
      total: 250.75,
      pricing: { subtotal: 250.75, delivery_fee: 0, total: 250.75 },
      items: [{ menu_item_id: null, name: 'Order total', quantity: 1, unit_price: 250.75 }],
    });
  });

  it('uses the default position of the customer, and keeps an address', async () => {
    await database
      .update(users)
      .set({ defaultLat: 12.99, defaultLng: 77.61 })
      .where(eq(users.id, customerId));

    expect((await create({ total: 100 })).dropoff).toEqual({
      lat: 12.99,
      lng: 77.61,
      address: null,
    });
    expect((await create({ total: 100, dropoff: '12 Main St' })).dropoff).toEqual({
      lat: 12.99,
      lng: 77.61,
      address: '12 Main St',
    });
  });

  it('refuses an order without any position', async () => {
    const error = await expectRefused({ total: 100 }, 400, 'VALIDATION_FAILED');

    expect(error.details).toEqual({
      fields: [
        {
          field: 'delivery',
          issue: 'must have lat and lng, because you have no default position',
        },
      ],
    });
  });

  it('refuses an invalid body', async () => {
    const error = await expectRefused(
      { items: [{ name: 'Tea', price: 20, quantity: 0 }], delivery: DELIVERY },
      400,
      'VALIDATION_FAILED',
    );

    expect(error.details).toMatchObject({ fields: [{ field: 'items[0].quantity' }] });
  });

  it('refuses items that cost too much together', async () => {
    const items = [{ name: 'Gold', price: 100_000, quantity: 11 }];

    await expectRefused({ items, delivery: DELIVERY }, 400, 'VALIDATION_FAILED');
  });

  it('refuses an unknown and a closed restaurant', async () => {
    const order = { total: 100, delivery: DELIVERY };
    await expectRefused({ ...order, restaurant_id: randomUUID() }, 404, 'NOT_FOUND');

    await database
      .update(restaurants)
      .set({ isOpen: false })
      .where(eq(restaurants.id, restaurantId));
    await expectRefused(order, 422, 'RESTAURANT_CLOSED');
  });

  it('names every item that cannot be ordered, once and with the reason', async () => {
    const dosa = await createMenuItem(database, restaurantId);
    const soldOut = await createMenuItem(database, restaurantId, { isAvailable: false });
    const foreign = await createMenuItem(database, (await createRestaurant(database)).id);
    const missing = randomUUID();
    const ids = [soldOut.id, dosa.id, foreign.id, missing, soldOut.id];
    const items = ids.map((menu_item_id) => ({ menu_item_id }));

    const error = await expectRefused({ items, delivery: DELIVERY }, 422, 'UNKNOWN_MENU_ITEM');
    expect(error.details).toEqual({
      items: [
        { menu_item_id: soldOut.id, reason: 'UNAVAILABLE' },
        { menu_item_id: foreign.id, reason: 'NOT_ON_MENU' },
        { menu_item_id: missing, reason: 'NOT_ON_MENU' },
      ],
    });
  });

  it('needs the token of a customer who exists', async () => {
    const order = { total: 100, delivery: DELIVERY };
    await http().post('/api/orders').send(order).expect(401);
    await expectRefused(order, 401, 'UNAUTHENTICATED', tokenOf(randomUUID()));

    for (const role of ['restaurant', 'rider', 'admin'] as const) {
      const { id } = await createUser(database, role);
      await expectRefused(order, 403, 'FORBIDDEN', tokenOf(id, role));
    }
  });
});
