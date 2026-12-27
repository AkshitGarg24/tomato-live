import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { restaurants } from '../../database/schema/actors';
import { orderEvents, orders } from '../../database/schema/orders';
import { inTransaction } from '../../database/transaction';
import { afterCommit } from '../../queue/after-commit';
import { OPS_CHANNEL, orderChannel } from '../../redis/channels';
import { REDIS } from '../../redis/connect-redis';
import { publish } from '../../redis/publish';
import { classifyDelay, type DelayReason } from '../support/delay-classifier';
import { addOrderEvent } from './order-events';
import { type LockedOrder, OrdersService } from './orders.service';
import { delayFactsOf } from './to-order-dto';
import { ACTIVE_STATUSES } from './transitions';

type Order = typeof orders.$inferSelect;

export interface ActiveOrder {
  order: Order;
  avgPrepMinutes: number;
  /** Declined and expired ones. */
  failedOffers: number;
  /** The time of the last DELAYED event. */
  lastDelayedAt: Date | null;
  /** The time of the database. */
  now: Date;
}

/** Reads what the delay rules need, and stores their result (§16.4). */
@Injectable()
export class OrderDelayService {
  private readonly logger = new Logger(OrderDelayService.name);

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly orders: OrdersService,
  ) {}

  /** The next orders that have not ended, by id. */
  findActive(afterId: string | undefined, limit: number): Promise<ActiveOrder[]> {
    const lastDelayed = this.database
      .select({ at: sql`max(${orderEvents.createdAt})` })
      .from(orderEvents)
      .where(and(eq(orderEvents.orderId, orders.id), eq(orderEvents.type, 'DELAYED')));
    return this.database
      .select({
        order: orders,
        avgPrepMinutes: restaurants.avgPrepMinutes,
        failedOffers: countFailedOffers(this.database),
        lastDelayedAt: sql<Date | null>`(${lastDelayed})`.mapWith(orderEvents.createdAt),
        // The same for all rows, and here no transaction started earlier.
        now: sql<Date>`now()`.mapWith(orders.createdAt),
      })
      .from(orders)
      .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .where(
        and(
          inArray(orders.status, [...ACTIVE_STATUSES]),
          afterId ? gt(orders.id, afterId) : undefined,
        ),
      )
      .orderBy(asc(orders.id))
      .limit(limit);
  }

  /**
   * Stores a new reason with its event and publishes it, or removes the reason with null. Changes
   * nothing if the order is no longer as it was read: the next check looks at it again. Returns whether
   * it changed something.
   */
  async setReason(seen: Order, reason: DelayReason | null): Promise<boolean> {
    const saved = await inTransaction(this.database, async (tx) => {
      const locked = await this.orders.lock(tx, seen.id);
      if (!locked || !isSame(locked.order, seen)) return undefined;

      const { now } = locked;
      const [updated] = await tx
        .update(orders)
        .set({ delayReason: reason, updatedAt: now })
        // The lock already protects the status. This also protects it from code without the lock.
        .where(and(eq(orders.id, seen.id), eq(orders.status, seen.status)))
        .returning({ id: orders.id });
      if (!updated) throw new Error(`Order ${seen.id} changed although it was locked`);
      if (!reason) return { now };
      const eventId = await addOrderEvent(tx, {
        orderId: seen.id,
        type: 'DELAYED',
        payload: { reason_code: reason },
        actorType: 'system',
        actorId: null,
        createdAt: now,
      });
      return { now, eventId };
    });

    if (reason && saved?.eventId !== undefined) {
      await afterCommit([this.publish(seen.id, saved.eventId, reason, saved.now)]);
    }
    return saved !== undefined;
  }

  /**
   * The reason of an order that is being delivered now, or null if it is on time. Runs in the
   * transaction of the delivery. The position of the rider no longer matters.
   */
  async finalReason(
    tx: DatabaseOrTransaction,
    { order, now }: LockedOrder,
  ): Promise<DelayReason | null> {
    if (now <= order.promisedDeliveryAt) return null;

    const [row] = await tx
      .select({
        avgPrepMinutes: restaurants.avgPrepMinutes,
        failedOffers: countFailedOffers(tx),
      })
      .from(orders)
      .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .where(eq(orders.id, order.id));
    const { avgPrepMinutes, failedOffers } = row!;
    const deliveredOrder: Order = { ...order, status: 'DELIVERED', deliveredAt: now };
    const facts = delayFactsOf({ order: deliveredOrder, avgPrepMinutes }, null, now);
    const code = classifyDelay({ ...facts, failedOffers, position: 'NOT_CHECKED' });
    return code === 'ON_TIME' ? null : code;
  }

  private async publish(
    order_id: string,
    event_id: number,
    reason_code: DelayReason,
    at: Date,
  ): Promise<void> {
    await publish(
      this.redis,
      [
        [orderChannel(order_id), { type: 'delay', event_id, reason_code, at }],
        [OPS_CHANNEL, { type: 'ORDER_DELAYED', order_id, reason_code, at }],
      ],
      (error) => this.logger.warn({ err: error, order_id, reason_code }, 'order.publish_failed'),
    );
  }
}

/** For a query that reads orders. */
function countFailedOffers(database: DatabaseOrTransaction) {
  return database.$count(
    orderEvents,
    and(
      eq(orderEvents.orderId, orders.id),
      inArray(orderEvents.type, ['OFFER_DECLINED', 'OFFER_EXPIRED']),
    ),
  );
}

const isSame = (now: Order, seen: Order) =>
  now.status === seen.status &&
  now.riderId === seen.riderId &&
  now.delayReason === seen.delayReason;
