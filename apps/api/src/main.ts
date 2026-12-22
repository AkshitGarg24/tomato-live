import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Logger as NestLogger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { loadConfig } from './common/config/load-config';
import { loadEnvFile } from './common/config/load-env-file';
import { StartupError } from './common/errors/startup-error';
import { createLogger } from './common/logger/logger';
import { enableCleanShutdown } from './common/shutdown/shutdown';
import { logStartupLine } from './common/startup-line';
import { connectDatabase } from './database/connect-database';
import { connectRedis } from './redis/connect-redis';

async function bootstrap(): Promise<void> {
  loadEnvFile();
  const config = loadConfig(process.env);
  const logger = createLogger();
  // Before Nest starts: Nest would report a failed connection with a stack trace and exit by itself.
  const database = await connectDatabase(config.DATABASE_URL, logger);
  const redis = await connectRedis(config.REDIS_URL, logger);
  const root = AppModule.forRoot(config, logger, { database, redis });
  // Nest's startup messages wait until the JSON logger is set.
  const options = { bufferLogs: true };

  if (config.PROCESS_ROLE === 'worker') {
    // AppModule has already chosen the modules of this role. A worker only needs no HTTP server.
    const app = await NestFactory.createApplicationContext(root, options);
    app.useLogger(app.get(NestLogger));
    enableCleanShutdown(app, logger);
  } else {
    const app = await NestFactory.create<NestExpressApplication>(root, options);
    configureApp(app, logger);
    enableCleanShutdown(app, logger);
    await app.listen(config.PORT);
  }
  logStartupLine(config, logger);
}

bootstrap().catch((error: unknown) => {
  // A wrong setting or an unreachable store needs a clear message, not a stack trace.
  console.error(error instanceof StartupError ? error.message : error);
  process.exit(1);
});
