import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, eq, gt, inArray, or, sql } from 'drizzle-orm';
import { valueOrNothing } from '../../common/metrics/value-or-nothing';
import { DATABASE, type Database } from '../../database/connect-database';
import { riders, users } from '../../database/schema/actors';
import { offers } from '../../database/schema/offers';
import { orders, orderStatus } from '../../database/schema/orders';
import { LocationService } from '../location/location.service';
import type { OrderStatus } from '../orders/orders.dto';
import type { RidersResponse, StatsResponse } from './ops.dto';

const MAX_RIDERS = 1_000;

/** The numbers and riders of the ops dashboard (§11.13). Changes nothing. */
@Injectable()
export class OpsService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly location: LocationService,
  ) {}

  async stats(): Promise<StatsResponse> {
    const isRecent = gt(orders.createdAt, sql`now() - interval '24 hours'`);
    const seconds = sql`extract(epoch FROM ${orders.assignedAt} - ${orders.readyAt})`;
    const [byStatus, [times], expired, online] = await Promise.all([
      this.database
        .select({
          status: orders.status,
          count: count(),
          waiting: sql<number>`count(*) FILTER (WHERE ${orders.riderId} IS NULL)`.mapWith(Number),
        })
        .from(orders)
        .where(isRecent)
        .groupBy(orders.status),
      // Both ignore orders without a rider. Without any order, the result is null.
      this.database
        .select({
          p50: sql<number | null>`percentile_cont(0.5) WITHIN GROUP (ORDER BY ${seconds})::float8`,
          p95: sql<number | null>`percentile_cont(0.95) WITHIN GROUP (ORDER BY ${seconds})::float8`,
        })
        .from(orders)
        .where(isRecent),
      this.database.$count(
        offers,
        and(eq(offers.status, 'EXPIRED'), gt(offers.createdAt, sql`now() - interval '24 hours'`)),
      ),
      valueOrNothing(() => this.location.countOnline()),
    ]);
    const none = Object.fromEntries(orderStatus.enumValues.map((status) => [status, 0]));
    const found = Object.fromEntries(byStatus.map(({ status, count }) => [status, count]));
    return {
      orders_by_status: { ...none, ...found } as Record<OrderStatus, number>,
      waiting_orders: byStatus.find(({ status }) => status === 'READY')?.waiting ?? 0,
      time_to_assign_seconds: { p50: rounded(times!.p50), p95: rounded(times!.p95) },
      expired_offers: expired,
      riders_online: online ?? null,
    };
  }

  /** Riders who are online or carry an order. Throws when Redis or Postgres fails. */
  async riders(onlyOnline: boolean): Promise<RidersResponse> {
    const online = new Set(await this.location.onlineIds());
    const isOnline = inArray(riders.id, [...online].slice(0, MAX_RIDERS));
    const rows = await this.database
      .select({
        id: riders.id,
        name: users.name,
        capacity: riders.capacity,
        activeOrders: riders.activeOrders,
      })
      .from(riders)
      .innerJoin(users, eq(users.id, riders.id))
      .where(onlyOnline ? isOnline : or(isOnline, gt(riders.activeOrders, 0)))
      .orderBy(asc(riders.id))
      .limit(MAX_RIDERS);
    const positions = await this.location.latestPositions(rows.map(({ id }) => id));
    return {
      data: rows.map(({ activeOrders, ...rider }) => {
        const position = positions.get(rider.id);
        return {
          ...rider,
          active_orders: activeOrders,
          online: online.has(rider.id),
          lat: position?.lat ?? null,
          lng: position?.lng ?? null,
          last_seen_at: position?.at.toISOString() ?? null,
        };
      }),
    };
  }
}

const rounded = (seconds: number | null) =>
  seconds === null ? null : Math.round(seconds * 10) / 10;
