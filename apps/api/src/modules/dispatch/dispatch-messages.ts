import { OPS_CHANNEL, orderChannel } from '../../redis/channels';
import type { Message } from '../../redis/publish';
import type { DispatchEvent } from '../orders/order-dispatch.service';

/** The messages about a dispatch step. The one for the customer never names the rider (§14.2). */
export function dispatchMessages(event: DispatchEvent): Message[] {
  const { orderId, attempt, at } = event;
  return [
    [
      orderChannel(orderId),
      {
        type: 'dispatch',
        event_id: event.id,
        dispatch_status: event.dispatchStatus,
        attempt,
        at,
      },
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
