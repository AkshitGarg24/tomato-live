import 'reflect-metadata';
import { Type } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import { Logger as NestLogger } from 'nestjs-pino';
import { AppModule, Stores } from '../../src/app.module';
import { configureApp } from '../../src/bootstrap';
import { loadConfig } from '../../src/common/config/load-config';
import { createLogger } from '../../src/common/logger/logger';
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

/** The role "worker", which has no HTTP server, plus test-only modules. The caller starts it with init(). */
export async function createTestWorker(
  env: NodeJS.ProcessEnv,
  stores: Stores,
  modules: Type[] = [],
): Promise<TestingModule> {
  const config = testConfig({ PROCESS_ROLE: 'worker', ...env });
  const root = AppModule.forRoot(config, workerLogger, stores);
  const worker = await Test.createTestingModule({ imports: [root, ...modules] }).compile();
  worker.useLogger(worker.get(NestLogger));
  return worker;
}
