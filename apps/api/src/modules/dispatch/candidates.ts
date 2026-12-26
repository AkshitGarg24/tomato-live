import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, lt, notExists, type SQL, sql } from 'drizzle-orm';
import { AppConfig } from '../../common/config/app-config';
import type { Position } from '../../common/earth';
import { DATABASE, type Database } from '../../database/connect-database';
import { riders } from '../../database/schema/actors';
import { offers } from '../../database/schema/offers';
import { LocationService, type NearbyRiders } from '../location/location.service';
import { byScore, type ScoredRider } from './score';

export interface Candidate extends ScoredRider {
  riderId: string;
}

export interface OrderToDispatch {
  orderId: string;
  /** The position of the restaurant. */
  pickup: Position;
}

interface AvailableRider extends Candidate {
  /** Since they declined this order or let it expire. Null if they never did. */
  secondsSinceAnswer: number | null;
}

// Most searches need no more. While all of them are unavailable, the next search looks at more.
const FIRST_COUNT = 50;
const COUNT_FACTOR = 4;

// The cool-down of D6: for 2 minutes, only if there is nobody else, and for 10 seconds never.
const COOL_DOWN_SECONDS = 120;
const PAUSE_SECONDS = 10;

/** Finds the riders who can get an order (master plan §12.2). It changes nothing. */
@Injectable()
export class Candidates {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly location: LocationService,
    private readonly config: AppConfig,
  ) {}

  /**
   * The available riders of the first ring that has some, best first. Throws when Redis or Postgres
   * fails, so that an outage never looks like "no riders".
   */
  async find({ orderId, pickup }: OrderToDispatch): Promise<Candidate[]> {
    let available: AvailableRider[] = [];
    for (const radiusKm of this.config.DISPATCH_RADII_KM) {
      let isComplete = false;
      for (let count = FIRST_COUNT; !isComplete; count *= COUNT_FACTOR) {
        const nearby = await this.location.findNearby(pickup, radiusKm * 1000, count);
        available = await this.onlyAvailable(orderId, nearby.riders);
        const rested = available.filter((rider) => !hasAnsweredWithin(rider, COOL_DOWN_SECONDS));
        isComplete = nearby.isComplete;
        // If all of them are busy, an idle rider further away can still be better. Once an idle one is
        // found, nobody who is further away can be.
        const hasIdle = rested.some(({ isBusy }) => !isBusy);
        if (hasIdle || (isComplete && rested.length > 0)) return byScore(rested);
      }
    }
    // The last search was the largest one, so it has everybody who is in the cool-down.
    return byScore(available.filter((rider) => !hasAnsweredWithin(rider, PAUSE_SECONDS)));
  }

  /** Whether the rider has room for one more order and no open offer. */
  async isAvailable(riderId: string): Promise<boolean> {
    return (
      (await this.database.$count(riders, and(eq(riders.id, riderId), this.canGetOffer()))) > 0
    );
  }

  /** Those who have room for one more order and no open offer. */
  private async onlyAvailable(
    orderId: string,
    nearby: NearbyRiders['riders'],
  ): Promise<AvailableRider[]> {
    if (nearby.length === 0) return [];

    const answers = this.database
      .select({
        riderId: offers.riderId,
        seconds: sql<number>`extract(epoch FROM clock_timestamp() - max(${offers.respondedAt}))`
          .mapWith(Number)
          .as('seconds'),
      })
      .from(offers)
      .where(and(eq(offers.orderId, orderId), inArray(offers.status, ['DECLINED', 'EXPIRED'])))
      .groupBy(offers.riderId)
      .as('answers');
    // One array, because a query can have only 65,535 parameters.
    const ids = sql.param(nearby.map(({ id }) => id));
    const rows = await this.database
      .select({
        id: riders.id,
        activeOrders: riders.activeOrders,
        secondsSinceAnswer: answers.seconds,
      })
      .from(riders)
      .leftJoin(answers, eq(answers.riderId, riders.id))
      .where(and(sql`${riders.id} = ANY(${ids}::uuid[])`, this.canGetOffer()));

    const distances = new Map(nearby.map(({ id, distanceM }) => [id, distanceM]));
    return rows.map(({ id, activeOrders, secondsSinceAnswer }) => ({
      riderId: id,
      distanceM: distances.get(id)!,
      isBusy: activeOrders > 0,
      secondsSinceAnswer,
    }));
  }

  /** The condition for a row of riders. */
  private canGetOffer(): SQL | undefined {
    const openOffer = this.database
      .select({ id: offers.id })
      .from(offers)
      // Also when its time is over: until it is EXPIRED, Postgres refuses another one.
      .where(and(eq(offers.riderId, riders.id), eq(offers.status, 'PENDING')));
    return and(lt(riders.activeOrders, riders.capacity), notExists(openOffer));
  }
}

const hasAnsweredWithin = ({ secondsSinceAnswer }: AvailableRider, seconds: number) =>
  secondsSinceAnswer !== null && secondsSinceAnswer < seconds;
