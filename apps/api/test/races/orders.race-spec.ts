import { eq } from 'drizzle-orm';
import request from 'supertest';
import { ErrorResponse } from '../../src/common/errors/error-response.dto';
import { Database } from '../../src/database/connect-database';
import { orders } from '../../src/database/schema/orders';
import { TokenService } from '../../src/modules/auth/token.service';
import { OrderDto } from '../../src/modules/orders/orders.dto';
import { connectTestDatabase, createRestaurant, createUser } from '../integration/setup/test-rows';
import { fakeStores } from '../support/fake-stores';
import { createTestApp, TestApp } from '../support/test-app';

// The result of a race depends on timing, so each one runs many times (master plan §21).
const ROUNDS = 50;

let testApp: TestApp;
let database: Database;
let restaurantId: string;

beforeAll(async () => {
  database = await connectTestDatabase();
  testApp = await createTestApp([], {}, { ...fakeStores(), database });
  restaurantId = (await createRestaurant(database)).id;
});
// Also closes the database.
afterAll(() => testApp.app.close());

/** Sends one order per total at the same time, all from one new customer with one key. */
async function sendTogether(totals: number[]) {
  const { id } = await createUser(database, 'customer');
  const { token } = testApp.app
    .get(TokenService)
    .issue({ id, role: 'customer', restaurantId: null });
  const responses = await Promise.all(
    totals.map((total) =>
      request(testApp.app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', 'key-1')
        .send({ restaurant_id: restaurantId, total, delivery: { lat: 12.98, lng: 77.6 } }),
    ),
  );
  const saved = await database.select().from(orders).where(eq(orders.customerId, id));
  return { responses, saved };
}

const isReplay = ({ headers }: request.Response) => headers['idempotent-replayed'] === 'true';

it('R1: 20 identical requests with one key create one order', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const { responses, saved } = await sendTogether(Array.from({ length: 20 }, () => 100));

    expect(responses.map(({ status }) => status)).toEqual(responses.map(() => 201));
    expect(new Set(responses.map(({ text }) => text)).size).toBe(1);
    expect(responses.filter(isReplay)).toHaveLength(19);
    expect(saved.map(({ id }) => id)).toEqual([(responses[0]!.body as OrderDto).id]);
  }
});

it('R2: of two bodies with one key, only one creates an order', async () => {
  for (let round = 1; round <= ROUNDS; round++) {
    const totals = Array.from({ length: 10 }, (_, index) => (index % 2 ? 100 : 200));
    const { responses, saved } = await sendTogether(totals);

    expect(saved).toHaveLength(1);
    const { id, totalPaise } = saved[0]!;
    responses.forEach(({ status, body }, index) => {
      if (totals[index]! * 100 === totalPaise) {
        expect(status).toBe(201);
        expect((body as OrderDto).id).toBe(id);
      } else {
        expect(status).toBe(422);
        expect((body as ErrorResponse).error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      }
    });
    expect(responses.filter(isReplay)).toHaveLength(4);
  }
});
