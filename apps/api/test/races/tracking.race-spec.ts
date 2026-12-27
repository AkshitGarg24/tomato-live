import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import type { Database } from '../../src/database/connect-database';
import { offers } from '../../src/database/schema/offers';
import type { OrderStatus } from '../../src/modules/orders/orders.dto';
import { connectTestRedis } from '../integration/setup/test-redis';
import {
  connectTestDatabase,
  createOrder,
  createRider,
  offerOf,
} from '../integration/setup/test-rows';
import { customer, rider, staffOf } from '../support/callers';
import { bearerOf, openStream } from '../support/event-stream';
import { paymentOf, sendWebhook } from '../support/signed-webhook';
import { createTestApp, TestApp } from '../support/test-app';

// The result of a race depends on timing, so each one runs many times (master plan §21).
const ROUNDS = 50;
const DATABASE_NUMBER = 22;
const STATUSES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'];

let database: Database;
let testApp: TestApp;

beforeAll(async () => {
  database = await connectTestDatabase();
  testApp = await createTestApp(
    [],
    {},
    { database, redis: await connectTestRedis(DATABASE_NUMBER) },
  );
  await testApp.app.listen(0, '127.0.0.1');
});
// Also closes both stores.
afterAll(() => testApp.app.close());

const post = (user: AuthUser, path: string, body?: object) =>
  request(testApp.app.getHttpServer())
    .post(path)
    .set('Authorization', bearerOf(testApp.app, user))
    .send(body)
    .expect(200);

it('T1: a stream that opens during the changes shows every status once', async () => {
  const firstStatuses = new Set<unknown>();
  for (let round = 0; round < ROUNDS; round++) {
    const order = await createOrder(database);
    const { id: riderId } = await createRider(database);
    const change = (user: AuthUser, status: OrderStatus) =>
      post(user, `/api/orders/${order.id}/status`, { status });
    const live = async () => {
      const paid = await sendWebhook(testApp.app, paymentOf(order.id, order.totalPaise / 100));
      expect(paid.status).toBe(200);
      await change(staffOf(order.restaurantId), 'READY');
      const [offer] = await database.insert(offers).values(offerOf(order.id, riderId)).returning();
      await post(rider(riderId), `/api/riders/${riderId}/offers/${offer!.id}/accept`);
      await change(rider(riderId), 'PICKED_UP');
      await change(rider(riderId), 'DELIVERED');
    };
    const open = async () => {
      await sleep(round);
      const stream = await openStream(testApp.app, customer(order.customerId), order.id);
      await stream.closed();
      return stream;
    };
    const [stream] = await Promise.all([open(), live()]);

    const [snapshot] = stream.events;
    const { status, rider: assigned } = snapshot!.data;
    const later = stream.of('status').map(({ data }) => data.status);
    firstStatuses.add(status);
    expect(snapshot!.type).toBe('snapshot');
    expect([status, ...later]).toEqual(STATUSES.slice(STATUSES.indexOf(status as string)));
    expect(stream.of('assignment')).toHaveLength(assigned ? 0 : 1);
    expect(stream.types.at(-1)).toBe('end');
    expect(stream.isComplete).toBe(true);
  }
  // Otherwise the streams did not open at different moments.
  expect(firstStatuses.size).toBeGreaterThan(1);
});
