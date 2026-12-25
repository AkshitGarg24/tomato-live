import 'reflect-metadata';
import { loadConfig } from './common/config/load-config';
import { loadEnvFile } from './common/config/load-env-file';
import { StartupError } from './common/errors/startup-error';
import { createLogger } from './common/logger/logger';
import { runMigrations } from './database/run-migrations';
import { createFirstAdmin } from './modules/auth/create-first-admin';

/**
 * A separate program that updates the tables and creates the first admin. It runs before a new
 * version of the app starts.
 */
async function main(): Promise<void> {
  loadEnvFile();
  // Only DATABASE_URL and the two ADMIN_ variables are used. The other settings are checked too, so
  // that a wrong one stops the deployment before the database changes.
  const config = loadConfig(process.env);
  const logger = createLogger();
  await runMigrations(config.DATABASE_URL, logger);

  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = config;
  if (email && password) {
    await createFirstAdmin(config.DATABASE_URL, { email, password }, logger);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof StartupError ? error.message : error);
  process.exit(1);
});
