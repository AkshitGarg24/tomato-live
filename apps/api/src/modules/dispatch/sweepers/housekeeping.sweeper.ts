import { InjectQueue, Processor } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { RepeatingJob } from '../../../queue/repeating-job';
import { REDIS } from '../../../redis/connect-redis';
import { CreateOrderService } from '../../orders/create-order.service';
import { OrderStatusService } from '../../orders/order-status.service';

export const HOUSEKEEPING_QUEUE = 'housekeeping';

const INTERVAL_MS = 60 * 60_000;
// One transaction per group, so that no order is locked for long.
const REFUNDS_AT_ONCE = 500;

/** Refunds cancelled orders and deletes old idempotency keys (master plan §12.7). */
@Injectable()
@Processor(HOUSEKEEPING_QUEUE)
export class HousekeepingSweeper extends RepeatingJob {
  constructor(
    @InjectQueue(HOUSEKEEPING_QUEUE) queue: Queue,
    @Inject(REDIS) redis: Redis,
    private readonly orderStatus: OrderStatusService,
    private readonly createOrder: CreateOrderService,
  ) {
    super(queue, redis, INTERVAL_MS);
  }

  async process(): Promise<void> {
    // First, so that a problem with the keys never delays a refund.
    const refunded = await this.refundAll();
    const deletedKeys = this.isClosing ? 0 : await this.createOrder.deleteOldKeys();
    if (refunded + deletedKeys === 0) return;
    this.logger.log({ refunded, deleted_keys: deletedKeys }, 'housekeeping.done');
  }

  private async refundAll(): Promise<number> {
    let total = 0;
    while (!this.isClosing) {
      const count = await this.orderStatus.refundPending(REFUNDS_AT_ONCE);
      if (count === 0) break;
      total += count;
    }
    return total;
  }
}
