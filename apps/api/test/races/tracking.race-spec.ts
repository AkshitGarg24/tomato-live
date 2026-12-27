import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import { createLogger } from '../../src/common/logger/logger';
import { connectDatabase, DATABASE, type Database } from '../../src/database/connect-database';
import { offers } from '../../src/database/schema/offers';
import type { OrderStatus } from '../../src/modules/orders/orders.dto';
import { OrdersService } from '../../src/modules/orders/orders.service';
import { createTestDatabase } from '../integration/setup/test-database';
import { connectTestRedis } from '../integration/setup/test-redis';
import { createOrder, createRider, offerOf } from '../integration/setup/test-rows';
import { customer, rider, staffOf } from '../support/callers';
import { bearerOf, openStream } from '../support/event-stream';
import { paymentOf, sendWebhook } from '../support/signed-webhook';
import { createTestApp, TestApp } from '../support/test-app';

// The result of a race depends on timing, so each one runs many times (master plan §21).
const ROUNDS = 50;
// Each round of T2 opens 100 connections.
const MANY_STREAMS_ROUNDS = 10;
const DATABASE_NUMBER = 22;
const STATUSES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'];

type Order = Awaited<ReturnType<typeof createOrder>>;

let database: Database;
let testApp: TestApp;
/** A second API process: it shares only Postgres and Redis with the first one. */
let otherApp: TestApp;

/** Each app has connections of its own. */
async function startApp(databaseUrl: string): Promise<TestApp> {
  const silentLogger = createLogger({ write: () => undefined });
  const redis = await connectTestRedis(DATABASE_NUMBER);
  const started = await createTestApp(
    [],
    {},
    { database: await connectDatabase(databaseUrl, silentLogger), redis },
  );
  await started.app.listen(0, '127.0.0.1');
  return started;
}

beforeAll(async () => {
  const databaseUrl = await createTestDatabase();
  testApp = await startApp(databaseUrl);
  otherApp = await startApp(databaseUrl);
  database = testApp.app.get<Database>(DATABASE);
});
afterEach(() => jest.restoreAllMocks());
// Also closes all stores.
afterAll(async () => {
  await testApp.app.close();
  await otherApp.app.close();
});

/** What the actors of an order do, through this API process. */
function actionsOn({ app }: TestApp, order: Order) {
  const post = (user: AuthUser, path: string, body?: object, status = 200) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', bearerOf(app, user))
      .send(body)
      .expect(status);
  const change = (user: AuthUser, status: OrderStatus) =>
    post(user, `/api/orders/${order.id}/status`, { status });
  const answer = async (riderId: string, action: 'accept' | 'decline') => {
    const [offer] = await database.insert(offers).values(offerOf(order.id, riderId)).returning();
    await post(rider(riderId), `/api/riders/${riderId}/offers/${offer!.id}/${action}`);
  };
  return {
    async pay() {
      const paid = await sendWebhook(app, paymentOf(order.id, order.totalPaise / 100));
      expect(paid.status).toBe(200);
    },
    ready: () => change(staffOf(order.restaurantId), 'READY'),
    accept: (riderId: string) => answer(riderId, 'accept'),
    decline: (riderId: string) => answer(riderId, 'decline'),
    ping: (riderId: string, position: { lat: number; lng: number }) =>
      post(rider(riderId), `/api/riders/${riderId}/location`, position, 202),
    async deliver(riderId: string) {
      await change(rider(riderId), 'PICKED_UP');
      await change(rider(riderId), 'DELIVERED');
    },
  };
}

it('T1: a stream that opens during the changes shows every status once', async () => {
  const firstStatuses = new Set<unknown>();
  for (let round = 0; round < ROUNDS; round++) {
    const order = await createOrder(database);
    const { id: riderId } = await createRider(database);
    const actions = actionsOn(testApp, order);
    const live = async () => {
      await actions.pay();
      await actions.ready();
      await actions.accept(riderId);
      await actions.deliver(riderId);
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

it('T2: 100 streams of one order show 10 fast changes, and accepts go on', async () => {
  const orders = testApp.app.get(OrdersService, { strict: false });
  const findVisible = orders.findVisible.bind(orders);
  let reads = 0;
  let mostReads = 0;
  jest.spyOn(orders, 'findVisible').mockImplementation(async (...args) => {
    mostReads = Math.max(mostReads, ++reads);
    try {
      return await findVisible(...args);
    } finally {
      reads--;
    }
  });
  const acceptMs: number[] = [];

  for (let round = 0; round < MANY_STREAMS_ROUNDS; round++) {
    const order = await createOrder(database);
    const riders = await Promise.all(Array.from({ length: 6 }, () => createRider(database)));
    const others = await Promise.all(
      Array.from({ length: 20 }, async () => ({
        order: await createOrder(database, { status: 'READY' }),
        riderId: (await createRider(database)).id,
      })),
    );
    const streams = await Promise.all(
      Array.from({ length: 100 }, () =>
        openStream(testApp.app, customer(order.customerId), order.id),
      ),
    );
    await Promise.all(streams.map((stream) => stream.next('snapshot')));

    const actions = actionsOn(testApp, order);
    const [last, ...first] = riders;
    const change = async () => {
      await actions.pay();
      await actions.ready();
      for (const { id } of first) await actions.decline(id);
      await actions.accept(last!.id);
      await actions.deliver(last!.id);
    };
    const acceptOther = async ({ order: other, riderId }: (typeof others)[number]) => {
      const start = performance.now();
      await actionsOn(testApp, other).accept(riderId);
      acceptMs.push(performance.now() - start);
    };
    await Promise.all([change(), ...others.map(acceptOther)]);
    await Promise.all(streams.map((stream) => stream.closed()));

    const timelines = streams.map(({ events }) =>
      events
        .filter(({ type }) => ['status', 'dispatch', 'assignment'].includes(type))
        .map(({ id, type, data }) => ({ id: Number(id), name: data.status ?? type })),
    );
    const [timeline] = timelines;
    expect(timeline!.map(({ name }) => name)).toEqual([
      'ACCEPTED',
      'READY',
      ...first.map(() => 'dispatch'),
      'assignment',
      'PICKED_UP',
      'DELIVERED',
    ]);
    const ids = timeline!.map(({ id }) => id);
    expect(ids).toEqual([...new Set(ids)].sort((one, other) => one - other));
    for (const other of timelines) expect(other).toEqual(timeline);
    for (const stream of streams) {
      expect(stream.types.at(-1)).toBe('end');
      expect(stream.isComplete).toBe(true);
    }
  }

  // Exactly 3: with fewer, the streams would not have waited for each other.
  expect(mostReads).toBe(3);
  acceptMs.sort((one, other) => one - other);
  const median = acceptMs[Math.floor(acceptMs.length / 2)]!;
  process.stdout.write(
    `T2: accepts took ${median.toFixed(0)} ms (median), ${acceptMs.at(-1)!.toFixed(0)} ms (slowest)\n`,
  );
});

it('T3: a stream shows what happens in another API process', async () => {
  for (let round = 0; round < ROUNDS; round++) {
    const order = await createOrder(database);
    const { id: riderId } = await createRider(database);
    const stream = await openStream(testApp.app, customer(order.customerId), order.id);
    await stream.next('snapshot');

    const actions = actionsOn(otherApp, order);
    const position = { lat: 12.9 + round / 1_000, lng: 77.6 };
    await actions.pay();
    await actions.ready();
    await actions.accept(riderId);
    await actions.ping(riderId, position);
    // Otherwise the order could end before the stream has read the assignment.
    expect((await stream.next('location')).data).toMatchObject(position);
    await actions.deliver(riderId);
    await stream.closed();

    expect(stream.of('status').map(({ data }) => data.status)).toEqual(STATUSES.slice(1));
    expect(stream.of('assignment')).toHaveLength(1);
    expect(stream.types.at(-1)).toBe('end');
    expect(stream.isComplete).toBe(true);
  }
});
