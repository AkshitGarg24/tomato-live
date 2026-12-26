import { Redis } from 'ioredis';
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
    redis: closedRedis(redis),
  };
}

/**
 * A real client that was closed before it ever connected, so every other command fails at once. BullMQ
 * would not recognise a plain object, and would open a connection to localhost instead.
 */
function closedRedis(ping: Answer): Redis {
  const redis = new Redis({ lazyConnect: true });
  redis.disconnect();
  return Object.assign(redis, { ping });
}
