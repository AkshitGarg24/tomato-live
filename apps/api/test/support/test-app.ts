import 'reflect-metadata';
import { Type } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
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

/**
 * Starts the real application setup, plus test-only controllers, with the logs kept in memory.
 * Unit tests use fake stores, so they need no Docker.
 */
export async function createTestApp(
  controllers: Type[] = [],
  env: NodeJS.ProcessEnv = {},
  stores: Stores = fakeStores(),
): Promise<TestApp> {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://localhost/unused',
    REDIS_URL: 'redis://localhost',
    JWT_SECRET: 'a'.repeat(32),
    WEBHOOK_SECRET: 'webhook-secret',
    ...env,
  });
  const logLines: string[] = [];
  const logger = createLogger({ write: (line) => void logLines.push(line) });

  const testingModule = await Test.createTestingModule({
    imports: [AppModule.forRoot(config, logger, stores)],
    controllers,
  }).compile();
  const app = testingModule.createNestApplication<NestExpressApplication>();
  configureApp(app, logger);
  await app.init();
  return { app, logLines };
}
