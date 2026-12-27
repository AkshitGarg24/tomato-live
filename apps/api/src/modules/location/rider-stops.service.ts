import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AppConfig } from '../../common/config/app-config';
import { distanceKm, type Position } from '../../common/earth';
import { REDIS } from '../../redis/connect-redis';
import { runCommands } from '../../redis/run-commands';
import type { LatestPosition } from './location.service';

interface Stop extends Position {
  since: Date;
  /** The time of the last ping that a check has seen there. */
  seen: Date;
}

// Master plan §8.3.
const stopKey = (riderId: string) => `rider:${riderId}:stop`;

// The position of a phone that lies still jumps by some metres.
const MOVED_KM = 0.05;
// The delay check runs every 30 seconds. After a longer break, nobody knows whether the rider has moved.
const EXPIRES_SECONDS = 2 * 60;

/** Remembers where riders have stopped (master plan §16.4). Pings do not write it. */
@Injectable()
export class RiderStopsService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly config: AppConfig,
  ) {}

  /**
   * Compares these latest positions with the stored places, and stores the new ones. Returns for each
   * rider how many seconds they had stood still at their last ping. Silence does not count, and after a
   * long one the time starts again. Throws when Redis fails.
   */
  async track(positions: Map<string, LatestPosition>): Promise<Map<string, number>> {
    if (positions.size === 0) return new Map();
    const riders = [...positions];
    const reading = this.redis.pipeline();
    for (const [id] of riders) reading.hgetall(stopKey(id));
    const stored = (await runCommands(reading)) as Record<string, string>[];

    // A transaction, so that no place stays without an expiry.
    const writing = this.redis.multi();
    const standing = riders.map(([id, position], index): [string, number] => {
      const stop = toStop(stored[index]!);
      const isStanding = stop !== undefined && this.isStillAt(stop, position);
      const { lat, lng, at } = position;
      const seen = at.getTime();
      writing.hset(stopKey(id), isStanding ? { seen } : { lat, lng, since: seen, seen });
      writing.expire(stopKey(id), EXPIRES_SECONDS);
      return [id, isStanding ? secondsAt(stop, position) : 0];
    });
    await runCommands(writing);
    return new Map(standing);
  }

  /**
   * The same for one rider, without a change. 0 without a stored place, and for a rider who has moved
   * since the last check. Throws when Redis fails.
   */
  async standingSeconds(riderId: string, position: LatestPosition): Promise<number> {
    const stop = toStop(await this.redis.hgetall(stopKey(riderId)));
    return stop && this.isStillAt(stop, position) ? secondsAt(stop, position) : 0;
  }

  /** Not after a long silence: nobody knows where the rider was in the meantime. */
  private isStillAt(stop: Stop, position: LatestPosition): boolean {
    const silentMs = position.at.getTime() - stop.seen.getTime();
    return (
      silentMs <= this.config.RIDER_OFFLINE_SECONDS * 1_000 && distanceKm(stop, position) < MOVED_KM
    );
  }
}

/** Redis returns an empty object for a missing key. */
function toStop({ lat, lng, since, seen }: Record<string, string>): Stop | undefined {
  if (since === undefined || seen === undefined) return undefined;
  return {
    lat: Number(lat),
    lng: Number(lng),
    since: new Date(Number(since)),
    seen: new Date(Number(seen)),
  };
}

const secondsAt = ({ since }: Stop, { at }: LatestPosition) =>
  Math.max(0, (at.getTime() - since.getTime()) / 1_000);
