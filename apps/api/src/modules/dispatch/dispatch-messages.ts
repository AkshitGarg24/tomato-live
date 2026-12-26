import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { OPS_CHANNEL, orderChannel } from '../../redis/channels';
import { REDIS } from '../../redis/connect-redis';
import { type Message, publish } from '../../redis/publish';
import type { DispatchEvent } from '../orders/order-dispatch.service';
import type { OrderRiderDto } from '../orders/orders.dto';

/** Tells the customer and ops about a dispatch step, after its commit. */
@Injectable()
export class DispatchMessages {
  private readonly logger = new Logger(DispatchMessages.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** The rider only after they have accepted: before that, the customer never sees them (§14.2). */
  async send(event: DispatchEvent, rider?: OrderRiderDto): Promise<void> {
    await publish(this.redis, messagesAbout(event, rider), (error) =>
      this.logger.warn(
        { err: error, order_id: event.orderId, type: event.type },
        'dispatch.publish_failed',
      ),
    );
  }
}

function messagesAbout(event: DispatchEvent, rider?: OrderRiderDto): Message[] {
  const { id: event_id, orderId, attempt, at } = event;
  return [
    [
      orderChannel(orderId),
      rider
        ? { type: 'assignment', event_id, rider, at }
        : { type: 'dispatch', event_id, dispatch_status: event.dispatchStatus, attempt, at },
    ],
    [
      OPS_CHANNEL,
      {
        type: event.type,
        order_id: orderId,
        offer_id: event.offerId,
        rider_id: event.riderId,
        attempt,
        at,
      },
    ],
  ];
}
