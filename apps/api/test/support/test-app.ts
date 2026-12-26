import 'reflect-metadata';
import { Module, Type } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import { Logger as NestLogger } from 'nestjs-pino';
import { AppModule, Stores } from '../../src/app.module';
import { configureApp } from '../../src/bootstrap';
import { loadConfig } from '../../src/common/config/load-config';
import { ConfigModule } from '../../src/common/config/config.module';
import { createLogger } from '../../src/common/logger/logger';
import { DatabaseModule } from '../../src/database/database.module';
import { DispatchWorkerModule } from '../../src/modules/dispatch/dispatch-worker.module';
import { RedisModule } from '../../src/redis/redis.module';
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
    REDIS_URL: 'redis://localhost',
    JWT_SECRET: 'a'.repeat(32),
    WEBHOOK_SECRET: 'webhook-secret',
    ...env,
  });

/**
 * Starts the real application setup, plus test-only controllers, with the logs kept in memory.
 * Unit tests use fake stores, so they need no Docker.
 */
export async function createTestApp(
  controllers: Type[] = [],
  env: NodeJS.ProcessEnv = {},
  stores: Stores = fakeStores(),
): Promise<TestApp> {
  const logLines: string[] = [];
  const logger = createLogger({ write: (line) => void logLines.push(line) });

  const testingModule = await Test.createTestingModule({
    imports: [AppModule.forRoot(testConfig(env), logger, stores)],
    controllers,
  }).compile();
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
}

/** The role "worker", which has no HTTP server. The caller starts it with init(). */
export async function createTestWorker(
  env: NodeJS.ProcessEnv,
  stores: Stores,
  { modules = [], dispatches = false }: WorkerOptions = {},
): Promise<TestingModule> {
  const config = testConfig({ PROCESS_ROLE: 'worker', ...env });
  const root = AppModule.forRoot(config, workerLogger, stores);
  const builder = Test.createTestingModule({ imports: [root, ...modules] });
  // It would take the jobs of tests that have a processor of their own.
  if (!dispatches) builder.overrideModule(DispatchWorkerModule).useModule(EmptyModule);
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
