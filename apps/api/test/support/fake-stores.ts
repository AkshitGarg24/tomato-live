import type { Redis } from 'ioredis';
import { Stores } from '../../src/app.module';
import { Database } from '../../src/database/connect-database';

type Answer = () => Promise<unknown>;

const answersAtOnce: Answer = () => Promise.resolve();

/** Stores that only answer the health check, each in the given way. */
export function fakeStores(
  postgres: Answer = answersAtOnce,
  redis: Answer = answersAtOnce,
): Stores {
  return {
    database: { $client: { query: postgres, end: answersAtOnce } } as unknown as Database,
    redis: { ping: redis, disconnect: () => undefined } as unknown as Redis,
  };
}
