import { InjectQueue, Processor } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { JobsService } from '../../../queue/jobs.service';
import { RepeatingJob } from '../../../queue/repeating-job';
import { REDIS } from '../../../redis/connect-redis';
import type { StatusChange } from '../../orders/after-status-change';
import { OrderDispatchService } from '../../orders/order-dispatch.service';
import { OrderStatusService } from '../../orders/order-status.service';

export const ORDER_TIMEOUTS_QUEUE = 'order-timeouts';

const INTERVAL_MS = 60_000;
const MAX_ORDERS = 500;

/**
 * Cancels orders that nobody has paid, or for which no rider was found (master plan §9.3). Also tries
 * again to find a rider for the orders that have waited for a while (§12.7).
 */
@Injectable()
@Processor(ORDER_TIMEOUTS_QUEUE)
export class OrderTimeoutsSweeper extends RepeatingJob {
  constructor(
    @InjectQueue(ORDER_TIMEOUTS_QUEUE) queue: Queue,
    @Inject(REDIS) redis: Redis,
    private readonly orderStatus: OrderStatusService,
    private readonly orderDispatch: OrderDispatchService,
    private readonly jobs: JobsService,
  ) {
    super(queue, redis, INTERVAL_MS);
  }

  async process(): Promise<void> {
    await this.forEach('order_id', await this.orderStatus.findUnpaid(MAX_ORDERS), async (id) =>
      this.log(await this.orderStatus.cancelUnpaid(id)),
    );
    await this.forEach('order_id', await this.orderStatus.findUnassigned(MAX_ORDERS), async (id) =>
      this.log(await this.orderStatus.cancelUnassigned(id)),
    );
    const ids = await this.orderDispatch.findWaiting({ age: 'old', limit: MAX_ORDERS });
    await Promise.all(ids.map((id) => this.jobs.dispatchOrder(id)));
  }

  /** Nothing was cancelled if the order changed after the query. */
  private log(change: StatusChange | undefined): void {
    if (!change) return;
    const { id, cancelReason } = change.order;
    this.logger.log({ order_id: id, reason: cancelReason }, 'order.timed_out');
  }
}
