import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { AppConfig } from '../../src/common/config/app-config';
import { LocationService } from '../../src/modules/location/location.service';
import { connectTestRedis } from '../integration/setup/test-redis';

// The result of a race depends on timing, so each one runs many times (master plan §21).
const ROUNDS = 50;
const DATABASE_NUMBER = 3;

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
