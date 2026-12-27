import { distanceKm, type Position } from '../../common/earth';
import {
  type EtaFacts,
  PICKUP_LEG_SECONDS,
  PROMISE_MARGIN_MS,
  SEARCH_SECONDS,
} from '../tracking/eta';

// Master plan §16.4. This file must not import anything from the orders module, which uses it.

export const DELAY_REASONS = [
  'PAYMENT_PENDING',
  'KITCHEN_DELAY',
  'OFFERS_NOT_ACCEPTED',
  'NO_RIDER_AVAILABLE',
  'RIDER_OFFLINE',
  'RIDER_STATIONARY',
  'RIDER_SLOW_TO_PICKUP',
  'TRAFFIC_OR_DISTANCE',
] as const;

export type DelayReason = (typeof DELAY_REASONS)[number];

export interface KnownPosition extends Position {
  /** Time since the last ping. */
  silentSeconds: number;
  /** After this silence, a rider is offline. */
  offlineAfterSeconds: number;
  /** How long the rider had not moved away when they sent the last ping. */
  standingSeconds: number;
}

/** What the rules need to know about an order. */
export interface DelayFacts extends EtaFacts {
  isLate: boolean;
  dispatchStatus: string;
  /** Declined and expired ones. */
  failedOffers: number;
  createdAt: Date;
  readyAt: Date | null;
  deliveredAt: Date | null;
  promisedDeliveryAt: Date;
  /** The time of the delivery, or the present ETA. */
  arrivalAt: Date;
  /** NONE: no position is stored. NOT_CHECKED: nobody knows whether there is one. */
  position: KnownPosition | 'NONE' | 'NOT_CHECKED';
  /** The time of the database. */
  now: Date;
}

const MINUTE_MS = 60_000;

const MAX_UNPAID_MS = 2 * MINUTE_MS;
const MAX_KITCHEN_OVERRUN_MS = 5 * MINUTE_MS;
const MAX_FAILED_OFFERS = 2;
const MAX_SEARCH_MS = 2 * MINUTE_MS;
const MAX_PICKUP_MS = 15 * MINUTE_MS;
const MIN_STANDING_SECONDS = 3 * 60;
// Closer than this, a rider who stands still is waiting for the food or for the customer.
const NEAR_STOP_KM = 0.15;

/** Why the order is late: what is wrong right now, otherwise the stage that has lost the most time. */
export function classifyDelay(facts: DelayFacts): DelayReason | 'ON_TIME' {
  if (!facts.isLate) return 'ON_TIME';
  return presentProblem(facts) ?? slowestStage(facts);
}

/** The first rule that matches. An order that has ended has no present problem. */
function presentProblem(facts: DelayFacts): DelayReason | undefined {
  const { status, now } = facts;
  switch (status) {
    case 'PLACED':
      return msBetween(facts.createdAt, now) > MAX_UNPAID_MS ? 'PAYMENT_PENDING' : undefined;
    case 'ACCEPTED': {
      const limit = facts.avgPrepMinutes * MINUTE_MS + MAX_KITCHEN_OVERRUN_MS;
      return msBetween(facts.acceptedAt, now) > limit ? 'KITCHEN_DELAY' : undefined;
    }
    case 'READY':
      if (!facts.hasRider) return searchProblem(facts);
      return (
        riderProblem(facts) ??
        (msBetween(facts.assignedAt, now) > MAX_PICKUP_MS ? 'RIDER_SLOW_TO_PICKUP' : undefined)
      );
    case 'PICKED_UP':
      return riderProblem(facts);
    case 'DELIVERED':
    case 'CANCELLED':
      return undefined;
  }
}

function searchProblem(facts: DelayFacts): DelayReason | undefined {
  if (facts.failedOffers > MAX_FAILED_OFFERS) return 'OFFERS_NOT_ACCEPTED';
  const isLong = msBetween(facts.readyAt, facts.now) > MAX_SEARCH_MS;
  return isLong || facts.dispatchStatus === 'NO_RIDER_AVAILABLE' ? 'NO_RIDER_AVAILABLE' : undefined;
}

function riderProblem({ position, pickup, dropoff }: DelayFacts): DelayReason | undefined {
  if (position === 'NOT_CHECKED') return undefined;
  if (position === 'NONE' || position.silentSeconds > position.offlineAfterSeconds) {
    return 'RIDER_OFFLINE';
  }
  const isAway = [pickup, dropoff].every((place) => distanceKm(position, place) > NEAR_STOP_KM);
  return isAway && position.standingSeconds >= MIN_STANDING_SECONDS
    ? 'RIDER_STATIONARY'
    : undefined;
}

/** Compares each stage with the time that the first ETA had planned for it. */
function slowestStage(facts: DelayFacts): DelayReason {
  const { createdAt, acceptedAt, readyAt, assignedAt, pickedUpAt, now } = facts;
  const lost = (start: Date | null, end: Date | null, plannedMs: number) => {
    if (!start) return 0;
    if (end) return msBetween(start, end) - plannedMs;
    // Still running: it has lost nothing before its planned time is over.
    return Math.max(0, msBetween(start, now) - plannedMs);
  };
  const stages: [DelayReason, number][] = [
    ['PAYMENT_PENDING', lost(createdAt, acceptedAt, 0)],
    ['KITCHEN_DELAY', lost(acceptedAt, readyAt, facts.avgPrepMinutes * MINUTE_MS)],
    [
      facts.failedOffers > MAX_FAILED_OFFERS ? 'OFFERS_NOT_ACCEPTED' : 'NO_RIDER_AVAILABLE',
      lost(readyAt, assignedAt, SEARCH_SECONDS * 1_000),
    ],
    ['RIDER_SLOW_TO_PICKUP', lost(assignedAt, pickedUpAt, PICKUP_LEG_SECONDS * 1_000)],
  ];
  // The rest of the delay. Before a rider is assigned, nobody rides.
  if (facts.hasRider) {
    const firstEta = facts.promisedDeliveryAt.getTime() - PROMISE_MARGIN_MS;
    const total = facts.arrivalAt.getTime() - firstEta;
    const ride = stages.reduce((rest, [, ms]) => rest - ms, total);
    stages.push(['TRAFFIC_OR_DISTANCE', ride]);
  }

  let slowest: [DelayReason, number] = ['TRAFFIC_OR_DISTANCE', 0];
  // With the same value, the earlier stage wins.
  for (const stage of stages) if (stage[1] > slowest[1]) slowest = stage;
  return slowest[0];
}

/** 0 if the start is unknown. */
function msBetween(start: Date | null, end: Date): number {
  return start ? end.getTime() - start.getTime() : 0;
}
