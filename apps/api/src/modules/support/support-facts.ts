import type { Role } from '../../common/auth/auth-user';
import { distanceKm } from '../../common/earth';
import type { OrderStatus } from '../orders/orders.dto';
import { etaFactsOf, type OrderRows } from '../orders/to-order-dto';
import type { DelayReason } from './delay-classifier';
import type { CheckedOrder } from './delay.service';

export interface RiderPlace {
  distanceToRestaurantM: number;
  distanceToCustomerM: number;
  secondsSinceLastPing: number;
  isOnline: boolean;
}

/**
 * Everything that an answer may contain. All times are minutes, because the time zone of the caller is
 * unknown. No ids, coordinates, address or notes.
 */
export interface SupportFacts {
  /** Who asks. */
  role: Role;
  status: OrderStatus;
  paymentStatus: OrderRows['order']['paymentStatus'];
  restaurant: string;
  items: { name: string; quantity: number }[];
  /** Null if it has not happened. */
  minutesSince: {
    placed: number;
    paid: number | null;
    ready: number | null;
    assigned: number | null;
    pickedUp: number | null;
    delivered: number | null;
    cancelled: number | null;
  };
  /** Null if the order has ended. */
  etaMinutes: number | null;
  /** Negative after the promised time. */
  promisedInMinutes: number;
  isLate: boolean;
  minutesLate: number;
  /** Null for a cancelled order. */
  reason: DelayReason | 'ON_TIME' | null;
  cancelledBy: string | null;
  /** Only the reason of the system. A person may have written anything. */
  systemCancelReason: string | null;
  /** The last ones, oldest first. */
  timeline: { type: string; status?: OrderStatus; minutesAgo: number }[];
  rider: {
    /** Only for our own answer. It must never reach the model. */
    name: string;
    /** Null if the order has ended. */
    place: RiderPlace | 'UNKNOWN' | null;
  } | null;
}

const MINUTE_MS = 60_000;
const MAX_TIMELINE = 10;

/** The facts about an order at the given time of the database (master plan §16.3). */
export function toSupportFacts(
  rows: OrderRows,
  { eta, isLate, arrivalAt, reason, position }: CheckedOrder,
  role: Role,
  now: Date,
): SupportFacts {
  const { order, items, events } = rows;
  const since = (time: Date) =>
    Math.max(0, Math.round((now.getTime() - time.getTime()) / MINUTE_MS));
  const sinceOrNull = (time: Date | null) => time && since(time);
  return {
    role,
    status: order.status,
    paymentStatus: order.paymentStatus,
    restaurant: rows.restaurantName,
    items: items.map(({ name, quantity }) => ({ name, quantity })),
    minutesSince: {
      placed: since(order.createdAt),
      // The payment accepts the order.
      paid: sinceOrNull(order.acceptedAt),
      ready: sinceOrNull(order.readyAt),
      assigned: sinceOrNull(order.assignedAt),
      pickedUp: sinceOrNull(order.pickedUpAt),
      delivered: sinceOrNull(order.deliveredAt),
      cancelled: sinceOrNull(order.cancelledAt),
    },
    etaMinutes: eta && Math.ceil(eta.eta_seconds / 60),
    promisedInMinutes: minutesUntil(order.promisedDeliveryAt, now),
    isLate,
    minutesLate: isLate ? minutesUntil(arrivalAt, order.promisedDeliveryAt) : 0,
    reason: order.status === 'CANCELLED' ? null : reason,
    cancelledBy: order.cancelledBy,
    systemCancelReason: order.cancelledBy === 'system' ? order.cancelReason : null,
    timeline: events
      // The present reason is in the facts. An older one would only confuse.
      .filter(({ type }) => type !== 'DELAYED')
      .slice(-MAX_TIMELINE)
      .map(({ type, payload, createdAt }) => ({
        type,
        ...(type === 'STATUS_CHANGED' && { status: (payload as { to: OrderStatus }).to }),
        minutesAgo: since(createdAt),
      })),
    rider: order.riderId ? { name: rows.riderName!, place: placeOf(rows, position) } : null,
  };
}

/** Every number of minutes that an answer may contain. */
export function minutesIn(facts: SupportFacts): Set<number> {
  const { minutesSince, etaMinutes, promisedInMinutes, minutesLate, timeline, rider } = facts;
  const place = rider?.place;
  return new Set(
    [
      ...Object.values(minutesSince),
      etaMinutes,
      Math.abs(promisedInMinutes),
      minutesLate,
      ...timeline.map(({ minutesAgo }) => minutesAgo),
      place && place !== 'UNKNOWN' ? Math.round(place.secondsSinceLastPing / 60) : null,
    ].filter((minutes) => minutes !== null),
  );
}

function placeOf(
  rows: OrderRows,
  position: CheckedOrder['position'],
): RiderPlace | 'UNKNOWN' | null {
  const { status, pickup, dropoff } = etaFactsOf(rows);
  if (status === 'DELIVERED' || status === 'CANCELLED') return null;
  if (typeof position === 'string') return 'UNKNOWN';
  return {
    distanceToRestaurantM: Math.round(distanceKm(position, pickup) * 1_000),
    distanceToCustomerM: Math.round(distanceKm(position, dropoff) * 1_000),
    secondsSinceLastPing: Math.max(0, Math.round(position.silentSeconds)),
    isOnline: position.silentSeconds <= position.offlineAfterSeconds,
  };
}

/** Rounded up. Never -0, which JSON and comparisons treat differently. */
const minutesUntil = (time: Date, from: Date) =>
  Math.ceil((time.getTime() - from.getTime()) / MINUTE_MS) || 0;
