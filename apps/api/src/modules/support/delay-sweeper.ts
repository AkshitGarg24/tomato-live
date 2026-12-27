import { InjectQueue, Processor } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { RepeatingJob } from '../../queue/repeating-job';
import { REDIS } from '../../redis/connect-redis';
import { OrderDelayService } from '../orders/order-delay.service';
import { DelayService } from './delay.service';

export const DELAY_CHECK_QUEUE = 'delay-check';

const INTERVAL_MS = 30_000;

/** Stores why active orders are late (master plan §16.4). */
@Injectable()
@Processor(DELAY_CHECK_QUEUE)
export class DelaySweeper extends RepeatingJob {
  constructor(
    @InjectQueue(DELAY_CHECK_QUEUE) queue: Queue,
    @Inject(REDIS) redis: Redis,
    private readonly delays: DelayService,
    private readonly orderDelay: OrderDelayService,
  ) {
    super(queue, redis, INTERVAL_MS);
  }

  async process(): Promise<void> {
    let afterId: string | undefined;
    do {
      const { changes, lastId } = await this.delays.findChanges(afterId);
      const byId = new Map(changes.map((change) => [change.order.id, change]));
      await this.forEach('order_id', [...byId.keys()], async (id) => {
        const { order, reason } = byId.get(id)!;
        const isSaved = await this.orderDelay.setReason(order, reason);
        if (isSaved && reason) this.logger.log({ order_id: id, reason }, 'order.delayed');
      });
      afterId = lastId;
    } while (afterId && !this.isClosing);
  }
}
