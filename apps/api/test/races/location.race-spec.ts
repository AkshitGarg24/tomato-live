import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { AppConfig } from '../../src/common/config/app-config';
import { LocationService } from '../../src/modules/location/location.service';
import { connectTestRedis } from '../integration/setup/test-redis';

// The result of a race depends on timing, so each one runs many times (master plan §21).
const ROUNDS = 50;
const DATABASE_NUMBER = 3;
const PLACE = { lat: 12.97, lng: 77.59 };

// Two connections, like two API processes. On one connection, all commands wait in one line.
let connections: Redis[];
let services: LocationService[];

beforeAll(async () => {
  connections = await Promise.all([
    connectTestRedis(DATABASE_NUMBER),
    connectTestRedis(DATABASE_NUMBER),
  ]);
  services = connections.map((redis) => new LocationService(redis, new AppConfig()));
});
beforeEach(() => connections[0]!.flushdb());
afterAll(() => connections.forEach((redis) => redis.disconnect()));

/** Riders at the same place, who all sent their last ping 61 seconds ago. */
async function silentRiders(count: number): Promise<string[]> {
  const riders = Array.from({ length: count }, () => ({ id: randomUUID(), ...PLACE }));
  await services[0]!.putOnline(riders);
  const lastSeen = Date.now() - 61_000;
  await connections[0]!.zadd('riders:last_seen', ...riders.flatMap(({ id }) => [lastSeen, id]));
  return riders.map(({ id }) => id);
}

it('L1: riders who send a ping during two sweeps are online afterwards', async () => {
  const redis = connections[0]!;
  for (let round = 1; round <= ROUNDS; round++) {
    await redis.flushdb();
    const ids = await silentRiders(20);
    const [first, second] = services as [LocationService, LocationService];
    await Promise.all([
      ...ids.slice(0, 10).map((id) => first.recordPing(id, PLACE)),
      second.removeSilent(),
      first.removeSilent(),
      ...ids.slice(10).map((id) => second.recordPing(id, PLACE)),
    ]);

    const expected = [...ids].sort();
    expect((await redis.zrange('riders:last_seen', 0, -1)).sort()).toEqual(expected);
    expect((await redis.zrange('geo:riders', 0, -1)).sort()).toEqual(expected);
    const { riders } = await first.findNearby(PLACE, 1_000, 50);
    expect(riders.map(({ id }) => id).sort()).toEqual(expected);
  }
});

it('L2: of 5 sweeps at once, exactly one returns each silent rider', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const ids = await silentRiders(100);
    const removed = await Promise.all(
      Array.from({ length: 5 }, (_, index) => services[index % 2]!.removeSilent()),
    );

    expect(removed.flat().sort()).toEqual([...ids].sort());
  }
});

it('L3: of 50 pings at once, one brings the rider back, and one is stored completely', async () => {
  const redis = connections[0]!;
  for (let round = 1; round <= ROUNDS; round++) {
    const id = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        // The heading tells which ping it was.
        services[index % 2]!.recordPing(id, { lat: index, lng: index, heading: index }),
      ),
    );

    expect(results.filter(({ wasOffline }) => wasOffline)).toHaveLength(1);
    const latest = await redis.hgetall(`rider:${id}:loc`);
    const winner = Number(latest.heading);
    const at = String(results[winner]!.at.getTime());
    expect(latest).toEqual({
      lat: String(winner),
      lng: String(winner),
      heading: String(winner),
      ts: at,
    });
    expect(await redis.zscore('riders:last_seen', id)).toBe(at);
    const [position] = await redis.geopos('geo:riders', id);
    expect(position!.map((degrees) => Math.round(Number(degrees)))).toEqual([winner, winner]);
  }
});
