import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { AuthUser, Role } from '../../common/auth/auth-user';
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
import { addOrderEvent } from './order-events';
import { OrderDto, OrderStatus, StatusChangeDto } from './orders.dto';
import { LockedOrder, OrdersService } from './orders.service';
import { allowedFrom, checkTransition, mayRequest } from './transitions';

type Order = typeof orders.$inferSelect;

interface Change {
  to: OrderStatus;
  actor: Pick<AuthUser, 'id' | 'role'>;
  /** Only for CANCELLED. */
  reason: string | null;
}

/** Every change of the status of an order (§9.3). */
@Injectable()
export class OrderStatusService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly orders: OrdersService,
    private readonly offers: OffersService,
    private readonly riders: RidersService,
  ) {}

  /** A request for the status that the order already has changes nothing (D11). */
  async change(user: AuthUser, id: string, body: StatusChangeDto): Promise<OrderDto> {
    const { status: to, reason } = body;
    if (!mayRequest(user.role, to)) {
      throw new AppException('FORBIDDEN', 'Your role is not allowed to request this status.');
    }

    return inTransaction(this.database, async (tx) => {
      const locked = await this.orders.lockVisible(tx, user, id);
      if (needsChange(locked.order, to, user.role)) {
        await this.apply(tx, locked, { to, actor: user, reason });
      }
      return this.orders.read(tx, id, locked.now);
    });
  }

  /** Saves a checked change with its side effects and its event, all with the time of the lock. */
  private async apply(
    tx: DatabaseOrTransaction,
    { order, now }: LockedOrder,
    { to, actor, reason }: Change,
  ): Promise<void> {
    const cancelReason = reason ?? `CANCELLED_BY_${actor.role.toUpperCase()}`;
    const updated = await tx
      .update(orders)
      .set({ status: to, updatedAt: now, ...columnsOf(order, to, now, actor.role, cancelReason) })
      // The lock already protects the status. This also protects it from code without the lock.
      .where(and(eq(orders.id, order.id), eq(orders.status, order.status)))
      .returning({ id: orders.id });
    if (updated.length === 0) throw new Error(`Order ${order.id} changed although it was locked`);

    // Always the offer before the rider (§12.4).
    if (to === 'CANCELLED') await this.offers.cancelPending(tx, order.id, now);
    if (order.riderId && (to === 'DELIVERED' || to === 'CANCELLED')) {
      await this.riders.release(tx, order.riderId);
    }

    await addOrderEvent(tx, {
      orderId: order.id,
      type: 'STATUS_CHANGED',
      payload: { from: order.status, to, ...(to === 'CANCELLED' && { reason: cancelReason }) },
      actorType: actor.role,
      actorId: actor.id,
      createdAt: now,
    });
  }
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
      return { acceptedAt: now };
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
