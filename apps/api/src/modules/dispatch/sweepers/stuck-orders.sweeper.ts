import { InjectQueue, Processor } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { JobsService } from '../../../queue/jobs.service';
import { RepeatingJob } from '../../../queue/repeating-job';
import { REDIS } from '../../../redis/connect-redis';
import { LocationService } from '../../location/location.service';
import { OrderDispatchService } from '../../orders/order-dispatch.service';

export const STUCK_ORDERS_QUEUE = 'stuck-orders';

const INTERVAL_MS = 10_000;
const MAX_ORDERS = 500;

/** Repairs what was missed between a commit and the work after it (master plan §12.7). */
@Injectable()
@Processor(STUCK_ORDERS_QUEUE)
export class StuckOrdersSweeper extends RepeatingJob {
  constructor(
    @InjectQueue(STUCK_ORDERS_QUEUE) queue: Queue,
    @Inject(REDIS) redis: Redis,
    private readonly orderDispatch: OrderDispatchService,
    private readonly location: LocationService,
    private readonly jobs: JobsService,
  ) {
    super(queue, redis, INTERVAL_MS);
  }

  async process(): Promise<void> {
    // The older ones are tried less often, by the sweeper of the time limits.
    const ids = await this.orderDispatch.findWaiting({ age: 'fresh', limit: MAX_ORDERS });
    await Promise.all(ids.map((id) => this.jobs.dispatchOrder(id)));
    await this.rebuildCarried();
  }

  /** Online riders without an order get an empty list, which removes orders that have ended. */
  private async rebuildCarried(): Promise<void> {
    const onlineIds = await this.location.onlineIds();
    // Last, so that an accept has little time to change the orders before the lists are written.
    const carried = await this.orderDispatch.findCarried();
    const empty = onlineIds.map((id): [string, string[]] => [id, []]);
    await this.location.replaceCarried(new Map([...empty, ...carried]));
  }
}
