import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ApiModule } from './api.module';
import { configureApp } from './bootstrap';
import { ConfigError, loadConfig } from './common/config/load-config';
import { loadEnvFile } from './common/config/load-env-file';
import { createLogger } from './common/logger/logger';

async function bootstrap(): Promise<void> {
  loadEnvFile();
  const config = loadConfig(process.env);
  const logger = createLogger();
  const app = await NestFactory.create<NestExpressApplication>(ApiModule.forRoot(config, logger), {
    // Startup messages wait until configureApp() has set the JSON logger.
    bufferLogs: true,
  });
  configureApp(app, logger);
  await app.listen(config.PORT);
}

bootstrap().catch((error: unknown) => {
  // A configuration mistake needs a clear message, not a stack trace.
  console.error(error instanceof ConfigError ? error.message : error);
  process.exit(1);
});
