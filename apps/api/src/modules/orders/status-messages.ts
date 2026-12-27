import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { OPS_CHANNEL, orderChannel } from '../../redis/channels';
import { REDIS } from '../../redis/connect-redis';
import { type Message, publish } from '../../redis/publish';
import type { StatusChange } from './after-status-change';

/** Tells the customer and ops about a change of the status, after its commit. */
@Injectable()
export class StatusMessages {
  private readonly logger = new Logger(StatusMessages.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async send(change: StatusChange): Promise<void> {
    await publish(this.redis, messagesAbout(change), (error) =>
      this.logger.warn(
        { err: error, order_id: change.order.id, status: change.to },
        'order.publish_failed',
      ),
    );
  }
}

function messagesAbout({ order, from, to, eventIds }: StatusChange): Message[] {
  // The change of the status is the last event. A payment has one of its own before it.
  const event_id = eventIds.at(-1);
  // The same time as in the event.
  const at = order.updatedAt;
  return [
    [orderChannel(order.id), { type: 'status', event_id, status: to, at }],
    [OPS_CHANNEL, { type: 'STATUS_CHANGED', order_id: order.id, from, to, at }],
  ];
}
