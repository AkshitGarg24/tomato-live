import { toRupees } from '../../common/money';
import { orderEvents, orderItems, orders } from '../../database/schema/orders';
import { type Eta, type EtaFacts, etaOf, type MovingPosition } from '../tracking/eta';
import { EtaDto, OrderDto, OrderRiderDto, OrderStatus, TimelineEntryDto } from './orders.dto';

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
  events: Pick<OrderEvent, 'id' | 'type' | 'payload' | 'createdAt'>[];
}

/**
 * The Order JSON (§10.5) at the given time of the database. The position is the last known one of the
 * rider, if there is a rider.
 */
export function toOrderDto(rows: OrderRows, now: Date, position?: MovingPosition): OrderDto {
  const { order, items, events } = rows;
  const facts = etaFactsOf(rows);
  const eta = etaOf(facts, position, now);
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
    pickup: facts.pickup,
    dropoff: { ...facts.dropoff, address: order.dropoffAddress },
    notes: order.notes,
    eta: eta && toEtaDto(eta),
    promised_delivery_at: order.promisedDeliveryAt.toISOString(),
    is_late: isLate(order, eta, now),
    delay_reason: order.delayReason,
    rider: riderOf(rows),
    cancel_reason: order.cancelReason,
    cancelled_by: order.cancelledBy,
    timeline: events.map(toTimelineEntry),
    created_at: order.createdAt.toISOString(),
    updated_at: order.updatedAt.toISOString(),
  };
}

export function etaFactsOf({ order, avgPrepMinutes }: OrderRows): EtaFacts {
  return {
    status: order.status,
    hasRider: order.riderId !== null,
    acceptedAt: order.acceptedAt,
    assignedAt: order.assignedAt,
    pickedUpAt: order.pickedUpAt,
    avgPrepMinutes,
    pickup: { lat: order.pickupLat, lng: order.pickupLng },
    dropoff: { lat: order.dropoffLat, lng: order.dropoffLng },
  };
}

export const toEtaDto = (eta: Eta): EtaDto => ({ ...eta, eta_at: eta.eta_at.toISOString() });

/** Null before a rider accepts. */
export function riderOf({ order, riderName, riderVehicle }: OrderRows): OrderRiderDto | null {
  // An assigned rider always has a name and a vehicle.
  return order.riderId ? { id: order.riderId, name: riderName!, vehicle: riderVehicle! } : null;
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
