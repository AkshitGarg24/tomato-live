import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { distanceKm, Position } from '../../common/earth';
import { AppException } from '../../common/errors/app.exception';
import { toPaise } from '../../common/money';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { databaseTime } from '../../database/database-time';
import { users } from '../../database/schema/actors';
import { orderItems, orders } from '../../database/schema/orders';
import { inTransaction } from '../../database/transaction';
import { RestaurantsService } from '../restaurants/restaurants.service';
import { firstStageEta } from '../tracking/eta';
import { claimKey, deleteOldKeys, requestHash, saveResponse } from './idempotency';
import { NewOrderDto, NewOrderItemDto } from './new-order.dto';
import { addOrderEvent } from './order-events';
import { OrderDto } from './orders.dto';
import { OrdersService } from './orders.service';
import { PricedLine, priceOfTotal, priceOrder } from './pricing';
import { toOrderDto } from './to-order-dto';

// Added to the first ETA, so that a small delay does not make the order late (D24).
const PROMISE_MARGIN_MS = 5 * 60_000;

type Customer = typeof users.$inferSelect;

interface Line extends PricedLine {
  menuItemId: string | null;
  name: string;
}

export interface CreatedOrder {
  order: OrderDto;
  /** True if an earlier request with the same key has created the order. */
  isReplay: boolean;
}

@Injectable()
export class CreateOrderService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly orders: OrdersService,
    private readonly restaurants: RestaurantsService,
  ) {}

  /**
   * Saves the order, its lines, its first event and the key together, or nothing. After a failure, the
   * key can therefore be used again.
   */
  async create(customerId: string, newOrder: NewOrderDto, key?: string): Promise<CreatedOrder> {
    const customer = await this.findCustomer(customerId);
    return inTransaction(this.database, async (tx) => {
      if (key === undefined) {
        return { order: await this.insert(tx, customer, newOrder), isReplay: false };
      }

      const request = { userId: customer.id, key, requestHash: requestHash(newOrder) };
      const stored = await claimKey(tx, request);
      if (stored) return { order: stored, isReplay: true };

      const order = await this.insert(tx, customer, newOrder);
      await saveResponse(tx, request, order);
      return { order, isReplay: false };
    });
  }

  /** Deletes the keys of old requests (§9.5). Returns their number. */
  deleteOldKeys(): Promise<number> {
    return deleteOldKeys(this.database);
  }

  private async insert(
    tx: DatabaseOrTransaction,
    customer: Customer,
    newOrder: NewOrderDto,
  ): Promise<OrderDto> {
    const restaurant = await this.restaurants.find(tx, newOrder.restaurant_id);
    if (!restaurant.isOpen) {
      throw new AppException('RESTAURANT_CLOSED', 'The restaurant is not taking orders now.');
    }
    const lines = await this.toLines(tx, newOrder);
    const dropoff = dropoffOf(newOrder, customer);
    const distance = distanceKm(restaurant, dropoff);
    const price =
      newOrder.total === undefined
        ? priceOrder(lines, distance)
        : priceOfTotal(toPaise(newOrder.total));

    // One time for everything, so that the promise fits the ETA and the timeline fits the order.
    const now = await databaseTime(tx);
    const { eta_at } = firstStageEta({
      status: 'PLACED',
      acceptedAt: null,
      avgPrepMinutes: restaurant.avgPrepMinutes,
      distanceKm: distance,
      now,
    });

    const [created] = await tx
      .insert(orders)
      .values({
        customerId: customer.id,
        restaurantId: restaurant.id,
        ...price,
        pickupLat: restaurant.lat,
        pickupLng: restaurant.lng,
        dropoffLat: dropoff.lat,
        dropoffLng: dropoff.lng,
        dropoffAddress: newOrder.delivery?.address,
        notes: newOrder.notes,
        promisedDeliveryAt: new Date(eta_at.getTime() + PROMISE_MARGIN_MS),
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: orders.id });
    const orderId = created!.id;
    await tx
      .insert(orderItems)
      .values(lines.map((line, index) => ({ ...line, orderId, position: index + 1 })));
    await addOrderEvent(tx, {
      orderId,
      type: 'ORDER_PLACED',
      actorType: 'customer',
      actorId: customer.id,
      createdAt: now,
    });
    return toOrderDto(await this.orders.read(tx, orderId), now);
  }

  private async toLines(
    tx: DatabaseOrTransaction,
    { restaurant_id, items = [], total }: NewOrderDto,
  ): Promise<Line[]> {
    if (total !== undefined) {
      const unitPricePaise = toPaise(total);
      return [{ menuItemId: null, name: 'Order total', unitPricePaise, quantity: 1 }];
    }

    const ids = [...new Set(items.flatMap(({ menu_item_id }) => menu_item_id ?? []))];
    const found = await this.restaurants.findMenuItems(tx, restaurant_id, ids);
    const menu = new Map(found.map((item) => [item.id, item]));
    const refused = ids
      .filter((id) => !menu.get(id)?.isAvailable)
      .map((id) => ({ menu_item_id: id, reason: menu.has(id) ? 'UNAVAILABLE' : 'NOT_ON_MENU' }));
    if (refused.length > 0) {
      throw new AppException(
        'UNKNOWN_MENU_ITEM',
        'Some items are not on the menu of this restaurant or not available now.',
        { items: refused },
      );
    }

    return items.map(({ menu_item_id, name, price, quantity }: NewOrderItemDto) => {
      // Menu prices never come from the client.
      const item = menu_item_id === undefined ? undefined : menu.get(menu_item_id)!;
      return item
        ? { menuItemId: item.id, name: item.name, unitPricePaise: item.pricePaise, quantity }
        : { menuItemId: null, name: name!, unitPricePaise: toPaise(price!), quantity };
    });
  }

  private async findCustomer(id: string): Promise<Customer> {
    const [customer] = await this.database.select().from(users).where(eq(users.id, id));
    // As in GET /api/auth/me.
    if (!customer) {
      throw new AppException('UNAUTHENTICATED', 'The user of this token does not exist.');
    }
    return customer;
  }
}

/** The position in the request, otherwise the customer's default one. */
function dropoffOf({ delivery }: NewOrderDto, { defaultLat, defaultLng }: Customer): Position {
  if (delivery?.lat !== undefined && delivery.lng !== undefined) {
    return { lat: delivery.lat, lng: delivery.lng };
  }
  if (defaultLat !== null && defaultLng !== null) return { lat: defaultLat, lng: defaultLng };
  throw new AppException('VALIDATION_FAILED', 'Request validation failed.', {
    fields: [
      { field: 'delivery', issue: 'must have lat and lng, because you have no default position' },
    ],
  });
}
