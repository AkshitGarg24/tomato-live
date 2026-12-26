import { Injectable } from '@nestjs/common';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { DatabaseOrTransaction } from '../../database/connect-database';
import { offers } from '../../database/schema/offers';

/** Must not call another module, because the orders module uses it. */
@Injectable()
export class OffersService {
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
