import { distanceKm } from '../../common/earth';
import { toRupees } from '../../common/money';
import { orderEvents, orderItems, orders } from '../../database/schema/orders';
import { Eta, firstStageEta } from '../tracking/eta';
import { OrderDto, OrderStatus, TimelineEntryDto } from './orders.dto';

type Order = typeof orders.$inferSelect;
type OrderItem = typeof orderItems.$inferSelect;
type OrderEvent = typeof orderEvents.$inferSelect;

export interface OrderRows {
  order: Order;
  avgPrepMinutes: number;
  /** Null before a rider accepts. */
  riderName: string | null;
  riderVehicle: string | null;
  /** In the order of their position. */
  items: Pick<OrderItem, 'menuItemId' | 'name' | 'quantity' | 'unitPricePaise'>[];
  /** Oldest first. */
  events: Pick<OrderEvent, 'type' | 'payload' | 'createdAt'>[];
}

/** The Order JSON (§10.5) at the given time of the database. */
export function toOrderDto(rows: OrderRows, now: Date): OrderDto {
  const { order, items, events } = rows;
  const eta = etaOf(rows, now);
  return {
    id: order.id,
    status: order.status,
    total: toRupees(order.totalPaise),
    currency: order.currency,
    payment_status: order.paymentStatus,
    dispatch_status: order.dispatchStatus,
    customer_id: order.customerId,
    restaurant_id: order.restaurantId,
    rider_id: order.riderId,
    items: items.map((item) => ({
      menu_item_id: item.menuItemId,
      name: item.name,
      quantity: item.quantity,
      unit_price: toRupees(item.unitPricePaise),
    })),
    pricing: {
      subtotal: toRupees(order.subtotalPaise),
      delivery_fee: toRupees(order.deliveryFeePaise),
      total: toRupees(order.totalPaise),
    },
    pickup: { lat: order.pickupLat, lng: order.pickupLng },
    dropoff: { lat: order.dropoffLat, lng: order.dropoffLng, address: order.dropoffAddress },
    notes: order.notes,
    eta: eta && { ...eta, eta_at: eta.eta_at.toISOString() },
    promised_delivery_at: order.promisedDeliveryAt.toISOString(),
    is_late: isLate(order, eta, now),
    delay_reason: order.delayReason,
    // An assigned rider always has a name and a vehicle.
    rider: order.riderId
      ? { id: order.riderId, name: rows.riderName!, vehicle: rows.riderVehicle! }
      : null,
    cancel_reason: order.cancelReason,
    cancelled_by: order.cancelledBy,
    timeline: events.map(toTimelineEntry),
    created_at: order.createdAt.toISOString(),
    updated_at: order.updatedAt.toISOString(),
  };
}

/** Only the stage before a rider is assigned. Section 8 adds the others. */
function etaOf({ order, avgPrepMinutes }: OrderRows, now: Date): Eta | null {
  const { status, acceptedAt, riderId } = order;
  if (riderId || (status !== 'PLACED' && status !== 'ACCEPTED' && status !== 'READY')) return null;
  return firstStageEta({
    status,
    acceptedAt,
    avgPrepMinutes,
    distanceKm: distanceKm(
      { lat: order.pickupLat, lng: order.pickupLng },
      { lat: order.dropoffLat, lng: order.dropoffLng },
    ),
    now,
  });
}

function isLate(order: Order, eta: Eta | null, now: Date): boolean {
  if (order.status === 'CANCELLED') return false;
  const arrival = order.status === 'DELIVERED' ? order.deliveredAt : eta?.eta_at;
  return (arrival ?? now) > order.promisedDeliveryAt;
}

function toTimelineEntry({ type, payload, createdAt }: OrderRows['events'][number]) {
  const entry: TimelineEntryDto = { type, at: createdAt.toISOString() };
  if (type !== 'STATUS_CHANGED') return entry;
  return { type, status: (payload as { to: OrderStatus }).to, at: entry.at };
}
