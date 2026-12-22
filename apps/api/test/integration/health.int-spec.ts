import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import { StartedTestContainer } from 'testcontainers';
import { createLogger } from '../../src/common/logger/logger';
import { connectDatabase } from '../../src/database/connect-database';
import { connectRedis } from '../../src/redis/connect-redis';
import { createTestApp, TestApp } from '../support/test-app';
import { freePort, postgresUrl, redisUrl, startPostgres, startRedis } from './setup/containers';

const RECOVERY_LIMIT_MS = 15_000;

// This file stops its stores, so it cannot use the shared ones.
describe('health during an outage', () => {
  let postgresPort: number;
  let redisPort: number;
  let postgres: StartedTestContainer;
  let redis: StartedTestContainer;
  let testApp: TestApp;
  const storeLogs: string[] = [];

  beforeAll(async () => {
    postgresPort = await freePort();
    redisPort = await freePort();
    [postgres, redis] = await Promise.all([startPostgres(postgresPort), startRedis(redisPort)]);

    const logger = createLogger({ write: (line) => void storeLogs.push(line) });
    testApp = await createTestApp(
      [],
      {},
      {
        database: await connectDatabase(postgresUrl(postgres), logger),
        redis: await connectRedis(redisUrl(redis), logger),
      },
    );
  });
  afterAll(async () => {
    await testApp.app.close();
    await Promise.all([postgres.stop(), redis.stop()]);
  });

  const http = () => request(testApp.app.getHttpServer());
  const storeLogCount = (message: string) =>
    storeLogs.filter((line) => line.includes(message)).length;

  async function expectReady(): Promise<void> {
    const response = await http().get('/health/ready').expect(200);
    expect(response.body).toEqual({ status: 'ok', checks: { postgres: 'up', redis: 'up' } });
  }

  async function expectDown(store: string, checks: object): Promise<void> {
    const response = await http().get('/health/ready').expect(503);
    expect(response.body).toMatchObject({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: `Not reachable: ${store}.`,
        details: { checks },
      },
    });
    await http().get('/health/live').expect(200);
  }

  async function waitUntilReady(): Promise<void> {
    const deadline = performance.now() + RECOVERY_LIMIT_MS;
    while ((await http().get('/health/ready')).status !== 200) {
      if (performance.now() > deadline) throw new Error('The app did not recover in time');
      await sleep(200);
    }
  }

  it('reports a Redis outage and recovers without a restart', async () => {
    await expectReady();

    await redis.stop();
    await expectDown('redis', { postgres: 'up', redis: 'down' });

    redis = await startRedis(redisPort);
    await waitUntilReady();
    await expectReady();
    // Not one line per attempt to reconnect.
    expect(storeLogCount('Redis connection lost')).toBe(1);
    expect(storeLogCount('Redis connection is back')).toBe(1);
  });

  it('reports a Postgres outage and recovers without a restart', async () => {
    await expectReady();

    await postgres.stop();
    await expectDown('postgres', { postgres: 'down', redis: 'up' });

    postgres = await startPostgres(postgresPort);
    await waitUntilReady();
    await expectReady();
    expect(storeLogCount('Postgres connection lost')).toBeGreaterThan(0);
  });
});
