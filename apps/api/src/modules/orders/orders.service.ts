import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, SQL, sql } from 'drizzle-orm';
import type { AuthUser } from '../../common/auth/auth-user';
import { AppException } from '../../common/errors/app.exception';
import { toPage } from '../../common/pagination/page';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { databaseTime } from '../../database/database-time';
import { restaurants, riders, users } from '../../database/schema/actors';
import { orderEvents, orderItems, orders } from '../../database/schema/orders';
import { inTransaction, ONE_SNAPSHOT } from '../../database/transaction';
import { OffersService } from '../dispatch/offers.service';
import { RestaurantsService } from '../restaurants/restaurants.service';
import { OrderDto, OrdersQuery, OrdersResponse } from './orders.dto';
import { toOrderDto } from './to-order-dto';

export interface LockedOrder {
  order: typeof orders.$inferSelect;
  /** The time of the database after the lock. Every row of the change gets this time. */
  now: Date;
}

/** Reads orders, and decides who may see them (§4.3). */
@Injectable()
export class OrdersService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly offers: OffersService,
    private readonly restaurants: RestaurantsService,
  ) {}

  /** A foreign order gets the same 404 as a missing one (D2). */
  getVisible(user: AuthUser, id: string): Promise<OrderDto> {
    return inTransaction(
      this.database,
      async (tx) => {
        const now = await databaseTime(tx);
        const [order] = await load(tx, now, await this.visibleOrder(tx, user, id));
        if (!order) throw notFound();
        return order;
      },
      ONE_SNAPSHOT,
    );
  }

  /**
   * Locks the order until the transaction ends, or returns nothing if it does not exist. Every change
   * of an order starts here: order, then offer, then rider (§12.4). Only refunds lock many orders at
   * once themselves. The time is read in a second query, because the first one may wait for another
   * change, and this one is later.
   */
  async lock(tx: DatabaseOrTransaction, id: string): Promise<LockedOrder | undefined> {
    const [order] = await tx.select().from(orders).where(eq(orders.id, id)).for('update');
    return order && { order, now: await databaseTime(tx) };
  }

  /**
   * As lock(), but a foreign order gets the same 404 as a missing one (D2). Checked after the lock:
   * while this request waits, the order can get another rider.
   */
  async lockVisible(tx: DatabaseOrTransaction, user: AuthUser, id: string): Promise<LockedOrder> {
    const locked = await this.lock(tx, id);
    if (!locked || !(await tx.$count(orders, await this.visibleOrder(tx, user, id)))) {
      throw notFound();
    }
    return locked;
  }

  /** An order that surely exists, for the transaction that has just written it. */
  async read(tx: DatabaseOrTransaction, id: string, now: Date): Promise<OrderDto> {
    const [order] = await load(tx, now, eq(orders.id, id));
    return order!;
  }

  /** The user's own orders. For an admin, all orders. */
  list(user: AuthUser, query: OrdersQuery): Promise<OrdersResponse> {
    return this.listWhere(ownOrdersOf(user), query);
  }

  /** For the owner of the restaurant and for admins. */
  async listOfRestaurant(user: AuthUser, id: string, query: OrdersQuery): Promise<OrdersResponse> {
    await this.restaurants.findOwn(user, id);
    return this.listWhere(eq(orders.restaurantId, id), query);
  }

  /** Finds this order only if the user may see it. */
  private async visibleOrder(
    tx: DatabaseOrTransaction,
    user: AuthUser,
    id: string,
  ): Promise<SQL | undefined> {
    const hasOffer = user.role === 'rider' && (await this.offers.hasOpenOffer(tx, id, user.id));
    return and(eq(orders.id, id), hasOffer ? undefined : ownOrdersOf(user));
  }

  /** Newest first. Several orders can have the same time, so the id is part of the position. */
  private listWhere(
    visible: SQL | undefined,
    { status, limit, cursor }: OrdersQuery,
  ): Promise<OrdersResponse> {
    return inTransaction(
      this.database,
      async (tx) => {
        const now = await databaseTime(tx);
        // Without the status: the order of the cursor may have changed it since the last page.
        const afterCursor =
          cursor &&
          sql`(${orders.createdAt}, ${orders.id}) < ${tx
            .select({ createdAt: orders.createdAt, id: orders.id })
            .from(orders)
            .where(and(eq(orders.id, cursor), visible))}`;
        const condition = and(
          visible,
          status && eq(orders.status, status),
          afterCursor || undefined,
        );
        return toPage(await load(tx, now, condition, limit + 1), limit);
      },
      ONE_SNAPSHOT,
    );
  }
}

function notFound(): AppException {
  return new AppException('NOT_FOUND', 'Order not found.');
}

/** Without orders that are only offered to a rider. */
function ownOrdersOf({ id, role, restaurantId }: AuthUser): SQL | undefined {
  switch (role) {
    case 'customer':
      return eq(orders.customerId, id);
    case 'restaurant':
      return restaurantId ? eq(orders.restaurantId, restaurantId) : sql`false`;
    case 'rider':
      return eq(orders.riderId, id);
    case 'admin':
      return undefined;
  }
}

/** Newest first. Reads the items and events of all orders together, not with a query per order. */
async function load(
  tx: DatabaseOrTransaction,
  now: Date,
  condition: SQL | undefined,
  limit = 1,
): Promise<OrderDto[]> {
  const rows = await tx
    .select({
      order: orders,
      avgPrepMinutes: restaurants.avgPrepMinutes,
      riderName: users.name,
      riderVehicle: riders.vehicle,
    })
    .from(orders)
    .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
    .leftJoin(riders, eq(riders.id, orders.riderId))
    .leftJoin(users, eq(users.id, riders.id))
    .where(condition)
    .orderBy(desc(orders.createdAt), desc(orders.id))
    .limit(limit);
  if (rows.length === 0) return [];

  const ids = rows.map(({ order }) => order.id);
  const items = await tx
    .select()
    .from(orderItems)
    .where(inArray(orderItems.orderId, ids))
    .orderBy(asc(orderItems.position));
  const events = await tx
    .select()
    .from(orderEvents)
    .where(inArray(orderEvents.orderId, ids))
    .orderBy(asc(orderEvents.id));

  return rows.map((row) => {
    const isOfOrder = ({ orderId }: { orderId: string }) => orderId === row.order.id;
    return toOrderDto(
      { ...row, items: items.filter(isOfOrder), events: events.filter(isOfOrder) },
      now,
    );
  });
}
