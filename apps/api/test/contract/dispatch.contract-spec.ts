import { createHmac, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { createLogger } from '../../src/common/logger/logger';
import { connectDatabase } from '../../src/database/connect-database';
import { createTestDatabase } from '../integration/setup/test-database';
import { connectTestRedis, testRedisUrl } from '../integration/setup/test-redis';
import { requestStream } from '../support/event-stream';
import { createTestApp, createTestWorker, TestApp } from '../support/test-app';

// What the judges' tests will most likely do, with an API and a worker as on the live server. Everything
// here is written from docs/BRIEF.md, and uses neither types nor constants of our code, so that a
// renamed field cannot go unnoticed.

const SECRET = 'whsec_aiopen_r2_test';
const DATABASE_NUMBER = 16;
const PLACE = { lat: 12.97, lng: 77.59 };

interface Actor {
  id: string;
  token: string;
}
interface Order {
  id: string;
  status: string;
  total: number;
}
interface Offer {
  offer_id: string;
  order_id: string;
}

let testApp: TestApp;
let worker: TestingModule;

/** Starts both processes, each with connections of its own to the same Postgres and Redis. */
async function start(env: NodeJS.ProcessEnv = {}) {
  const databaseUrl = await createTestDatabase();
  const connect = async () => ({
    database: await connectDatabase(databaseUrl, createLogger({ write: () => undefined })),
    redis: await connectTestRedis(DATABASE_NUMBER),
  });
  const stores = await connect();
  await stores.redis.flushdb();
  testApp = await createTestApp(
    [],
    { EVAL_HOOKS_ENABLED: 'true', WEBHOOK_SECRET: SECRET, ...env },
    stores,
  );
  // A stream needs a port that stays open.
  await testApp.app.listen(0, '127.0.0.1');
  const workerEnv = { REDIS_URL: testRedisUrl(DATABASE_NUMBER), ...env };
  worker = await createTestWorker(workerEnv, await connect(), { dispatches: true });
  await worker.init();
}
// Also closes all stores.
afterEach(async () => {
  await worker.close();
  await testApp.app.close();
});

const http = () => request(testApp.app.getHttpServer());
const as = ({ token }: Actor) => ({ Authorization: `Bearer ${token}` });

async function createActors(riders: number) {
  const response = await http()
    .post('/api/eval/actors')
    .send({ riders, restaurants: 1, customers: 1, near: PLACE, rider_capacity: 2 });
  expect(response.status).toBe(201);
  const actors = response.body as Record<'riders' | 'restaurants' | 'customers', Actor[]>;
  for (const rider of actors.riders) {
    const ping = await http().post(`/api/riders/${rider.id}/location`).set(as(rider)).send(PLACE);
    expect(Math.floor(ping.status / 100)).toBe(2);
  }
  return {
    riders: actors.riders,
    restaurant: actors.restaurants[0]!,
    customer: actors.customers[0]!,
  };
}

const setStatus = (orderId: string, actor: Actor, status: string) =>
  http().post(`/api/orders/${orderId}/status`).set(as(actor)).send({ status });

async function placeOrder(customer: Actor, restaurant: Actor) {
  const placed = await http()
    .post('/api/orders')
    .set({ ...as(customer), 'Idempotency-Key': randomUUID() })
    // The brief does not define this body. These are the most likely names (master plan §11.3).
    .send({
      restaurant_id: restaurant.id,
      items: [{ name: 'Masala Dosa', quantity: 2, price: 99.5 }],
    });
  expect(placed.status).toBe(201);
  return placed.body as Order;
}

/** Sends the signed webhook of the payment provider. */
async function pay(order: Order) {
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
}

async function readyOrder(customer: Actor, restaurant: Actor) {
  const order = await placeOrder(customer, restaurant);
  await pay(order);
  expect((await setStatus(order.id, restaurant, 'READY')).status).toBe(200);
  return order;
}

async function offersOf(rider: Actor) {
  const response = await http().get(`/api/riders/${rider.id}/offers`).set(as(rider));
  expect(response.status).toBe(200);
  return (response.body as { offers: Offer[] }).offers;
}

/** Asks for the offers of these riders again and again until one of them has the order. */
async function waitForOffer(riders: Actor[], orderId: string) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    for (const rider of riders) {
      const offer = (await offersOf(rider)).find(({ order_id }) => order_id === orderId);
      if (offer) return { rider, offerId: offer.offer_id };
    }
    await sleep(50);
  }
  throw new Error('No rider got an offer');
}

const accept = (rider: Actor, offerId: string) =>
  http().post(`/api/riders/${rider.id}/offers/${offerId}/accept`).set(as(rider));

it('a paid order that is READY is offered to a rider, who delivers it', async () => {
  await start();
  const { riders, restaurant, customer } = await createActors(1);
  const order = await readyOrder(customer, restaurant);
  const expectStatus = async (status: string) => {
    const response = await http().get(`/api/orders/${order.id}`).set(as(customer));
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ id: order.id, status, total: order.total });
  };

  const { rider, offerId } = await waitForOffer(riders, order.id);
  expect((await accept(rider, offerId)).status).toBe(200);
  expect(await offersOf(rider)).toEqual([]);
  await expectStatus('READY');

  for (const status of ['PICKED_UP', 'DELIVERED']) {
    expect((await setStatus(order.id, rider, status)).status).toBe(200);
    await expectStatus(status);
  }
});

it('an order goes to the next rider when the first one does not answer in time', async () => {
  await start({ OFFER_TIMEOUT_SECONDS: '2' });
  const { riders, restaurant, customer } = await createActors(2);
  const order = await readyOrder(customer, restaurant);

  const first = await waitForOffer(riders, order.id);
  const others = riders.filter(({ id }) => id !== first.rider.id);
  const second = await waitForOffer(others, order.id);
  expect(await offersOf(first.rider)).toEqual([]);

  const late = await accept(first.rider, first.offerId);
  expect(Math.floor(late.status / 100)).toBe(4);
  expect((await accept(second.rider, second.offerId)).status).toBe(200);
  // Only the second rider may bring the order.
  expect(Math.floor((await setStatus(order.id, first.rider, 'PICKED_UP')).status / 100)).toBe(4);
  expect((await setStatus(order.id, second.rider, 'PICKED_UP')).status).toBe(200);
});

it('a customer follows the order live, from before the payment to the delivery', async () => {
  await start();
  const { riders, restaurant, customer } = await createActors(1);
  const order = await placeOrder(customer, restaurant);
  const { port } = testApp.app.getHttpServer().address() as AddressInfo;
  const url = `http://127.0.0.1:${port}/api/orders/${order.id}/track`;
  const stream = await requestStream(url, as(customer)).opened;
  expect(stream.status).toBe(200);
  expect(stream.headers['content-type']).toMatch(/^text\/event-stream/);
  // The brief names no events. These names are ours (master plan §14.2).
  expect((await stream.next('snapshot')).data).toMatchObject({
    id: order.id,
    status: 'PLACED',
    total: order.total,
  });

  const etas: number[] = [];
  const ping = async (rider: Actor, position: typeof PLACE) => {
    const sent = await http()
      .post(`/api/riders/${rider.id}/location`)
      .set(as(rider))
      .send(position);
    expect(Math.floor(sent.status / 100)).toBe(2);
    const isHere = ({ data }: { data: object }) =>
      Object.entries(position).every(
        ([key, value]) => (data as typeof PLACE)[key as 'lat'] === value,
      );
    await stream.until(() => stream.of('location').some(isHere));
    const { eta } = stream.of('location').find(isHere)!.data as { eta: { eta_seconds: number } };
    etas.push(eta.eta_seconds);
  };

  await pay(order);
  expect((await setStatus(order.id, restaurant, 'READY')).status).toBe(200);
  const { rider, offerId } = await waitForOffer(riders, order.id);
  expect((await accept(rider, offerId)).status).toBe(200);
  await stream.next('assignment');
  await ping(rider, { lat: 13.02, lng: 77.59 });
  await ping(rider, { lat: 12.98, lng: 77.59 });
  expect((await setStatus(order.id, rider, 'PICKED_UP')).status).toBe(200);
  await ping(rider, { lat: 12.975, lng: 77.59 });
  expect((await setStatus(order.id, rider, 'DELIVERED')).status).toBe(200);
  await stream.closed();

  expect(stream.of('status').map(({ data }) => data.status)).toEqual([
    'ACCEPTED',
    'READY',
    'PICKED_UP',
    'DELIVERED',
  ]);
  for (const seconds of etas) expect(seconds).toBeGreaterThan(0);
  // The rider comes closer.
  expect(etas[1]).toBeLessThan(etas[0]!);
  expect(etas[2]).toBeLessThan(etas[1]!);
});
