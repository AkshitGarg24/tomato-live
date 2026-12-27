import { Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import { withTimeout } from '../with-timeout';

// A request must not wait long for its count when Redis does not answer.
const LIMIT_MS = 250;

// One script, so that a crash between two commands cannot leave a counter that never ends.
const COUNT = `
  local hits = redis.call('INCR', KEYS[1])
  local left = redis.call('PTTL', KEYS[1])
  if left < 0 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
    left = tonumber(ARGV[1])
  end
  return { hits, left }`;

type Count = Awaited<ReturnType<ThrottlerStorage['increment']>>;

/**
 * Counts requests in Redis, so that all API processes share the limits. The time starts with the first
 * request of a caller and does not move.
 */
export class RateLimitStore implements ThrottlerStorage {
  private readonly logger = new Logger(RateLimitStore.name);
  private isFailing = false;

  constructor(private readonly redis: Redis) {}

  async increment(key: string, ttlMs: number, limit: number): Promise<Count> {
    try {
      const answer = this.redis.eval(COUNT, 1, `rl:${key}`, ttlMs) as Promise<[number, number]>;
      const [totalHits, leftMs] = await withTimeout(answer, LIMIT_MS);
      this.isFailing = false;
      const seconds = Math.ceil(leftMs / 1_000);
      return {
        totalHits,
        timeToExpire: seconds,
        isBlocked: totalHits > limit,
        timeToBlockExpire: seconds,
      };
    } catch (error) {
      // Without Redis, orders and accepts still work. A limit must not stop them.
      if (!this.isFailing) this.logger.warn({ err: error }, 'rate_limit.failed');
      this.isFailing = true;
      return { totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 };
    }
  }
}
