// Master plan §14.3. This file must not import anything from the orders module, which uses it.

// Finding a rider who accepts.
const SEARCH_SECONDS = 2 * 60;
// A typical ride to the restaurant. The real one is unknown until a rider accepts.
const PICKUP_LEG_SECONDS = 5 * 60;
// Roads are longer than the straight line.
const ROAD_FACTOR = 1.3;
const CITY_SPEED_KMH = 20;
const SECONDS_PER_KM = (ROAD_FACTOR * 3_600) / CITY_SPEED_KMH;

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

export interface Eta {
  eta_at: Date;
  eta_seconds: number;
  stage: 'BEFORE_ASSIGNMENT';
}

/** When an order without a rider will probably arrive. */
export function firstStageEta(input: FirstStageInput): Eta {
  const eta_seconds = Math.ceil(
    remainingPrepSeconds(input) +
      SEARCH_SECONDS +
      PICKUP_LEG_SECONDS +
      input.distanceKm * SECONDS_PER_KM,
  );
  return {
    eta_at: new Date(input.now.getTime() + eta_seconds * 1_000),
    eta_seconds,
    stage: 'BEFORE_ASSIGNMENT',
  };
}

/** The restaurant starts to cook when the order is accepted. */
function remainingPrepSeconds({ status, acceptedAt, avgPrepMinutes, now }: FirstStageInput) {
  if (status === 'READY') return 0;
  const cookedSeconds = acceptedAt ? (now.getTime() - acceptedAt.getTime()) / 1_000 : 0;
  return Math.max(0, avgPrepMinutes * 60 - cookedSeconds);
}
