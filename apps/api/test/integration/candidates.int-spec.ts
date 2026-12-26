import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { AppConfig } from '../../src/common/config/app-config';
import { distanceKm } from '../../src/common/earth';
import type { Database } from '../../src/database/connect-database';
import { riders, users } from '../../src/database/schema/actors';
import { offers } from '../../src/database/schema/offers';
import { Candidates } from '../../src/modules/dispatch/candidates';
import { LocationService } from '../../src/modules/location/location.service';
import { createLocationService } from '../support/location-service';
import { connectTestRedis } from './setup/test-redis';
import { connectTestDatabase, createOrder, createRider, offerOf } from './setup/test-rows';

const DATABASE_NUMBER = 7;
const RESTAURANT = { lat: 12.97, lng: 77.59 };

let database: Database;
let redis: Redis;
let location: LocationService;
let candidates: Candidates;
let orderId: string;

beforeAll(async () => {
  database = await connectTestDatabase();
  redis = await connectTestRedis(DATABASE_NUMBER);
  location = createLocationService(redis);
  candidates = new Candidates(database, location, new AppConfig());
});
// Riders of earlier tests stay in Postgres. Without a position, nobody finds them.
beforeEach(async () => {
  await redis.flushdb();
  orderId = (await createOrder(database)).id;
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  redis.disconnect();
  await database.$client.end();
});

/** 1 degree of latitude is about 111.2 km. */
const north = (km: number) => ({ lat: RESTAURANT.lat + km / 111.2, lng: RESTAURANT.lng });

/** Puts an online rider at this distance from the restaurant and returns the id. */
async function riderAt(km: number, load: Parameters<typeof createRider>[1] = {}) {
  const { id } = await createRider(database, load);
  await location.putOnline([{ id, ...north(km) }]);
  return id;
}

/** The rider answered an offer for the order this long ago. */
async function answered(
  riderId: string,
  secondsAgo: number,
  status: 'DECLINED' | 'EXPIRED' | 'CANCELLED' = 'DECLINED',
  order = orderId,
) {
  await database.insert(offers).values({
    ...offerOf(order, riderId, status),
    respondedAt: sql`clock_timestamp() - ${secondsAgo} * interval '1 second'`,
  });
}

async function openOffer(riderId: string, changes: Partial<typeof offers.$inferInsert> = {}) {
  const other = await createOrder(database);
  await database.insert(offers).values({ ...offerOf(other.id, riderId), ...changes });
}

/** Puts this many riders at 0.5 km who all have an open offer. */
async function ridersWithOpenOffers(count: number) {
  const ids = Array.from({ length: count }, () => randomUUID());
  await database
    .insert(users)
    .values(
      ids.map((id) => ({ id, email: `${id}@example.com`, name: 'R', role: 'rider' as const })),
    );
  await database.insert(riders).values(ids.map((id) => ({ id })));
  const waiting = await Promise.all(ids.map(() => createOrder(database)));
  await database.insert(offers).values(ids.map((id, index) => offerOf(waiting[index]!.id, id)));
  await location.putOnline(ids.map((id) => ({ id, ...north(0.5) })));
}

const find = () => candidates.find({ orderId, pickup: RESTAURANT });
const foundIds = async () => (await find()).map(({ riderId }) => riderId);

describe('rings', () => {
  it.each([1.5, 3, 6])('finds a rider who is alone at %d km', async (km) => {
    const id = await riderAt(km);

    const [candidate, ...others] = await find();
    expect(others).toEqual([]);
    expect(candidate).toMatchObject({ riderId: id, isBusy: false });
    const metres = distanceKm(RESTAURANT, north(km)) * 1000;
    expect(Math.abs(candidate!.distanceM - metres)).toBeLessThanOrEqual(1);
  });

  it('does not find a rider at 8 km', async () => {
    await riderAt(8);

    expect(await find()).toEqual([]);
  });

  it('returns the riders of the first ring that has some, nearest first', async () => {
    const [far, near] = [await riderAt(1.8), await riderAt(0.5)];
    await riderAt(3);

    expect(await foundIds()).toEqual([near, far]);
  });

  it('searches once and asks Postgres once if somebody is nearby', async () => {
    await riderAt(1);
    const search = jest.spyOn(location, 'findNearby');
    const query = jest.spyOn(database.$client, 'query');
    await find();

    expect(search.mock.calls).toEqual([[RESTAURANT, 2_000, 50]]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('does not ask Postgres if nobody is online', async () => {
    const query = jest.spyOn(database.$client, 'query');

    expect(await find()).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('finds nobody at latitude 86, where Redis cannot search', async () => {
    await riderAt(1);

    expect(await candidates.find({ orderId, pickup: { lat: 86, lng: 0 } })).toEqual([]);
  });

  it('throws when Redis is not reachable', async () => {
    const closed = await connectTestRedis(DATABASE_NUMBER);
    closed.disconnect();
    const config = new AppConfig();
    const withoutRedis = new Candidates(database, createLocationService(closed), config);

    await expect(withoutRedis.find({ orderId, pickup: RESTAURANT })).rejects.toThrow();
  });
});

describe('availability', () => {
  it('leaves out riders who are full, silent, or have an open offer', async () => {
    await riderAt(0.1, { capacity: 2, activeOrders: 2 });
    const silent = await riderAt(0.2);
    await redis.zadd('riders:last_seen', Date.now() - 60_000, silent);
    await openOffer(await riderAt(0.3));
    // Its time is over, but it has not been ended yet.
    await openOffer(await riderAt(0.4), {
      createdAt: new Date(Date.now() - 40_000),
      expiresAt: new Date(Date.now() - 10_000),
    });
    const free = await riderAt(1);

    expect(await foundIds()).toEqual([free]);
  });

  it('prefers an idle rider to a busy one who is less than 1.5 km nearer', async () => {
    const busy = await riderAt(0.1, { capacity: 2, activeOrders: 1 });
    const idle = await riderAt(1.5);

    expect(await find()).toEqual([
      expect.objectContaining({ riderId: idle, isBusy: false }),
      expect.objectContaining({ riderId: busy, isBusy: true }),
    ]);
  });

  it('prefers a busy rider in the first ring to an idle one in the second', async () => {
    const busy = await riderAt(1.9, { capacity: 2, activeOrders: 1 });
    await riderAt(2.1);

    expect(await foundIds()).toEqual([busy]);
  });

  it.each([60, 250])('finds a free rider behind %d riders with an open offer', async (count) => {
    await ridersWithOpenOffers(count);
    const free = await riderAt(1.5);

    expect(await foundIds()).toEqual([free]);
  });

  it('looks beyond the first 50 riders if all available ones are busy', async () => {
    const busy = await riderAt(0.1, { capacity: 2, activeOrders: 1 });
    await ridersWithOpenOffers(60);
    // Without an idle rider, the busy one is still found.
    expect(await foundIds()).toEqual([busy]);

    const idle = await riderAt(0.6);
    expect(await foundIds()).toEqual([idle, busy]);
  });
});

describe('cool-down', () => {
  describe.each(['DECLINED', 'EXPIRED'] as const)('after %s', (status) => {
    it('never returns the rider for 10 seconds', async () => {
      await answered(await riderAt(1), 5, status);

      expect(await find()).toEqual([]);
    });

    it('returns the rider for 2 minutes only if nobody else is in any ring', async () => {
      const cooling = await riderAt(1);
      await answered(cooling, 30, status);
      expect(await foundIds()).toEqual([cooling]);

      const other = await riderAt(6);
      expect(await foundIds()).toEqual([other]);
    });

    it('treats the rider like all others after 2 minutes', async () => {
      const rested = await riderAt(1);
      await answered(rested, 121, status);
      const other = await riderAt(1.5);

      expect(await foundIds()).toEqual([rested, other]);
    });
  });

  it('puts the best of several cooling riders first, and leaves out those of 10 seconds', async () => {
    const [far, near, paused] = [await riderAt(5), await riderAt(1), await riderAt(0.5)];
    await answered(far, 30);
    await answered(near, 30);
    await answered(paused, 5);

    expect(await foundIds()).toEqual([near, far]);
  });

  it('counts from the latest answer', async () => {
    const id = await riderAt(1);
    await answered(id, 200);
    await answered(id, 5);

    expect(await find()).toEqual([]);
  });

  it('ignores answers for other orders and withdrawn offers', async () => {
    const id = await riderAt(1);
    await answered(id, 5, 'DECLINED', (await createOrder(database)).id);
    await answered(id, 5, 'CANCELLED');
    const other = await riderAt(1.5);

    expect(await foundIds()).toEqual([id, other]);
  });
});
