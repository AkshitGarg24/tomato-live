import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { AuthUser, Role } from '../../common/auth/auth-user';
import { AppConfig } from '../../common/config/app-config';
import { AppException } from '../../common/errors/app.exception';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { orders } from '../../database/schema/orders';
import { inTransaction } from '../../database/transaction';
import { OffersService } from '../dispatch/offers.service';
import { RidersService } from '../riders/riders.service';
import { AfterStatusChange, type StatusChange } from './after-status-change';
import { addOrderEvent } from './order-events';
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

/** Every change of the status of an order (§9.3). */
@Injectable()
export class OrderStatusService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly orders: OrdersService,
    private readonly offers: OffersService,
    private readonly riders: RidersService,
    private readonly afterStatusChange: AfterStatusChange,
    private readonly config: AppConfig,
  ) {}

  /** A request for the status that the order already has changes nothing (D11). */
  async change(user: AuthUser, id: string, body: StatusChangeDto): Promise<OrderDto> {
    const { status: to, reason } = body;
    if (!mayRequest(user.role, to)) {
      throw new AppException('FORBIDDEN', 'Your role is not allowed to request this status.');
    }

    const { change, order } = await inTransaction(this.database, async (tx) => {
      const locked = await this.orders.lockVisible(tx, user, id);
      const change = needsChange(locked.order, to, user.role)
        ? await this.apply(tx, locked, { to, actor: user, reason })
        : undefined;
      return { change, order: await this.orders.read(tx, id, locked.now) };
    });

    if (change) await this.afterStatusChange.run(change);
    return order;
  }

  /**
   * Marks the order as paid and accepts it, in the transaction that records the payment. The caller
   * locks the order and handles all orders that are not waiting for a payment itself.
   */
  async acceptPaid(tx: DatabaseOrTransaction, locked: LockedOrder): Promise<StatusChange> {
    if (!isWaitingForPayment(locked.order, 'ACCEPTED')) {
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
      if (!locked || !isWaitingForPayment(locked.order, 'CANCELLED')) return undefined;

      const age = locked.now.getTime() - locked.order.createdAt.getTime();
      if (age < this.config.UNPAID_ORDER_TIMEOUT_MINUTES * 60_000) return undefined;
      return this.apply(tx, locked, { to: 'CANCELLED', actor: SYSTEM, reason: 'PAYMENT_TIMEOUT' });
    });

    if (change) await this.afterStatusChange.run(change);
    return change;
  }

  /** Saves a checked change with its side effects and its event, all with the time of the lock. */
  private async apply(
    tx: DatabaseOrTransaction,
    { order, now }: LockedOrder,
    { to, actor, reason }: RequestedChange,
  ): Promise<StatusChange> {
    const cancelReason = reason ?? `CANCELLED_BY_${actor.role.toUpperCase()}`;
    const [updated] = await tx
      .update(orders)
      .set({ status: to, updatedAt: now, ...columnsOf(order, to, now, actor.role, cancelReason) })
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

/** Whether the order is unpaid, and the system may still give it this status. */
function isWaitingForPayment({ status, paymentStatus }: Order, to: OrderStatus): boolean {
  return paymentStatus === 'PENDING' && allowedFrom(status, SYSTEM.role).includes(to);
}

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
