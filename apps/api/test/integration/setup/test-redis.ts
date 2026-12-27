import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Redis } from 'ioredis';
import { createLogger } from '../../../src/common/logger/logger';
import { connectRedis } from '../../../src/redis/connect-redis';

/**
 * All test files share one Redis and run in parallel. A file that breaks keys, makes riders old or
 * reads all riders uses a database number of its own: 1 eval-actors, 2 location, 3 location races,
 * 4 nearby riders, 5 offline sweeper, 6 jobs, 7 candidates, 8 dispatch,
 * 9 dispatch races, 10 rider offers, 11 offer expiry, 12 matcher, 13 dispatch races with a worker,
 * 14 sweepers of dispatch, 15 process role, 16 dispatch contract, 17 dispatch metrics,
 * 18 order status, 19 payment webhook, 20 channel listener,
 * 21 tracking, 22 tracking races, 23 delays, 24 delay races, 25 rider stops, 26 support,
 * 27 support contract, 28 rate limits, 29 admin ops. The container has 32 of them. Pub/sub channels and MONITOR are shared by all numbers.
 */
export function testRedisUrl(databaseNumber = 0): string {
  return `${process.env.TEST_REDIS_URL}/${databaseNumber}`;
}

export function connectTestRedis(databaseNumber = 0): Promise<Redis> {
  return connectRedis(testRedisUrl(databaseNumber), createLogger({ write: () => undefined }));
}

export interface ReceivedMessage {
  channel: string;
  message: Record<string, unknown>;
}

/** Listens to all channels. All test files share them, so messages are read for one order. */
export async function recordMessages() {
  const subscriber = await connectTestRedis();
  const received: ReceivedMessage[] = [];
  subscriber.on('pmessage', (_pattern, channel, message) =>
    received.push({ channel, message: JSON.parse(message) as Record<string, unknown> }),
  );
  await subscriber.psubscribe('chan:*');

  return {
    /** Everything about this order that was sent before this call. */
    async about(orderId: string): Promise<ReceivedMessage[]> {
      // Redis delivers in the order of sending, so nothing older is missing after this one.
      const marker = `chan:test:${randomUUID()}`;
      await subscriber.publish(marker, '{}');
      while (!received.some(({ channel }) => channel === marker)) {
        await once(subscriber, 'pmessage');
      }
      return received.filter(
        ({ channel, message }) =>
          channel === `chan:order:${orderId}` || message.order_id === orderId,
      );
    },
    close: () => subscriber.disconnect(),
  };
}
