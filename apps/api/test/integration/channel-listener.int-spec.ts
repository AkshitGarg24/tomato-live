import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Redis } from 'ioredis';
import { createLogger } from '../../src/common/logger/logger';
import { ChannelListener, Listener, ListenerTimes } from '../../src/redis/channel-listener';
import { connectRedis } from '../../src/redis/connect-redis';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, createTestWorker, TestApp } from '../support/test-app';
import { RedisProxy } from './setup/redis-proxy';
import { connectTestRedis, testRedisUrl } from './setup/test-redis';

const DATABASE_NUMBER = 20;

/** Sends the messages, and asks Redis about its connections. */
let redis: Redis;
/** Between the app and Redis. */
let proxy: RedisProxy;
let testApp: TestApp;
/** Outside of a request, nestjs-pino writes everything to the first logger of the process. */
let logLines: string[] | undefined;
let listener: ChannelListener;
let channel: string;

const connect = (url: string) => connectRedis(url, createLogger({ write: () => undefined }));

beforeAll(async () => (redis = await connectTestRedis(DATABASE_NUMBER)));
beforeEach(async () => {
  // Not "chan:", because other test files read all of those as JSON.
  channel = `listener-test:${randomUUID()}`;
  proxy = new RedisProxy(new URL(testRedisUrl(DATABASE_NUMBER)));
  await startApp(await proxy.listen());
});
afterEach(async () => {
  await testApp.app.close();
  proxy.close();
});
afterAll(() => redis.disconnect());

async function startApp(url: string) {
  testApp = await createTestApp([], {}, { ...fakeStores(), redis: await connect(url) });
  logLines ??= testApp.logLines;
  logLines.length = 0;
  listener = testApp.app.get(ChannelListener);
  // Changed before the first use, so that no test waits for 15 seconds.
  Object.assign(testApp.app.get(ListenerTimes), { pingEveryMs: 100, answerWithinMs: 300 });
}

/** Remembers what it gets. */
function recorder() {
  const got: unknown[] = [];
  const events: Listener = {
    onMessage: (content) => got.push(content),
    onBack: () => got.push('back'),
  };
  return { got, ...events };
}

const send = (n: number, to = channel) => redis.publish(to, JSON.stringify({ n }));
const subscriptions = async () => (await redis.pubsub('NUMSUB', channel))[1];
/** The connections of this file to Redis, without the one that asks. */
const connections = async () =>
  ((await redis.client('LIST')) as string)
    .split('\n')
    .filter((line) => line.includes(` db=${DATABASE_NUMBER} `)).length - 1;

const logsOf = (message: string) =>
  logLines!
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.message === message);

async function waitUntil(condition: () => boolean | Promise<boolean>) {
  const deadline = performance.now() + 5_000;
  while (!(await condition())) {
    if (performance.now() > deadline) throw new Error('Waited too long');
    await sleep(10);
  }
}

it('uses the times of the section file', () => {
  expect(new ListenerTimes()).toEqual({ pingEveryMs: 15_000, answerWithinMs: 5_000 });
});

describe('listeners of one channel', () => {
  it('share one subscription, which ends with the last of them', async () => {
    const [first, second] = [recorder(), recorder()];
    const [stopFirst, stopSecond] = await Promise.all([
      listener.listen(channel, first),
      listener.listen(channel, second),
    ]);
    expect(await subscriptions()).toBe(1);
    await send(1);
    await waitUntil(() => first.got.length === 1 && second.got.length === 1);

    stopFirst();
    stopFirst();
    await send(2);
    await waitUntil(() => second.got.length === 2);
    expect(first.got).toEqual([{ n: 1 }]);
    expect(second.got).toEqual([{ n: 1 }, { n: 2 }]);

    stopSecond();
    await waitUntil(async () => (await subscriptions()) === 0);
  });

  it('get only the messages of their channel', async () => {
    const [mine, other] = [recorder(), recorder()];
    await listener.listen(channel, mine);
    await listener.listen(`${channel}:other`, other);
    await send(1, `${channel}:other`);
    await send(2);
    await waitUntil(() => mine.got.length === 1 && other.got.length === 1);

    expect([mine.got, other.got]).toEqual([[{ n: 2 }], [{ n: 1 }]]);
  });

  it('can start and stop 200 times at once', async () => {
    const last = recorder();
    const others = Array.from({ length: 200 }, async (_, index) => {
      await sleep(index % 7);
      const stop = await listener.listen(channel, recorder());
      await sleep(index % 5);
      stop();
    });
    await sleep(3);
    await listener.listen(channel, last);
    await Promise.all(others);
    await send(1);

    await waitUntil(() => last.got.length === 1);
    expect(await subscriptions()).toBe(1);
  });

  it('get their messages when they join while the last one leaves', async () => {
    for (let n = 1; n <= 20; n++) {
      const next = recorder();
      const stop = await listener.listen(channel, recorder());
      stop();
      const stopNext = await listener.listen(channel, next);
      await send(n);
      await waitUntil(() => next.got.length === 1);
      stopNext();
    }
  });

  it('get nothing after another one has stopped them', async () => {
    const [first, stopped] = [recorder(), recorder()];
    let stop = () => {};
    await listener.listen(channel, {
      onMessage: (content) => {
        stop();
        first.onMessage(content);
      },
      onBack: first.onBack,
    });
    stop = await listener.listen(channel, stopped);
    await send(1);
    await waitUntil(() => first.got.length === 1);

    expect(stopped.got).toEqual([]);
  });

  it('do not disturb each other with an error', async () => {
    const good = recorder();
    await listener.listen(channel, {
      ...recorder(),
      onMessage: () => {
        throw new Error('Test failure');
      },
    });
    await listener.listen(channel, good);
    await redis.publish(channel, 'no JSON');
    await send(1);
    await waitUntil(() => good.got.length === 1);

    expect(good.got).toEqual([{ n: 1 }]);
    expect(logsOf('redis.listener_failed')).toMatchObject([
      { level: 'error', channel },
      { level: 'error', channel, err: { message: 'Test failure' } },
    ]);
  });
});

describe('a lost connection', () => {
  it('subscribes to all channels again before it says that it is back', async () => {
    const names = [channel, `${channel}:2`, `${channel}:3`];
    const recorders = names.map(() => recorder());
    for (const [index, name] of names.entries()) {
      const { got, onMessage } = recorders[index]!;
      await listener.listen(name, {
        onMessage,
        onBack: () => {
          got.push('back');
          for (const each of names) void send(1, each);
        },
      });
    }
    proxy.cut();
    await waitUntil(() => recorders.every(({ got }) => got.length === 4));

    for (const { got } of recorders) {
      expect(got).toEqual(['back', { n: 1 }, { n: 1 }, { n: 1 }]);
    }
    expect(logsOf('redis.listener_lost')).toMatchObject([{ level: 'warn' }]);
    expect(logsOf('redis.listener_back')).toMatchObject([{ level: 'info' }]);
  });

  it('is noticed when Redis does not answer any more', async () => {
    const one = recorder();
    await listener.listen(channel, one);
    // Long enough for several answers: a healthy connection stays open.
    await sleep(500);
    expect(logsOf('redis.listener_lost')).toEqual([]);

    void proxy.hold();
    await waitUntil(() => logsOf('redis.listener_lost').length === 1);
    proxy.cut();
    await waitUntil(() => one.got.length === 1);
    await send(1);
    await waitUntil(() => one.got.length === 2);
    expect(one.got).toEqual(['back', { n: 1 }]);
  });

  it('refuses new listeners at once, and keeps the old ones', async () => {
    const [old, refused, next] = [recorder(), recorder(), recorder()];
    await listener.listen(channel, old);
    const port = proxy.port;
    proxy.close();
    await waitUntil(() => logsOf('redis.listener_lost').length === 1);

    const startedAt = performance.now();
    await expect(listener.listen(channel, refused)).rejects.toThrow();
    expect(performance.now() - startedAt).toBeLessThan(200);

    await proxy.listen(port);
    await waitUntil(() => old.got.length === 1);
    await listener.listen(channel, next);
    await send(1);
    await waitUntil(() => old.got.length === 2 && next.got.length === 1);
    expect(refused.got).toEqual([]);
  });

  it('can also be the first one', async () => {
    const port = proxy.port;
    proxy.close();
    await expect(listener.listen(channel, recorder())).rejects.toThrow();

    await proxy.listen(port);
    const one = recorder();
    await waitUntil(() =>
      listener.listen(channel, one).then(
        () => true,
        () => false,
      ),
    );
    await send(1);
    await waitUntil(() => one.got.includes('back') || one.got.length === 1);
    expect(await subscriptions()).toBe(1);
  });
});

describe('the connection', () => {
  it('opens with the first listener, and closes with the app', async () => {
    await waitUntil(async () => (await connections()) === 1);
    await listener.listen(channel, recorder());
    expect(await connections()).toBe(2);

    await testApp.app.close();
    await waitUntil(async () => (await connections()) === 0);
    await expect(listener.listen(channel, recorder())).rejects.toThrow('Connection is closed');
  });

  it('is never opened by a worker', async () => {
    const shared = await connectTestRedis(DATABASE_NUMBER);
    const duplicate = jest.spyOn(shared, 'duplicate');
    const worker = await createTestWorker(
      { REDIS_URL: testRedisUrl(DATABASE_NUMBER) },
      { ...fakeStores(), redis: shared },
    );
    await worker.init();

    // BullMQ copies the connection too. Only ours does not subscribe again itself.
    const ours = duplicate.mock.calls.findIndex(([changes]) => changes?.autoResubscribe === false);
    const connection = duplicate.mock.results[ours]!.value as Redis;
    expect(connection.status).toBe('wait');
    const isClosed = once(shared, 'end');
    await worker.close();
    await isClosed;
    expect(connection.status).toBe('end');
  });
});
