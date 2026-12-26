import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Logger, Module } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import type { Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { AppConfig } from '../../src/common/config/app-config';
import { createLogger } from '../../src/common/logger/logger';
import { JobsModule } from '../../src/queue/jobs.module';
import {
  DISPATCH_QUEUE,
  EXPIRE_OFFER_QUEUE,
  JobsService,
  MATCH_RIDER_QUEUE,
} from '../../src/queue/jobs.service';
import { JobProcessor, QueueProcessor } from '../../src/queue/queue-processor';
import { QueueModule } from '../../src/queue/queue.module';
import { connectRedis, REDIS } from '../../src/redis/connect-redis';
import { fakeStores } from '../support/fake-stores';
import { createTestWorker, workerLogLines } from '../support/test-app';
import { freePort, redisUrl, startRedis } from './setup/containers';
import { RedisProxy } from './setup/redis-proxy';
import { connectTestRedis, testRedisUrl } from './setup/test-redis';

const DATABASE_NUMBER = 6;

const connect = (url: string) => connectRedis(url, createLogger({ write: () => undefined }));

/** Not once() from node:events, which also fails on the errors of each attempt to reconnect. */
const isBack = (connection: Redis) => new Promise((resolve) => connection.once('ready', resolve));

async function durationOf(work: Promise<unknown>): Promise<number> {
  const startedAt = performance.now();
  await work;
  return performance.now() - startedAt;
}

/** What all workers of this file do with a job. */
const work = jest.fn<Promise<void>, [job: Job<object>]>();

@JobProcessor(DISPATCH_QUEUE)
class TestDispatchProcessor extends QueueProcessor {
  constructor(@Inject(REDIS) redis: Redis, { WORKER_CONCURRENCY }: AppConfig) {
    super(DISPATCH_QUEUE, redis, WORKER_CONCURRENCY);
  }
  process = work;
}

@JobProcessor(MATCH_RIDER_QUEUE)
class TestMatchRiderProcessor extends QueueProcessor {
  constructor(@Inject(REDIS) redis: Redis) {
    super(MATCH_RIDER_QUEUE, redis);
  }
  process = work;
}

@JobProcessor(EXPIRE_OFFER_QUEUE)
class TestExpireOfferProcessor extends QueueProcessor {
  constructor(@Inject(REDIS) redis: Redis) {
    super(EXPIRE_OFFER_QUEUE, redis);
  }
  process = work;
}

@Module({
  imports: [JobsModule, QueueModule],
  providers: [TestDispatchProcessor, TestMatchRiderProcessor, TestExpireOfferProcessor],
})
class TestProcessorsModule {}

async function waitUntil(condition: () => boolean | Promise<boolean>, limitMs = 5_000) {
  const deadline = performance.now() + limitMs;
  while (!(await condition())) {
    if (performance.now() > deadline) throw new Error('Waited too long');
    await sleep(10);
  }
}

describe('with a worker', () => {
  let redis: Redis;
  const workers: TestingModule[] = [];
  /** Ends the jobs that are held by holdJobs(), in the order of their start. */
  let releases: (() => void)[];

  beforeAll(async () => {
    redis = await connectTestRedis(DATABASE_NUMBER);
  });
  beforeEach(async () => {
    await redis.flushdb();
    work.mockReset().mockResolvedValue(undefined);
    releases = [];
    workerLogLines.length = 0;
  });
  afterEach(async () => {
    releases.forEach((release) => release());
    await Promise.all(workers.splice(0).map((worker) => worker.close()));
  });
  afterAll(() => redis.disconnect());

  async function startWorker(
    env: NodeJS.ProcessEnv = {},
    url = testRedisUrl(DATABASE_NUMBER),
  ): Promise<{ jobs: JobsService; worker: TestingModule; shared: Redis }> {
    const shared = await connect(url);
    const stores = { ...fakeStores(), redis: shared };
    const worker = await createTestWorker({ REDIS_URL: url, ...env }, stores, {
      modules: [TestProcessorsModule],
    });
    await worker.init();
    workers.push(worker);
    return { jobs: worker.get(JobsService, { strict: false }), worker, shared };
  }

  /** From now on, a job runs until the test releases it. */
  const holdJobs = () =>
    work.mockImplementation(() => new Promise<void>((resolve) => releases.push(resolve)));

  const logs = (message: string) =>
    workerLogLines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line.message === message);

  it.each([
    ['dispatchOrder', DISPATCH_QUEUE, 'order_id'],
    ['matchRider', MATCH_RIDER_QUEUE, 'rider_id'],
  ] as const)(
    '%s adds one job while another one waits, and keeps one while it runs',
    async (method, queue, field) => {
      const id = randomUUID();
      const waiting = new JobsService(redis, new AppConfig());
      await waiting[method](id);
      await waiting[method](id);
      expect(await redis.llen(`bull:${queue}:wait`)).toBe(1);

      holdJobs();
      const { jobs } = await startWorker();
      await waitUntil(() => releases.length === 1);
      for (let count = 0; count < 3; count++) await jobs[method](id);
      await sleep(300);
      // Never two jobs for the same id at once.
      expect(work).toHaveBeenCalledTimes(1);

      releases[0]!();
      await waitUntil(() => releases.length === 2);
      releases[1]!();
      await sleep(300);
      expect(work.mock.calls.map(([job]) => job.data)).toEqual([{ [field]: id }, { [field]: id }]);
    },
  );

  it('starts the expiry of an offer 0.2 s after its time, once', async () => {
    const { jobs } = await startWorker({ OFFER_TIMEOUT_SECONDS: '1' });
    const offerId = randomUUID();
    const startedAt = Date.now();
    await jobs.expireOffer(offerId);
    await jobs.expireOffer(offerId);
    await waitUntil(() => work.mock.calls.length > 0);
    const duration = Date.now() - startedAt;
    await sleep(500);

    expect(duration).toBeGreaterThanOrEqual(1_200);
    expect(duration).toBeLessThan(2_500);
    expect(work.mock.calls.map(([job]) => job.data)).toEqual([{ offer_id: offerId }]);
  });

  it('repeats a failed job twice, logs each failure, and accepts a new job afterwards', async () => {
    const { jobs } = await startWorker();
    const orderId = randomUUID();
    const startedAt: number[] = [];
    work.mockImplementation(() => {
      startedAt.push(performance.now());
      return Promise.reject(new Error('Test failure'));
    });
    await jobs.dispatchOrder(orderId);
    await waitUntil(() => logs('job.failed').length > 0);

    const fields = { queue: DISPATCH_QUEUE, order_id: orderId };
    expect(logs('job.retried')).toEqual(
      [1, 2].map(
        (attempt) =>
          expect.objectContaining({
            level: 'warn',
            ...fields,
            attempt,
            reason: 'Test failure',
          }) as object,
      ),
    );
    expect(logs('job.failed')).toEqual([
      expect.objectContaining({
        level: 'error',
        ...fields,
        err: expect.objectContaining({ message: 'Test failure' }) as object,
      }),
    ]);
    const [first, second, third] = startedAt as [number, number, number];
    expect(second - first).toBeGreaterThan(490);
    expect(third - second).toBeGreaterThan(990);

    work.mockResolvedValue(undefined);
    await jobs.dispatchOrder(orderId);
    await waitUntil(() => work.mock.calls.length === 4);
  });

  it('runs as many jobs at once as the processor allows', async () => {
    const { jobs } = await startWorker({ WORKER_CONCURRENCY: '3' });
    holdJobs();
    for (let count = 0; count < 5; count++) await jobs.dispatchOrder(randomUUID());
    await waitUntil(() => releases.length === 3);
    await sleep(300);
    expect(releases).toHaveLength(3);

    releases[0]!();
    await waitUntil(() => releases.length === 4);
  });

  it('finishes a running job before the shared connection closes', async () => {
    const { jobs, worker, shared } = await startWorker();
    let answerAtEnd: string | undefined;
    work.mockImplementation(async () => {
      await new Promise<void>((resolve) => releases.push(resolve));
      answerAtEnd = await shared.ping();
    });
    await jobs.dispatchOrder(randomUUID());
    await waitUntil(() => releases.length === 1);
    const closed = worker.close();
    await sleep(500);
    expect(shared.status).toBe('ready');
    releases[0]!();
    await closed;

    expect(answerAtEnd).toBe('PONG');
    expect(logs('BullMQ is closed before it has finished')).toEqual([]);
    expect(await redis.llen(`bull:${DISPATCH_QUEUE}:active`)).toBe(0);
  });

  it('gives the job of a crashed worker to another one within 20 seconds', async () => {
    const proxy = new RedisProxy(new URL(testRedisUrl(DATABASE_NUMBER)));
    const { jobs, shared } = await startWorker({}, await proxy.listen());
    const orderId = randomUUID();
    holdJobs();
    await jobs.dispatchOrder(orderId);
    await waitUntil(() => releases.length === 1);
    await startWorker();
    // Redis hears nothing more from the first worker, as after a crash.
    void proxy.hold();
    const startedAt = performance.now();
    await waitUntil(() => releases.length === 2, 25_000);
    const duration = performance.now() - startedAt;
    // Otherwise BullMQ keeps trying to finish the job, and the test run does not end.
    const ready = isBack(shared);
    proxy.cut();
    await ready;
    releases.forEach((release) => release());
    await Promise.all(workers.splice(0).map((worker) => worker.close()));
    proxy.close();

    expect(work.mock.calls[1]![0].data).toEqual({ order_id: orderId });
    expect(duration).toBeLessThan(20_000);
  });
});

describe('without Redis', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('returns at once while Redis is down, and works again without a restart', async () => {
    const port = await freePort();
    let container = await startRedis(port);
    const redis = await connect(redisUrl(container));
    const jobs = new JobsService(redis, new AppConfig());
    await jobs.dispatchOrder(randomUUID());
    expect(await redis.llen('bull:dispatch:wait')).toBe(1);

    const isLost = new Promise((resolve) => redis.once('close', resolve));
    await container.stop();
    await isLost;
    const [orderId, riderId, offerId] = [randomUUID(), randomUUID(), randomUUID()];
    const durations = [
      await durationOf(jobs.dispatchOrder(orderId)),
      await durationOf(jobs.matchRider(riderId)),
      await durationOf(jobs.expireOffer(offerId)),
    ];
    const ready = isBack(redis);
    container = await startRedis(port);
    await ready;
    await jobs.dispatchOrder(orderId);
    const waiting = await redis.llen('bull:dispatch:wait');
    redis.disconnect();
    await container.stop();

    expect(Math.max(...durations)).toBeLessThan(200);
    expect(warn.mock.calls).toEqual(
      [
        { queue: 'dispatch', order_id: orderId },
        { queue: 'match-rider', rider_id: riderId },
        { queue: 'expire-offer', offer_id: offerId },
      ].map((fields) => [{ ...fields, reason: expect.any(String) as string }, 'job.add_failed']),
    );
    // Only the new job: Redis lost the first one, and nothing was sent again.
    expect(waiting).toBe(1);
  });

  it('returns after 1 second when Redis does not answer', async () => {
    const proxy = new RedisProxy(new URL(testRedisUrl(DATABASE_NUMBER)));
    const redis = await connect(await proxy.listen());
    const jobs = new JobsService(redis, new AppConfig());
    void proxy.hold();
    const duration = await durationOf(jobs.dispatchOrder(randomUUID()));
    redis.disconnect();
    proxy.close();

    expect(duration).toBeGreaterThan(950);
    expect(duration).toBeLessThan(1_500);
    expect(warn.mock.calls).toEqual([
      [expect.objectContaining({ reason: 'no answer within 1000 ms' }), 'job.add_failed'],
    ]);
  });
});
