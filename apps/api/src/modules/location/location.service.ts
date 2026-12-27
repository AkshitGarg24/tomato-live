import { Inject, Injectable, Logger } from '@nestjs/common';
import { type Redis, ReplyError } from 'ioredis';
import { AppConfig } from '../../common/config/app-config';
import { Position } from '../../common/earth';
import { AppException } from '../../common/errors/app.exception';
import { JobsService } from '../../queue/jobs.service';
import { OPS_CHANNEL, orderChannel } from '../../redis/channels';
import { REDIS } from '../../redis/connect-redis';
import { type Message, publish } from '../../redis/publish';
import { runCommands } from '../../redis/run-commands';

export interface RiderPosition extends Position {
  id: string;
}

export interface Ping extends Position {
  /** In degrees. */
  heading?: number;
  /** In metres per second. */
  speed?: number;
}

/** The last known position of a rider, also of one who is offline. Unknown values are null. */
export interface LatestPosition extends Position {
  heading: number | null;
  speed: number | null;
  at: Date;
}

export interface StoredPing {
  at: Date;
  /** Whether this ping brought the rider back online. */
  wasOffline: boolean;
}

export interface NearbyRiders {
  /** Only online riders, nearest first. The distance is a straight line, in whole metres. */
  riders: { id: string; distanceM: number }[];
  /** False when there may be more riders within the radius. A larger count finds them. */
  isComplete: boolean;
}

// Redis answers with an error when a search starts further north or south (85.0511).
const MAX_SEARCH_LAT = 85.05;

// Master plan §8.3.
const POSITIONS = 'geo:riders';
const LAST_SEEN = 'riders:last_seen';
const latestPosition = (riderId: string) => `rider:${riderId}:loc`;
const carriedOrders = (riderId: string) => `rider:${riderId}:orders`;

// The sweeper runs every 5 seconds, so a rider who is still there after this time was missed.
const OVERDUE_MS = 15_000;

const MAX_REMOVED_AT_ONCE = 1_000;

// One script, because Redis runs nothing in between. With separate commands, a rider whose ping comes
// after the reading would be removed although they are active.
const REMOVE_SILENT = `
local silent = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'WITHSCORES', 'LIMIT', 0, ARGV[2])
for i = 1, #silent, 2 do
  redis.call('ZREM', KEYS[1], silent[i])
  redis.call('ZREM', KEYS[2], silent[i])
end
return silent`;

/** The time of the last ping that is too old. Whoever sent a later one is online. */
export const offlineLimit = (now: number, offlineSeconds: number) => now - offlineSeconds * 1000;

/** The last-seen time as Redis returns it: null for a rider who is not there. */
export const isOnline = (lastSeen: string | null, limit: number) =>
  lastSeen !== null && Number(lastSeen) > limit;

/** Owns the live positions of the riders, which exist only in Redis. */
@Injectable()
export class LocationService {
  private readonly logger = new Logger(LocationService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly config: AppConfig,
    private readonly jobs: JobsService,
  ) {}

  /**
   * Stores first positions, as if each rider had just sent one. Speed and heading are unknown. Starts
   * no search for waiting orders: those of an earlier test would take the first offers of new riders.
   */
  async putOnline(riders: RiderPosition[]): Promise<void> {
    if (riders.length === 0) return;
    // The server clock, as for every last-seen time (master plan §8).
    const now = Date.now();

    const transaction = this.redis.multi();
    transaction.geoadd(POSITIONS, ...riders.flatMap(({ id, lat, lng }) => [lng, lat, id]));
    transaction.zadd(LAST_SEEN, ...riders.flatMap(({ id }) => [now, id]));
    for (const { id, lat, lng } of riders) {
      transaction.hset(latestPosition(id), { lat, lng, ts: now });
    }
    await runCommands(transaction);
  }

  /**
   * Stores the ping, whatever the rider sent before, and publishes it to the orders that they carry.
   * If the rider was offline, they can now get a waiting order. Throws a SERVICE_UNAVAILABLE when Redis does not answer; the ping may then be stored or not.
   */
  async recordPing(riderId: string, ping: Ping): Promise<StoredPing> {
    const now = Date.now();
    const { lat, lng, speed, heading } = ping;

    // A transaction, so that the offline sweeper cannot run between the commands and leave the rider
    // in only one of the two sets.
    const transaction = this.redis
      .multi()
      .zscore(LAST_SEEN, riderId)
      .geoadd(POSITIONS, lng, lat, riderId)
      .zadd(LAST_SEEN, now, riderId)
      // A ping without a speed must not keep the speed of the one before.
      .del(latestPosition(riderId))
      .hset(latestPosition(riderId), {
        lat,
        lng,
        ts: now,
        ...(speed !== undefined && { speed }),
        ...(heading !== undefined && { heading }),
      })
      .smembers(carriedOrders(riderId));

    let results: unknown[];
    try {
      results = await runCommands(transaction);
    } catch (error) {
      throw isUnavailable(error) ? unavailable(error) : error;
    }
    const lastSeen = results[0] as string | null;
    const orderIds = results.at(-1) as string[];

    const at = new Date(now);
    const position = {
      type: 'location',
      lat,
      lng,
      heading: heading ?? null,
      speed: speed ?? null,
      at,
    };
    const wasOffline = !isOnline(lastSeen, this.offlineLimit(now));
    // Neither of them throws: the ping is already stored.
    await Promise.all([
      this.publish(
        orderIds.map((orderId): Message => [orderChannel(orderId), position]),
        { rider_id: riderId },
      ),
      wasOffline && this.jobs.matchRider(riderId),
    ]);
    return { at, wasOffline };
  }

  /**
   * From now on, the pings of the rider are published to this order. Never throws, because the order
   * is already assigned.
   */
  addCarried(riderId: string, orderId: string): Promise<void> {
    return this.changeCarried('sadd', riderId, orderId);
  }

  /** The rider no longer carries this order. Never throws, because the order has already ended. */
  removeCarried(riderId: string, orderId: string): Promise<void> {
    return this.changeCarried('srem', riderId, orderId);
  }

  /**
   * Writes the complete lists of these riders again. An empty list removes the key. One transaction, so
   * that no ping sees a list that is only half written. Throws when Redis fails.
   */
  async replaceCarried(lists: Map<string, string[]>): Promise<void> {
    if (lists.size === 0) return;
    const transaction = this.redis.multi();
    for (const [riderId, orderIds] of lists) {
      transaction.del(carriedOrders(riderId));
      if (orderIds.length > 0) transaction.sadd(carriedOrders(riderId), ...orderIds);
    }
    await runCommands(transaction);
  }

  private async changeCarried(
    command: 'sadd' | 'srem',
    riderId: string,
    orderId: string,
  ): Promise<void> {
    try {
      await this.redis[command](carriedOrders(riderId), orderId);
    } catch (error) {
      this.logger.warn(
        { err: error, rider_id: riderId, order_id: orderId },
        'location.carried_failed',
      );
    }
  }

  /**
   * The position of an online rider, or nothing. Throws when Redis fails, so that an outage never looks
   * like "offline".
   */
  async positionOf(riderId: string): Promise<Position | undefined> {
    const [lastSeen, positions] = (await runCommands(
      this.redis.multi().zscore(LAST_SEEN, riderId).geopos(POSITIONS, riderId),
    )) as [string | null, ([lng: string, lat: string] | null)[]];
    const [position] = positions;
    if (!position || !isOnline(lastSeen, this.offlineLimit(Date.now()))) return undefined;
    return { lat: Number(position[1]), lng: Number(position[0]) };
  }

  /**
   * The latest positions of these riders, whether they are online or not. Riders without one are
   * missing. One round trip. Throws when Redis fails, so that an outage never looks like "no position".
   */
  async latestPositions(riderIds: string[]): Promise<Map<string, LatestPosition>> {
    const ids = [...new Set(riderIds)];
    if (ids.length === 0) return new Map();
    const pipeline = this.redis.pipeline();
    for (const id of ids) pipeline.hgetall(latestPosition(id));
    const stored = (await runCommands(pipeline)) as Record<string, string>[];
    return new Map(
      ids.flatMap((id, index) => {
        const position = toLatestPosition(stored[index]!);
        return position ? [[id, position] as const] : [];
      }),
    );
  }

  /**
   * Looks at the `count` riders who are nearest to the place, and returns those who are online.
   * Throws when Redis fails, so that an outage never looks like "no riders".
   */
  async findNearby(place: Position, radiusM: number, count: number): Promise<NearbyRiders> {
    if (Math.abs(place.lat) > MAX_SEARCH_LAT) return { riders: [], isComplete: true };

    const found = (await this.redis.geosearch(
      POSITIONS,
      'FROMLONLAT',
      place.lng,
      place.lat,
      'BYRADIUS',
      radiusM,
      'm',
      'ASC',
      'COUNT',
      count,
      'WITHDIST',
    )) as [id: string, distance: string][];
    if (found.length === 0) return { riders: [], isComplete: true };

    // The offline sweeper can be late, so a position alone does not mean that the rider is online.
    const ids = found.map(([id]) => id);
    const lastSeen = await this.redis.zmscore(LAST_SEEN, ids);
    const limit = this.offlineLimit(Date.now());
    return {
      riders: found
        .filter((_, index) => isOnline(lastSeen[index]!, limit))
        .map(([id, distance]) => ({ id, distanceM: Math.round(Number(distance)) })),
      isComplete: found.length < count,
    };
  }

  /**
   * Takes all silent riders offline and tells ops about it. Returns their ids. Their latest position
   * stays, so that tracking can still show it.
   */
  async removeSilent(): Promise<string[]> {
    const now = Date.now();
    const at = new Date(now);
    const ids: string[] = [];

    for (;;) {
      // Ids and last-seen times in turn.
      const removed = (await this.redis.eval(
        REMOVE_SILENT,
        2,
        LAST_SEEN,
        POSITIONS,
        this.offlineLimit(now),
        MAX_REMOVED_AT_ONCE,
      )) as string[];
      const riders = Array.from({ length: removed.length / 2 }, (_, index) => ({
        id: removed[index * 2]!,
        lastSeenAt: new Date(Number(removed[index * 2 + 1])),
      }));

      const messages = riders.map(({ id, lastSeenAt }): Message => [
        OPS_CHANNEL,
        { type: 'RIDER_OFFLINE', rider_id: id, last_seen_at: lastSeenAt, at },
      ]);
      await this.publish(messages, { count: riders.length });
      ids.push(...riders.map(({ id }) => id));
      if (riders.length < MAX_REMOVED_AT_ONCE) return ids;
    }
  }

  onlineIds(): Promise<string[]> {
    return this.redis.zrangebyscore(LAST_SEEN, `(${this.offlineLimit(Date.now())}`, '+inf');
  }

  /** The number of riders whose last ping is recent enough, whether the sweeper runs or not. */
  countOnline(): Promise<number> {
    return this.redis.zcount(LAST_SEEN, `(${this.offlineLimit(Date.now())}`, '+inf');
  }

  /** The number of riders whom the offline sweeper should have removed. */
  countOverdue(): Promise<number> {
    return this.redis.zcount(LAST_SEEN, '-inf', this.offlineLimit(Date.now()) - OVERDUE_MS);
  }

  private offlineLimit(now: number): number {
    return offlineLimit(now, this.config.RIDER_OFFLINE_SECONDS);
  }

  private async publish(messages: Message[], logFields: object): Promise<void> {
    await publish(this.redis, messages, (error) =>
      this.logger.warn({ err: error, ...logFields }, 'location.publish_failed'),
    );
  }
}

/** Redis returns an empty object for a missing key. */
function toLatestPosition(fields: Record<string, string>): LatestPosition | undefined {
  const { lat, lng, heading, speed, ts } = fields;
  if (lat === undefined || lng === undefined) return undefined;
  return {
    lat: Number(lat),
    lng: Number(lng),
    heading: heading === undefined ? null : Number(heading),
    speed: speed === undefined ? null : Number(speed),
    at: new Date(Number(ts)),
  };
}

/** True when Redis gave no answer, or is still reading its data after a restart. */
function isUnavailable(error: unknown): boolean {
  return !(error instanceof ReplyError) || (error as Error).message.startsWith('LOADING');
}

function unavailable(cause: unknown): AppException {
  const exception = new AppException(
    'SERVICE_UNAVAILABLE',
    'Locations cannot be stored right now. You can send the location again.',
  );
  // Only for the log.
  exception.cause = cause;
  return exception;
}
