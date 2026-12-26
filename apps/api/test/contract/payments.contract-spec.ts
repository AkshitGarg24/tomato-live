import { createHmac } from 'node:crypto';
import request from 'supertest';
import { createLogger } from '../../src/common/logger/logger';
import { connectRedis } from '../../src/redis/connect-redis';
import { connectTestDatabase } from '../integration/setup/test-rows';
import { createTestApp, TestApp } from '../support/test-app';

// What the judges' tests will most likely do. Everything here is written from docs/BRIEF.md, and uses
// neither types nor constants of our code, so that a renamed field cannot go unnoticed.

const SECRET = 'whsec_aiopen_r2_test';

let testApp: TestApp;

beforeAll(async () => {
  testApp = await createTestApp(
    [],
    { EVAL_HOOKS_ENABLED: 'true', WEBHOOK_SECRET: SECRET },
    {
      database: await connectTestDatabase(),
      redis: await connectRedis(
        process.env.TEST_REDIS_URL!,
        createLogger({ write: () => undefined }),
      ),
    },
  );
});
// Also closes both stores.
afterAll(() => testApp.app.close());

interface Actor {
  id: string;
  token: string;
}
interface Order {
  id: string;
  status: string;
  total: number;
}

const http = () => request(testApp.app.getHttpServer());
const as = ({ token }: Actor) => ({ Authorization: `Bearer ${token}` });

function signed(body: string, { secret = SECRET, age = 0 } = {}) {
  const t = Math.floor(Date.now() / 1000) - age;
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return http()
    .post('/api/payments/webhook')
    .set({ 'Content-Type': 'application/json', 'X-Signature': `t=${t},v1=${v1}` })
    .send(body);
}

it('an order is accepted only after a correctly signed payment', async () => {
  const created = await http()
    .post('/api/eval/actors')
    .send({
      riders: 1,
      restaurants: 1,
      customers: 1,
      near: { lat: 12.97, lng: 77.59 },
      rider_capacity: 2,
    });
  expect(created.status).toBe(201);
  const actors = created.body as Record<'riders' | 'restaurants' | 'customers', Actor[]>;
  const customer = actors.customers[0]!;
  const restaurant = actors.restaurants[0]!;

  const placed = await http()
    .post('/api/orders')
    .set({ ...as(customer), 'Idempotency-Key': 'contract-1' })
    // The brief does not define this body. These are the most likely names (master plan §11.3).
    .send({
      restaurant_id: restaurant.id,
      items: [{ name: 'Masala Dosa', quantity: 2, price: 99.5 }],
    });
  expect(placed.status).toBe(201);
  const order = placed.body as Order;
  expect(order).toMatchObject({
    id: expect.any(String) as string,
    status: 'PLACED',
    total: expect.any(Number) as number,
  });
  const readOrder = async () => {
    const response = await http().get(`/api/orders/${order.id}`).set(as(customer)).expect(200);
    return response.body as Order;
  };

  const event = JSON.stringify({
    id: 'evt_contract_1',
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total },
  });
  expect((await signed(event, { secret: 'forged' })).status).toBe(400);
  expect((await signed(event, { age: 600 })).status).toBe(400);
  expect((await readOrder()).status).toBe('PLACED');

  expect((await signed(event)).status).toBe(200);
  const accepted = await readOrder();
  expect(accepted).toMatchObject({ id: order.id, status: 'ACCEPTED', total: order.total });

  expect((await signed(event)).status).toBe(409);
  expect(await readOrder()).toEqual({ ...accepted, eta: expect.anything() as unknown });

  const ready = await http()
    .post(`/api/orders/${order.id}/status`)
    .set(as(restaurant))
    .send({ status: 'READY' });
  expect(ready.status).toBe(200);
  expect(ready.body).toMatchObject({ id: order.id, status: 'READY' });
});
