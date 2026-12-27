import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { createLogger } from '../../src/common/logger/logger';
import { connectDatabase } from '../../src/database/connect-database';
import { createTestDatabase } from '../integration/setup/test-database';
import { connectTestRedis, testRedisUrl } from '../integration/setup/test-redis';
import { createTestApp, createTestWorker, TestApp } from '../support/test-app';

// Both questions of docs/BRIEF.md in every status, with an API and a worker as on the live server, but
// without a key for Gemini, as if it had failed. Everything here is written from the brief, and uses
// neither types nor constants of our code, so that a renamed field cannot go unnoticed.

const SECRET = 'whsec_aiopen_r2_test';
const DATABASE_NUMBER = 27;
const PLACE = { lat: 12.97, lng: 77.59 };

interface Actor {
  id: string;
  token: string;
}
interface Order {
  id: string;
  total: number;
}

let testApp: TestApp;
let worker: TestingModule;

beforeAll(async () => {
  const databaseUrl = await createTestDatabase();
  const connect = async () => ({
    database: await connectDatabase(databaseUrl, createLogger({ write: () => undefined })),
    redis: await connectTestRedis(DATABASE_NUMBER),
  });
  const stores = await connect();
  await stores.redis.flushdb();
  testApp = await createTestApp([], { EVAL_HOOKS_ENABLED: 'true', WEBHOOK_SECRET: SECRET }, stores);
  const workerEnv = { REDIS_URL: testRedisUrl(DATABASE_NUMBER) };
  worker = await createTestWorker(workerEnv, await connect(), { dispatches: true });
  await worker.init();
});
// Also closes all stores.
afterAll(async () => {
  await worker.close();
  await testApp.app.close();
});

const http = () => request(testApp.app.getHttpServer());
const as = ({ token }: Actor) => ({ Authorization: `Bearer ${token}` });
// The brief does not define this body. These are the most likely names (master plan §11.12).
const ask = (actor: Actor, body: { question: string; order_id?: string }) =>
  http().post('/api/support/ask').set(as(actor)).send(body);

/** What an answer must say in each status, and what would be an invented status. */
const WORDS = {
  PLACED: {
    right: /placed/i,
    wrong: /accepted|prepar|cook|ready|picked up|on (the|its) way|delivered|cancel/i,
  },
  ACCEPTED: {
    right: /accepted|prepar|cook/i,
    wrong: /waiting for the payment|ready|picked up|on (the|its) way|delivered|cancel/i,
  },
  READY: {
    right: /ready/i,
    wrong: /waiting for the payment|preparing|picked up|on (the|its) way|delivered|cancel/i,
  },
  PICKED_UP: {
    right: /picked|on (the|its) way/i,
    wrong: /waiting for the payment|preparing|is ready|looking for|delivered|cancel/i,
  },
  DELIVERED: {
    right: /delivered/i,
    wrong: /waiting for the payment|preparing|is ready|looking for|on (the|its) way|cancel/i,
  },
};

it('both questions get the real status, from the order to the delivery', async () => {
  const created = await http()
    .post('/api/eval/actors')
    .send({ riders: 1, restaurants: 1, customers: 2, near: PLACE, rider_capacity: 2 });
  expect(created.status).toBe(201);
  const actors = created.body as Record<'riders' | 'restaurants' | 'customers', Actor[]>;
  const rider = actors.riders[0]!;
  const restaurant = actors.restaurants[0]!;
  const [customer, stranger] = actors.customers as [Actor, Actor];

  const placed = await http()
    .post('/api/orders')
    .set({ ...as(customer), 'Idempotency-Key': randomUUID() })
    .send({
      restaurant_id: restaurant.id,
      items: [{ name: 'Masala Dosa', quantity: 2, price: 99.5 }],
    });
  expect(placed.status).toBe(201);
  const order = placed.body as Order;

  const expectAnswers = async (status: keyof typeof WORDS) => {
    for (const [question, body] of [
      ['where is my order?', {}],
      ['why is it late?', { order_id: order.id }],
    ] as const) {
      const response = await ask(customer, { question, ...body });
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ order_id: order.id, status });
      const { answer } = response.body as { answer: string };
      expect(answer).toMatch(WORDS[status].right);
      expect(answer).not.toMatch(WORDS[status].wrong);
      // It takes a few seconds from the order to the delivery, so a reason would be invented.
      if (question === 'why is it late?') expect(answer).toMatch(/on time/i);
      expect(answer).not.toMatch(/\blate\b|delay/i);
    }
  };
  const setStatus = async (actor: Actor, status: string) => {
    const changed = await http()
      .post(`/api/orders/${order.id}/status`)
      .set(as(actor))
      .send({ status });
    expect(changed.status).toBe(200);
  };

  await expectAnswers('PLACED');

  const event = JSON.stringify({
    id: `evt_${randomUUID()}`,
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total },
  });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', SECRET).update(`${t}.${event}`).digest('hex');
  const paid = await http()
    .post('/api/payments/webhook')
    .set({ 'Content-Type': 'application/json', 'X-Signature': `t=${t},v1=${v1}` })
    .send(event);
  expect(paid.status).toBe(200);
  await expectAnswers('ACCEPTED');

  // Nobody else learns anything about this order.
  const foreign = await ask(stranger, { question: 'where is my order?', order_id: order.id });
  expect(Math.floor(foreign.status / 100)).toBe(4);
  expect(JSON.stringify(foreign.body)).not.toMatch(WORDS.ACCEPTED.right);

  await setStatus(restaurant, 'READY');
  await expectAnswers('READY');

  const ping = await http().post(`/api/riders/${rider.id}/location`).set(as(rider)).send(PLACE);
  expect(Math.floor(ping.status / 100)).toBe(2);
  const offerId = await waitForOffer(rider, order.id);
  const accepted = await http()
    .post(`/api/riders/${rider.id}/offers/${offerId}/accept`)
    .set(as(rider));
  expect(accepted.status).toBe(200);
  // The order has a rider, but is still at the restaurant.
  await expectAnswers('READY');

  await setStatus(rider, 'PICKED_UP');
  await expectAnswers('PICKED_UP');
  await setStatus(rider, 'DELIVERED');
  await expectAnswers('DELIVERED');
});

async function waitForOffer(rider: Actor, orderId: string): Promise<string> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const response = await http().get(`/api/riders/${rider.id}/offers`).set(as(rider));
    const { offers } = response.body as { offers: { offer_id: string; order_id: string }[] };
    const offer = offers.find(({ order_id }) => order_id === orderId);
    if (offer) return offer.offer_id;
    await sleep(50);
  }
  throw new Error('The rider got no offer');
}
