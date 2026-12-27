import { toTrackingEvent } from '../../src/modules/tracking/tracking-events';

const ORDER_ID = 'order-1';
const RIDER = { id: 'rider-1', name: 'Asha', vehicle: 'bike' };
const createdAt = new Date('2026-12-27T08:00:00Z');
const common = { order_id: ORDER_ID, at: '2026-12-27T08:00:00.000Z' };

const eventOf = (type: string, payload: object = {}, rider: typeof RIDER | null = null) =>
  toTrackingEvent(ORDER_ID, { id: 7, type, payload, createdAt }, rider);

const offer = (dispatch_status: string) => ({
  offer_id: 'secret-offer',
  rider_id: 'secret-rider',
  attempt: 2,
  dispatch_status,
});

it('shows a change of the status', () => {
  expect(eventOf('STATUS_CHANGED', { from: 'PLACED', to: 'CANCELLED', reason: 'x' })).toEqual({
    id: '7',
    type: 'status',
    data: { ...common, status: 'CANCELLED' },
  });
});

it.each([
  ['OFFER_CREATED', 'OFFERED'],
  ['OFFER_DECLINED', 'SEARCHING'],
  ['OFFER_EXPIRED', 'SEARCHING'],
  ['DISPATCH_NO_RIDER', 'NO_RIDER_AVAILABLE'],
])('%s shows the search, but neither the offer nor the rider', (type, dispatch_status) => {
  const event = eventOf(type, offer(dispatch_status));

  expect(event).toEqual({
    id: '7',
    type: 'dispatch',
    data: { ...common, dispatch_status, attempt: 2 },
  });
  expect(JSON.stringify(event)).not.toContain('secret');
});

it('shows the rider after the accept', () => {
  expect(eventOf('RIDER_ASSIGNED', offer('ASSIGNED'), RIDER)).toEqual({
    id: '7',
    type: 'assignment',
    data: { ...common, rider: RIDER },
  });
});

it('shows why the order is late, and nothing else of the event', () => {
  expect(eventOf('DELAYED', { reason_code: 'KITCHEN_DELAY', internal: 'x' })).toEqual({
    id: '7',
    type: 'delay',
    data: { ...common, reason_code: 'KITCHEN_DELAY' },
  });
});

it.each(['ORDER_PLACED', 'PAYMENT_SUCCEEDED', 'PAYMENT_REFUNDED', 'SOMETHING_NEW'])(
  '%s shows nothing',
  (type) => expect(eventOf(type, { to: 'READY' })).toBeUndefined(),
);
