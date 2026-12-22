import { AddressInfo, createServer, Server, Socket } from 'node:net';
import { sql } from 'drizzle-orm';
import { StartedTestContainer } from 'testcontainers';
import { StartupError } from '../../src/common/errors/startup-error';
import { createLogger } from '../../src/common/logger/logger';
import { connectDatabase } from '../../src/database/connect-database';
import { connectRedis } from '../../src/redis/connect-redis';
import { createTestApp } from '../support/test-app';
import { freePort, redisUrl, startRedis } from './setup/containers';

const DATABASE_URL = process.env.TEST_DATABASE_URL!;
const REDIS_URL = process.env.TEST_REDIS_URL!;

function memoryLogger() {
  const lines: string[] = [];
  const logger = createLogger({ write: (line) => void lines.push(line) });
  return { logger, logs: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>) };
}

function withPassword(url: string, password: string): string {
  const changed = new URL(url);
  changed.password = password;
  return changed.toString();
}

describe('connectDatabase', () => {
  it('runs queries and logs the version', async () => {
    const { logger, logs } = memoryLogger();
    const database = await connectDatabase(DATABASE_URL, logger);
    const { rows } = await database.execute(sql`SELECT 1 + 1 AS sum`);
    await database.$client.end();

    expect(rows).toEqual([{ sum: 2 }]);
    expect(logs()).toEqual([
      expect.objectContaining({
        level: 'info',
        message: 'Connected to Postgres',
        version: expect.stringMatching(/^16\./) as string,
      }),
    ]);
  });

  it('undoes a transaction whose query takes too long', async () => {
    const database = await connectDatabase(DATABASE_URL, memoryLogger().logger);
    await database.execute(sql`CREATE TABLE timeout_test (id int PRIMARY KEY, value text)`);
    await database.execute(sql`INSERT INTO timeout_test VALUES (1, 'old'), (2, 'old')`);
    const locker = await database.$client.connect();
    await locker.query('BEGIN; SELECT * FROM timeout_test WHERE id = 2 FOR UPDATE');

    const blocked = database.transaction(async (tx) => {
      await tx.execute(sql`UPDATE timeout_test SET value = 'new' WHERE id = 1`);
      await tx.execute(sql`UPDATE timeout_test SET value = 'new' WHERE id = 2`);
    });
    await expect(blocked).rejects.toMatchObject({
      cause: { message: 'canceling statement due to statement timeout' },
    });

    // This transaction uses the same connection. It must not save the changes of the failed one.
    await database.transaction((tx) => tx.execute(sql`SELECT 1`));
    await locker.query('COMMIT');
    locker.release();
    const { rows } = await database.execute(sql`SELECT value FROM timeout_test ORDER BY id`);
    await database.execute(sql`DROP TABLE timeout_test`);
    await database.$client.end();

    expect(rows).toEqual([{ value: 'old' }, { value: 'old' }]);
  });
});

describe('connectRedis', () => {
  it('runs commands and logs the version and the eviction policy', async () => {
    const { logger, logs } = memoryLogger();
    const redis = await connectRedis(REDIS_URL, logger);
    const answer = await redis.ping();
    redis.disconnect();

    expect(answer).toBe('PONG');
    expect(logs()).toEqual([
      expect.objectContaining({
        level: 'info',
        message: 'Connected to Redis',
        version: expect.stringMatching(/^7\./) as string,
        maxmemory_policy: 'noeviction',
      }),
    ]);
  });

  it('refuses a write during an outage at once and never sends it later', async () => {
    const port = await freePort();
    let container = await startRedis(port);
    const redis = await connectRedis(redisUrl(container), memoryLogger().logger);
    await container.stop();

    const startedAt = performance.now();
    await expect(redis.set('late', 'value')).rejects.toThrow();
    expect(performance.now() - startedAt).toBeLessThan(1_000);

    const reconnected = new Promise((resolve) => redis.once('ready', resolve));
    container = await startRedis(port);
    await reconnected;
    const value = await redis.get('late');
    redis.disconnect();
    await container.stop();

    expect(value).toBeNull();
  });

  describe('with a Redis of its own', () => {
    let container: StartedTestContainer;

    beforeAll(async () => {
      container = await startRedis();
    });
    afterAll(() => container.stop());

    it('warns when Redis may delete keys', async () => {
      await container.exec(['redis-cli', 'config', 'set', 'maxmemory-policy', 'allkeys-lru']);
      const { logger, logs } = memoryLogger();
      const redis = await connectRedis(redisUrl(container), logger);
      redis.disconnect();

      expect(logs()).toContainEqual(
        expect.objectContaining({ level: 'warn', maxmemory_policy: 'allkeys-lru' }),
      );
    });

    it('refuses to start with a wrong password', async () => {
      await container.exec(['redis-cli', 'config', 'set', 'requirepass', 'right-password']);
      const { logger, logs } = memoryLogger();
      const url = withPassword(redisUrl(container), 'hidden-password');
      const error = await connectRedis(url, logger).catch((reason: unknown) => reason);

      expect(error).toBeInstanceOf(StartupError);
      expect((error as Error).message).toMatch(/^Cannot connect to Redis \(REDIS_URL\): WRONGPASS/);
      expect(JSON.stringify([(error as Error).message, logs()])).not.toContain('hidden-password');
    });
  });
});

describe('startup with an unreachable store', () => {
  // Accepts connections but never answers, like a frozen database.
  let silentServer: Server;
  const sockets: Socket[] = [];
  let silentAddress: string;

  beforeAll(async () => {
    silentServer = createServer((socket) => void sockets.push(socket));
    await new Promise<void>((resolve) => silentServer.listen(0, '127.0.0.1', resolve));
    silentAddress = `127.0.0.1:${(silentServer.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    sockets.forEach((socket) => socket.destroy());
    silentServer.close();
  });

  const stores = [
    {
      connect: connectDatabase,
      prefix: 'Cannot connect to Postgres (DATABASE_URL): ',
      url: (address: string) => `postgres://tomato:hidden-password@${address}/tomato`,
    },
    {
      connect: connectRedis,
      prefix: 'Cannot connect to Redis (REDIS_URL): ',
      url: (address: string) => `redis://:hidden-password@${address}`,
    },
  ];
  const addresses = [
    { problem: 'a refused port', address: () => 'localhost:1', reason: 'ECONNREFUSED' },
    { problem: 'an invalid address', address: () => 'localhost:port', reason: 'Invalid URL' },
    { problem: 'a server that never answers', address: () => silentAddress, reason: '' },
  ];
  const cases = stores.flatMap((store) => addresses.map((address) => ({ ...store, ...address })));

  it.each(cases)('$prefix$problem', async ({ connect, prefix, url, address, reason }) => {
    const { logger, logs } = memoryLogger();
    const startedAt = performance.now();
    const error = await connect(url(address()), logger).catch((failure: unknown) => failure);

    expect(performance.now() - startedAt).toBeLessThan(6_000);
    expect(error).toBeInstanceOf(StartupError);
    const { message } = error as Error;
    expect(message.startsWith(prefix)).toBe(true);
    expect(message.length).toBeGreaterThan(prefix.length);
    expect(message).toContain(reason);
    expect(JSON.stringify([message, logs()])).not.toContain('hidden-password');
  });

  it('refuses to start with a wrong Postgres password', async () => {
    const { logger, logs } = memoryLogger();
    const url = withPassword(DATABASE_URL, 'hidden-password');
    const error = await connectDatabase(url, logger).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(StartupError);
    expect((error as Error).message).toBe(
      'Cannot connect to Postgres (DATABASE_URL): password authentication failed for user "tomato"',
    );
    expect(logs()).toEqual([]);
  });
});

it('closes both connections when the app closes', async () => {
  const { logger, logs } = memoryLogger();
  const database = await connectDatabase(DATABASE_URL, logger);
  const redis = await connectRedis(REDIS_URL, logger);
  const { app } = await createTestApp([], {}, { database, redis });

  const redisEnded = new Promise((resolve) => redis.once('end', resolve));
  await app.close();
  await redisEnded;

  expect(database.$client.ended).toBe(true);
  expect(redis.status).toBe('end');
  expect(logs().filter(({ level }) => level !== 'info')).toEqual([]);
});
