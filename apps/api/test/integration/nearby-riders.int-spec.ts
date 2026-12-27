import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { distanceKm, Position } from '../../src/common/earth';
import { LocationService } from '../../src/modules/location/location.service';
import { createLocationService } from '../support/location-service';
import { connectTestRedis } from './setup/test-redis';

const DATABASE_NUMBER = 4;
const PLACE = { lat: 12.97, lng: 77.59 };
const NOBODY = { riders: [], isComplete: true };

let redis: Redis;
let service: LocationService;

beforeAll(async () => {
  redis = await connectTestRedis(DATABASE_NUMBER);
  service = createLocationService(redis);
});
beforeEach(() => redis.flushdb());
afterAll(() => redis.disconnect());

/** 0.001 degrees of latitude are about 111 m. */
const north = (thousandths: number) => ({ lat: PLACE.lat + thousandths / 1000, lng: PLACE.lng });

/** Puts one online rider at each position and returns their ids. */
async function ridersAt(...positions: Position[]): Promise<string[]> {
  const riders = positions.map((position) => ({ id: randomUUID(), ...position }));
  await service.putOnline(riders);
  return riders.map(({ id }) => id);
}

const silentFor = (id: string, milliseconds: number) =>
  redis.zadd('riders:last_seen', Date.now() - milliseconds, id);

const idsOf = ({ riders }: { riders: { id: string }[] }) => riders.map(({ id }) => id);

describe('findNearby', () => {
  it('returns the riders within the radius, nearest first, with their distance', async () => {
    const positions = [
      north(15),
      { lat: PLACE.lat, lng: PLACE.lng - 0.004 },
      north(19), // about 2,113 m
      { lat: PLACE.lat - 0.007, lng: PLACE.lng + 0.007 },
      PLACE,
    ];
    const ids = await ridersAt(...positions);

    const { riders, isComplete } = await service.findNearby(PLACE, 2_000, 50);

    const expected = [4, 1, 3, 0];
    expect(riders.map(({ id }) => id)).toEqual(expected.map((index) => ids[index]));
    expected.forEach((index, rank) => {
      const { distanceM } = riders[rank]!;
      expect(Number.isInteger(distanceM)).toBe(true);
      const metres = distanceKm(PLACE, positions[index]!) * 1000;
      expect(Math.abs(distanceM - metres)).toBeLessThanOrEqual(1);
    });
    expect(isComplete).toBe(true);
  });

  it('leaves out riders who are silent for 60 seconds, before the sweeper removes them', async () => {
    const [silent, almostSilent] = await ridersAt(north(1), north(2));
    await silentFor(silent!, 60_000);
    await silentFor(almostSilent!, 58_000);

    expect(idsOf(await service.findNearby(PLACE, 2_000, 50))).toEqual([almostSilent]);
    expect(await redis.geopos('geo:riders', silent!)).not.toEqual([null]);
  });

  it('leaves out a rider without a last-seen time', async () => {
    const [removed, online] = await ridersAt(north(1), north(2));
    await redis.zrem('riders:last_seen', removed!);

    expect(idsOf(await service.findNearby(PLACE, 2_000, 50))).toEqual([online]);
  });

  it('says whether there may be more riders', async () => {
    const ids = await ridersAt(north(1), north(2), north(3));

    const three = await service.findNearby(PLACE, 2_000, 3);
    expect(idsOf(three)).toEqual(ids);
    expect(three.isComplete).toBe(false);

    const four = await service.findNearby(PLACE, 2_000, 4);
    expect(idsOf(four)).toEqual(ids);
    expect(four.isComplete).toBe(true);
  });

  it('is not complete when silent riders use up the count', async () => {
    const [first, second, online] = await ridersAt(north(1), north(2), north(3));
    await silentFor(first!, 61_000);
    await silentFor(second!, 61_000);

    expect(await service.findNearby(PLACE, 2_000, 2)).toEqual({ riders: [], isComplete: false });

    const some = await service.findNearby(PLACE, 2_000, 3);
    expect(idsOf(some)).toEqual([online]);
    expect(some.isComplete).toBe(false);

    const all = await service.findNearby(PLACE, 2_000, 4);
    expect(idsOf(all)).toEqual([online]);
    expect(all.isComplete).toBe(true);
  });

  it('is empty and complete when nobody is nearby', async () => {
    expect(await service.findNearby(PLACE, 7_000, 50)).toEqual(NOBODY);

    await ridersAt(north(100));
    expect(await service.findNearby(PLACE, 7_000, 50)).toEqual(NOBODY);
  });

  it.each([86, -86])(
    'is empty and complete at latitude %d, where Redis cannot search',
    async (lat) => {
      await ridersAt({ lat: Math.sign(lat) * 85, lng: 0 });

      expect(await service.findNearby({ lat, lng: 0 }, 7_000, 50)).toEqual(NOBODY);
    },
  );

  it.each([1, -1])('finds a rider at the last possible latitude (%d)', async (side) => {
    const ids = await ridersAt({ lat: side * 85, lng: 0 });

    expect(idsOf(await service.findNearby({ lat: side * 85.05, lng: 0 }, 7_000, 50))).toEqual(ids);
  });

  it('finds riders on the other side of longitude 180', async () => {
    const ids = await ridersAt({ lat: 0, lng: -179.99 });

    const { riders } = await service.findNearby({ lat: 0, lng: 179.99 }, 7_000, 50);

    expect(idsOf({ riders })).toEqual(ids);
    // 0.02 degrees on the equator.
    expect(Math.abs(riders[0]!.distanceM - 2_225)).toBeLessThanOrEqual(1);
  });

  it('throws when Redis refuses the search', async () => {
    await redis.set('geo:riders', 'not a list of positions');

    await expect(service.findNearby(PLACE, 2_000, 50)).rejects.toThrow('WRONGTYPE');
  });

  it('throws when Redis is not reachable', async () => {
    const closed = await connectTestRedis(DATABASE_NUMBER);
    closed.disconnect();
    const withoutRedis = createLocationService(closed);

    await expect(withoutRedis.findNearby(PLACE, 2_000, 50)).rejects.toThrow();
  });
});

describe('positionOf', () => {
  it('returns the position of an online rider only', async () => {
    const [id] = (await ridersAt(north(5))) as [string];
    const position = await service.positionOf(id);
    expect(position!.lat).toBeCloseTo(north(5).lat, 4);
    expect(position!.lng).toBeCloseTo(PLACE.lng, 4);

    // The sweeper has not removed them yet.
    await silentFor(id, 60_000);
    expect(await service.positionOf(id)).toBeUndefined();
    expect(await service.positionOf(randomUUID())).toBeUndefined();
  });

  it('fails when Redis cannot be asked', async () => {
    const closed = await connectTestRedis(DATABASE_NUMBER);
    closed.disconnect();

    await expect(createLocationService(closed).positionOf(randomUUID())).rejects.toThrow();
  });
});

describe('latestPositions', () => {
  it('returns what the riders sent last, also if they are offline', async () => {
    const [full, short, offline] = [randomUUID(), randomUUID(), randomUUID()] as const;
    const { at } = await service.recordPing(full, { ...PLACE, heading: 90, speed: 6.2 });
    await service.recordPing(short, { ...north(1), heading: 90, speed: 6.2 });
    await service.recordPing(short, north(2));
    await service.recordPing(offline, north(3));
    await silentFor(offline, 60_000);
    await service.removeSilent();

    const unknown = { heading: null, speed: null, at: expect.any(Date) as Date };
    expect(await service.latestPositions([full, short, offline, randomUUID(), full])).toEqual(
      new Map([
        [full, { ...PLACE, heading: 90, speed: 6.2, at }],
        [short, { ...north(2), ...unknown }],
        [offline, { ...north(3), ...unknown }],
      ]),
    );
  });

  it('does not ask Redis about nobody, and fails when Redis cannot be asked', async () => {
    const closed = await connectTestRedis(DATABASE_NUMBER);
    closed.disconnect();
    const withoutRedis = createLocationService(closed);

    expect(await withoutRedis.latestPositions([])).toEqual(new Map());
    await expect(withoutRedis.latestPositions([randomUUID()])).rejects.toThrow();
  });
});
