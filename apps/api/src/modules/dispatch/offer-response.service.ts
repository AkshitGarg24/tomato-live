import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { inTransaction } from '../../database/transaction';
import { afterCommit } from '../../queue/after-commit';
import { JobsService } from '../../queue/jobs.service';
import { LocationService } from '../location/location.service';
import { type DispatchEvent, OrderDispatchService } from '../orders/order-dispatch.service';
import type { OrderRiderDto } from '../orders/orders.dto';
import { type LockedOrder, OrdersService } from '../orders/orders.service';
import { riderOf } from '../orders/to-order-dto';
import { RidersService } from '../riders/riders.service';
import { DispatchMessages } from './dispatch-messages';
import { type Offer, OffersService } from './offers.service';
import type { AcceptedOfferResponse, DeclinedOfferResponse } from './rider-offers.dto';

interface Assignment {
  event: DispatchEvent;
  /** Whether the rider can carry another order. */
  hasRoom: boolean;
}

interface Accepted {
  response: AcceptedOfferResponse;
  /** Since the order was READY. Missing if the rider had already accepted the offer, null if unknown. */
  secondsToAssign?: number | null;
}

/** The transactions that end an offer (master plan §12.4, §12.5). */
@Injectable()
export class OfferResponseService {
  private readonly logger = new Logger(OfferResponseService.name);

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    private readonly offers: OffersService,
    private readonly orders: OrdersService,
    private readonly orderDispatch: OrderDispatchService,
    private readonly riders: RidersService,
    private readonly location: LocationService,
    private readonly jobs: JobsService,
    private readonly messages: DispatchMessages,
  ) {}

  /**
   * Gives the order to the rider, or changes nothing. This is what prevents double assignment. The
   * same rider can repeat it, and gets the order as it is now.
   */
  async accept(riderId: string, offerId: string): Promise<Accepted> {
    const orderId = await this.orderOf(riderId, offerId);
    const { assignment, rows, now } = await inTransaction(this.database, async (tx) => {
      const { locked, offer } = await this.lock(tx, orderId, riderId, offerId);
      const assignment = needsAccept(offer, locked)
        ? await this.assign(tx, locked, offer)
        : undefined;
      return { assignment, rows: await this.orders.read(tx, orderId), now: locked.now };
    });

    // At the same time, so that a slow Redis delays the answer only once. Neither of them throws.
    const [, order] = await Promise.all([
      assignment && this.announceAssignment(assignment, offerId, riderOf(rows)!),
      this.orders.toAnswer(rows, now),
    ]);
    const response = { offer_id: offerId, order_id: orderId, status: 'ACCEPTED' as const, order };
    if (!assignment) return { response };
    const { readyAt } = rows.order;
    // The accept is saved, so a missing time must not make it fail.
    return { response, secondsToAssign: readyAt && secondsBetween(readyAt, assignment.event.at) };
  }

  /** The order goes to the next rider. The same rider can repeat it, which changes nothing. */
  async decline(riderId: string, offerId: string): Promise<DeclinedOfferResponse> {
    const orderId = await this.orderOf(riderId, offerId);
    const event = await inTransaction(this.database, async (tx) => {
      const { locked, offer } = await this.lock(tx, orderId, riderId, offerId);
      if (offer.status === 'DECLINED') return undefined;
      checkOpen(offer, locked.now);
      await this.end(tx, offer, 'DECLINED', locked.now);
      return this.orderDispatch.searching(tx, locked, offer, 'OFFER_DECLINED');
    });

    if (event) await this.searchAgain(event, riderId);
    return { offer_id: offerId, order_id: orderId, status: 'DECLINED' };
  }

  /**
   * Ends an offer that nobody answered, and the order goes to the next rider. Does nothing if the
   * offer has already ended or its time is not over. Calling it again is always safe.
   */
  async expire(offerId: string): Promise<void> {
    const offer = await this.offers.findById(this.database, offerId);
    // Most offers are accepted in time. An ended offer never opens again, so this needs no lock.
    if (offer?.status !== 'PENDING') return;

    const event = await inTransaction(this.database, async (tx) => {
      const locked = (await this.orders.lock(tx, offer.orderId))!;
      if (!(await this.offers.end(tx, offerId, 'EXPIRED', locked.now))) return undefined;
      return this.orderDispatch.searching(tx, locked, offer, 'OFFER_EXPIRED');
    });

    if (!event) return;
    await this.searchAgain(event, offer.riderId);
    this.logger.log(
      {
        order_id: offer.orderId,
        offer_id: offerId,
        rider_id: offer.riderId,
        attempt: offer.attemptNo,
      },
      'offer.expired',
    );
  }

  private async orderOf(riderId: string, offerId: string): Promise<string> {
    const offer = await this.offers.find(this.database, offerId, riderId);
    if (!offer) throw new AppException('NOT_FOUND', 'Offer not found.');
    return offer.orderId;
  }

  /** Always the order first (§12.4). An order with an offer exists. */
  private async lock(
    tx: DatabaseOrTransaction,
    orderId: string,
    riderId: string,
    offerId: string,
  ): Promise<{ locked: LockedOrder; offer: Offer }> {
    const locked = (await this.orders.lock(tx, orderId))!;
    // Read again: only now can nobody else change it.
    const offer = (await this.offers.find(tx, offerId, riderId))!;
    return { locked, offer };
  }

  /** For an offer that was checked after the lock. */
  private async end(
    tx: DatabaseOrTransaction,
    { id }: Offer,
    status: 'ACCEPTED' | 'DECLINED',
    now: Date,
  ): Promise<void> {
    if (!(await this.offers.end(tx, id, status, now))) {
      throw new Error(`Offer ${id} changed although its order was locked`);
    }
  }

  /** The order, the offer and the rider change together: any failure undoes all of them. */
  private async assign(
    tx: DatabaseOrTransaction,
    locked: LockedOrder,
    offer: Offer,
  ): Promise<Assignment> {
    await this.end(tx, offer, 'ACCEPTED', locked.now);
    const event = await this.orderDispatch.assign(tx, locked, offer);
    // The offer stays open, so the rider can deliver another order and try again.
    const claimed = await this.riders.claim(tx, offer.riderId);
    if (!claimed) {
      throw new AppException('RIDER_AT_CAPACITY', 'You already carry as many orders as you can.');
    }
    return { event, hasRoom: claimed.hasRoom };
  }

  private async announceAssignment(
    { event, hasRoom }: Assignment,
    offerId: string,
    rider: OrderRiderDto,
  ): Promise<void> {
    const { orderId } = event;
    const steps = [this.location.addCarried(rider.id, orderId), this.messages.send(event, rider)];
    if (hasRoom) steps.push(this.jobs.matchRider(rider.id));
    await afterCommit(steps);
    this.logger.log(
      { order_id: orderId, offer_id: offerId, rider_id: rider.id, attempt: event.attempt },
      'rider.assigned',
    );
  }

  /**
   * The order needs another rider, and the rider can get another order. The message starts first,
   * because the jobs soon cause the message about the next offer.
   */
  private async searchAgain(event: DispatchEvent, riderId: string): Promise<void> {
    await afterCommit([
      this.messages.send(event),
      this.jobs.dispatchOrder(event.orderId),
      this.jobs.matchRider(riderId),
    ]);
  }
}

const secondsBetween = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 1000;

/** False if the rider has already accepted this offer. Throws if they cannot accept it any more. */
function needsAccept(offer: Offer, { order, now }: LockedOrder): boolean {
  if (offer.status === 'ACCEPTED') return false;
  checkOpen(offer, now);
  if (order.riderId || order.status !== 'READY') {
    throw new AppException('ORDER_ALREADY_ASSIGNED', 'This order already has a rider.');
  }
  return true;
}

/** Throws if the rider cannot answer the offer any more. */
function checkOpen({ status, expiresAt }: Offer, now: Date): void {
  // The job that marks it as EXPIRED can be late, and the answer must not depend on it.
  if (status === 'EXPIRED' || (status === 'PENDING' && expiresAt <= now)) {
    throw new AppException('OFFER_EXPIRED', 'The time to answer this offer is over.');
  }
  if (status === 'ACCEPTED') {
    throw new AppException('OFFER_NOT_PENDING', 'You have already accepted this offer.');
  }
  if (status !== 'PENDING') {
    throw new AppException('OFFER_NOT_PENDING', 'This offer was declined or cancelled.');
  }
}
