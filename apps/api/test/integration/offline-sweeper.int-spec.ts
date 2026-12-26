import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { getQueueToken } from '@nestjs/bullmq';
import { TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { StartedTestContainer } from 'testcontainers';
import { AppConfig } from '../../src/common/config/app-config';
import { StartupError } from '../../src/common/errors/startup-error';
import { createLogger } from '../../src/common/logger/logger';
import { LocationService } from '../../src/modules/location/location.service';
import { OFFLINE_RIDERS_QUEUE, OfflineSweeper } from '../../src/modules/location/offline-sweeper';
import { connectRedis } from '../../src/redis/connect-redis';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, createTestWorker, workerLogLines } from '../support/test-app';
import { redisUrl, startRedis } from './setup/containers';
import { connectTestRedis, testRedisUrl } from './setup/test-redis';

const DATABASE_NUMBER = 5;
const PLACE = { lat: 12.97, lng: 77.59 };

interface OfflineMessage {
  type: string;
  rider_id: string;
  last_seen_at: string;
  at: string;
}

let redis: Redis;
let subscriber: Redis;
let received: OfflineMessage[] = [];
const workers: TestingModule[] = [];

beforeAll(async () => {
  redis = await connectTestRedis(DATABASE_NUMBER);
  subscriber = await connectTestRedis(DATABASE_NUMBER);
  subscriber.on('message', (_channel, message) =>
    received.push(JSON.parse(message) as OfflineMessage),
  );
  await subscriber.subscribe('chan:ops');
});
beforeEach(async () => {
  await redis.flushdb();
  received = [];
  workerLogLines.length = 0;
});
afterEach(async () => {
  jest.restoreAllMocks();
  // Each worker also closes its shared connection.
  await Promise.all(workers.splice(0).map((worker) => worker.close()));
});
afterAll(() => {
  redis.disconnect();
  subscriber.disconnect();
});

/** Creates a worker with a shared connection of its own, but does not start it. */
async function newWorker(url = testRedisUrl(DATABASE_NUMBER), env: NodeJS.ProcessEnv = {}) {
  const shared = await connectRedis(url, createLogger({ write: () => undefined }));
  const worker = await createTestWorker(
    { REDIS_URL: url, ...env },
    { ...fakeStores(), redis: shared },
  );
  return {
    worker,
    shared,
    location: worker.get(LocationService),
    queue: worker.get<Queue>(getQueueToken(OFFLINE_RIDERS_QUEUE), { strict: false }),
  };
}

const logs = (message: string) =>
  workerLogLines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.message === message);

async function startWorker(url?: string, env?: NodeJS.ProcessEnv) {
  const created = await newWorker(url, env);
  await created.worker.init();
  workers.push(created.worker);
  return created;
}

/** Stores riders who sent their last ping this long ago. Returns their ids. */
async function silentRiders(count: number, milliseconds: number, connection = redis) {
  const ids = Array.from({ length: count }, () => randomUUID());
  const lastSeen = Date.now() - milliseconds;
  const transaction = connection.multi();
  transaction.geoadd('geo:riders', ...ids.flatMap((id) => [PLACE.lng, PLACE.lat, id]));
  transaction.zadd('riders:last_seen', ...ids.flatMap((id) => [lastSeen, id]));
  for (const id of ids) transaction.hset(`rider:${id}:loc`, { ...PLACE, ts: lastSeen });
  await transaction.exec();
  return ids;
}

const storedIds = async (connection = redis) => ({
  lastSeen: await connection.zrange('riders:last_seen', 0, -1),
  positions: await connection.zrange('geo:riders', 0, -1),
});
const isGone = async (id: string, connection = redis) =>
  (await connection.zscore('riders:last_seen', id)) === null;

async function waitUntil(condition: () => boolean | Promise<boolean>, limitMs = 12_000) {
  const deadline = performance.now() + limitMs;
  while (!(await condition())) {
    if (performance.now() > deadline) throw new Error('Waited too long');
    await sleep(20);
  }
}

/** All database numbers share the channel, so only messages about these riders count. */
const messagesAbout = (ids: string[]) => {
  const wanted = new Set(ids);
  return received.filter(({ rider_id }) => wanted.has(rider_id));
};

describe('removeSilent', () => {
  let service: LocationService;
  beforeAll(() => {
    service = new LocationService(redis, new AppConfig());
  });

  it('removes only riders who are silent for 60 seconds, and keeps their latest position', async () => {
    const [active] = await silentRiders(1, 59_000);
    const [silent] = await silentRiders(1, 61_000);

    expect(await service.removeSilent()).toEqual([silent]);
    expect(await storedIds()).toEqual({ lastSeen: [active], positions: [active] });
    expect(await redis.hget(`rider:${silent}:loc`, 'lat')).toBe('12.97');
    expect(await service.removeSilent()).toEqual([]);
  });

  it('removes 2,500 riders in one call and tells ops about each of them', async () => {
    const ids = await silentRiders(2_500, 61_000);
    const lastSeen = Number(await redis.zscore('riders:last_seen', ids[0]!));
    const startedAt = Date.now();
    const removed = await service.removeSilent();
    const endedAt = Date.now();
    await waitUntil(() => messagesAbout(ids).length >= ids.length);

    expect(removed.sort()).toEqual([...ids].sort());
    expect(await storedIds()).toEqual({ lastSeen: [], positions: [] });
    const messages = messagesAbout(ids);
    expect(messages.map(({ rider_id }) => rider_id).sort()).toEqual(removed);
    const { at } = messages[0]!;
    expect(Date.parse(at)).toBeGreaterThanOrEqual(startedAt);
    expect(Date.parse(at)).toBeLessThanOrEqual(endedAt);
    for (const message of messages) {
      expect(message).toEqual({
        type: 'RIDER_OFFLINE',
        rider_id: message.rider_id,
        last_seen_at: new Date(lastSeen).toISOString(),
        at,
      });
    }
  });
});

describe('the repeating job', () => {
  it('removes silent riders by itself, and logs only runs that removed somebody', async () => {
    await startWorker(undefined, { RIDER_OFFLINE_SECONDS: '2' });
    const ids = await silentRiders(25, 0);
    await waitUntil(async () => (await storedIds()).lastSeen.length === 0, 8_000);
    await waitUntil(() => logs('riders.offline').length > 0);
    // At least one more run, which finds nobody.
    await sleep(6_000);

    expect((await storedIds()).positions).toEqual([]);
    expect(logs('riders.offline')).toEqual([
      expect.objectContaining({ level: 'info', count: 25, rider_ids: expect.any(Array) as [] }),
    ]);
    const logged = logs('riders.offline')[0]!.rider_ids as string[];
    expect(logged).toHaveLength(20);
    expect(ids).toEqual(expect.arrayContaining(logged));
  });

  it('exists once for two workers, which report each rider once', async () => {
    const { queue } = await startWorker();
    await startWorker();
    const ids = await silentRiders(100, 61_000);
    await waitUntil(async () => (await storedIds()).lastSeen.length === 0);
    await sleep(6_000);

    expect(await queue.getJobSchedulersCount()).toBe(1);
    expect(messagesAbout(ids)).toHaveLength(100);
    expect(logs('riders.offline')).toHaveLength(1);
  });

  it('is not registered by the role api', async () => {
    const shared = await connectTestRedis(DATABASE_NUMBER);
    const { app } = await createTestApp(
      [],
      { REDIS_URL: testRedisUrl(DATABASE_NUMBER) },
      { ...fakeStores(), redis: shared },
    );
    await sleep(500);
    await app.close();

    expect(await redis.keys('bull:*')).toEqual([]);
  });

  it('removes everybody and logs both when publishing fails', async () => {
    const { shared } = await startWorker();
    jest.spyOn(shared, 'pipeline').mockImplementation(() => {
      throw new Error('Test failure');
    });
    await silentRiders(1_500, 61_000);
    await waitUntil(() => logs('riders.offline').length > 0);

    expect(await storedIds()).toEqual({ lastSeen: [], positions: [] });
    expect(logs('riders.offline')).toEqual([expect.objectContaining({ count: 1_500 })]);
    expect(logs('location.publish_failed')).toEqual(
      [1_000, 500].map(
        (count) =>
          expect.objectContaining({
            level: 'warn',
            count,
            err: expect.objectContaining({ message: 'Test failure' }) as object,
          }) as object,
      ),
    );
  });

  it('logs a failed run, and the next one works', async () => {
    const created = await newWorker();
    jest.spyOn(created.location, 'removeSilent').mockRejectedValueOnce(new Error('Test failure'));
    const [id] = await silentRiders(1, 61_000);
    await created.worker.init();
    workers.push(created.worker);
    await waitUntil(() => isGone(id!));

    expect(logs('job.failed')).toEqual([
      expect.objectContaining({
        level: 'error',
        queue: OFFLINE_RIDERS_QUEUE,
        err: expect.objectContaining({ message: 'Test failure' }) as object,
      }),
    ]);
  });

  it('finishes its run before the shared connection closes', async () => {
    const created = await newWorker();
    let finish = () => {};
    let answerAtEnd: string | undefined;
    const started = new Promise<void>((resolve) => {
      jest.spyOn(created.location, 'removeSilent').mockImplementation(async () => {
        const finished = new Promise<void>((done) => (finish = done));
        resolve();
        await finished;
        answerAtEnd = await created.shared.ping();
        return [];
      });
    });
    await created.worker.init();
    await started;
    const sharedClosed = new Promise((resolve) => created.shared.once('end', resolve));
    const closed = created.worker.close();
    await sleep(1_000);
    expect(created.shared.status).toBe('ready');
    finish();
    await closed;
    await sharedClosed;

    expect(answerAtEnd).toBe('PONG');
    expect(logs('job.failed')).toEqual([]);
    expect(logs('BullMQ is closed before it has finished')).toEqual([]);
    // The job was also marked as done.
    expect(await redis.llen(`bull:${OFFLINE_RIDERS_QUEUE}:active`)).toBe(0);
  });

  it('refuses to start when BullMQ cannot connect', async () => {
    const shared = await connectTestRedis(DATABASE_NUMBER);
    const worker = await createTestWorker(
      { REDIS_URL: 'redis://:hidden-password@localhost:1' },
      { ...fakeStores(), redis: shared },
    );
    const startedAt = performance.now();
    const error = await worker.init().catch((reason: unknown) => reason);
    const duration = performance.now() - startedAt;
    // close() of an app that did not start only repeats the error.
    await worker.get(OfflineSweeper, { strict: false }).onModuleDestroy();
    shared.disconnect();

    expect(error).toBeInstanceOf(StartupError);
    const { message } = error as Error;
    expect(message).toMatch(
      /^Cannot register the job offline-riders \(REDIS_URL\): .*ECONNREFUSED/,
    );
    expect(message).not.toContain('hidden-password');
    expect(duration).toBeGreaterThan(9_900);
    // Generous, because a busy computer needs longer.
    expect(duration).toBeLessThan(15_000);
  });
});

describe('after Redis lost its data', () => {
  let container: StartedTestContainer;
  let ownRedis: Redis;

  beforeAll(async () => {
    container = await startRedis();
    ownRedis = await connectRedis(redisUrl(container), createLogger({ write: () => undefined }));
  });
  beforeEach(() => ownRedis.flushall());
  afterAll(async () => {
    ownRedis.disconnect();
    await container.stop();
  });

  /** Like a restart of a Redis that keeps nothing. */
  async function loseEverything(shared: Redis) {
    const isBack = new Promise((resolve) => shared.once('ready', resolve));
    await ownRedis.flushall();
    await ownRedis.call('CLIENT', 'KILL', 'TYPE', 'normal', 'SKIPME', 'yes');
    await isBack;
  }

  it('registers the job again', async () => {
    const { shared, queue } = await startWorker(redisUrl(container));
    await loseEverything(shared);
    const [id] = await silentRiders(1, 61_000, ownRedis);
    await waitUntil(() => isGone(id!, ownRedis));

    expect(await queue.getJobSchedulersCount()).toBe(1);
  });

  it('tries again when registering fails', async () => {
    const { shared, queue } = await startWorker(redisUrl(container));
    jest.spyOn(queue, 'upsertJobScheduler').mockRejectedValueOnce(new Error('Test failure'));
    await loseEverything(shared);
    await waitUntil(() => logs('job.register_failed').length > 0);
    expect(await queue.getJobSchedulersCount()).toBe(0);
    await waitUntil(async () => (await queue.getJobSchedulersCount()) === 1);

    expect(logs('job.register_failed')).toEqual([
      expect.objectContaining({
        level: 'warn',
        queue: OFFLINE_RIDERS_QUEUE,
        reason: 'Test failure',
      }),
    ]);
  });
});
