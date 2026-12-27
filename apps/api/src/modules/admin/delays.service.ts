import { Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq, gte, isNotNull, sql } from 'drizzle-orm';
import { toPage } from '../../common/pagination/page';
import { DATABASE, type Database } from '../../database/connect-database';
import { databaseTime } from '../../database/database-time';
import { orders } from '../../database/schema/orders';
import { inTransaction, ONE_SNAPSHOT } from '../../database/transaction';
import type { DelayDto, DelaysQuery, DelaysResponse } from './delays.dto';

const DEFAULT_PERIOD_MS = 24 * 60 * 60_000;
const MINUTE_MS = 60_000;

const COLUMNS = {
  id: orders.id,
  status: orders.status,
  restaurantId: orders.restaurantId,
  riderId: orders.riderId,
  delayReason: orders.delayReason,
  promisedDeliveryAt: orders.promisedDeliveryAt,
  createdAt: orders.createdAt,
  deliveredAt: orders.deliveredAt,
  cancelledAt: orders.cancelledAt,
};

type DelayedOrder = Pick<typeof orders.$inferSelect, keyof typeof COLUMNS>;

/** Shows ops the reasons that the delay check and the delivery have stored (§16.4). */
@Injectable()
export class DelaysService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  /** Newest first. Several orders can have the same time, so the id is part of the position. */
  async list({ since, limit, cursor }: DelaysQuery): Promise<DelaysResponse> {
    const { counts, rows, now } = await inTransaction(
      this.database,
      async (tx) => {
        const now = await databaseTime(tx);
        const from = since ? new Date(since) : new Date(now.getTime() - DEFAULT_PERIOD_MS);
        const isDelayed = and(isNotNull(orders.delayReason), gte(orders.createdAt, from));
        const counts = await tx
          .select({ reason: orders.delayReason, count: count() })
          .from(orders)
          .where(isDelayed)
          .groupBy(orders.delayReason);

        // Only by its id: the order of the cursor may have lost its reason since the last page.
        const afterCursor =
          cursor &&
          sql`(${orders.createdAt}, ${orders.id}) < ${tx
            .select({ createdAt: orders.createdAt, id: orders.id })
            .from(orders)
            .where(eq(orders.id, cursor))}`;
        const rows = await tx
          .select(COLUMNS)
          .from(orders)
          .where(and(isDelayed, afterCursor || undefined))
          .orderBy(desc(orders.createdAt), desc(orders.id))
          .limit(limit + 1);
        return { counts, rows, now };
      },
      ONE_SNAPSHOT,
    );

    const { data, next_cursor } = toPage(rows, limit);
    return {
      // Both queries return only orders with a reason.
      counts: Object.fromEntries(counts.map(({ reason, count }) => [reason!, count])),
      data: data.map((order) => toDelayDto(order, now)),
      next_cursor,
    };
  }
}

function toDelayDto(order: DelayedOrder, now: Date): DelayDto {
  const { promisedDeliveryAt, deliveredAt, cancelledAt } = order;
  const until = deliveredAt ?? cancelledAt ?? now;
  const minutes = Math.ceil((until.getTime() - promisedDeliveryAt.getTime()) / MINUTE_MS);
  return {
    order_id: order.id,
    status: order.status,
    restaurant_id: order.restaurantId,
    rider_id: order.riderId,
    reason_code: order.delayReason!,
    minutes_past_promise: Math.max(0, minutes),
    promised_delivery_at: promisedDeliveryAt.toISOString(),
    created_at: order.createdAt.toISOString(),
  };
}
