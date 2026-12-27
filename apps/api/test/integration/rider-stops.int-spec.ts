import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { AppConfig } from '../../src/common/config/app-config';
import type { LatestPosition } from '../../src/modules/location/location.service';
import { RiderStopsService } from '../../src/modules/location/rider-stops.service';
import { connectTestRedis } from './setup/test-redis';

const DATABASE_NUMBER = 25;
const START = new Date('2026-12-27T08:30:00Z');

let redis: Redis;
let stops: RiderStopsService;
let riderId: string;

beforeAll(async () => {
  redis = await connectTestRedis(DATABASE_NUMBER);
  stops = new RiderStopsService(redis, new AppConfig());
});
beforeEach(() => {
  riderId = randomUUID();
});
afterAll(() => redis.disconnect());

/** A ping this many seconds after the start, this many metres north of the first place. */
const pingAt = (seconds: number, metres = 0): LatestPosition => ({
  lat: 12.97 + metres / 111_226,
  lng: 77.59,
  heading: null,
  speed: null,
  at: new Date(START.getTime() + seconds * 1_000),
});
const track = async (position: LatestPosition) =>
  (await stops.track(new Map([[riderId, position]]))).get(riderId);
const stored = () => redis.hgetall(`rider:${riderId}:stop`);

describe('track', () => {
  it('starts with 0 and counts while the rider stays', async () => {
    expect(await track(pingAt(0))).toBe(0);
    const start = String(START.getTime());
    expect(await stored()).toEqual({ lat: '12.97', lng: '77.59', since: start, seen: start });
    expect(await track(pingAt(30))).toBe(30);
    for (const seconds of [60, 90, 120, 150, 180]) {
      expect(await track(pingAt(seconds))).toBe(seconds);
    }
  });

  it('goes on after 49 metres, and starts again after 51', async () => {
    await track(pingAt(0));
    expect(await track(pingAt(60, 49))).toBe(60);
    expect(await track(pingAt(90, 51))).toBe(0);
    expect(await track(pingAt(120, 51))).toBe(30);
  });

  it('does not count silence', async () => {
    await track(pingAt(0));
    expect(await track(pingAt(60))).toBe(60);
    expect(await track(pingAt(60))).toBe(60);
  });

  it('starts again at the first ping after a silence of more than 60 seconds', async () => {
    await track(pingAt(0));
    expect(await track(pingAt(60))).toBe(60);
    // The checks during the silence see the same ping, and keep the place.
    expect(await track(pingAt(60))).toBe(60);
    expect(await track(pingAt(121))).toBe(0);
    expect(await track(pingAt(151))).toBe(30);
  });

  it('keeps several riders apart', async () => {
    const other = randomUUID();
    await track(pingAt(0));
    const standing = await stops.track(
      new Map([
        [riderId, pingAt(60)],
        [other, pingAt(60)],
      ]),
    );

    expect([...standing]).toEqual([
      [riderId, 60],
      [other, 0],
    ]);
    expect(await stops.track(new Map())).toEqual(new Map());
  });

  it('forgets a rider after 2 minutes without a check', async () => {
    const ttl = () => redis.ttl(`rider:${riderId}:stop`);
    await track(pingAt(0));
    expect(await ttl()).toBeGreaterThan(115);
    expect(await ttl()).toBeLessThanOrEqual(120);

    // Each check starts the time again, also if the rider has not moved.
    await redis.expire(`rider:${riderId}:stop`, 10);
    await track(pingAt(30));
    expect(await ttl()).toBeGreaterThan(115);
  });
});

describe('standingSeconds', () => {
  it('compares with the stored place and changes nothing', async () => {
    expect(await stops.standingSeconds(riderId, pingAt(0))).toBe(0);
    expect(await stored()).toEqual({});

    await track(pingAt(0));
    const before = await stored();
    expect(await stops.standingSeconds(riderId, pingAt(60, 49))).toBe(60);
    expect(await stops.standingSeconds(riderId, pingAt(61))).toBe(0);
    expect(await stops.standingSeconds(riderId, pingAt(60, 51))).toBe(0);
    expect(await stored()).toEqual(before);
  });
});

it('throws while Redis is not connected', async () => {
  const closed = await connectTestRedis(DATABASE_NUMBER);
  closed.disconnect();
  const service = new RiderStopsService(closed, new AppConfig());

  await expect(service.track(new Map([[riderId, pingAt(0)]]))).rejects.toThrow();
  await expect(service.standingSeconds(riderId, pingAt(0))).rejects.toThrow();
});
