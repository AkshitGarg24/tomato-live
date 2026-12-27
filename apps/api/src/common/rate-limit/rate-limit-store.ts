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

// From this limit on, a request is counted in this process and not in Redis.
export const HIGH_LIMIT = 1_500;
const MAX_LOCAL_COUNTERS = 10_000;

type Count = Awaited<ReturnType<ThrottlerStorage['increment']>>;

/**
 * Counts requests in Redis, so that all API processes share the limits. The time starts with the first
 * request of a caller and does not move. Endpoints with a high limit get most of all requests, such as
 * locations. They are counted in memory, so that no request waits for Redis only to be counted. With
 * several API processes, each of them then allows the full limit.
 */
export class RateLimitStore implements ThrottlerStorage {
  private readonly logger = new Logger(RateLimitStore.name);
  private isFailing = false;
  private readonly local = new Map<string, { hits: number; endsAt: number }>();

  constructor(private readonly redis: Redis) {}

  async increment(key: string, ttlMs: number, limit: number): Promise<Count> {
    if (limit >= HIGH_LIMIT) return this.countLocally(key, ttlMs, limit);
    try {
      const answer = this.redis.eval(COUNT, 1, `rl:${key}`, ttlMs) as Promise<[number, number]>;
      const [totalHits, leftMs] = await withTimeout(answer, LIMIT_MS);
      this.isFailing = false;
      return toCount(totalHits, leftMs, limit);
    } catch (error) {
      // Without Redis, orders and accepts still work. A limit must not stop them.
      if (!this.isFailing) this.logger.warn({ err: error }, 'rate_limit.failed');
      this.isFailing = true;
      return { totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 };
    }
  }

  private countLocally(key: string, ttlMs: number, limit: number): Count {
    const now = performance.now();
    let counter = this.local.get(key);
    if (!counter || counter.endsAt <= now) {
      if (this.local.size >= MAX_LOCAL_COUNTERS) this.removeEnded(now);
      counter = { hits: 0, endsAt: now + ttlMs };
      this.local.set(key, counter);
    }
    counter.hits++;
    return toCount(counter.hits, counter.endsAt - now, limit);
  }

  /** If all of them still run, nothing is limited for a moment instead of using more and more memory. */
  private removeEnded(now: number): void {
    for (const [key, { endsAt }] of this.local) if (endsAt <= now) this.local.delete(key);
    if (this.local.size >= MAX_LOCAL_COUNTERS) this.local.clear();
  }
}

function toCount(totalHits: number, leftMs: number, limit: number): Count {
  const seconds = Math.ceil(leftMs / 1_000);
  return {
    totalHits,
    timeToExpire: seconds,
    isBlocked: totalHits > limit,
    timeToBlockExpire: seconds,
  };
}
