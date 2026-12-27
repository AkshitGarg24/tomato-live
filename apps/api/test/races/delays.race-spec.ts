import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { and, asc, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import { createLogger } from '../../src/common/logger/logger';
import { connectDatabase, type Database } from '../../src/database/connect-database';
import { databaseTime } from '../../src/database/database-time';
import { orderEvents, orders } from '../../src/database/schema/orders';
import { OrderDelayService } from '../../src/modules/orders/order-delay.service';
import { DelaySweeper } from '../../src/modules/support/delay-sweeper';
import { DelayModule } from '../../src/modules/support/delay.module';
import { DelayService } from '../../src/modules/support/delay.service';
import { createTestDatabase } from '../integration/setup/test-database';
import { connectTestRedis } from '../integration/setup/test-redis';
import { createOrder, createRider } from '../integration/setup/test-rows';
import { rider, staffOf } from '../support/callers';
import { bearerOf } from '../support/event-stream';
import { createTestApp, createTestModule, TestApp } from '../support/test-app';

const DATABASE_NUMBER = 24;
// The result of a race depends on timing, so each one runs many times (master plan §21).
const ROUNDS = 50;

let modules: TestingModule;
let testApp: TestApp;
let database: Database;
let redis: Redis;
let sweeper: DelaySweeper;

beforeAll(async () => {
  const url = await createTestDatabase();
  // The API and the worker are two processes, so each has its own connections.
  const connect = async () => ({
    database: await connectDatabase(url, createLogger({ write: () => undefined })),
    redis: await connectTestRedis(DATABASE_NUMBER),
  });
  ({ database, redis } = await connect());
  await redis.flushdb();
  modules = await createTestModule(DelayModule, { database, redis });
  testApp = await createTestApp([], {}, await connect());
  const queue = { name: 'test', on: () => undefined } as unknown as Queue;
  const [delays, orderDelay] = [
    modules.get(DelayService),
    modules.get(OrderDelayService, { strict: false }),
  ];
  sweeper = new DelaySweeper(queue, redis, delays, orderDelay);
});
afterAll(async () => {
  await testApp.app.close();
  await modules.close();
});

/** Paid 30 minutes ago, still in the kitchen, and late. */
async function lateOrder(riderId?: string) {
  const now = await databaseTime(database);
  const paidAt = new Date(now.getTime() - 30 * 60_000);
  return createOrder(database, {
    status: 'ACCEPTED',
    paymentStatus: 'SUCCEEDED',
    createdAt: paidAt,
    acceptedAt: paidAt,
    promisedDeliveryAt: now,
    riderId,
  });
}

const eventsOf = (id: string) =>
  database
    .select()
    .from(orderEvents)
    .where(eq(orderEvents.orderId, id))
    .orderBy(asc(orderEvents.id));

it('S1: 10 checks at once record each reason once', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const late = await Promise.all(Array.from({ length: 20 }, () => lateOrder()));
    await Promise.all(Array.from({ length: 10 }, () => sweeper.process()));

    for (const { id } of late) {
      expect(await eventsOf(id)).toMatchObject([
        { type: 'DELAYED', payload: { reason_code: 'KITCHEN_DELAY' } },
      ]);
    }
    await database.update(orders).set({ status: 'CANCELLED' }).where(eq(orders.status, 'ACCEPTED'));
  }
});

it('S2: checks during the status changes disturb nobody', async () => {
  const warn = jest.spyOn(Logger.prototype, 'warn');
  const change = async (user: AuthUser, id: string, status: string) => {
    const { status: code } = await request(testApp.app.getHttpServer())
      .post(`/api/orders/${id}/status`)
      .set('Authorization', bearerOf(testApp.app, user))
      .send({ status });
    return code;
  };

  let delayed = 0;
  for (let round = 1; round <= ROUNDS; round++) {
    const { id: riderId } = await createRider(database, { activeOrders: 1 });
    // The rider is known from the start, so that no offer is needed.
    const { id, restaurantId } = await lateOrder(riderId);
    let isDone = false;
    const checks = Array.from({ length: 3 }, async () => {
      await sleep(randomInt(15));
      while (!isDone) await sweeper.process();
      // Once more after the end.
      await sweeper.process();
    });
    const codes = [
      await change(staffOf(restaurantId), id, 'READY'),
      await change(rider(riderId), id, 'PICKED_UP'),
      await change(rider(riderId), id, 'DELIVERED'),
    ];
    isDone = true;
    await Promise.all(checks);

    expect(codes).toEqual([200, 200, 200]);
    const events = await eventsOf(id);
    const times = events.map(({ createdAt }) => createdAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(events.at(-1)).toMatchObject({ type: 'STATUS_CHANGED', payload: { to: 'DELIVERED' } });
    const count = events.filter(({ type }) => type === 'DELAYED').length;
    expect(count).toBeLessThanOrEqual(1);
    expect(events).toHaveLength(3 + count);
    delayed += count;
    // Set by the delivery, whatever the checks did.
    const isFinal = and(eq(orders.id, id), eq(orders.delayReason, 'KITCHEN_DELAY'));
    expect(await database.$count(orders, isFinal)).toBe(1);
  }
  // Otherwise, no check has ever met a status change.
  expect(delayed).toBeGreaterThan(0);
  expect(warn).not.toHaveBeenCalled();
});
