import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { Position } from '../../common/earth';
import { REDIS } from '../../redis/connect-redis';

export interface RiderPosition extends Position {
  id: string;
}

// Master plan §8.3.
const POSITIONS = 'geo:riders';
const LAST_SEEN = 'riders:last_seen';
const latestPosition = (riderId: string) => `rider:${riderId}:loc`;

/** Owns the live positions of the riders, which exist only in Redis. */
@Injectable()
export class LocationService {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** Stores first positions, as if each rider had just sent one. Speed and heading are unknown. */
  async putOnline(riders: RiderPosition[]): Promise<void> {
    if (riders.length === 0) return;
    // The server clock, as for every last-seen time (master plan §8).
    const now = Date.now();

    const pipeline = this.redis.pipeline();
    pipeline.geoadd(POSITIONS, ...riders.flatMap(({ id, lat, lng }) => [lng, lat, id]));
    pipeline.zadd(LAST_SEEN, ...riders.flatMap(({ id }) => [now, id]));
    for (const { id, lat, lng } of riders) {
      pipeline.hset(latestPosition(id), { lat, lng, ts: now });
    }

    // exec() does not throw when a command fails: it returns the error of each command.
    const results = (await pipeline.exec()) ?? [];
    const error = results.find(([failure]) => failure)?.[0];
    if (error) throw error;
  }
}
