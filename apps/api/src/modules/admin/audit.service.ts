import { Inject, Injectable } from '@nestjs/common';
import { type SQL, sql } from 'drizzle-orm';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { databaseTime } from '../../database/database-time';
import { riders } from '../../database/schema/actors';
import { offers } from '../../database/schema/offers';
import { idempotencyKeys, orders } from '../../database/schema/orders';
import { payments, webhookEvents } from '../../database/schema/payments';
import { inTransaction, ONE_SNAPSHOT } from '../../database/transaction';
import { AUDIT_CHECKS, type AuditCheckName, type AuditResponse } from './audit.dto';

const ordersWithSeveral = (status: 'ACCEPTED' | 'PENDING') => sql`
  SELECT order_id FROM ${offers} WHERE status = ${status} GROUP BY order_id HAVING count(*) > 1`;

// Counted from the orders, without the counter that the accept checks.
const RIDER_LOADS = sql`
  SELECT r.id, r.capacity, r.active_orders, count(o.id) AS carried
  FROM ${riders} r
  LEFT JOIN ${orders} o ON o.rider_id = r.id AND o.status IN ('READY', 'PICKED_UP')
  GROUP BY r.id`;

/** For each check, a query that returns one row per violation. */
const VIOLATIONS: Record<AuditCheckName, SQL> = {
  no_double_assignment: ordersWithSeveral('ACCEPTED'),
  // Both directions: a rider without an accepted offer, and an accepted offer without its rider.
  rider_matches_accepted_offer: sql`
    SELECT o.id FROM ${orders} o
    WHERE (o.rider_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM ${offers} f
        WHERE f.order_id = o.id AND f.status = 'ACCEPTED' AND f.rider_id = o.rider_id))
      OR EXISTS (
        SELECT 1 FROM ${offers} f
        WHERE f.order_id = o.id AND f.status = 'ACCEPTED'
          AND f.rider_id IS DISTINCT FROM o.rider_id)`,
  no_rider_over_capacity: sql`SELECT id FROM ${riders} WHERE active_orders > capacity`,
  no_rider_over_capacity_recounted: sql`
    SELECT id FROM (${RIDER_LOADS}) loads WHERE carried > capacity`,
  rider_load_is_correct: sql`
    SELECT id FROM (${RIDER_LOADS}) loads WHERE carried <> active_orders`,
  one_pending_offer_per_order: ordersWithSeveral('PENDING'),
  no_late_accept: sql`
    SELECT id FROM ${offers}
    WHERE status = 'ACCEPTED' AND (responded_at IS NULL OR responded_at >= expires_at)`,
  // The key is unique, so two orders for one key would only show in the stored answer.
  one_order_per_idempotency_key: sql`
    SELECT key FROM ${idempotencyKeys}
    WHERE order_id IS NULL OR response_body ->> 'id' IS DISTINCT FROM order_id::text`,
  delivered_orders_have_a_rider: sql`
    SELECT id FROM ${orders} WHERE status IN ('PICKED_UP', 'DELIVERED') AND rider_id IS NULL`,
  webhook_events_processed_once: sql`
    SELECT e.id FROM ${webhookEvents} e
    LEFT JOIN ${payments} p ON p.provider_event_id = e.id
    WHERE e.result = 'processed'
    GROUP BY e.id HAVING count(p.id) <> 1`,
};

/** Checks the rules of dispatch, orders and payments in the stored data (§19.1). Changes nothing. */
@Injectable()
export class AuditService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  /** One snapshot: an accept between two queries would otherwise look like a violation. */
  run(): Promise<AuditResponse> {
    return inTransaction(
      this.database,
      async (tx) => {
        const checkedAt = await databaseTime(tx);
        const checks: AuditResponse['checks'] = [];
        for (const name of AUDIT_CHECKS) {
          const violations = await countRows(tx, VIOLATIONS[name]);
          checks.push({ name, ok: violations === 0, violations });
        }
        return {
          ok: checks.every(({ ok }) => ok),
          checked_at: checkedAt.toISOString(),
          checks,
        };
      },
      ONE_SNAPSHOT,
    );
  }
}

async function countRows(tx: DatabaseOrTransaction, query: SQL): Promise<number> {
  const { rows } = await tx.execute<{ count: number }>(
    sql`SELECT count(*)::int AS count FROM (${query}) violations`,
  );
  return rows[0]!.count;
}
