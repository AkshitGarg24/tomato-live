export interface ScoredRider {
  /** From the rider to the restaurant. */
  distanceM: number;
  /** Whether the rider already carries an order. */
  isBusy: boolean;
}

// An idle rider goes first, unless a busy one is this much nearer (D21).
const BUSY_PENALTY_M = 1_500;

const scoreOf = ({ distanceM, isBusy }: ScoredRider) => distanceM + (isBusy ? BUSY_PENALTY_M : 0);

/** The riders in the order in which they get the offer, best first. */
export function byScore<T extends ScoredRider>(riders: T[]): T[] {
  return riders.toSorted((a, b) => scoreOf(a) - scoreOf(b) || a.distanceM - b.distanceM);
}
