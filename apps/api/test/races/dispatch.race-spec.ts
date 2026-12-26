import { randomUUID } from 'node:crypto';
import { TestingModule } from '@nestjs/testing';
import { eq, inArray } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Database } from '../../src/database/connect-database';
import { riders, users } from '../../src/database/schema/actors';
import { offers } from '../../src/database/schema/offers';
import { orderEvents, orders } from '../../src/database/schema/orders';
import { DispatchModule } from '../../src/modules/dispatch/dispatch.module';
import { DispatchService } from '../../src/modules/dispatch/dispatch.service';
import { LocationService } from '../../src/modules/location/location.service';
import { connectTestRedis } from '../integration/setup/test-redis';
import { connectTestDatabase, createOrder, offerOf } from '../integration/setup/test-rows';
import { createTestModule } from '../support/test-app';

// The result of a race depends on timing, so each one runs many times (master plan §21).
const ROUNDS = 50;
const DATABASE_NUMBER = 9;
const RESTAURANT = { lat: 12.97, lng: 77.59 };

let database: Database;
let redis: Redis;
let modules: TestingModule;
let dispatch: DispatchService;
let location: LocationService;

beforeAll(async () => {
  database = await connectTestDatabase();
  redis = await connectTestRedis(DATABASE_NUMBER);
  modules = await createTestModule(DispatchModule, { database, redis });
  dispatch = modules.get(DispatchService, { strict: false });
  location = modules.get(LocationService, { strict: false });
});
beforeEach(() => redis.flushdb());
// Also closes both stores.
afterAll(() => modules.close());

/** Puts new online riders at growing distances, starting here. Returns their ids, nearest first. */
async function createRiders(count: number, firstKm = 0.1) {
  const ids = Array.from({ length: count }, () => randomUUID());
  const role = 'rider' as const;
  await database
    .insert(users)
    .values(ids.map((id) => ({ id, email: `${id}@example.com`, name: 'R', role })));
  await database.insert(riders).values(ids.map((id) => ({ id })));
  await location.putOnline(
    ids.map((id, index) => ({
      id,
      lat: RESTAURANT.lat + (firstKm + index / 1_000) / 111.2,
      lng: RESTAURANT.lng,
    })),
  );
  return ids;
}

const readyOrder = () =>
  createOrder(database, { status: 'READY', dispatchStatus: 'SEARCHING', readyAt: new Date() });

it('D4: 20 dispatch attempts for one order create one offer', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    await redis.flushdb();
    await createRiders(5);
    const { id } = await readyOrder();
    const results = await Promise.all(Array.from({ length: 20 }, () => dispatch.dispatch(id)));
    const saved = await database.select().from(offers).where(eq(offers.orderId, id));
    const [order] = await database.select().from(orders).where(eq(orders.id, id));
    const events = await database.select().from(orderEvents).where(eq(orderEvents.orderId, id));

    expect(saved).toMatchObject([{ status: 'PENDING', attemptNo: 1 }]);
    expect(results.filter(Boolean)).toMatchObject([{ id: saved[0]!.id }]);
    expect(order).toMatchObject({ dispatchStatus: 'OFFERED', dispatchAttempts: 1 });
    expect(events.map(({ type }) => type)).toEqual(['OFFER_CREATED']);
  }
});

it.each([60, 250])(
  'D10: a free rider behind %d riders with open offers gets the offer',
  async (count) => {
    const occupied = await createRiders(count);
    const waiting = await Promise.all(occupied.map(() => createOrder(database)));
    await database
      .insert(offers)
      .values(occupied.map((id, index) => offerOf(waiting[index]!.id, id)));

    for (let round = 1; round <= ROUNDS; round++) {
      const [free] = await createRiders(1, 1.5);
      const { id } = await readyOrder();

      expect(await dispatch.dispatch(id)).toMatchObject({ riderId: free });
      await redis.zrem('geo:riders', free!);
    }
  },
);

it('D14: 20 orders with the same nearest rider get 20 different riders', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    await redis.flushdb();
    const riderIds = await createRiders(20);
    const waiting = await Promise.all(riderIds.map(() => readyOrder()));
    const orderIds = waiting.map(({ id }) => id);
    await Promise.all(orderIds.map((id) => dispatch.dispatch(id)));
    const saved = await database.select().from(offers).where(inArray(offers.orderId, orderIds));

    expect(saved.map(({ status }) => status)).toEqual(orderIds.map(() => 'PENDING'));
    expect(saved.map(({ orderId }) => orderId).sort()).toEqual([...orderIds].sort());
    expect(saved.map(({ riderId }) => riderId).sort()).toEqual([...riderIds].sort());
  }
});
