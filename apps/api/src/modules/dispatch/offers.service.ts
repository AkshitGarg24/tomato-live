import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, eq, gt, lt, lte, sql } from 'drizzle-orm';
import { AppConfig } from '../../common/config/app-config';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { restaurants, riders } from '../../database/schema/actors';
import { offers, offerStatus } from '../../database/schema/offers';
import { orders } from '../../database/schema/orders';
import type { OfferDto } from './rider-offers.dto';

export type Offer = typeof offers.$inferSelect;

export type OfferCounts = Record<Offer['status'], number>;

type OfferToCreate = Pick<
  typeof offers.$inferInsert,
  'orderId' | 'riderId' | 'attemptNo' | 'distanceM'
>;

// The job that ends an offer comes 0.2 s after its time. Later than this, it was missed.
const OVERDUE_SECONDS = 1;

/** Must not call another module, because the orders module uses it. */
@Injectable()
export class OffersService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly config: AppConfig,
  ) {}

  /**
   * Returns the id of the new offer, or nothing if the rider is full, or if the rider or the order
   * already has an open offer. The caller locks the order.
   */
  async create(
    tx: DatabaseOrTransaction,
    { orderId, riderId, attemptNo, distanceM }: OfferToCreate,
  ): Promise<string | undefined> {
    // The time is read once, so that the offer lasts exactly as long as configured. A plain INSERT
    // would fail on a conflict, and Postgres would then undo the whole transaction.
    const { rows } = await tx.execute<{ id: string }>(sql`
      INSERT INTO offers
        (order_id, rider_id, status, attempt_no, distance_m, created_at, expires_at)
      SELECT ${orderId}::uuid, ${riderId}::uuid, 'PENDING', ${attemptNo}::int, ${distanceM}::int,
        t.now, t.now + ${this.config.OFFER_TIMEOUT_SECONDS}::int * interval '1 second'
      FROM (SELECT clock_timestamp() AS now) t
      ON CONFLICT DO NOTHING
      RETURNING id`);
    const id = rows[0]?.id;
    if (!id) return undefined;

    // A new query, because the INSERT may have waited for an accept of this rider, and only a query
    // that starts later sees their new load. From now on it cannot rise: this offer takes the rider's
    // only place for an open offer.
    const [rider] = await tx
      .select({ hasRoom: sql<boolean>`${riders.activeOrders} < ${riders.capacity}` })
      .from(riders)
      .where(eq(riders.id, riderId));
    if (rider!.hasRoom) return id;
    await tx.delete(offers).where(eq(offers.id, id));
    return undefined;
  }

  /** Returns nothing for an offer of another rider. */
  async find(
    database: DatabaseOrTransaction,
    id: string,
    riderId: string,
  ): Promise<Offer | undefined> {
    const [offer] = await database
      .select()
      .from(offers)
      .where(and(eq(offers.id, id), eq(offers.riderId, riderId)));
    return offer;
  }

  /** For background jobs. Requests use find(), which checks whose offer it is. */
  async findById(database: DatabaseOrTransaction, id: string): Promise<Offer | undefined> {
    const [offer] = await database.select().from(offers).where(eq(offers.id, id));
    return offer;
  }

  /**
   * Ends an open offer. Its time must be over at `now` for EXPIRED, and must not be over for an answer
   * of the rider. Returns whether it did. The caller locks the order. The conditions also protect the
   * offer from code without the lock.
   */
  async end(
    tx: DatabaseOrTransaction,
    id: string,
    status: 'ACCEPTED' | 'DECLINED' | 'EXPIRED',
    now: Date,
  ): Promise<boolean> {
    const isInTime = status === 'EXPIRED' ? lte(offers.expiresAt, now) : gt(offers.expiresAt, now);
    const ended = await tx
      .update(offers)
      .set({ status, respondedAt: now })
      .where(and(eq(offers.id, id), eq(offers.status, 'PENDING'), isInTime))
      .returning({ id: offers.id });
    return ended.length > 0;
  }

  /** The ids of open offers whose expiry was missed, oldest first. */
  async findOverdue(limit: number): Promise<string[]> {
    const rows = await this.database
      .select({ id: offers.id })
      .from(offers)
      .where(
        and(
          eq(offers.status, 'PENDING'),
          // Not clock_timestamp(), with which Postgres cannot use the index.
          lt(offers.expiresAt, sql`now() - ${OVERDUE_SECONDS} * interval '1 second'`),
        ),
      )
      .orderBy(asc(offers.expiresAt))
      .limit(limit);
    return rows.map(({ id }) => id);
  }

  /** The offers that the rider can still accept. At most one, because of a unique index (D5). */
  async listOpen(riderId: string): Promise<OfferDto[]> {
    // At least 1: the time can end between the condition and this calculation.
    const secondsLeft = sql<number>`greatest(1,
      ceil(extract(epoch FROM ${offers.expiresAt} - clock_timestamp())))::int`;
    const rows = await this.database
      .select({ offer: offers, order: orders, restaurantName: restaurants.name, secondsLeft })
      .from(offers)
      .innerJoin(orders, eq(orders.id, offers.orderId))
      .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .where(
        and(
          eq(offers.riderId, riderId),
          eq(offers.status, 'PENDING'),
          gt(offers.expiresAt, sql`clock_timestamp()`),
        ),
      );
    return rows.map(({ offer, order, restaurantName, secondsLeft }) => ({
      offer_id: offer.id,
      order_id: order.id,
      expires_at: offer.expiresAt.toISOString(),
      expires_in_seconds: secondsLeft,
      pickup: { lat: order.pickupLat, lng: order.pickupLng, restaurant_name: restaurantName },
      dropoff: { lat: order.dropoffLat, lng: order.dropoffLng },
      distance_to_pickup_m: offer.distanceM,
    }));
  }

  /** For the metrics. Reads the whole table. */
  async countByStatus(): Promise<OfferCounts> {
    const rows = await this.database
      .select({ status: offers.status, count: count() })
      .from(offers)
      .groupBy(offers.status);
    const none = Object.fromEntries(offerStatus.enumValues.map((status) => [status, 0]));
    const found = Object.fromEntries(rows.map(({ status, count }) => [status, count]));
    return { ...none, ...found } as OfferCounts;
  }

  /** Also when its time is over: until it is EXPIRED, Postgres refuses another one. */
  async hasPending(database: DatabaseOrTransaction, orderId: string): Promise<boolean> {
    const isPending = and(eq(offers.orderId, orderId), eq(offers.status, 'PENDING'));
    return (await database.$count(offers, isPending)) > 0;
  }

  /** Whether the rider can still accept this order. */
  async hasOpenOffer(
    database: DatabaseOrTransaction,
    orderId: string,
    riderId: string,
  ): Promise<boolean> {
    const open = await database
      .select({ id: offers.id })
      .from(offers)
      .where(
        and(
          eq(offers.orderId, orderId),
          eq(offers.riderId, riderId),
          eq(offers.status, 'PENDING'),
          // An offer stays PENDING for a moment after its time has passed.
          gt(offers.expiresAt, sql`clock_timestamp()`),
        ),
      );
    return open.length > 0;
  }

  /** Withdraws the offer of a cancelled order, if there is one. Afterwards nobody can accept it. */
  async cancelPending(tx: DatabaseOrTransaction, orderId: string, now: Date): Promise<void> {
    await tx
      .update(offers)
      .set({ status: 'CANCELLED', respondedAt: now })
      .where(and(eq(offers.orderId, orderId), eq(offers.status, 'PENDING')));
  }
}
