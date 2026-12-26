import { and, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { ErrorResponse } from '../../src/common/errors/error-response.dto';
import { Database } from '../../src/database/connect-database';
import { menuItems, restaurants } from '../../src/database/schema/actors';
import { idempotencyKeys, orderEvents, orders } from '../../src/database/schema/orders';
import { TokenService } from '../../src/modules/auth/token.service';
import { OrderDto } from '../../src/modules/orders/orders.dto';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, TestApp } from '../support/test-app';
import {
  connectTestDatabase,
  createMenuItem,
  createRestaurant,
  createUser,
  waitForLocks,
  withOneConnection,
} from './setup/test-rows';

const DELIVERY = { lat: 12.98, lng: 77.6 };
const KEY = 'key-1';

let testApp: TestApp;
let database: Database;
let customerId: string;
let restaurantId: string;
let itemId: string;

beforeAll(async () => {
  database = await connectTestDatabase();
  testApp = await createTestApp([], {}, { ...fakeStores(), database });
});
// Also closes the database.
afterAll(() => testApp.app.close());
beforeEach(async () => {
  customerId = (await createUser(database, 'customer')).id;
  restaurantId = (await createRestaurant(database)).id;
  itemId = (await createMenuItem(database, restaurantId)).id;
});

interface Changes {
  key?: string;
  quantity?: number;
  customer?: string;
}

/** Sends the order at once, also when nobody waits for the response yet. */
async function send({ key, quantity = 2, customer = customerId }: Changes = {}) {
  const { token } = testApp.app
    .get(TokenService)
    .issue({ id: customer, role: 'customer', restaurantId: null });
  return request(testApp.app.getHttpServer())
    .post('/api/orders')
    .set('Authorization', `Bearer ${token}`)
    .set(key === undefined ? {} : { 'Idempotency-Key': key })
    .send({
      restaurant_id: restaurantId,
      items: [{ menu_item_id: itemId, quantity }],
      delivery: DELIVERY,
    });
}

const idOf = (response: request.Response) => (response.body as OrderDto).id;
const errorOf = (response: request.Response) => (response.body as ErrorResponse).error;

function expectCreated(response: request.Response): void {
  expect(response.status).toBe(201);
  expect(response.headers).not.toHaveProperty('idempotent-replayed');
}

function expectReplayOf(first: request.Response, response: request.Response): void {
  expect(response.status).toBe(201);
  expect(response.headers['idempotent-replayed']).toBe('true');
  expect(response.text).toBe(first.text);
}

const countOrders = (customer = customerId) =>
  database.$count(orders, eq(orders.customerId, customer));
const readKeys = () =>
  database.select().from(idempotencyKeys).where(eq(idempotencyKeys.userId, customerId));

/** Runs the work while another transaction is open, and ends that transaction before returning. */
async function whileOpen<T>(
  statement: string,
  values: unknown[],
  work: (end: () => Promise<unknown>) => Promise<T>,
): Promise<T> {
  const client = await database.$client.connect();
  try {
    await client.query('BEGIN');
    await client.query(statement, values);
    return await work(() => client.query('ROLLBACK'));
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}
const holdKey = `INSERT INTO idempotency_keys (user_id, key, request_hash) VALUES ($1, $2, 'hash')`;

describe('Idempotency-Key', () => {
  it('returns the first response again, and creates one order', async () => {
    const first = await send({ key: KEY });
    const second = await send({ key: KEY });

    expectCreated(first);
    expectReplayOf(first, second);
    expect(await countOrders()).toBe(1);
    expect(await database.$count(orderEvents, eq(orderEvents.orderId, idOf(first)))).toBe(1);
    expect(await readKeys()).toMatchObject([
      { key: KEY, responseStatus: 201, orderId: idOf(first) },
    ]);
  });

  it('returns the first response also after the price and the order have changed', async () => {
    const first = await send({ key: KEY });
    await database.update(menuItems).set({ pricePaise: 100 }).where(eq(menuItems.id, itemId));
    await database
      .update(orders)
      .set({ status: 'CANCELLED' })
      .where(eq(orders.id, idOf(first)));

    expectReplayOf(first, await send({ key: KEY }));
  });

  it('refuses the key for another body', async () => {
    const first = await send({ key: KEY });
    const other = await send({ key: KEY, quantity: 3 });

    expect(other.status).toBe(422);
    expect(errorOf(other).code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(other.headers).not.toHaveProperty('idempotent-replayed');
    expect(await countOrders()).toBe(1);
    expectReplayOf(first, await send({ key: KEY }));
  });

  it('is independent for each customer', async () => {
    const customer = (await createUser(database, 'customer')).id;
    const first = await send({ key: KEY });
    const second = await send({ key: KEY, customer });

    expectCreated(second);
    expect(idOf(second)).not.toBe(idOf(first));
    expect(await countOrders(customer)).toBe(1);
  });

  it('is optional: without it, every request creates an order', async () => {
    expectCreated(await send());
    expectCreated(await send());

    expect(await countOrders()).toBe(2);
    expect(await readKeys()).toEqual([]);
  });

  it('can be used again after a refused request, also for another body', async () => {
    const setOpen = (isOpen: boolean) =>
      database.update(restaurants).set({ isOpen }).where(eq(restaurants.id, restaurantId));
    await setOpen(false);
    const refused = await send({ key: KEY });

    expect(errorOf(refused).code).toBe('RESTAURANT_CLOSED');
    expect(await readKeys()).toEqual([]);

    await setOpen(true);
    expectCreated(await send({ key: KEY, quantity: 3 }));
  });

  it('is not saved when the last write of the order fails', async () => {
    await database.execute(
      sql`ALTER TABLE order_events ADD CONSTRAINT refuse_all CHECK (false) NOT VALID`,
    );
    try {
      expect((await send({ key: KEY })).status).toBe(500);
    } finally {
      await database.execute(sql`ALTER TABLE order_events DROP CONSTRAINT refuse_all`);
    }

    expect(await countOrders()).toBe(0);
    expect(await readKeys()).toEqual([]);
  });

  it('has 1 to 255 characters', async () => {
    for (const key of ['', '   ', 'k'.repeat(256)]) {
      const response = await send({ key });
      expect(response.status).toBe(400);
      expect(errorOf(response)).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: {
          fields: [{ field: 'Idempotency-Key', issue: 'must have 1 to 255 characters' }],
        },
      });
    }
    expect(await countOrders()).toBe(0);

    const key = 'k'.repeat(255);
    expectReplayOf(await send({ key }), await send({ key }));
  });

  it('needs only one connection', async () => {
    const first = await withOneConnection(database, () => send({ key: KEY }));
    const second = await withOneConnection(database, () => send({ key: KEY }));

    expectCreated(first);
    expectReplayOf(first, second);
  });

  it('makes a second request wait for the first one, and then repeats its response', async () => {
    // The first request stops when it saves the order, because that needs the restaurant's row.
    const [first, second] = await whileOpen(
      'SELECT 1 FROM restaurants WHERE id = $1 FOR UPDATE',
      [restaurantId],
      async (end) => {
        const creating = send({ key: KEY });
        await waitForLocks(database, 1);
        const waiting = send({ key: KEY });
        await waitForLocks(database, 2);
        await end();
        return Promise.all([creating, waiting]);
      },
    );

    expectCreated(first);
    expectReplayOf(first, second);
    expect(await countOrders()).toBe(1);
  });

  it('lets a waiting request create the order when the first one fails', async () => {
    const response = await whileOpen(holdKey, [customerId, KEY], async (end) => {
      const waiting = send({ key: KEY });
      await waitForLocks(database, 1);
      await end();
      return waiting;
    });

    expectCreated(response);
    expect(await countOrders()).toBe(1);
  });

  it('answers 503 when the first request needs more than 5 seconds', async () => {
    const response = await whileOpen(holdKey, [customerId, KEY], () => send({ key: KEY }));

    expect(response.status).toBe(503);
    expect(errorOf(response).code).toBe('SERVICE_UNAVAILABLE');
    expect(await countOrders()).toBe(0);
    expectCreated(await send({ key: KEY }));
  });

  it('creates an order when the cleanup deletes the old key during the request', async () => {
    const first = await send({ key: KEY });
    await database
      .update(idempotencyKeys)
      .set({ createdAt: sql`now() - interval '25 hours'` })
      .where(and(eq(idempotencyKeys.userId, customerId), eq(idempotencyKeys.key, KEY)));
    // The age alone does not matter: only the cleanup ends the life of a key.
    expectReplayOf(first, await send({ key: KEY }));

    // Does the work of the cleanup directly after each INSERT, also one that adds no row.
    await database.execute(sql`
      CREATE FUNCTION clean_up() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        DELETE FROM idempotency_keys WHERE created_at < now() - interval '24 hours';
        RETURN NULL;
      END $$`);
    await database.execute(sql`
      CREATE TRIGGER clean_up AFTER INSERT ON idempotency_keys
      FOR EACH STATEMENT EXECUTE FUNCTION clean_up()`);
    try {
      const second = await send({ key: KEY });
      expectCreated(second);
      expect(idOf(second)).not.toBe(idOf(first));
      expect(await readKeys()).toMatchObject([{ orderId: idOf(second) }]);
    } finally {
      await database.execute(sql`DROP FUNCTION clean_up CASCADE`);
    }
  });

  it('never creates a second order when the stored response is missing', async () => {
    await send({ key: KEY });
    await database
      .update(idempotencyKeys)
      .set({ responseBody: null })
      .where(eq(idempotencyKeys.userId, customerId));

    expect((await send({ key: KEY })).status).toBe(500);
    expect(await countOrders()).toBe(1);
  });

  it('is optional in the documentation', async () => {
    const response = await request(testApp.app.getHttpServer()).get('/docs-json').expect(200);
    const { paths } = response.body as {
      paths: Record<string, { post: { parameters: object[]; responses: Record<string, object> } }>;
    };
    const { parameters, responses } = paths['/api/orders']!.post;

    expect(parameters).toEqual([
      expect.objectContaining({ name: 'Idempotency-Key', in: 'header', required: false }),
    ]);
    expect(responses['201']).toHaveProperty(['headers', 'Idempotent-Replayed']);
    expect(responses['422']).toMatchObject({
      description: expect.stringContaining('IDEMPOTENCY_KEY_REUSED') as string,
    });
  });
});
