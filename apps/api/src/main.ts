import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ApiModule } from './api.module';
import { ConfigError, loadConfig } from './common/config/load-config';
import { loadEnvFile } from './common/config/load-env-file';

async function bootstrap(): Promise<void> {
  loadEnvFile();
  const config = loadConfig(process.env);
  const app = await NestFactory.create(ApiModule.forRoot(config));
  await app.listen(config.PORT);
}

bootstrap().catch((error: unknown) => {
  // A configuration mistake needs a clear message, not a stack trace.
  console.error(error instanceof ConfigError ? error.message : error);
  process.exit(1);
});
