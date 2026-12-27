import { Injectable } from '@nestjs/common';
import type { orders } from '../../database/schema/orders';
import { afterCommit } from '../../queue/after-commit';
import { JobsService } from '../../queue/jobs.service';
import { LocationService } from '../location/location.service';
import type { OrderStatus } from './orders.dto';
import { StatusMessages } from './status-messages';

/** What a change has saved, for the work after the commit. */
export interface StatusChange {
  /** After the change. */
  order: typeof orders.$inferSelect;
  from: OrderStatus;
  to: OrderStatus;
  /** The new events of the timeline, oldest first. */
  eventIds: number[];
  /** The rider who carries one order less, if there is one. */
  releasedRiderId: string | null;
}

/** The work that follows a change of the status (§5.4, §9.3). */
@Injectable()
export class AfterStatusChange {
  constructor(
    private readonly messages: StatusMessages,
    private readonly jobs: JobsService,
    private readonly location: LocationService,
  ) {}

  /** Must be called after the commit: a job can start at once, and must see the change. Never throws. */
  async run(change: StatusChange): Promise<void> {
    const { order, to, releasedRiderId } = change;
    // Before the jobs, because a job soon causes the next message.
    const steps = [this.messages.send(change)];
    if (to === 'READY') steps.push(this.jobs.dispatchOrder(order.id));
    if (releasedRiderId) {
      steps.push(
        this.location.removeCarried(releasedRiderId, order.id),
        this.jobs.matchRider(releasedRiderId),
      );
    }
    await afterCommit(steps);
  }
}
