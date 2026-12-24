import 'reflect-metadata';
import { loadConfig } from './common/config/load-config';
import { loadEnvFile } from './common/config/load-env-file';
import { StartupError } from './common/errors/startup-error';
import { createLogger } from './common/logger/logger';
import { runMigrations } from './database/run-migrations';

/** A separate program that updates the tables. It runs before a new version of the app starts. */
async function main(): Promise<void> {
  loadEnvFile();
  // Only DATABASE_URL is used. The other settings are checked too, so that a wrong one stops the
  // deployment before the database changes.
  const config = loadConfig(process.env);
  await runMigrations(config.DATABASE_URL, createLogger());
}

main().catch((error: unknown) => {
  console.error(error instanceof StartupError ? error.message : error);
  process.exit(1);
});
