import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { AuthUser, Role } from '../../common/auth/auth-user';
import { AppConfig } from '../../common/config/app-config';
import { AppException } from '../../common/errors/app.exception';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { databaseTime } from '../../database/database-time';
import { orders } from '../../database/schema/orders';
import { inTransaction } from '../../database/transaction';
import { OffersService } from '../dispatch/offers.service';
import { RidersService } from '../riders/riders.service';
import { AfterStatusChange, type StatusChange } from './after-status-change';
import { OrderDelayService } from './order-delay.service';
import { addOrderEvent, addOrderEvents } from './order-events';
import { OrderDto, OrderStatus, StatusChangeDto } from './orders.dto';
import { LockedOrder, OrdersService } from './orders.service';
import { Actor, allowedFrom, checkTransition, mayRequest } from './transitions';

type Order = typeof orders.$inferSelect;

interface RequestedChange {
  to: OrderStatus;
  /** The system has no id. */
  actor: { id: string | null; role: Actor };
  /** Only for CANCELLED. */
  reason: string | null;
}

const SYSTEM = { id: null, role: 'system' } as const;

// How long an order can be READY without a rider (§9.3).
const NO_RIDER_LIMIT_MINUTES = 30;

/** Every change of the status of an order (§9.3). */
@Injectable()
export class OrderStatusService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly orders: OrdersService,
    private readonly offers: OffersService,
    private readonly riders: RidersService,
    private readonly afterStatusChange: AfterStatusChange,
    private readonly orderDelay: OrderDelayService,
    private readonly config: AppConfig,
  ) {}

  /** A request for the status that the order already has changes nothing (D11). */
  async change(user: AuthUser, id: string, body: StatusChangeDto): Promise<OrderDto> {
    const { status: to, reason } = body;
    if (!mayRequest(user.role, to)) {
      throw new AppException('FORBIDDEN', 'Your role is not allowed to request this status.');
    }

    const { change, rows, now } = await inTransaction(this.database, async (tx) => {
      const locked = await this.orders.lockVisible(tx, user, id);
      const change = needsChange(locked.order, to, user.role)
        ? await this.apply(tx, locked, { to, actor: user, reason })
        : undefined;
      return { change, rows: await this.orders.read(tx, id), now: locked.now };
    });

    // At the same time, so that a slow Redis delays the answer only once. Neither of them throws.
    const [answer] = await Promise.all([
      this.orders.toAnswer(rows, now),
      change && this.afterStatusChange.run(change),
    ]);
    return answer;
  }

  /**
   * Marks the order as paid and accepts it, in the transaction that records the payment. The caller
   * locks the order, handles all orders that are not waiting for a payment itself, and runs
   * AfterStatusChange after the commit.
   */
  async acceptPaid(tx: DatabaseOrTransaction, locked: LockedOrder): Promise<StatusChange> {
    if (!isWaitingForPayment(locked.order)) {
      throw new Error(`Order ${locked.order.id} is not waiting for a payment`);
    }
    const paymentEventId = await addPaymentEvent(tx, locked);
    const change = await this.apply(tx, locked, { to: 'ACCEPTED', actor: SYSTEM, reason: null });
    return { ...change, eventIds: [paymentEventId, ...change.eventIds] };
  }

  /**
   * Marks a cancelled order for a refund, because its payment arrived after the cancellation. Runs in
   * the transaction that records the payment. The order stays CANCELLED.
   */
  async refundLatePayment(tx: DatabaseOrTransaction, locked: LockedOrder): Promise<void> {
    const { order, now } = locked;
    const [updated] = await tx
      .update(orders)
      .set({ paymentStatus: 'REFUND_PENDING', updatedAt: now })
      .where(
        and(
          eq(orders.id, order.id),
          eq(orders.status, 'CANCELLED'),
          eq(orders.paymentStatus, 'PENDING'),
        ),
      )
      .returning({ id: orders.id });
    if (!updated) throw new Error(`Order ${order.id} is not cancelled and unpaid`);
    await addPaymentEvent(tx, locked);
  }

  /** Cancels the order if nobody has paid it in time (D12). Otherwise returns nothing. */
  async cancelUnpaid(id: string): Promise<StatusChange | undefined> {
    const change = await inTransaction(this.database, async (tx) => {
      // Checked after the lock: while this waits, the order can be paid.
      const locked = await this.orders.lock(tx, id);
      if (!locked || !isWaitingForPayment(locked.order)) return undefined;

      const limit = this.config.UNPAID_ORDER_TIMEOUT_MINUTES;
      if (minutesBetween(locked.order.createdAt, locked.now) < limit) return undefined;
      return this.apply(tx, locked, { to: 'CANCELLED', actor: SYSTEM, reason: 'PAYMENT_TIMEOUT' });
    });

    if (change) await this.afterStatusChange.run(change);
    return change;
  }

  /**
   * Cancels and refunds the order if it has been READY for too long without a rider, also while an offer
   * is open. Otherwise returns nothing.
   */
  async cancelUnassigned(id: string): Promise<StatusChange | undefined> {
    const change = await inTransaction(this.database, async (tx) => {
      // Checked after the lock: while this waits, a rider can accept.
      const locked = await this.orders.lock(tx, id);
      if (!locked || locked.order.status !== 'READY' || locked.order.riderId) return undefined;

      const { readyAt } = locked.order;
      if (!readyAt || minutesBetween(readyAt, locked.now) < NO_RIDER_LIMIT_MINUTES) {
        return undefined;
      }
      const reason = 'NO_RIDER_AVAILABLE';
      return this.apply(tx, locked, { to: 'CANCELLED', actor: SYSTEM, reason });
    });

    if (change) await this.afterStatusChange.run(change);
    return change;
  }

  /** The ids of the orders for cancelUnpaid(), oldest first. */
  async findUnpaid(limit: number): Promise<string[]> {
    const minutes = this.config.UNPAID_ORDER_TIMEOUT_MINUTES;
    const rows = await this.database
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.status, 'PLACED'),
          eq(orders.paymentStatus, 'PENDING'),
          lte(orders.createdAt, minutesAgo(minutes)),
        ),
      )
      .orderBy(asc(orders.createdAt))
      .limit(limit);
    return rows.map(({ id }) => id);
  }

  /** The ids of the orders for cancelUnassigned(), oldest first. */
  async findUnassigned(limit: number): Promise<string[]> {
    const rows = await this.database
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.status, 'READY'),
          isNull(orders.riderId),
          lte(orders.readyAt, minutesAgo(NO_RIDER_LIMIT_MINUTES)),
        ),
      )
      .orderBy(asc(orders.readyAt))
      .limit(limit);
    return rows.map(({ id }) => id);
  }

  /**
   * Marks up to this many orders as refunded (refunds are mocked, §9.4), all of them or none. Returns
   * their number.
   */
  refundPending(limit: number): Promise<number> {
    return inTransaction(this.database, async (tx) => {
      const rows = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(eq(orders.paymentStatus, 'REFUND_PENDING'))
        .orderBy(asc(orders.id))
        .limit(limit)
        // An order that somebody else changes right now is left for the next run. This transaction locks
        // many orders, so waiting for one could block others.
        .for('update', { skipLocked: true });
      if (rows.length === 0) return 0;

      const ids = rows.map(({ id }) => id);
      const now = await databaseTime(tx);
      await tx
        .update(orders)
        .set({ paymentStatus: 'REFUNDED', updatedAt: now })
        .where(inArray(orders.id, ids));
      await addOrderEvents(
        tx,
        ids.map((orderId) => ({
          orderId,
          type: 'PAYMENT_REFUNDED',
          actorType: SYSTEM.role,
          actorId: SYSTEM.id,
          createdAt: now,
        })),
      );
      return ids.length;
    });
  }

  /** Saves a checked change with its side effects and its event, all with the time of the lock. */
  private async apply(
    tx: DatabaseOrTransaction,
    locked: LockedOrder,
    { to, actor, reason }: RequestedChange,
  ): Promise<StatusChange> {
    const { order, now } = locked;
    const cancelReason = reason ?? `CANCELLED_BY_${actor.role.toUpperCase()}`;
    const [updated] = await tx
      .update(orders)
      .set({
        status: to,
        updatedAt: now,
        ...columnsOf(order, to, now, actor.role, cancelReason),
        // From now on, no delay check looks at the order.
        ...(to === 'DELIVERED' && { delayReason: await this.orderDelay.finalReason(tx, locked) }),
      })
      // The lock already protects the status. This also protects it from code without the lock.
      .where(and(eq(orders.id, order.id), eq(orders.status, order.status)))
      .returning();
    if (!updated) throw new Error(`Order ${order.id} changed although it was locked`);

    // Always the offer before the rider (§12.4).
    if (to === 'CANCELLED') await this.offers.cancelPending(tx, order.id, now);
    const releasedRiderId = to === 'DELIVERED' || to === 'CANCELLED' ? order.riderId : null;
    if (releasedRiderId) await this.riders.release(tx, releasedRiderId);

    const eventId = await addOrderEvent(tx, {
      orderId: order.id,
      type: 'STATUS_CHANGED',
      payload: { from: order.status, to, ...(to === 'CANCELLED' && { reason: cancelReason }) },
      actorType: actor.role,
      actorId: actor.id,
      createdAt: now,
    });
    return { order: updated, from: order.status, to, eventIds: [eventId], releasedRiderId };
  }
}

/** Returns the id of the event. */
function addPaymentEvent(tx: DatabaseOrTransaction, { order, now }: LockedOrder): Promise<number> {
  return addOrderEvent(tx, {
    orderId: order.id,
    type: 'PAYMENT_SUCCEEDED',
    actorType: SYSTEM.role,
    actorId: SYSTEM.id,
    createdAt: now,
  });
}

function isWaitingForPayment({ status, paymentStatus }: Order): boolean {
  return status === 'PLACED' && paymentStatus === 'PENDING';
}

const minutesBetween = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 60_000;

/** Only for a single query: in a transaction, now() is the time of its start. */
const minutesAgo = (minutes: number) => sql`now() - ${minutes} * interval '1 minute'`;

/** False if the order already has this status. Throws if the change is not allowed. */
function needsChange({ status: from, riderId }: Order, to: OrderStatus, role: Role): boolean {
  const result = checkTransition(from, to, role);
  switch (result) {
    case 'UNCHANGED':
      return false;
    case 'OK':
      if (to === 'PICKED_UP' && !riderId) {
        throw new AppException('RIDER_NOT_ASSIGNED', 'No rider is assigned to this order yet.', {
          from,
          to,
        });
      }
      return true;
    case 'INVALID_TRANSITION':
      throw new AppException(result, `Cannot move order from ${from} to ${to}.`, {
        from,
        to,
        allowed: allowedFrom(from, role),
      });
    case 'PAYMENT_REQUIRED':
      throw new AppException(result, 'The order is accepted when its payment succeeds.', {
        from,
        to,
      });
    case 'CANCELLATION_NOT_ALLOWED':
      throw new AppException(result, `You cannot cancel an order that is ${from}.`, { from, to });
  }
}

/** The columns that change together with the status. */
function columnsOf(
  { riderId, paymentStatus, dispatchStatus }: Order,
  to: OrderStatus,
  now: Date,
  cancelledBy: string,
  cancelReason: string,
): Partial<Order> {
  switch (to) {
    case 'PLACED':
      return {};
    case 'ACCEPTED':
      // Only a payment accepts an order (§9.2).
      return { acceptedAt: now, paymentStatus: 'SUCCEEDED' };
    case 'READY':
      return { readyAt: now, dispatchStatus: 'SEARCHING' };
    case 'PICKED_UP':
      return { pickedUpAt: now };
    case 'DELIVERED':
      return { deliveredAt: now };
    case 'CANCELLED':
      return {
        cancelledAt: now,
        cancelReason,
        cancelledBy,
        paymentStatus: paymentStatus === 'SUCCEEDED' ? 'REFUND_PENDING' : paymentStatus,
        dispatchStatus: riderId ? dispatchStatus : 'NOT_STARTED',
      };
  }
}
