import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../../common/config/app-config';
import { withTimeout } from '../../common/with-timeout';
import { type LatestPosition, LocationService } from '../location/location.service';
import { RiderStopsService } from '../location/rider-stops.service';
import { type ActiveOrder, OrderDelayService } from '../orders/order-delay.service';
import { delayFactsOf, etaFactsOf } from '../orders/to-order-dto';
import { etaOf } from '../tracking/eta';
import { classifyDelay, type DelayReason, type KnownPosition } from './delay-classifier';

type RiderPosition = LatestPosition & KnownPosition;

export interface DelayChange {
  /** As it was read. */
  order: ActiveOrder['order'];
  /** Null removes the stored one. */
  reason: DelayReason | null;
}

export interface CheckedGroup {
  changes: DelayChange[];
  /** The last order of a full group. After it, there can be more. */
  lastId: string | undefined;
}

const GROUP_SIZE = 500;
const POSITIONS_LIMIT_MS = 1_000;
// An order at the limit would otherwise change with every check.
const CLEARLY_ON_TIME_MS = 60_000;
const MIN_BETWEEN_EVENTS_MS = 2 * 60_000;

/** Finds out why orders are late (master plan §16.4). */
@Injectable()
export class DelayService {
  private readonly logger = new Logger(DelayService.name);

  constructor(
    private readonly orderDelay: OrderDelayService,
    private readonly location: LocationService,
    private readonly stops: RiderStopsService,
    private readonly config: AppConfig,
  ) {}

  /** Checks the active orders after this id. Returns those whose stored reason must change. */
  async findChanges(afterId?: string): Promise<CheckedGroup> {
    const group = await this.orderDelay.findActive(afterId, GROUP_SIZE);
    const positions = await this.positionsFor(group);
    const changes = group.flatMap((active) => {
      const { order } = active;
      // Without an answer from Redis, an order with a rider keeps its reason.
      if (order.riderId && !positions) return [];
      const reason = newReason(active, positions?.get(order.riderId ?? ''));
      return reason === undefined ? [] : [{ order, reason }];
    });
    return { changes, lastId: group.length === GROUP_SIZE ? group.at(-1)!.order.id : undefined };
  }

  /** Riders without a position are missing. Returns nothing if Redis does not answer in time. */
  private async positionsFor(
    group: ActiveOrder[],
  ): Promise<Map<string, RiderPosition> | undefined> {
    const riderIds = group.flatMap(({ order }) => order.riderId ?? []);
    try {
      return await withTimeout(this.readPositions(riderIds), POSITIONS_LIMIT_MS);
    } catch (error) {
      this.logger.warn({ err: error, count: riderIds.length }, 'job.positions_failed');
      return undefined;
    }
  }

  private async readPositions(riderIds: string[]): Promise<Map<string, RiderPosition>> {
    const latest = await this.location.latestPositions(riderIds);
    const standing = await this.stops.track(latest);
    // The server clock, as for every last-seen time (master plan §8).
    const now = Date.now();
    return new Map(
      [...latest].map(([id, position]) => [
        id,
        {
          ...position,
          silentSeconds: (now - position.at.getTime()) / 1_000,
          offlineAfterSeconds: this.config.RIDER_OFFLINE_SECONDS,
          standingSeconds: standing.get(id)!,
        },
      ]),
    );
  }
}

/** The reason to store, null to remove the stored one, or undefined if nothing changes. */
function newReason(
  active: ActiveOrder,
  position: RiderPosition | undefined,
): DelayReason | null | undefined {
  const { order, failedOffers, lastDelayedAt, now } = active;
  const eta = etaOf(etaFactsOf(active), position, now);
  const facts = delayFactsOf(active, eta, now);
  const code = classifyDelay({ ...facts, failedOffers, position: position ?? 'NONE' });

  if (code === 'ON_TIME') {
    const early = order.promisedDeliveryAt.getTime() - facts.arrivalAt.getTime();
    return order.delayReason && early >= CLEARLY_ON_TIME_MS ? null : undefined;
  }
  if (code === order.delayReason) return undefined;
  const isTooSoon =
    lastDelayedAt && now.getTime() - lastDelayedAt.getTime() < MIN_BETWEEN_EVENTS_MS;
  return isTooSoon ? undefined : code;
}
