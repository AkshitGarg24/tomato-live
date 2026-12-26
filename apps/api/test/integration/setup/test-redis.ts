import type { Redis } from 'ioredis';
import { createLogger } from '../../../src/common/logger/logger';
import { connectRedis } from '../../../src/redis/connect-redis';

/**
 * All test files share one Redis and run in parallel. A file that breaks keys, makes riders old or
 * reads all riders uses a database number of its own: 1 eval-actors, 2 location, 3 location races,
 * 4 nearby riders, 5 offline sweeper, 6 jobs, 7 candidates, 8 dispatch,
 * 9 dispatch races, 10 rider offers, 11 offer expiry, 12 matcher, 13 dispatch races with a worker,
 * 14 sweepers of dispatch, 15 process role, 16 dispatch contract, 17 dispatch metrics. The
 * container has 32 of them. Pub/sub channels and MONITOR are shared by all numbers.
 */
export function testRedisUrl(databaseNumber = 0): string {
  return `${process.env.TEST_REDIS_URL}/${databaseNumber}`;
}

export function connectTestRedis(databaseNumber = 0): Promise<Redis> {
  return connectRedis(testRedisUrl(databaseNumber), createLogger({ write: () => undefined }));
}
