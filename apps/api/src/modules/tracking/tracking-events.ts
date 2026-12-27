import type { MessageEvent } from '@nestjs/common';
import type { OrderRiderDto, OrderStatus } from '../orders/orders.dto';
import type { OrderRows } from '../orders/to-order-dto';
import type {
  AssignmentEventDto,
  DelayEventDto,
  DispatchEventDto,
  StatusEventDto,
} from './tracking.dto';

/**
 * What a customer sees of a row of the timeline, or nothing. The only place that decides it: before
 * the accept, nobody may learn who got an offer.
 */
export function toTrackingEvent(
  orderId: string,
  { id, type, payload, createdAt }: OrderRows['events'][number],
  rider: OrderRiderDto | null,
): MessageEvent | undefined {
  const common = { order_id: orderId, at: createdAt.toISOString() };
  switch (type) {
    case 'STATUS_CHANGED': {
      const { to } = payload as { to: OrderStatus };
      const data: StatusEventDto = { ...common, status: to };
      return { id: String(id), type: 'status', data };
    }
    case 'OFFER_CREATED':
    case 'OFFER_DECLINED':
    case 'OFFER_EXPIRED':
    case 'DISPATCH_NO_RIDER': {
      const { dispatch_status, attempt } = payload as DispatchEventDto;
      const data: DispatchEventDto = { ...common, dispatch_status, attempt };
      return { id: String(id), type: 'dispatch', data };
    }
    case 'RIDER_ASSIGNED': {
      const data: AssignmentEventDto = { ...common, rider: rider! };
      return { id: String(id), type: 'assignment', data };
    }
    case 'DELAYED': {
      const { reason_code } = payload as DelayEventDto;
      const data: DelayEventDto = { ...common, reason_code };
      return { id: String(id), type: 'delay', data };
    }
    default:
      return undefined;
  }
}
