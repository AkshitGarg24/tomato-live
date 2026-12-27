import 'reflect-metadata';
import { Module, Type } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule, TestingModuleBuilder } from '@nestjs/testing';
import { Logger as NestLogger } from 'nestjs-pino';
import { AppModule, Stores } from '../../src/app.module';
import { configureApp } from '../../src/bootstrap';
import { loadConfig } from '../../src/common/config/load-config';
import { ConfigModule } from '../../src/common/config/config.module';
import { createLogger } from '../../src/common/logger/logger';
import { DatabaseModule } from '../../src/database/database.module';
import { DispatchWorkerModule } from '../../src/modules/dispatch/dispatch-worker.module';
import { RedisModule } from '../../src/redis/redis.module';
import { ExpiredOffersSweeper } from '../../src/modules/dispatch/sweepers/expired-offers.sweeper';
import { HousekeepingSweeper } from '../../src/modules/dispatch/sweepers/housekeeping.sweeper';
import { OrderTimeoutsSweeper } from '../../src/modules/dispatch/sweepers/order-timeouts.sweeper';
import { StuckOrdersSweeper } from '../../src/modules/dispatch/sweepers/stuck-orders.sweeper';
import { ANSWER_LIMIT, createGemini, GEMINI } from '../../src/modules/support/gemini-client';
import { DelaySweeper } from '../../src/modules/support/delay-sweeper';
import { SupportWorkerModule } from '../../src/modules/support/support-worker.module';
import { ThrottlerStorage } from '@nestjs/throttler';
import { fakeStores } from './fake-stores';

export interface TestApp {
  app: NestExpressApplication;
  /** Every log line written so far, as text. */
  logLines: string[];
}

const testConfig = (env: NodeJS.ProcessEnv) =>
  loadConfig({
    NODE_ENV: 'test',
    // Without background jobs. The default role would also connect BullMQ to Redis.
    PROCESS_ROLE: 'api',
    DATABASE_URL: 'postgres://localhost/unused',
    // Nothing listens there. On the usual port, the Redis of docker compose would hide a missing URL.
    REDIS_URL: 'redis://localhost:1',
    JWT_SECRET: 'a'.repeat(32),
    WEBHOOK_SECRET: 'webhook-secret',
    ...env,
  });

/** They would repair a missing job, and hide the mistake from a test that looks for it. */
function withoutSweepers(builder: TestingModuleBuilder): TestingModuleBuilder {
  const sweepers = [
    ExpiredOffersSweeper,
    HousekeepingSweeper,
    OrderTimeoutsSweeper,
    StuckOrdersSweeper,
  ];
  for (const sweeper of sweepers) builder.overrideProvider(sweeper).useValue({});
  return builder;
}

const UNLIMITED: ThrottlerStorage = {
  increment: () =>
    Promise.resolve({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }),
};

/** Where the fake Gemini listens, and how long a question may wait for it. */
export interface GeminiOptions {
  url: string;
  limitMs?: number;
}

/**
 * Starts the real application setup, plus test-only controllers, with the logs kept in memory.
 * Unit tests use fake stores, so they need no Docker. The role "all" runs without the sweepers of
 * dispatch and without the delay check. Requests are not limited without "limitsRequests".
 */
export async function createTestApp(
  controllers: Type[] = [],
  env: NodeJS.ProcessEnv = {},
  stores: Stores = fakeStores(),
  gemini?: GeminiOptions,
  { limitsRequests = false } = {},
): Promise<TestApp> {
  const logLines: string[] = [];
  const logger = createLogger({ write: (line) => void logLines.push(line) });

  const builder = Test.createTestingModule({
    imports: [AppModule.forRoot(testConfig(env), logger, stores)],
    controllers,
  });
  builder.overrideProvider(DelaySweeper).useValue({});
  // Tests send many requests from one address.
  if (!limitsRequests) builder.overrideProvider(ThrottlerStorage).useValue(UNLIMITED);
  if (gemini) {
    builder.overrideProvider(GEMINI).useValue(createGemini('test-key', gemini.url));
    if (gemini.limitMs) builder.overrideProvider(ANSWER_LIMIT).useValue(gemini.limitMs);
  }
  const testingModule = await withoutSweepers(builder).compile();
  const app = testingModule.createNestApplication<NestExpressApplication>();
  configureApp(app, logger);
  await app.init();
  return { app, logLines };
}

/**
 * The log lines of all workers of a test file. Outside of a request, nestjs-pino writes everything to
 * the first logger of the process.
 */
export const workerLogLines: string[] = [];
const workerLogger = createLogger({ write: (line) => void workerLogLines.push(line) });

@Module({})
class EmptyModule {}

interface WorkerOptions {
  /** Test-only modules. */
  modules?: Type[];
  /** Whether the worker takes the jobs of dispatch. */
  dispatches?: boolean;
  /** Whether it also runs the sweepers of dispatch. */
  sweeps?: boolean;
  /** Whether it looks for late orders. This would add events to the orders of other tests. */
  checksDelays?: boolean;
}

/** The role "worker", which has no HTTP server. The caller starts it with init(). */
export async function createTestWorker(
  env: NodeJS.ProcessEnv,
  stores: Stores,
  { modules = [], dispatches = false, sweeps = false, checksDelays = false }: WorkerOptions = {},
): Promise<TestingModule> {
  const config = testConfig({ PROCESS_ROLE: 'worker', ...env });
  const root = AppModule.forRoot(config, workerLogger, stores);
  const builder = Test.createTestingModule({ imports: [root, ...modules] });
  // It would take the jobs of tests that have a processor of their own.
  if (!dispatches) builder.overrideModule(DispatchWorkerModule).useModule(EmptyModule);
  else if (!sweeps) withoutSweepers(builder);
  if (!checksDelays) builder.overrideModule(SupportWorkerModule).useModule(EmptyModule);
  const worker = await builder.compile();
  worker.useLogger(worker.get(NestLogger));
  return worker;
}

/** Only this module with what it needs, to call its services directly. close() closes the stores. */
export async function createTestModule(module: Type, stores: Stores): Promise<TestingModule> {
  const testingModule = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot(testConfig({})),
      DatabaseModule.forRoot(stores.database),
      RedisModule.forRoot(stores.redis),
      module,
    ],
  }).compile();
  return testingModule.init();
}
