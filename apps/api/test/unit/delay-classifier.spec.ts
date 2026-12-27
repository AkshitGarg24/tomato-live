import {
  classifyDelay,
  DELAY_REASONS,
  type DelayFacts,
  type KnownPosition,
} from '../../src/modules/support/delay-classifier';

const CREATED_AT = new Date('2026-12-27T08:30:00Z');
const at = (minutes: number) => new Date(CREATED_AT.getTime() + minutes * 60_000);

const PICKUP = { lat: 12.97, lng: 77.59 };
const DROPOFF = { lat: 12.99, lng: 77.59 };
/** A place this many metres south of the restaurant. */
const southOf = (metres: number) => ({ lat: PICKUP.lat - metres / 111_226, lng: PICKUP.lng });

/** A rider who moves, about halfway between the restaurant and the customer. */
const MOVING: KnownPosition = {
  lat: 12.98,
  lng: 77.59,
  silentSeconds: 5,
  offlineAfterSeconds: 60,
  standingSeconds: 0,
};
const SILENT = { ...MOVING, silentSeconds: 61 };
const STANDING = { ...MOVING, standingSeconds: 180 };

// First ETA after 30 minutes: 15 to cook, 2 to find a rider, 5 to the restaurant, 8 to the customer.
const BASE: DelayFacts = {
  status: 'PLACED',
  isLate: true,
  hasRider: false,
  dispatchStatus: 'NOT_STARTED',
  failedOffers: 0,
  avgPrepMinutes: 15,
  pickup: PICKUP,
  dropoff: DROPOFF,
  createdAt: at(0),
  acceptedAt: null,
  readyAt: null,
  assignedAt: null,
  pickedUpAt: null,
  deliveredAt: null,
  promisedDeliveryAt: at(35),
  arrivalAt: at(40),
  position: 'NOT_CHECKED',
  now: at(0),
};

const classify = (changes: Partial<DelayFacts>) => classifyDelay({ ...BASE, ...changes });

// Each order below is as planned until its last step.
const accepted = (changes: Partial<DelayFacts> = {}) =>
  classify({ status: 'ACCEPTED', acceptedAt: at(0), ...changes });
const searching = (changes: Partial<DelayFacts> = {}) =>
  accepted({ status: 'READY', readyAt: at(15), dispatchStatus: 'SEARCHING', ...changes });
const ASSIGNED = {
  hasRider: true,
  dispatchStatus: 'ASSIGNED',
  assignedAt: at(17),
  position: MOVING,
  now: at(18),
};
const assigned = (changes: Partial<DelayFacts> = {}) => searching({ ...ASSIGNED, ...changes });
const pickedUp = (changes: Partial<DelayFacts> = {}) =>
  assigned({ status: 'PICKED_UP', pickedUpAt: at(22), now: at(23), ...changes });
const delivered = (changes: Partial<DelayFacts> = {}) =>
  pickedUp({
    status: 'DELIVERED',
    deliveredAt: at(40),
    now: at(40),
    position: 'NOT_CHECKED',
    ...changes,
  });

it('is ON_TIME for an order that is not late, also if a rule matches', () => {
  expect(classify({ isLate: false, now: at(10) })).toBe('ON_TIME');
  expect(pickedUp({ isLate: false, position: 'NONE' })).toBe('ON_TIME');
});

describe('what is wrong right now', () => {
  // Without another loss, an order below the limit has no reason of its own.
  it('KITCHEN_DELAY after the usual time and 5 minutes', () => {
    // The payment lost 6 minutes, more than the kitchen so far.
    const lateStart = { acceptedAt: at(6) };
    expect(accepted({ ...lateStart, now: at(26) })).toBe('PAYMENT_PENDING');
    expect(accepted({ ...lateStart, now: at(26.1) })).toBe('KITCHEN_DELAY');
  });

  it('PAYMENT_PENDING after 2 minutes', () => {
    expect(classify({ now: at(2.1) })).toBe('PAYMENT_PENDING');
  });

  it('NO_RIDER_AVAILABLE after 2 minutes, or as soon as dispatch says so', () => {
    const slowKitchen = { readyAt: at(25) };
    expect(searching({ ...slowKitchen, now: at(27) })).toBe('KITCHEN_DELAY');
    expect(searching({ ...slowKitchen, now: at(27.1) })).toBe('NO_RIDER_AVAILABLE');
    expect(searching({ ...slowKitchen, now: at(26), dispatchStatus: 'NO_RIDER_AVAILABLE' })).toBe(
      'NO_RIDER_AVAILABLE',
    );
  });

  it('OFFERS_NOT_ACCEPTED after 3 failed offers, before NO_RIDER_AVAILABLE', () => {
    const waiting = { now: at(20), dispatchStatus: 'NO_RIDER_AVAILABLE' };
    expect(searching({ ...waiting, failedOffers: 2 })).toBe('NO_RIDER_AVAILABLE');
    expect(searching({ ...waiting, failedOffers: 3 })).toBe('OFFERS_NOT_ACCEPTED');
  });

  it('not OFFERS_NOT_ACCEPTED once a rider is assigned', () => {
    expect(assigned({ failedOffers: 3 })).toBe('TRAFFIC_OR_DISTANCE');
  });

  it.each([
    ['assigned', assigned],
    ['picked up', pickedUp],
  ])('the rider of an order that is %s', (_name, order) => {
    expect(order({ position: { ...MOVING, silentSeconds: 60 } })).toBe('TRAFFIC_OR_DISTANCE');
    expect(order({ position: SILENT })).toBe('RIDER_OFFLINE');
    expect(order({ position: 'NONE' })).toBe('RIDER_OFFLINE');
    expect(order({ position: 'NOT_CHECKED' })).toBe('TRAFFIC_OR_DISTANCE');

    expect(order({ position: { ...STANDING, standingSeconds: 179 } })).toBe('TRAFFIC_OR_DISTANCE');
    expect(order({ position: STANDING })).toBe('RIDER_STATIONARY');
    expect(order({ position: { ...STANDING, silentSeconds: 61 } })).toBe('RIDER_OFFLINE');
  });

  it('a rider may stand near the restaurant and the customer', () => {
    expect(assigned({ position: { ...STANDING, ...southOf(100) } })).toBe('TRAFFIC_OR_DISTANCE');
    expect(assigned({ position: { ...STANDING, ...southOf(200) } })).toBe('RIDER_STATIONARY');
    const door = { lat: DROPOFF.lat + 100 / 111_226, lng: DROPOFF.lng };
    expect(pickedUp({ position: { ...STANDING, ...door } })).toBe('TRAFFIC_OR_DISTANCE');
  });

  it('RIDER_SLOW_TO_PICKUP after 15 minutes, after the other two', () => {
    // The kitchen lost 20 minutes, so step 2 would never name the rider.
    const slowKitchen = { readyAt: at(35), assignedAt: at(37), arrivalAt: at(60) };
    expect(assigned({ ...slowKitchen, now: at(52) })).toBe('KITCHEN_DELAY');
    expect(assigned({ ...slowKitchen, now: at(52.1) })).toBe('RIDER_SLOW_TO_PICKUP');
    expect(assigned({ ...slowKitchen, now: at(52.1), position: SILENT })).toBe('RIDER_OFFLINE');
    expect(assigned({ ...slowKitchen, now: at(52.1), position: STANDING })).toBe(
      'RIDER_STATIONARY',
    );
  });
});

describe('the stage that lost the most time', () => {
  it('payment: paid after 10 minutes, now cooking', () => {
    expect(accepted({ acceptedAt: at(10), now: at(12) })).toBe('PAYMENT_PENDING');
  });

  it('kitchen: 28 minutes, and the rider is on the way to the customer', () => {
    expect(
      pickedUp({
        readyAt: at(28),
        assignedAt: at(30),
        pickedUpAt: at(35),
        now: at(37),
        arrivalAt: at(43),
      }),
    ).toBe('KITCHEN_DELAY');
  });

  it.each([
    [
      'PAYMENT_PENDING',
      { acceptedAt: at(10), readyAt: at(25), assignedAt: at(27), pickedUpAt: at(32) },
    ],
    ['KITCHEN_DELAY', { readyAt: at(25), assignedAt: at(27), pickedUpAt: at(32) }],
    ['NO_RIDER_AVAILABLE', { assignedAt: at(27), pickedUpAt: at(32) }],
    ['OFFERS_NOT_ACCEPTED', { assignedAt: at(27), pickedUpAt: at(32), failedOffers: 3 }],
    ['RIDER_SLOW_TO_PICKUP', { pickedUpAt: at(32) }],
    ['TRAFFIC_OR_DISTANCE', {}],
  ] as const)('%s for an order that was delivered 10 minutes later', (reason, times) => {
    expect(delivered(times)).toBe(reason);
    // Nobody asks for the position after the delivery.
    expect(delivered({ ...times, position: 'NONE' })).toBe(reason);
  });

  it('counts a stage that was faster than planned as negative', () => {
    // The kitchen saved 10 minutes, so the ride lost 20 and the search 15.
    expect(
      delivered({
        readyAt: at(5),
        assignedAt: at(22),
        pickedUpAt: at(27),
        deliveredAt: at(55),
        arrivalAt: at(55),
      }),
    ).toBe('TRAFFIC_OR_DISTANCE');
  });

  it('does not count a running stage before its planned time is over', () => {
    // The payment lost 6 minutes. The kitchen has 14 minutes left.
    expect(accepted({ acceptedAt: at(6), now: at(7) })).toBe('PAYMENT_PENDING');
  });

  it('prefers the earlier of two stages with the same loss', () => {
    expect(
      delivered({ acceptedAt: at(5), readyAt: at(25), assignedAt: at(27), pickedUpAt: at(32) }),
    ).toBe('PAYMENT_PENDING');
  });

  it('is TRAFFIC_OR_DISTANCE if no stage lost time', () => {
    expect(classify({})).toBe('TRAFFIC_OR_DISTANCE');
  });

  it('counts the ride only when there is a rider', () => {
    // 1.6 minutes for the payment, 1.6 for the kitchen, READY for 1.9 of the planned 2 minutes.
    const waiting = { acceptedAt: at(1.6), readyAt: at(18.2), now: at(20.1), arrivalAt: at(35.1) };
    expect(searching(waiting)).toBe('PAYMENT_PENDING');
    // Far away: the arrival is late, although nothing else is.
    expect(assigned({ arrivalAt: at(45) })).toBe('TRAFFIC_OR_DISTANCE');
  });
});

it('gives a reason for every combination of status, rider and missing times', () => {
  const statuses = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] as const;
  const times = ['acceptedAt', 'readyAt', 'assignedAt', 'pickedUpAt', 'deliveredAt'] as const;
  const positions = ['NONE', 'NOT_CHECKED', MOVING, SILENT, STANDING] as const;
  for (const status of statuses) {
    for (const position of positions) {
      for (let bits = 0; bits < 2 ** (times.length + 1); bits++) {
        const known = times.map((name, index) => [
          name,
          bits & (1 << index) ? at(index * 9) : null,
        ]);
        const hasRider = bits >= 2 ** times.length;
        const facts = {
          status,
          position,
          hasRider,
          now: at(60),
          ...(Object.fromEntries(known) as Partial<DelayFacts>),
        };
        expect(DELAY_REASONS).toContain(classify(facts));
      }
    }
  }
});
