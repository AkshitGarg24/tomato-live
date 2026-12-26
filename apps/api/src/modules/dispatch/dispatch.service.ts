import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { orders } from '../../database/schema/orders';
import { inTransaction } from '../../database/transaction';
import { afterCommit } from '../../queue/after-commit';
import { JobsService } from '../../queue/jobs.service';
import { REDIS } from '../../redis/connect-redis';
import { publish } from '../../redis/publish';
import {
  type DispatchEvent,
  type NewOffer,
  OrderDispatchService,
} from '../orders/order-dispatch.service';
import { OrdersService } from '../orders/orders.service';
import { type Candidate, Candidates } from './candidates';
import { dispatchMessages } from './dispatch-messages';
import { OffersService } from './offers.service';

type Order = typeof orders.$inferSelect;

export interface CreatedOffer extends NewOffer {
  distanceM: number;
}

interface Result {
  offer?: CreatedOffer;
  /** Missing if nothing was saved. */
  event?: DispatchEvent;
  /** All candidates got another offer after the search. */
  isTaken?: boolean;
}

// After the first search. Then the order waits for a rider who becomes free.
const MAX_REPETITIONS = 3;

/** Offers an order to the best available rider (master plan §12.3). */
@Injectable()
export class DispatchService {
  private readonly logger = new Logger(DispatchService.name);

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly candidates: Candidates,
    private readonly offers: OffersService,
    private readonly orders: OrdersService,
    private readonly orderDispatch: OrderDispatchService,
    private readonly jobs: JobsService,
  ) {}

  /**
   * Returns the new offer, or nothing if the order needs none or nobody is available. Calling it again
   * is always safe. Throws when Redis or Postgres fails.
   */
  async dispatch(orderId: string): Promise<CreatedOffer | undefined> {
    const [order] = await this.database.select().from(orders).where(eq(orders.id, orderId));
    if (!order || !(await this.needsOffer(this.database, order))) return undefined;

    const pickup = { lat: order.pickupLat, lng: order.pickupLng };
    for (let repetitions = 0; ; repetitions++) {
      // Outside of the transaction, so that the order is locked only for a moment.
      const candidates = await this.candidates.find({ orderId, pickup });
      if (candidates.length === 0 && order.dispatchStatus === 'NO_RIDER_AVAILABLE') {
        return undefined;
      }

      const isLast = repetitions === MAX_REPETITIONS;
      const { offer, event, isTaken } = await inTransaction(this.database, (tx) =>
        this.offerToFirst(tx, orderId, candidates, isLast),
      );
      if (isTaken) continue;
      if (event) await this.announce(event, offer);
      return offer;
    }
  }

  private async offerToFirst(
    tx: DatabaseOrTransaction,
    orderId: string,
    candidates: Candidate[],
    isLast: boolean,
  ): Promise<Result> {
    const locked = await this.orders.lock(tx, orderId);
    // Checked again: since the search, the order can have been cancelled or offered.
    if (!locked || !(await this.needsOffer(tx, locked.order))) return {};

    const attemptNo = locked.order.dispatchAttempts + 1;
    for (const { riderId, distanceM } of candidates) {
      const id = await this.offers.create(tx, { orderId, riderId, attemptNo, distanceM });
      if (!id) continue;
      const offer = { id, riderId, attemptNo, distanceM };
      return { offer, event: await this.orderDispatch.offered(tx, locked, offer) };
    }
    if (candidates.length > 0 && !isLast) return { isTaken: true };
    return { event: await this.orderDispatch.noRider(tx, locked) };
  }

  private async needsOffer(
    database: DatabaseOrTransaction,
    { id, status, riderId }: Order,
  ): Promise<boolean> {
    return status === 'READY' && !riderId && !(await this.offers.hasPending(database, id));
  }

  private async announce(event: DispatchEvent, offer?: CreatedOffer): Promise<void> {
    const { orderId } = event;
    const steps = [
      publish(this.redis, dispatchMessages(event), (error) =>
        this.logger.warn(
          { err: error, order_id: orderId, type: event.type },
          'dispatch.publish_failed',
        ),
      ),
    ];
    if (offer) steps.push(this.jobs.expireOffer(offer.id));
    await afterCommit(steps);
    if (!offer) return;
    this.logger.log(
      {
        order_id: orderId,
        offer_id: offer.id,
        rider_id: offer.riderId,
        attempt: offer.attemptNo,
        distance_m: offer.distanceM,
      },
      'offer.created',
    );
  }
}
