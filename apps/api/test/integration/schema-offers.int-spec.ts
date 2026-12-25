import { and, eq, sql } from 'drizzle-orm';
import { Database } from '../../src/database/connect-database';
import { offers } from '../../src/database/schema/offers';
import { orders } from '../../src/database/schema/orders';
import {
  connectTestDatabase,
  createOrder,
  createRider,
  expectMissing,
  expectRejected,
} from './setup/test-rows';

let database: Database;

beforeAll(async () => {
  database = await connectTestDatabase();
});
afterAll(() => database.$client.end());

type OfferStatus = (typeof offers.$inferInsert)['status'];

const offerOf = (orderId: string, riderId: string, status: OfferStatus = 'PENDING') => ({
  orderId,
  riderId,
  status,
  attemptNo: 1,
  distanceM: 850,
  createdAt: sql`clock_timestamp()`,
  expiresAt: sql`clock_timestamp() + interval '30 seconds'`,
});

const addOffer = (...offer: Parameters<typeof offerOf>) =>
  database.insert(offers).values(offerOf(...offer));

const createRiders = (count: number) =>
  Promise.all(Array.from({ length: count }, () => createRider(database)));

const pendingOffers = (orderId: string) =>
  database
    .select()
    .from(offers)
    .where(and(eq(offers.orderId, orderId), eq(offers.status, 'PENDING')));

it('rejects a second pending offer for one order', async () => {
  const order = await createOrder(database);
  const [first, second] = await createRiders(2);
  await addOffer(order.id, first!.id);

  await expectRejected(addOffer(order.id, second!.id), 'offers_one_pending_per_order');
});

it('rejects a second pending offer for one rider', async () => {
  const rider = await createRider(database);
  await addOffer((await createOrder(database)).id, rider.id);
  const second = await createOrder(database);

  await expectRejected(addOffer(second.id, rider.id), 'offers_one_pending_per_rider');
});

it('rejects a second accepted offer for one order', async () => {
  const order = await createOrder(database);
  const [first, second] = await createRiders(2);
  await addOffer(order.id, first!.id, 'ACCEPTED');
  await addOffer(order.id, second!.id);
  const accept = database
    .update(offers)
    .set({ status: 'ACCEPTED' })
    .where(eq(offers.riderId, second!.id));

  await expectRejected(accept, 'offers_one_accepted_per_order');
});

it('lets one rider accept several orders', async () => {
  const rider = await createRider(database);
  await addOffer((await createOrder(database)).id, rider.id, 'ACCEPTED');
  await addOffer((await createOrder(database)).id, rider.id, 'ACCEPTED');
});

it.each(['EXPIRED', 'DECLINED', 'CANCELLED'] as const)(
  'accepts many %s offers next to a pending one',
  async (status) => {
    const order = await createOrder(database);
    const rider = await createRider(database);
    await addOffer(order.id, rider.id, status);
    await addOffer(order.id, rider.id, status);
    await addOffer(order.id, rider.id);

    expect(await pendingOffers(order.id)).toHaveLength(1);
  },
);

it('continues the transaction after ON CONFLICT DO NOTHING', async () => {
  const [busy, free] = await createRiders(2);
  await addOffer((await createOrder(database)).id, busy!.id);
  const order = await createOrder(database);

  await database.transaction(async (tx) => {
    const tryOffer = (riderId: string) =>
      tx.insert(offers).values(offerOf(order.id, riderId)).onConflictDoNothing().returning();

    expect(await tryOffer(busy!.id)).toEqual([]);
    expect(await tryOffer(free!.id)).toHaveLength(1);
    await tx.update(orders).set({ dispatchStatus: 'OFFERED' }).where(eq(orders.id, order.id));
  });

  expect(await pendingOffers(order.id)).toMatchObject([{ riderId: free!.id }]);
  expect(await database.select().from(orders).where(eq(orders.id, order.id))).toMatchObject([
    { dispatchStatus: 'OFFERED' },
  ]);
});

it('creates one pending offer when 20 inserts for one order start together', async () => {
  const order = await createOrder(database);
  const candidates = await createRiders(20);
  const results = await Promise.all(
    candidates.map(({ id }) => addOffer(order.id, id).onConflictDoNothing().returning()),
  );

  expect(results.flat()).toHaveLength(1);
  expect(await pendingOffers(order.id)).toHaveLength(1);
});

it('creates one pending offer when 20 inserts for one rider start together', async () => {
  const rider = await createRider(database);
  const waiting = await Promise.all(Array.from({ length: 20 }, () => createOrder(database)));
  const results = await Promise.all(
    waiting.map(({ id }) => addOffer(id, rider.id).onConflictDoNothing().returning()),
  );

  expect(results.flat()).toHaveLength(1);
});

it.each([
  ['createdAt', 'created_at'],
  ['expiresAt', 'expires_at'],
] as const)('rejects an offer without %s', async (field, column) => {
  const order = await createOrder(database);
  const rider = await createRider(database);
  // DEFAULT is what Drizzle sends for a forgotten column.
  const offer = { ...offerOf(order.id, rider.id), [field]: sql`DEFAULT` };

  await expectMissing(database.insert(offers).values(offer), column);
});
