import { Injectable } from '@nestjs/common';
import { LocationService } from '../location/location.service';
import { OrderDispatchService } from '../orders/order-dispatch.service';
import { Candidates } from './candidates';
import { DispatchService } from './dispatch.service';

// Usually the first order is enough. More are needed only if nearer riders get the first ones.
const MAX_ORDERS = 50;

/** Finds a waiting order for a rider who has become available (master plan §12.5). */
@Injectable()
export class MatcherService {
  constructor(
    private readonly location: LocationService,
    private readonly candidates: Candidates,
    private readonly orderDispatch: OrderDispatchService,
    private readonly dispatch: DispatchService,
  ) {}

  /**
   * Only picks the orders. The dispatch decides who gets each one, so a rider who is nearer to the
   * restaurant still goes first. Calling it again is always safe. Throws when Redis or Postgres fails.
   */
  async match(riderId: string): Promise<void> {
    const near = await this.location.positionOf(riderId);
    if (!near || !(await this.candidates.isAvailable(riderId))) return;

    for (const orderId of await this.orderDispatch.findWaiting({ near, limit: MAX_ORDERS })) {
      await this.dispatch.dispatch(orderId);
      // Not the result of this dispatch: another job can also have given them an offer.
      if (!(await this.candidates.isAvailable(riderId))) return;
    }
  }
}
