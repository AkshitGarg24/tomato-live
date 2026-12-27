import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { createLogger } from '../../src/common/logger/logger';
import type { Database } from '../../src/database/connect-database';
import { databaseTime } from '../../src/database/database-time';
import { offers } from '../../src/database/schema/offers';
import { TokenService } from '../../src/modules/auth/token.service';
import { OffersService } from '../../src/modules/dispatch/offers.service';
import { JobsService } from '../../src/queue/jobs.service';
import { connectRedis } from '../../src/redis/connect-redis';
import { rider } from '../support/callers';
import { createTestApp, TestApp } from '../support/test-app';
import { RedisProxy } from './setup/redis-proxy';
import { connectTestRedis, testRedisUrl } from './setup/test-redis';
import { connectTestDatabase, createOrder, createRider, offerOf } from './setup/test-rows';

const DATABASE_NUMBER = 17;

let database: Database;
let redis: Redis;
/** Between the app and Redis. The tests themselves use `redis`. */
let proxy: RedisProxy;
let testApp: TestApp;

// Each test gets an app and a database of its own, because the metrics count from the start of the app.
beforeEach(async () => {
  database = await connectTestDatabase();
  redis = await connectTestRedis(DATABASE_NUMBER);
  await redis.flushdb();
  proxy = new RedisProxy(new URL(testRedisUrl(DATABASE_NUMBER)));
  const appRedis = await connectRedis(
    await proxy.listen(),
    createLogger({ write: () => undefined }),
  );
  testApp = await createTestApp([], {}, { database, redis: appRedis });
});
afterEach(async () => {
  jest.restoreAllMocks();
  // Also closes the database.
  await testApp.app.close();
  proxy.close();
  redis.disconnect();
});

const http = () => request(testApp.app.getHttpServer());

/** Every value by its name and labels, such as queue_jobs{queue="dispatch",state="waiting"}. */
async function readMetrics(): Promise<Map<string, number>> {
  const { text } = await http().get('/metrics').expect(200);
  const lines = text.matchAll(/^([a-z_]+(?:\{.*\})?) (\S+)$/gm);
  return new Map([...lines].map(([, name, value]) => [name!, Number(value)]));
}

async function offersByStatus() {
  const metrics = await readMetrics();
  const statuses = ['PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED'];
  return statuses.map((status) => metrics.get(`dispatch_offers{status="${status}"}`));
}

const jobsIn = (metrics: Map<string, number>, queue: string) =>
  ['waiting', 'active', 'delayed'].map((state) =>
    metrics.get(`queue_jobs{queue="${queue}",state="${state}"}`),
  );

const assignTimes = (metrics: Map<string, number>) => ({
  count: metrics.get('dispatch_time_to_assign_seconds_count'),
  sum: metrics.get('dispatch_time_to_assign_seconds_sum'),
});

/** Offers an order, which is READY for this many seconds, to a new rider. */
async function offerAfter(seconds: number, status: 'PENDING' | 'EXPIRED' = 'PENDING') {
  const now = await databaseTime(database);
  const readyAt = new Date(now.getTime() - seconds * 1000);
  const order = await createOrder(database, { status: 'READY', readyAt });
  const { id: riderId } = await createRider(database);
  const [offer] = await database
    .insert(offers)
    .values(offerOf(order.id, riderId, status))
    .returning();
  return { riderId, offerId: offer!.id };
}

const answer = (action: 'accept' | 'decline', { riderId, offerId }: Record<string, string>) =>
  http()
    .post(`/api/riders/${riderId}/offers/${offerId}/${action}`)
    .set('Authorization', `Bearer ${testApp.app.get(TokenService).issue(rider(riderId!)).token}`);

it('measures the time from READY to the accept, once per order', async () => {
  const offer = await offerAfter(25);
  await answer('accept', offer).expect(200);
  await answer('accept', offer).expect(200);
  await answer('accept', await offerAfter(40, 'EXPIRED')).expect(409);
  await answer('decline', await offerAfter(50)).expect(200);

  const metrics = await readMetrics();
  const { count, sum } = assignTimes(metrics);
  expect(count).toBe(1);
  expect(sum).toBeGreaterThanOrEqual(25);
  expect(sum).toBeLessThan(30);
  const upTo = (seconds: number) =>
    metrics.get(`dispatch_time_to_assign_seconds_bucket{le="${seconds}"}`);
  expect([upTo(20), upTo(30), upTo(1800)]).toEqual([0, 1, 1]);
});

it('counts the offers by status, also those without any', async () => {
  await answer('accept', await offerAfter(1)).expect(200);
  await offerAfter(1, 'EXPIRED');
  await offerAfter(1, 'EXPIRED');

  expect(await offersByStatus()).toEqual([0, 1, 0, 2, 0]);
});

it('counts the jobs by queue and state', async () => {
  const jobs = testApp.app.get(JobsService, { strict: false });
  await jobs.dispatchOrder(randomUUID());
  await jobs.dispatchOrder(randomUUID());
  await jobs.expireOffer(randomUUID());

  const metrics = await readMetrics();
  expect(jobsIn(metrics, 'dispatch')).toEqual([2, 0, 0]);
  expect(jobsIn(metrics, 'match-rider')).toEqual([0, 0, 0]);
  expect(jobsIn(metrics, 'expire-offer')).toEqual([0, 0, 1]);
});

it('counts the offers at most once in 10 seconds', async () => {
  const countByStatus = jest.spyOn(OffersService.prototype, 'countByStatus');
  const now = jest.spyOn(performance, 'now');
  // Whole, because with decimals (startedAt + 10_000) - startedAt can be a bit less than 10_000.
  const startedAt = Math.round(performance.now());
  now.mockImplementation(() => startedAt);
  await Promise.all(Array.from({ length: 5 }, readMetrics));
  await offerAfter(1);
  now.mockImplementation(() => startedAt + 9_999);
  expect(await offersByStatus()).toEqual([0, 0, 0, 0, 0]);
  expect(countByStatus).toHaveBeenCalledTimes(1);

  now.mockImplementation(() => startedAt + 10_000);
  expect(await offersByStatus()).toEqual([1, 0, 0, 0, 0]);
  expect(countByStatus).toHaveBeenCalledTimes(2);
});

const UNKNOWN_OFFERS = [NaN, NaN, NaN, NaN, NaN];
const UNKNOWN_JOBS = [NaN, NaN, NaN];

it('returns all other metrics when the offers cannot be counted, and tries again at once', async () => {
  jest
    .spyOn(OffersService.prototype, 'countByStatus')
    .mockRejectedValueOnce(new Error('no database'));

  expect(await offersByStatus()).toEqual(UNKNOWN_OFFERS);
  expect(await offersByStatus()).toEqual([0, 0, 0, 0, 0]);
});

it('waits at most 5 seconds for Postgres', async () => {
  jest
    .spyOn(OffersService.prototype, 'countByStatus')
    .mockReturnValue(new Promise(() => undefined));

  const startedAt = performance.now();
  const metrics = await readMetrics();
  expect(performance.now() - startedAt).toBeLessThan(6_000);
  expect(metrics.get('dispatch_offers{status="PENDING"}')).toBeNaN();
  expect(jobsIn(metrics, 'dispatch')).toEqual([0, 0, 0]);
  expect(metrics.get('process_resident_memory_bytes')).toBeGreaterThan(0);
});

it.each([
  { problem: 'is down', start: () => proxy.close(), limitMs: 1_000 },
  { problem: 'does not answer', start: () => void proxy.hold(), limitMs: 6_000 },
])('returns all other metrics when Redis $problem', async ({ start, limitMs }) => {
  await offerAfter(1);
  start();

  const startedAt = performance.now();
  const metrics = await readMetrics();
  expect(performance.now() - startedAt).toBeLessThan(limitMs);
  for (const queue of ['dispatch', 'match-rider', 'expire-offer']) {
    expect(jobsIn(metrics, queue)).toEqual(UNKNOWN_JOBS);
  }
  expect(metrics.get('dispatch_offers{status="PENDING"}')).toBe(1);
  expect(assignTimes(metrics)).toEqual({ count: 0, sum: 0 });
  expect(metrics.get('process_resident_memory_bytes')).toBeGreaterThan(0);
});
