import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import type { AuthUser } from '../../src/common/auth/auth-user';
import type { Database } from '../../src/database/connect-database';
import { offers } from '../../src/database/schema/offers';
import { TokenService } from '../../src/modules/auth/token.service';
import type { OffersResponse } from '../../src/modules/dispatch/rider-offers.dto';
import { admin, customer, rider, staffOf } from '../support/callers';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, TestApp } from '../support/test-app';
import {
  connectTestDatabase,
  createOrder,
  createRider,
  createUser,
  offerOf,
} from './setup/test-rows';

let testApp: TestApp;
let database: Database;
let riderId: string;

beforeAll(async () => {
  database = await connectTestDatabase();
  testApp = await createTestApp([], {}, { ...fakeStores(), database });
});
beforeEach(async () => {
  riderId = (await createRider(database)).id;
});
// Also closes the database.
afterAll(() => testApp.app.close());

const http = () => request(testApp.app.getHttpServer());
const listAs = (user: AuthUser, id: string) =>
  http()
    .get(`/api/riders/${id}/offers`)
    .set('Authorization', `Bearer ${testApp.app.get(TokenService).issue(user).token}`);

async function offersOf(id = riderId) {
  const response = await listAs(rider(id), id).expect(200);
  return (response.body as OffersResponse).offers;
}

/** Offers a new order to the rider. */
async function offer(changes: Partial<Record<keyof typeof offers.$inferInsert, unknown>> = {}) {
  const order = await createOrder(database, { status: 'READY' });
  const values = { ...offerOf(order.id, riderId), ...changes };
  const [row] = await database
    .insert(offers)
    .values(values as typeof offers.$inferInsert)
    .returning();
  return row!;
}

const endingIn = (seconds: number) => ({
  createdAt: sql`clock_timestamp() - interval '29 seconds'`,
  expiresAt: sql`clock_timestamp() + ${seconds} * interval '1 second'`,
});

describe('GET /api/riders/:id/offers', () => {
  it('returns exactly the documented fields', async () => {
    const { id, orderId, expiresAt } = await offer();

    const response = await listAs(rider(riderId), riderId).expect(200);
    expect(response.body).toEqual({
      offers: [
        {
          offer_id: id,
          order_id: orderId,
          expires_at: expiresAt.toISOString(),
          expires_in_seconds: 30,
          pickup: { lat: 12.97, lng: 77.59, restaurant_name: 'Test restaurant' },
          dropoff: { lat: 12.98, lng: 77.6 },
          distance_to_pickup_m: 850,
        },
      ],
    });
  });

  it('rounds the remaining time up', async () => {
    await offer(endingIn(0.9));

    expect(await offersOf()).toMatchObject([{ expires_in_seconds: 1 }]);
  });

  it('is empty without an offer, and when the time is over', async () => {
    expect(await offersOf()).toEqual([]);
    await offer(endingIn(-0.1));

    expect(await offersOf()).toEqual([]);
  });

  it('leaves out ended offers and those of other riders', async () => {
    for (const status of ['ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED'] as const) {
      await offer({ status });
    }
    await offer({ riderId: (await createRider(database)).id });

    expect(await offersOf()).toEqual([]);
  });

  it('is visible to the rider and to admins', async () => {
    const { id } = await offer();

    for (const [user, path] of [
      [rider(riderId), riderId.toUpperCase()],
      [admin, riderId],
    ] as const) {
      const response = await listAs(user, path).expect(200);
      expect(response.body).toMatchObject({ offers: [{ offer_id: id }] });
    }
  });

  it('is empty for an admin if the rider has no offer', async () => {
    const response = await listAs(admin, riderId).expect(200);

    expect(response.body).toEqual({ offers: [] });
  });

  it('refuses everybody else', async () => {
    const { id: customerId } = await createUser(database, 'customer');
    for (const [user, id] of [
      [rider(randomUUID()), riderId],
      [admin, randomUUID()],
      [admin, customerId],
    ] as const) {
      const response = await listAs(user, id).expect(404);
      expect(response.body).toMatchObject({
        error: { code: 'NOT_FOUND', message: 'Rider not found.' },
      });
    }
    for (const user of [customer(riderId), staffOf(riderId)]) {
      await listAs(user, riderId).expect(403);
    }
    await http().get(`/api/riders/${riderId}/offers`).expect(401);
    await listAs(rider(riderId), 'me').expect(400);
  });
});
