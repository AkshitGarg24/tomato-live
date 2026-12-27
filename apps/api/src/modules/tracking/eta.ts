import { distanceKm, type Position } from '../../common/earth';

// Master plan §14.3. This file must not import anything from the orders module, which uses it.

// Finding a rider who accepts.
export const SEARCH_SECONDS = 2 * 60;
// A typical ride to the restaurant, used while the position of the rider is unknown.
export const PICKUP_LEG_SECONDS = 5 * 60;
// Collecting the food at the restaurant, and finding the door of the customer.
const HANDOVER_SECONDS = 2 * 60;
// Before the delivery, no ETA is shorter.
const MIN_SECONDS = 60;

// Between the first ETA and the promised time, so that a small delay does not make the order late (D24).
export const PROMISE_MARGIN_MS = 5 * 60_000;

// Roads are longer than the straight line.
const ROAD_FACTOR = 1.3;
// Used while the speed of the rider is unknown.
const CITY_SPEED_KMH = 20;
// A slower rider waits at a light or a door, which says nothing about the rest of the ride.
const STANDING_BELOW_KMH = 5;
// Every other speed is moved into these bounds: no rider keeps an extreme speed for a whole ride.
const MIN_SPEED_KMH = 12;
const MAX_SPEED_KMH = 30;

// How much of a change is shown at once. After 7 pings (35 s), about 90 % of it is visible.
const SMOOTHING = 0.3;

export const ETA_STAGES = ['BEFORE_ASSIGNMENT', 'TO_RESTAURANT', 'TO_CUSTOMER'] as const;

export interface FirstStageInput {
  status: 'PLACED' | 'ACCEPTED' | 'READY';
  /** Null while the order is not paid. */
  acceptedAt: Date | null;
  avgPrepMinutes: number;
  /** The straight line from the restaurant to the customer. */
  distanceKm: number;
  /** The time of the database. */
  now: Date;
}

/** What the ETA needs to know about an order. */
export interface EtaFacts {
  status: FirstStageInput['status'] | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';
  hasRider: boolean;
  acceptedAt: Date | null;
  assignedAt: Date | null;
  pickedUpAt: Date | null;
  avgPrepMinutes: number;
  pickup: Position;
  dropoff: Position;
}

export interface MovingPosition extends Position {
  /** In metres per second. Null if unknown. */
  speed: number | null;
}

export interface Eta {
  eta_at: Date;
  eta_seconds: number;
  stage: (typeof ETA_STAGES)[number];
}

/**
 * When the order will probably arrive, or null if it has ended. The position is the last known one of
 * the rider. Without it, typical times count.
 */
export function etaOf(
  facts: EtaFacts,
  position: MovingPosition | undefined,
  now: Date,
): Eta | null {
  const { status, pickup, dropoff } = facts;
  if (status === 'DELIVERED' || status === 'CANCELLED') return null;

  const speedKmh = expectedSpeedKmh(position?.speed ?? null);
  const delivery = rideSeconds(distanceKm(pickup, dropoff), speedKmh);
  if (status === 'PICKED_UP') {
    const ride = position
      ? rideSeconds(distanceKm(position, dropoff), speedKmh)
      : Math.max(0, delivery - secondsSince(facts.pickedUpAt, now));
    return etaIn(ride + HANDOVER_SECONDS, 'TO_CUSTOMER', now);
  }
  if (facts.hasRider) {
    const ride = position
      ? rideSeconds(distanceKm(position, pickup), speedKmh)
      : Math.max(0, PICKUP_LEG_SECONDS - secondsSince(facts.assignedAt, now));
    return etaIn(ride + HANDOVER_SECONDS + delivery, 'TO_RESTAURANT', now);
  }
  return firstStageEta({
    status,
    acceptedAt: facts.acceptedAt,
    avgPrepMinutes: facts.avgPrepMinutes,
    distanceKm: distanceKm(pickup, dropoff),
    now,
  });
}

/** When an order without a rider will probably arrive. */
export function firstStageEta(input: FirstStageInput): Eta {
  const seconds =
    remainingPrepSeconds(input) +
    SEARCH_SECONDS +
    PICKUP_LEG_SECONDS +
    rideSeconds(input.distanceKm, CITY_SPEED_KMH);
  return etaIn(seconds, 'BEFORE_ASSIGNMENT', input.now);
}

/**
 * Moves the last shown ETA only a part of the way to the next one, so that a single strange speed does
 * not make it jump. In a new stage, the next one is shown as it is.
 */
export function smooth(last: Eta, next: Eta): Eta {
  if (last.stage !== next.stage) return next;
  const now = new Date(next.eta_at.getTime() - next.eta_seconds * 1_000);
  const lastSeconds = (last.eta_at.getTime() - now.getTime()) / 1_000;
  const seconds = lastSeconds + SMOOTHING * (next.eta_seconds - lastSeconds);
  // Not rounded up: the last seconds of a change would then never become visible.
  return etaIn(Math.round(seconds), next.stage, now);
}

function etaIn(seconds: number, stage: Eta['stage'], now: Date): Eta {
  const eta_seconds = Math.max(MIN_SECONDS, Math.ceil(seconds));
  return { eta_at: new Date(now.getTime() + eta_seconds * 1_000), eta_seconds, stage };
}

function expectedSpeedKmh(metresPerSecond: number | null): number {
  const kmh = metresPerSecond === null ? 0 : metresPerSecond * 3.6;
  if (kmh < STANDING_BELOW_KMH) return CITY_SPEED_KMH;
  return Math.min(MAX_SPEED_KMH, Math.max(MIN_SPEED_KMH, kmh));
}

function rideSeconds(km: number, speedKmh: number): number {
  return km * ((ROAD_FACTOR * 3_600) / speedKmh);
}

/** The restaurant starts to cook when the order is accepted. */
function remainingPrepSeconds({ status, acceptedAt, avgPrepMinutes, now }: FirstStageInput) {
  if (status === 'READY') return 0;
  return Math.max(0, avgPrepMinutes * 60 - secondsSince(acceptedAt, now));
}

/** 0 if it has not happened yet. */
function secondsSince(time: Date | null, now: Date): number {
  return time ? (now.getTime() - time.getTime()) / 1_000 : 0;
}
