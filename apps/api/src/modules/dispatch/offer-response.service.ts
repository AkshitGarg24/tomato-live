import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';
import {
  DATABASE,
  type Database,
  type DatabaseOrTransaction,
} from '../../database/connect-database';
import { inTransaction } from '../../database/transaction';
import { afterCommit } from '../../queue/after-commit';
import { LocationService } from '../location/location.service';
import { type DispatchEvent, OrderDispatchService } from '../orders/order-dispatch.service';
import type { OrderDto } from '../orders/orders.dto';
import { type LockedOrder, OrdersService } from '../orders/orders.service';
import { RidersService } from '../riders/riders.service';
import { DispatchMessages } from './dispatch-messages';
import { type Offer, OffersService } from './offers.service';
import type { AcceptedOfferResponse } from './rider-offers.dto';

/** The transactions that end an offer (master plan §12.4). */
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
    private readonly messages: DispatchMessages,
  ) {}

  /**
   * Gives the order to the rider, or changes nothing. This is what prevents double assignment. The
   * same rider can repeat it, and gets the order as it is now.
   */
  async accept(riderId: string, offerId: string): Promise<AcceptedOfferResponse> {
    const found = await this.offers.find(this.database, offerId, riderId);
    if (!found) throw new AppException('NOT_FOUND', 'Offer not found.');
    const { orderId } = found;

    const { event, order } = await inTransaction(this.database, async (tx) => {
      // Always the order first (§12.4). An order with an offer exists.
      const locked = (await this.orders.lock(tx, orderId))!;
      // Read again: only now can nobody else change it.
      const offer = (await this.offers.find(tx, offerId, riderId))!;
      const event = needsAccept(offer, locked) ? await this.assign(tx, locked, offer) : undefined;
      return { event, order: await this.orders.read(tx, orderId, locked.now) };
    });

    if (event) await this.announceAssignment(event, offerId, riderId, order);
    return { offer_id: offerId, order_id: orderId, status: 'ACCEPTED', order };
  }

  /** The order, the offer and the rider change together: any failure undoes all of them. */
  private async assign(
    tx: DatabaseOrTransaction,
    locked: LockedOrder,
    offer: Offer,
  ): Promise<DispatchEvent> {
    if (!(await this.offers.end(tx, offer.id, 'ACCEPTED', locked.now))) {
      throw new Error(`Offer ${offer.id} changed although its order was locked`);
    }
    const event = await this.orderDispatch.assign(tx, locked, offer);
    // The offer stays open, so the rider can deliver another order and try again.
    if (!(await this.riders.claim(tx, offer.riderId))) {
      throw new AppException('RIDER_AT_CAPACITY', 'You already carry as many orders as you can.');
    }
    return event;
  }

  private async announceAssignment(
    event: DispatchEvent,
    offerId: string,
    riderId: string,
    { id: orderId, rider }: OrderDto,
  ): Promise<void> {
    await afterCommit([
      this.location.addCarried(riderId, orderId),
      this.messages.send(event, rider!),
    ]);
    this.logger.log(
      { order_id: orderId, offer_id: offerId, rider_id: riderId, attempt: event.attempt },
      'rider.assigned',
    );
  }
}

/** False if the rider has already accepted this offer. Throws if they cannot accept it any more. */
function needsAccept({ status, expiresAt }: Offer, { order, now }: LockedOrder): boolean {
  if (status === 'ACCEPTED') return false;
  // The job that marks it as EXPIRED can be late, and the answer must not depend on it.
  if (status === 'EXPIRED' || (status === 'PENDING' && expiresAt <= now)) {
    throw new AppException('OFFER_EXPIRED', 'The time to answer this offer is over.');
  }
  if (status !== 'PENDING') {
    throw new AppException('OFFER_NOT_PENDING', 'This offer was declined or cancelled.');
  }
  if (order.riderId || order.status !== 'READY') {
    throw new AppException('ORDER_ALREADY_ASSIGNED', 'This order already has a rider.');
  }
  return true;
}
