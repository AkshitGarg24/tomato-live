import { StartedTestContainer } from 'testcontainers';
import { createLogger } from '../../../src/common/logger/logger';
import { runMigrations } from '../../../src/database/run-migrations';
import { postgresUrl, redisUrl, startPostgres, startRedis } from './containers';
import { createTemplateDatabase } from './test-database';

declare global {
  var sharedContainers: StartedTestContainer[] | undefined;
}

/** Runs once before all integration tests: one Postgres and one Redis for the whole run. */
export default async function globalSetup(): Promise<void> {
  const [postgres, redis] = await Promise.all([startPostgres(), startRedis()]);

  globalThis.sharedContainers = [postgres, redis];
  // The test files run in other processes, which inherit these variables.
  process.env.TEST_DATABASE_URL = postgresUrl(postgres);
  process.env.TEST_REDIS_URL = redisUrl(redis);

  await runMigrations(await createTemplateDatabase(), createLogger({ write: () => undefined }));
}
