import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { AddressInfo, connect, createServer, Server, Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { StartedTestContainer } from 'testcontainers';
import type { AuthUser } from '../../src/common/auth/auth-user';
import { createLogger } from '../../src/common/logger/logger';
import { TokenService } from '../../src/modules/auth/token.service';
import { LocationService } from '../../src/modules/location/location.service';
import { connectRedis } from '../../src/redis/connect-redis';
import { admin, customer, rider, staffOf } from '../support/callers';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, TestApp } from '../support/test-app';
import { freePort, redisUrl, startRedis } from './setup/containers';
import { connectTestRedis, testRedisUrl } from './setup/test-redis';

const DATABASE_NUMBER = 2;
const PLACE = { lat: 12.97, lng: 77.59 };

/** The database is a fake that answers no query, which proves that a ping needs no Postgres. */
const startApp = (redis: Redis) => createTestApp([], {}, { ...fakeStores(), redis });

let testApp: TestApp;
let redis: Redis;

beforeAll(async () => {
  redis = await connectTestRedis(DATABASE_NUMBER);
  testApp = await startApp(redis);
});
beforeEach(() => redis.flushdb());
// Also closes Redis.
afterAll(() => testApp.app.close());

function sendAs(user: AuthUser, id: string, body: object = PLACE, { app } = testApp) {
  return request(app.getHttpServer())
    .post(`/api/riders/${id}/location`)
    .set('Authorization', `Bearer ${app.get(TokenService).issue(user).token}`)
    .send(body);
}
const ping = (id: string, body: object = PLACE, app = testApp) => sendAs(rider(id), id, body, app);
const service = () => testApp.app.get(LocationService);

/** What Redis stores about the rider. */
async function stored(id: string) {
  const [position] = await redis.geopos('geo:riders', id);
  return {
    position: position && { lat: Number(position[1]), lng: Number(position[0]) },
    lastSeen: await redis.zscore('riders:last_seen', id),
    latest: await redis.hgetall(`rider:${id}:loc`),
  };
}
const NOTHING = { position: null, lastSeen: null, latest: {} };

const silentFor = (id: string, milliseconds: number) =>
  redis.zadd('riders:last_seen', Date.now() - milliseconds, id);

async function metricsOf({ app }: TestApp) {
  const { text } = await request(app.getHttpServer()).get('/metrics').expect(200);
  const valueOf = (name: string) => new RegExp(`^${name} (\\S+)$`, 'm').exec(text)?.[1];
  return {
    pings: valueOf('rider_pings_total'),
    online: valueOf('riders_online'),
    overdue: valueOf('riders_overdue'),
    memory: valueOf('process_resident_memory_bytes'),
  };
}

describe('POST /api/riders/:id/location', () => {
  it('stores the ping everywhere with the time of the answer', async () => {
    const id = randomUUID();
    const startedAt = Date.now();
    const response = await ping(id, { ...PLACE, heading: 90, speed: 6.2 }).expect(202);
    const { server_time } = response.body as { server_time: string };

    expect(response.body).toEqual({ accepted: true, online: true, server_time });
    const ts = Date.parse(server_time);
    expect(new Date(ts).toISOString()).toBe(server_time);
    expect(ts).toBeGreaterThanOrEqual(startedAt);
    expect(ts).toBeLessThanOrEqual(Date.now());

    const { position, lastSeen, latest } = await stored(id);
    expect(position!.lat).toBeCloseTo(PLACE.lat, 4);
    expect(position!.lng).toBeCloseTo(PLACE.lng, 4);
    expect(Number(lastSeen)).toBe(ts);
    expect(latest).toEqual({
      lat: '12.97',
      lng: '77.59',
      ts: String(ts),
      speed: '6.2',
      heading: '90',
    });
  });

  it('replaces the ping before, also a speed that is now unknown', async () => {
    const id = randomUUID();
    await ping(id, { ...PLACE, heading: 90, speed: 6.2 }).expect(202);
    await ping(id, { lat: 13.5, lng: 78.5, recorded_at: '2020-01-01T00:00:00Z' }).expect(202);

    const { position, lastSeen, latest } = await stored(id);
    expect(position!.lat).toBeCloseTo(13.5, 4);
    expect(latest).toEqual({ lat: '13.5', lng: '78.5', ts: lastSeen });
  });

  it.each([
    { lat: 85, lng: 180 },
    { lat: -85, lng: -180 },
    { lat: 0, lng: 0 },
    { lat: 1e-7, lng: -1e-7 },
  ])('can store %j', async (place) => {
    await ping(randomUUID(), place).expect(202);
  });

  it('accepts the id in capital letters', async () => {
    const id = randomUUID();
    await sendAs(rider(id), id.toUpperCase()).expect(202);

    expect((await stored(id)).lastSeen).not.toBeNull();
  });

  it('changes nothing when it refuses a request', async () => {
    const id = randomUUID();
    await silentFor(id, 30_000);
    const before = await stored(id);

    for (const user of [customer(id), staffOf(id), admin]) {
      const refused = await sendAs(user, id).expect(403);
      expect(refused.body).toMatchObject({ error: { code: 'FORBIDDEN' } });
    }
    const other = await sendAs(rider(randomUUID()), id).expect(404);
    expect(other.body).toMatchObject({ error: { code: 'NOT_FOUND' } });
    // The body is checked before the owner.
    await sendAs(rider(randomUUID()), id, {}).expect(400);
    await request(testApp.app.getHttpServer())
      .post(`/api/riders/${id}/location`)
      .send(PLACE)
      .expect(401);
    const invalid = await ping(id, { ...PLACE, lat: 90 }).expect(400);
    expect(invalid.body).toMatchObject({
      error: {
        code: 'VALIDATION_FAILED',
        details: { fields: [{ field: 'lat', issue: 'must be a number from -85 to 85' }] },
      },
    });
    await sendAs(rider(id), 'not-a-uuid').expect(400);

    expect(await stored(id)).toEqual(before);
    expect(await redis.dbsize()).toBe(1);
  });

  it('answers with 500 when Redis refuses a command', async () => {
    await redis.set('geo:riders', 'not a list of positions');
    const response = await ping(randomUUID()).expect(500);

    expect(response.body).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
    expect(testApp.logLines.join()).toContain('WRONGTYPE');
  });
});

describe('commands sent to Redis', () => {
  /** The commands on the connection that sent this rider's id, up to the end of the transaction. */
  async function commandsOf(id: string, work: () => PromiseLike<unknown>): Promise<string[]> {
    const seen: { command: string; args: string[]; source: string }[] = [];
    const monitor = await redis.monitor();
    monitor.on('monitor', (_time: string, [command, ...args]: string[], source: string) =>
      seen.push({ command: command!.toLowerCase(), args, source }),
    );
    // Other test files use the same Redis, so only this connection counts.
    const commands = () => {
      const source = seen.find(({ args }) => args.includes(id))?.source;
      return seen.filter((line) => line.source === source).map(({ command }) => command);
    };

    await work();
    const deadline = performance.now() + 2_000;
    while (!commands().includes('exec') && performance.now() < deadline) await sleep(20);
    monitor.disconnect();
    return commands();
  }

  it('are one transaction for a ping', async () => {
    const id = randomUUID();

    expect(await commandsOf(id, () => ping(id).expect(202))).toEqual([
      'multi',
      'zscore',
      'geoadd',
      'zadd',
      'del',
      'hset',
      'smembers',
      'exec',
    ]);
  });

  it('are one transaction for riders who are put online', async () => {
    const id = randomUUID();

    expect(await commandsOf(id, () => service().putOnline([{ id, ...PLACE }]))).toEqual([
      'multi',
      'geoadd',
      'zadd',
      'hset',
      'exec',
    ]);
  });
});

describe('wasOffline', () => {
  const wasOffline = async (id: string) => (await service().recordPing(id, PLACE)).wasOffline;

  it('is true for the first ping and false for the next', async () => {
    const id = randomUUID();

    expect(await wasOffline(id)).toBe(true);
    expect(await wasOffline(id)).toBe(false);
  });

  it('is true after 60 seconds of silence, before and after the rider was removed', async () => {
    const id = randomUUID();
    await silentFor(id, 58_000);
    expect(await wasOffline(id)).toBe(false);
    await silentFor(id, 60_000);
    expect(await wasOffline(id)).toBe(true);

    await redis.zrem('riders:last_seen', id);
    await redis.zrem('geo:riders', id);
    expect(await wasOffline(id)).toBe(true);
  });

  it('is false for a rider who was just put online', async () => {
    const id = randomUUID();
    await service().putOnline([{ id, ...PLACE }]);

    expect(await wasOffline(id)).toBe(false);
  });
});

describe('publishing to the carried orders', () => {
  it('sends the ping to each order', async () => {
    const id = randomUUID();
    const channels = [randomUUID(), randomUUID()].map((orderId) => `chan:order:${orderId}`);
    await redis.sadd(`rider:${id}:orders`, ...channels.map((name) => name.split(':')[2]!));
    const subscriber = await connectTestRedis(DATABASE_NUMBER);
    const received: [string, unknown][] = [];
    subscriber.on('message', (channel, message) =>
      received.push([channel, JSON.parse(message) as unknown]),
    );
    await subscriber.subscribe(...channels);

    const first = await ping(id, { ...PLACE, heading: 90, speed: 6.2 }).expect(202);
    const second = await ping(id).expect(202);
    const deadline = performance.now() + 2_000;
    while (received.length < 4 && performance.now() < deadline) await sleep(20);
    subscriber.disconnect();

    const timeOf = ({ body }: request.Response) => (body as { server_time: string }).server_time;
    const known = { type: 'location', ...PLACE, heading: 90, speed: 6.2, at: timeOf(first) };
    const unknown = { type: 'location', ...PLACE, heading: null, speed: null, at: timeOf(second) };
    for (const channel of channels) {
      expect(received.filter(([name]) => name === channel).map(([, message]) => message)).toEqual([
        known,
        unknown,
      ]);
    }
    expect(received).toHaveLength(4);
  });

  it('publishes nothing for a rider without orders', async () => {
    // Only publishing uses a pipeline.
    const pipeline = jest.spyOn(redis, 'pipeline');
    await ping(randomUUID()).expect(202);

    expect(pipeline).not.toHaveBeenCalled();
    pipeline.mockRestore();
  });

  it('accepts the ping when publishing fails', async () => {
    const id = randomUUID();
    await redis.sadd(`rider:${id}:orders`, randomUUID());
    const pipeline = jest.spyOn(redis, 'pipeline').mockImplementationOnce(() => {
      throw new Error('Test failure');
    });
    await ping(id).expect(202);
    pipeline.mockRestore();

    expect((await stored(id)).lastSeen).not.toBeNull();
    const line = testApp.logLines.find((text) => text.includes('location.publish_failed'))!;
    expect(JSON.parse(line)).toMatchObject({
      level: 'warn',
      message: 'location.publish_failed',
      rider_id: id,
      err: { message: 'Test failure' },
    });
  });
});

describe('metrics', () => {
  it('counts only stored pings', async () => {
    const before = Number((await metricsOf(testApp)).pings);
    const id = randomUUID();
    await ping(id).expect(202);
    await ping(id).expect(202);
    await ping(id, {}).expect(400);
    await sendAs(rider(randomUUID()), id).expect(404);

    expect(Number((await metricsOf(testApp)).pings)).toBe(before + 2);
  });

  it('counts riders who are online, and those whom the sweeper missed', async () => {
    expect(await metricsOf(testApp)).toMatchObject({ online: '0', overdue: '0' });

    await silentFor(randomUUID(), 0);
    await silentFor(randomUUID(), 55_000);
    await silentFor(randomUUID(), 61_000);
    await silentFor(randomUUID(), 74_000);
    expect(await metricsOf(testApp)).toMatchObject({ online: '2', overdue: '0' });

    await silentFor(randomUUID(), 76_000);
    expect(await metricsOf(testApp)).toMatchObject({ online: '2', overdue: '1' });
  });
});

/** Not once() from node:events, which also fails on the errors of each attempt to reconnect. */
const isBack = (connection: Redis) => new Promise((resolve) => connection.once('ready', resolve));

const expectUnavailable = ({ status, body }: request.Response) => {
  expect(status).toBe(503);
  expect(body).toMatchObject({
    error: {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Locations cannot be stored right now. You can send the location again.',
      details: {},
    },
  });
};

/** Stands between the app and Redis, so that a test decides when a request arrives. */
class RedisProxy {
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private onHeld?: () => void;

  constructor(url: URL) {
    this.server = createServer((client) => {
      const upstream = connect(Number(url.port), url.hostname);
      for (const [from, to] of [
        [client, upstream],
        [upstream, client],
      ] as const) {
        this.sockets.add(from);
        from.on('error', () => undefined);
        from.on('close', () => {
          this.sockets.delete(from);
          to.destroy();
        });
      }
      client.on('data', (data) => (this.onHeld ? this.onHeld() : upstream.write(data)));
      upstream.on('data', (data) => client.write(data));
    });
  }

  async listen(): Promise<number> {
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    return (this.server.address() as AddressInfo).port;
  }

  /** From now on nothing reaches Redis. Resolves when the first request was held back. */
  hold(): Promise<void> {
    return new Promise((resolve) => (this.onHeld = resolve));
  }

  /** Cuts all connections. New ones work again. */
  cut(): void {
    this.onHeld = undefined;
    for (const socket of this.sockets) socket.destroy();
  }

  close(): void {
    this.cut();
    this.server.close();
  }
}

describe('when Redis does not answer', () => {
  let proxy: RedisProxy;
  let proxied: Redis;
  let proxiedApp: TestApp;

  beforeAll(async () => {
    const url = new URL(testRedisUrl(DATABASE_NUMBER));
    proxy = new RedisProxy(new URL(url));
    url.hostname = '127.0.0.1';
    url.port = String(await proxy.listen());
    proxied = await connectRedis(url.toString(), createLogger({ write: () => undefined }));
    proxiedApp = await startApp(proxied);
  });
  afterAll(async () => {
    await proxiedApp.app.close();
    proxy.close();
  });

  it('answers with 503 after 5 seconds', async () => {
    void proxy.hold();
    const startedAt = performance.now();
    const response = await ping(randomUUID(), PLACE, proxiedApp);
    const duration = performance.now() - startedAt;
    const ready = isBack(proxied);
    proxy.cut();
    await ready;

    expectUnavailable(response);
    expect(duration).toBeGreaterThan(4_900);
    expect(duration).toBeLessThan(6_500);
    expect(proxiedApp.logLines.join()).toContain('Command timed out');
  });

  it('answers with 503 when the connection is cut, and never sends the ping again', async () => {
    const id = randomUUID();
    const held = proxy.hold();
    const response = ping(id, PLACE, proxiedApp).then((answer) => answer);
    await held;
    const ready = isBack(proxied);
    proxy.cut();
    await ready;

    expectUnavailable(await response);
    // Everything that ioredis sends again would arrive before this.
    await proxied.ping();
    expect(await stored(id)).toEqual(NOTHING);
    await ping(id, PLACE, proxiedApp).expect(202);
  });
});

describe('with a Redis of its own', () => {
  let port: number;
  let container: StartedTestContainer;
  let ownRedis: Redis;
  let ownApp: TestApp;

  beforeAll(async () => {
    port = await freePort();
    container = await startRedis(port);
    ownRedis = await connectRedis(redisUrl(container), createLogger({ write: () => undefined }));
    ownApp = await startApp(ownRedis);
  });
  afterAll(async () => {
    await ownApp.app.close();
    await container.stop();
  });

  it('answers with 500 when Redis is full, and logs the reason', async () => {
    const id = randomUUID();
    await ownRedis.config('SET', 'maxmemory', '1');
    const response = await ping(id, PLACE, ownApp).expect(500);
    await ownRedis.config('SET', 'maxmemory', '0');

    expect(response.body).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
    expect(ownApp.logLines.join()).toContain('OOM command not allowed');
    expect(await ownRedis.exists('geo:riders', 'riders:last_seen', `rider:${id}:loc`)).toBe(0);
  });

  it('answers with 503 during an outage, and works again without a restart', async () => {
    const id = randomUUID();
    await ping(id, PLACE, ownApp).expect(202);
    await container.stop();

    const startedAt = performance.now();
    expectUnavailable(await ping(id, PLACE, ownApp));
    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(await metricsOf(ownApp)).toEqual({
      pings: '1',
      online: expect.stringMatching(/^nan$/i) as string,
      overdue: expect.stringMatching(/^nan$/i) as string,
      memory: expect.stringMatching(/^\d+$/) as string,
    });

    const ready = isBack(ownRedis);
    container = await startRedis(port);
    await ready;
    await ping(id, PLACE, ownApp).expect(202);
    expect(await metricsOf(ownApp)).toMatchObject({ pings: '2', online: '1', overdue: '0' });
  });
});
