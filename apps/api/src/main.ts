import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ApiModule } from './api.module';
import { configureApp } from './bootstrap';
import { loadConfig } from './common/config/load-config';
import { loadEnvFile } from './common/config/load-env-file';
import { StartupError } from './common/errors/startup-error';
import { createLogger } from './common/logger/logger';
import { connectDatabase } from './database/connect-database';
import { connectRedis } from './redis/connect-redis';

async function bootstrap(): Promise<void> {
  loadEnvFile();
  const config = loadConfig(process.env);
  const logger = createLogger();
  // Before Nest starts: Nest would report a failed connection with a stack trace and exit by itself.
  const database = await connectDatabase(config.DATABASE_URL, logger);
  const redis = await connectRedis(config.REDIS_URL, logger);
  const app = await NestFactory.create<NestExpressApplication>(
    ApiModule.forRoot(config, logger, { database, redis }),
    // Startup messages wait until configureApp() has set the JSON logger.
    { bufferLogs: true },
  );
  configureApp(app, logger);
  await app.listen(config.PORT);
}

bootstrap().catch((error: unknown) => {
  // A wrong setting or an unreachable store needs a clear message, not a stack trace.
  console.error(error instanceof StartupError ? error.message : error);
  process.exit(1);
});
