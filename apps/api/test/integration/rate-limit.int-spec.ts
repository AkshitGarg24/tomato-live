import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import { createLogger } from '../../src/common/logger/logger';
import { BEHIND_PROXY } from '../../src/common/rate-limit/client-address';
import { HIGH_LIMIT, RateLimitStore } from '../../src/common/rate-limit/rate-limit-store';
import { connectRedis } from '../../src/redis/connect-redis';
import { customer, rider } from '../support/callers';
import { bearerOf } from '../support/event-stream';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, TestApp } from '../support/test-app';
import { RedisProxy, timeWhileDisconnected, timeWhileSilent } from './setup/redis-proxy';
import { testRedisUrl } from './setup/test-redis';

const DATABASE_NUMBER = 28;

let testApp: TestApp;
let redis: Redis;
let proxy: RedisProxy;

beforeAll(async () => {
  proxy = new RedisProxy(new URL(testRedisUrl(DATABASE_NUMBER)));
  redis = await connectRedis(await proxy.listen(), createLogger({ write: () => undefined }));
  // Every request below fails its validation, after it was counted. So no test needs Postgres.
  const stores = { ...fakeStores(), redis };
  testApp = await createTestApp([], { NODE_ENV: 'production' }, stores, undefined, {
    limitsRequests: true,
  });
});
beforeEach(() => redis.flushdb());
afterAll(async () => {
  await testApp.app.close();
  proxy.close();
});

const http = () => request(testApp.app.getHttpServer());

function post(path: string, body: object, { user, ip }: { user?: AuthUser; ip?: string } = {}) {
  const sent = http().post(path).send(body);
  if (user) void sent.set('Authorization', bearerOf(testApp.app, user));
  if (ip) void sent.set('X-Real-IP', ip);
  return sent;
}

/** The status codes of this many requests, one after the other. */
async function statusesOf(count: number, send: () => request.Test): Promise<number[]> {
  const statuses = [];
  for (let index = 0; index < count; index++) statuses.push((await send()).status);
  return statuses;
}

const allowed = (count: number) => Array<number>(count).fill(400);
const ask = (user: AuthUser) => post('/api/support/ask', {}, { user });

describe('rate limits', () => {
  it('refuse the 11th question of a user within a minute, but not of another user', async () => {
    const [first, second] = [customer(randomUUID()), customer(randomUUID())];
    expect(await statusesOf(11, () => ask(first))).toEqual([...allowed(10), 429]);
    expect((await ask(second)).status).toBe(400);
  });

  it('answer with the standard error and the time to wait', async () => {
    const user = customer(randomUUID());
    await statusesOf(10, () => ask(user));
    const answer = await ask(user);
    const seconds = Number(answer.headers['retry-after']);
    expect(seconds).toBeGreaterThan(50);
    expect(seconds).toBeLessThanOrEqual(60);
    expect(answer.body).toMatchObject({
      error: {
        code: 'RATE_LIMITED',
        details: { retry_after_seconds: seconds },
        request_id: expect.any(String) as string,
      },
    });
  });

  it('show how many requests are left', async () => {
    const user = customer(randomUUID());
    await ask(user);
    const { headers } = await ask(user);
    expect(headers).toMatchObject({ 'ratelimit-limit': '10', 'ratelimit-remaining': '8' });
    expect(Number(headers['ratelimit-reset'])).toBeGreaterThan(50);
  });

  it('allow the next request when the minute is over', async () => {
    const user = customer(randomUUID());
    await statusesOf(11, () => ask(user));
    const [key] = await redis.keys('rl:*');
    await redis.pexpire(key!, 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await ask(user)).status).toBe(400);
  });

  it('count exactly when many requests come at once', async () => {
    const user = customer(randomUUID());
    const answers = await Promise.all(Array.from({ length: 30 }, () => ask(user)));
    expect(answers.filter(({ status }) => status === 400)).toHaveLength(10);
  });

  it('count logins by address and email, and registrations by address', async () => {
    const login = (email: string, ip: string) => post('/api/auth/login', { email }, { ip });
    expect(await statusesOf(11, () => login('a@example.com', '1.1.1.1'))).toEqual([
      ...allowed(10),
      429,
    ]);
    expect((await login(' A@Example.com', '1.1.1.1')).status).toBe(429);
    expect((await login('b@example.com', '1.1.1.1')).status).toBe(400);
    expect((await login('a@example.com', '2.2.2.2')).status).toBe(400);

    const register = (ip: string) => post('/api/auth/register', {}, { ip });
    expect(await statusesOf(6, () => register('1.1.1.1'))).toEqual([...allowed(5), 429]);
    expect((await register('2.2.2.2')).status).toBe(400);
  });

  it('use the address of the connection without the proxy, whatever the client sends', async () => {
    const { app } = testApp;
    app.set(BEHIND_PROXY, false);
    try {
      let invented = 0;
      const register = () => post('/api/auth/register', {}, { ip: `9.9.9.${invented++}` });
      expect(await statusesOf(6, register)).toEqual([...allowed(5), 429]);
    } finally {
      app.set(BEHIND_PROXY, true);
    }
  });

  it('are ten times the load of the judges for orders, locations and offers', async () => {
    const user = rider(randomUUID());
    const routes = [
      ['post', '/api/orders'],
      ['post', '/api/orders/x/status'],
      ['get', '/api/orders/x'],
      ['get', '/api/orders/x/track'],
      ['post', `/api/riders/x/location`],
      ['get', '/api/riders/x/offers'],
      ['post', '/api/riders/x/offers/x/accept'],
      ['post', '/api/riders/x/offers/x/decline'],
    ] as const;
    for (const [method, path] of routes) {
      const { headers } = await http()
        [method](path)
        .set('Authorization', bearerOf(testApp.app, user));
      expect([path, headers['ratelimit-limit']]).toEqual([path, '1500']);
    }
  });

  it('of 1,500 also hold, without a request to Redis', async () => {
    const store = new RateLimitStore(redis);
    const count = (key: string, ttlMs: number) => store.increment(key, ttlMs, HIGH_LIMIT);
    for (let index = 0; index < HIGH_LIMIT; index++) await count('first', 60_000);
    expect(await count('first', 60_000)).toMatchObject({ isBlocked: true, timeToExpire: 60 });
    expect(await count('second', 20)).toMatchObject({ isBlocked: false, totalHits: 1 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(await count('second', 20)).toMatchObject({ totalHits: 1 });
    expect(await redis.keys('*')).toEqual([]);
  });

  it('do not exist for webhooks, the eval hook and the health check', async () => {
    const answers = [
      await post('/api/payments/webhook', {}),
      await post('/api/eval/actors', {}),
      await http().get('/health/live'),
    ];
    for (const { status, headers } of answers) {
      expect(status).not.toBe(429);
      expect(headers).not.toHaveProperty('ratelimit-limit');
    }
  });

  it('let every request through while Redis is down or silent', async () => {
    const user = customer(randomUUID());
    const send = async () => {
      expect(await statusesOf(12, () => ask(user))).toEqual(allowed(12));
    };
    expect(await timeWhileDisconnected(redis, send)).toBeLessThan(1_000);
    const one = async () => {
      expect((await ask(user)).status).toBe(400);
    };
    expect(await timeWhileSilent(proxy, redis, one)).toBeLessThan(1_000);
    expect(testApp.logLines.filter((line) => line.includes('rate_limit.failed'))).not.toEqual([]);
  });
});
