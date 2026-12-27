import { minutesIn, toSupportFacts } from '../../src/modules/support/support-facts';
import {
  ago,
  checkedOf,
  deliveredLate,
  factsOf,
  HALFWAY,
  lateSituations,
  NOW,
  rowsOf,
  states,
} from '../support/support-scenarios';

it('contain no ids, places, address, notes or cancel reason of a person', () => {
  const situation = states.pickedUp({
    dropoffAddress: 'SECRET ADDRESS',
    notes: 'SECRET NOTE',
    cancelReason: 'SECRET REASON',
    cancelledBy: 'customer',
  });
  const rows = rowsOf(situation);
  const event = { type: 'STATUS_CHANGED', createdAt: ago(1) };
  rows.events.push({ ...event, id: 987_654, payload: { to: 'CANCELLED', reason: 'SECRET' } });
  const text = JSON.stringify(toSupportFacts(rows, checkedOf(rows, situation), 'customer', NOW));

  const { id, customerId, restaurantId, riderId } = rows.order;
  const places = [rows.order.pickupLat, rows.order.pickupLng, rows.order.dropoffLat, HALFWAY.lat];
  for (const secret of [id, customerId, restaurantId, riderId!, 'SECRET', '987654', ...places]) {
    expect(text).not.toContain(String(secret));
  }
});

it('round past times to the nearest minute, and the arrival up', () => {
  const facts = factsOf(states.accepted({ acceptedAt: ago(6.4), createdAt: ago(6.6) }));
  expect(facts.minutesSince).toMatchObject({ placed: 7, paid: 6, ready: null, delivered: null });
  // 8.6 minutes of cooking, 2 of searching, 5 to the restaurant, about 6 to the customer.
  expect(facts.etaMinutes).toBe(22);
  expect(facts.promisedInMinutes).toBe(28);
});

it.each([
  [0, false, 0, 'ON_TIME'],
  [1, true, 1, 'KITCHEN_DELAY'],
  [61, true, 2, 'KITCHEN_DELAY'],
])('an order delivered %d s after the promise', (seconds, isLate, minutesLate, reason) => {
  const promisedDeliveryAt = new Date(ago(4).getTime() - seconds * 1_000);
  const situation = { ...deliveredLate, order: { ...deliveredLate.order, promisedDeliveryAt } };

  expect(factsOf(situation)).toMatchObject({ isLate, minutesLate, reason, etaMinutes: null });
});

it('a cancelled order has no reason, and only the system says why', () => {
  expect(factsOf(states.cancelled())).toMatchObject({
    reason: null,
    isLate: false,
    etaMinutes: null,
    systemCancelReason: 'PAYMENT_TIMEOUT',
  });
  // Someone can type the reason of the system.
  expect(factsOf(states.cancelled({ cancelledBy: 'customer' })).systemCancelReason).toBeNull();
});

it('the place of the rider', () => {
  const place = (situation: Parameters<typeof factsOf>[0]) => factsOf(situation).rider?.place;

  expect(place(states.pickedUp())).toEqual({
    distanceToRestaurantM: expect.closeTo(777, -1) as number,
    distanceToCustomerM: expect.closeTo(777, -1) as number,
    secondsSinceLastPing: 3,
    isOnline: true,
  });
  expect(place(lateSituations.RIDER_OFFLINE)).toMatchObject({ isOnline: false });
  expect(place({ ...states.pickedUp(), position: 'NONE' })).toBe('UNKNOWN');
  expect(place({ ...states.pickedUp(), position: 'NOT_CHECKED' })).toBe('UNKNOWN');
  expect(place(states.delivered())).toBeNull();
  expect(factsOf(states.searching()).rider).toBeNull();
});

it('the timeline has the last 10 entries, without delays', () => {
  const events = Array.from({ length: 12 }, (_, index) => ({
    id: index,
    type: index === 11 ? 'DELAYED' : 'OFFER_EXPIRED',
    payload: {},
    createdAt: ago(20 - index),
  }));
  events.push({ id: 12, type: 'STATUS_CHANGED', payload: { to: 'READY' }, createdAt: ago(1) });
  const { timeline } = factsOf({ ...states.accepted(), rows: { events } });

  expect(timeline).toHaveLength(10);
  expect(timeline[0]).toEqual({ type: 'OFFER_EXPIRED', minutesAgo: 18 });
  expect(timeline.at(-1)).toEqual({ type: 'STATUS_CHANGED', status: 'READY', minutesAgo: 1 });
});

it('minutesIn() finds all minutes, also those after the promise', () => {
  const facts = factsOf(lateSituations.RIDER_OFFLINE);

  expect(facts.promisedInMinutes).toBe(-7);
  // Placed, paid, ready, assigned, picked up, promise, silence.
  for (const minutes of [41, 40, 11, 10, 6, 7, 3, facts.etaMinutes, facts.minutesLate]) {
    expect(minutesIn(facts)).toContain(minutes);
  }
  expect(minutesIn(facts)).not.toContain(5_000);
});
