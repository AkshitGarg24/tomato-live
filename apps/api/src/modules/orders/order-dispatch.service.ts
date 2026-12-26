import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNotNull, isNull, lte, not, notExists, sql } from 'drizzle-orm';
import { AppConfig } from '../../common/config/app-config';
import type { Position } from '../../common/earth';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { distanceKm } from '../../database/distance';
import { offers } from '../../database/schema/offers';
import { orders } from '../../database/schema/orders';
import { addOrderEvent } from './order-events';
import type { LockedOrder } from './orders.service';

type DispatchStatus = (typeof orders.$inferSelect)['dispatchStatus'];

/** An offer as this service needs it. */
export interface OfferedRider {
  /** The id of the offer. */
  id: string;
  riderId: string;
  /** 1 for the first rider who gets the order, then 2, 3, … */
  attemptNo: number;
}

/** What a dispatch step has saved, for the messages after the commit. */
export interface DispatchEvent {
  /** The id of the row in the timeline. */
  id: number;
  type:
    'OFFER_CREATED' | 'OFFER_DECLINED' | 'OFFER_EXPIRED' | 'DISPATCH_NO_RIDER' | 'RIDER_ASSIGNED';
  orderId: string;
  /** Null if there is no offer. */
  offerId: string | null;
  riderId: string | null;
  /** The number of offers so far, with this one. */
  attempt: number;
  dispatchStatus: DispatchStatus;
  at: Date;
}

interface WaitingOrdersQuery {
  /** Only orders whose restaurant is within the largest search radius of this place. */
  near?: Position;
  /** Only orders that are READY for less than 2 minutes, or only the others. */
  age?: 'fresh' | 'old';
  limit: number;
}

// Orders that are READY for longer come last. An earlier test can have left them behind.
const FRESH_SECONDS = 120;

/**
 * Every change that dispatch makes to an order, and the search for orders that wait for a rider. The
 * caller of a change locks the order and checks it.
 */
@Injectable()
export class OrderDispatchService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly config: AppConfig,
  ) {}

  /**
   * The ids of READY orders without a rider and without an open offer. First those that are READY for
   * less than 2 minutes, then the others, each group oldest first.
   */
  async findWaiting({ near, age, limit }: WaitingOrdersQuery): Promise<string[]> {
    const openOffer = this.database
      .select({ id: offers.id })
      .from(offers)
      // Also when its time is over: until it is EXPIRED, Postgres refuses another one.
      .where(and(eq(offers.orderId, orders.id), eq(offers.status, 'PENDING')));
    // now() is the same for all rows, and here no transaction started earlier.
    const isOld = sql`${orders.readyAt} <= now() - ${FRESH_SECONDS} * interval '1 second'`;
    const pickup = { lat: orders.pickupLat, lng: orders.pickupLng };
    const rows = await this.database
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.status, 'READY'),
          isNull(orders.riderId),
          notExists(openOffer),
          near && lte(distanceKm(near, pickup), this.config.DISPATCH_RADII_KM.at(-1)!),
          age && (age === 'old' ? isOld : not(isOld)),
        ),
      )
      .orderBy(asc(isOld), asc(orders.readyAt), asc(orders.id))
      .limit(limit);
    return rows.map(({ id }) => id);
  }

  /** The ids of the orders that each rider carries. Riders without an order are missing. */
  async findCarried(): Promise<Map<string, string[]>> {
    const rows = await this.database
      .select({
        riderId: sql<string>`${orders.riderId}`,
        orderIds: sql<string[]>`array_agg(${orders.id}::text)`,
      })
      .from(orders)
      .where(and(isNotNull(orders.riderId), inArray(orders.status, ['READY', 'PICKED_UP'])))
      .groupBy(orders.riderId);
    return new Map(rows.map(({ riderId, orderIds }) => [riderId, orderIds]));
  }

  async offered(
    tx: DatabaseOrTransaction,
    { order, now }: LockedOrder,
    { id: offerId, riderId, attemptNo: attempt }: OfferedRider,
  ): Promise<DispatchEvent> {
    const dispatchStatus = 'OFFERED';
    await update(tx, order.id, { dispatchStatus, dispatchAttempts: attempt, updatedAt: now });
    const id = await addOrderEvent(tx, {
      orderId: order.id,
      type: 'OFFER_CREATED',
      payload: { offer_id: offerId, rider_id: riderId, attempt, dispatch_status: dispatchStatus },
      actorType: 'system',
      actorId: null,
      createdAt: now,
    });
    return {
      id,
      type: 'OFFER_CREATED',
      orderId: order.id,
      offerId,
      riderId,
      attempt,
      dispatchStatus,
      at: now,
    };
  }

  /** The offer ended without a rider for the order, so the search goes on. */
  async searching(
    tx: DatabaseOrTransaction,
    { order, now }: LockedOrder,
    { id: offerId, riderId, attemptNo: attempt }: OfferedRider,
    type: 'OFFER_DECLINED' | 'OFFER_EXPIRED',
  ): Promise<DispatchEvent> {
    const dispatchStatus = 'SEARCHING';
    const isDeclined = type === 'OFFER_DECLINED';
    await update(tx, order.id, { dispatchStatus, updatedAt: now });
    const id = await addOrderEvent(tx, {
      orderId: order.id,
      type,
      payload: { offer_id: offerId, rider_id: riderId, attempt, dispatch_status: dispatchStatus },
      actorType: isDeclined ? 'rider' : 'system',
      actorId: isDeclined ? riderId : null,
      createdAt: now,
    });
    return { id, type, orderId: order.id, offerId, riderId, attempt, dispatchStatus, at: now };
  }

  /** The rider has accepted the offer. Throws if the order already has a rider. */
  async assign(
    tx: DatabaseOrTransaction,
    { order, now }: LockedOrder,
    { id: offerId, riderId, attemptNo: attempt }: OfferedRider,
  ): Promise<DispatchEvent> {
    const dispatchStatus = 'ASSIGNED';
    await update(tx, order.id, { riderId, dispatchStatus, assignedAt: now, updatedAt: now });
    const id = await addOrderEvent(tx, {
      orderId: order.id,
      type: 'RIDER_ASSIGNED',
      payload: { offer_id: offerId, rider_id: riderId, attempt, dispatch_status: dispatchStatus },
      actorType: 'rider',
      actorId: riderId,
      createdAt: now,
    });
    return {
      id,
      type: 'RIDER_ASSIGNED',
      orderId: order.id,
      offerId,
      riderId,
      attempt,
      dispatchStatus,
      at: now,
    };
  }

  /** Changes nothing if it is already known, so that repeated searches do not fill the timeline. */
  async noRider(
    tx: DatabaseOrTransaction,
    { order, now }: LockedOrder,
  ): Promise<DispatchEvent | undefined> {
    const dispatchStatus = 'NO_RIDER_AVAILABLE';
    if (order.dispatchStatus === dispatchStatus) return undefined;

    const attempt = order.dispatchAttempts;
    await update(tx, order.id, { dispatchStatus, updatedAt: now });
    const id = await addOrderEvent(tx, {
      orderId: order.id,
      type: 'DISPATCH_NO_RIDER',
      payload: { attempt, dispatch_status: dispatchStatus },
      actorType: 'system',
      actorId: null,
      createdAt: now,
    });
    return {
      id,
      type: 'DISPATCH_NO_RIDER',
      orderId: order.id,
      offerId: null,
      riderId: null,
      attempt,
      dispatchStatus,
      at: now,
    };
  }
}

async function update(
  tx: DatabaseOrTransaction,
  id: string,
  changes: Partial<typeof orders.$inferInsert>,
): Promise<void> {
  const [updated] = await tx
    .update(orders)
    .set(changes)
    // The lock already protects the order. This also protects it from code without the lock.
    .where(and(eq(orders.id, id), eq(orders.status, 'READY'), isNull(orders.riderId)))
    .returning({ id: orders.id });
  if (!updated) throw new Error(`Order ${id} is not waiting for a rider`);
}
