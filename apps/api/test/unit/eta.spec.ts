import { EARTH_RADIUS_KM } from '../../src/common/earth';
import {
  type Eta,
  type EtaFacts,
  etaOf,
  firstStageEta,
  FirstStageInput,
  smooth,
} from '../../src/modules/tracking/eta';

const NOW = new Date('2026-12-26T08:30:00.000Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

const eta = (changes: Partial<FirstStageInput> = {}) =>
  firstStageEta({
    status: 'PLACED',
    acceptedAt: null,
    avgPrepMinutes: 15,
    distanceKm: 1,
    now: NOW,
    ...changes,
  });

// Search 2 min, pickup leg 5 min, and 1 km in 234 s.
const WITHOUT_PREP = 7 * 60 + 234;

describe('firstStageEta', () => {
  it('is about 26 minutes for 15 minutes of preparation and 1 km', () => {
    expect(eta()).toEqual({
      eta_at: new Date('2026-12-26T08:55:54.000Z'),
      eta_seconds: 15 * 60 + WITHOUT_PREP,
      stage: 'BEFORE_ASSIGNMENT',
    });
  });

  it('moves with the clock until the order is paid', () => {
    const later = new Date(NOW.getTime() + 60_000);

    expect(eta({ now: later }).eta_seconds).toBe(eta().eta_seconds);
    expect(eta({ now: later }).eta_at.getTime() - eta().eta_at.getTime()).toBe(60_000);
  });

  it.each([
    { minutes: 0, remaining: 15 },
    { minutes: 10, remaining: 5 },
    { minutes: 15, remaining: 0 },
    { minutes: 60, remaining: 0 },
  ])('expects $remaining more minutes of cooking after $minutes', ({ minutes, remaining }) => {
    const accepted = eta({ status: 'ACCEPTED', acceptedAt: minutesAgo(minutes) });

    expect(accepted.eta_seconds).toBe(remaining * 60 + WITHOUT_PREP);
  });

  it('expects no cooking once the order is ready, even if that was fast', () => {
    const ready = eta({ status: 'READY', acceptedAt: minutesAgo(1) });

    expect(ready.eta_seconds).toBe(WITHOUT_PREP);
  });

  it('is at least 7 minutes, so it never goes below the 1 minute of the plan', () => {
    const shortest = eta({ status: 'READY', avgPrepMinutes: 0, distanceKm: 0 });

    expect(shortest.eta_seconds).toBe(7 * 60);
  });

  it('uses whole seconds', () => {
    expect(eta({ distanceKm: 0.0001 }).eta_seconds).toBe(22 * 60 + 1);
  });
});

const RESTAURANT = { lat: 12.97, lng: 77.59 };
/** A place this far north of the restaurant. */
const north = (km: number) => ({
  lat: RESTAURANT.lat + (km / EARTH_RADIUS_KM) * (180 / Math.PI),
  lng: RESTAURANT.lng,
});

/** A rider has accepted right now. The customer is 2.5 km north, which takes 585 s. */
const FACTS: EtaFacts = {
  status: 'READY',
  hasRider: true,
  acceptedAt: minutesAgo(20),
  assignedAt: NOW,
  pickedUpAt: null,
  avgPrepMinutes: 15,
  pickup: RESTAURANT,
  dropoff: north(2.5),
};
const PICKED_UP: EtaFacts = { ...FACTS, status: 'PICKED_UP', pickedUpAt: NOW };
const at = (place: { lat: number; lng: number }, kmh?: number) => ({
  ...place,
  speed: kmh === undefined ? null : kmh / 3.6,
});

describe('etaOf', () => {
  it.each([
    ['PLACED', false, 'BEFORE_ASSIGNMENT'],
    ['ACCEPTED', false, 'BEFORE_ASSIGNMENT'],
    ['READY', false, 'BEFORE_ASSIGNMENT'],
    ['READY', true, 'TO_RESTAURANT'],
    ['PICKED_UP', true, 'TO_CUSTOMER'],
    ['DELIVERED', true, undefined],
    ['CANCELLED', false, undefined],
    ['CANCELLED', true, undefined],
  ] as const)('%s, with a rider: %s, is in the stage %s', (status, hasRider, stage) => {
    expect(etaOf({ ...FACTS, status, hasRider }, undefined, NOW)?.stage).toBe(stage);
  });

  it('is the ETA of the first stage without a rider', () => {
    expect(etaOf({ ...FACTS, hasRider: false }, undefined, NOW)).toEqual(
      eta({ status: 'READY', distanceKm: 2.5 }),
    );
  });

  it('adds both rides and the handover on the way to the restaurant', () => {
    expect(etaOf(FACTS, at(north(-1.2)), NOW)).toEqual({
      eta_at: new Date(NOW.getTime() + 986_000),
      eta_seconds: 986,
      stage: 'TO_RESTAURANT',
    });
  });

  it('adds the ride and the handover on the way to the customer', () => {
    expect(etaOf(PICKED_UP, at(RESTAURANT), NOW)).toEqual({
      eta_at: new Date(NOW.getTime() + 705_000),
      eta_seconds: 705,
      stage: 'TO_CUSTOMER',
    });
  });

  it('has only the handover left at the restaurant and at the door', () => {
    expect(etaOf(FACTS, at(RESTAURANT), NOW)!.eta_seconds).toBe(120 + 585);
    expect(etaOf(PICKED_UP, at(FACTS.dropoff), NOW)!.eta_seconds).toBe(120);
  });

  it.each([
    [undefined, 20],
    [0, 20],
    [4.9, 20],
    [5, 12],
    [12, 12],
    [20, 20],
    [30, 30],
    [999 * 3.6, 30],
  ])('takes a speed of %p km/h as %d km/h, for both rides', (kmh, expected) => {
    const secondsPerKmAtOneKmh = 1.3 * 3_600;
    const toRestaurant = etaOf(FACTS, at(north(-1.2), kmh), NOW)!;
    const toCustomer = etaOf(PICKED_UP, at(RESTAURANT, kmh), NOW)!;

    // Rounded up to whole seconds.
    const isAbout = (seconds: number, km: number) => {
      const exact = (km * secondsPerKmAtOneKmh) / expected + 120;
      expect(seconds - exact).toBeGreaterThan(-0.001);
      expect(seconds - exact).toBeLessThan(1.001);
    };
    isAbout(toRestaurant.eta_seconds, 1.2 + 2.5);
    isAbout(toCustomer.eta_seconds, 2.5);
  });

  it.each([
    { minutes: 0, toRestaurant: 300, toCustomer: 585 },
    { minutes: 4, toRestaurant: 60, toCustomer: 345 },
    { minutes: 10, toRestaurant: 0, toCustomer: 0 },
  ])(
    'expects typical rides without a position, $minutes minutes after their start',
    ({ minutes, toRestaurant, toCustomer }) => {
      const start = minutesAgo(minutes);
      const assigned = etaOf({ ...FACTS, assignedAt: start }, undefined, NOW)!;
      const pickedUp = etaOf({ ...PICKED_UP, pickedUpAt: start }, undefined, NOW)!;

      expect(assigned.eta_seconds).toBe(toRestaurant + 120 + 585);
      expect(pickedUp.eta_seconds).toBe(toCustomer + 120);
    },
  );

  it('moves with the clock while the rider is silent', () => {
    const later = new Date(NOW.getTime() + 60_000);
    const position = at(north(-1.2), 25);
    const [first, second] = [NOW, later].map((now) => etaOf(FACTS, position, now)!);

    expect(second!.eta_at.getTime() - first!.eta_at.getTime()).toBe(60_000);
  });
});

describe('smooth', () => {
  const etaAfter = (seconds: number, stage: Eta['stage'] = 'TO_CUSTOMER', now = NOW): Eta => ({
    eta_at: new Date(now.getTime() + seconds * 1_000),
    eta_seconds: seconds,
    stage,
  });

  it.each([100, -100])('shows 30 %% of a jump of %d s at once', (jump) => {
    expect(smooth(etaAfter(600), etaAfter(600 + jump))).toEqual(etaAfter(600 + jump * 0.3));
  });

  it.each([100, -100])('shows at least 90 %% of a jump of %d s after 7 pings', (jump) => {
    let shown = etaAfter(600);
    for (let ping = 0; ping < 7; ping++) shown = smooth(shown, etaAfter(600 + jump));

    expect(Math.abs(shown.eta_seconds - 600)).toBeGreaterThanOrEqual(90);
    expect(Math.abs(shown.eta_seconds - 600)).toBeLessThanOrEqual(100);
  });

  it('compares the arrival times, not the remaining seconds', () => {
    const later = new Date(NOW.getTime() + 60_000);

    // The same arrival, one minute later.
    expect(smooth(etaAfter(600), etaAfter(540, 'TO_CUSTOMER', later))).toEqual(
      etaAfter(540, 'TO_CUSTOMER', later),
    );
  });

  it('shows the new value at once in a new stage', () => {
    const next = etaAfter(900);

    expect(smooth(etaAfter(300, 'TO_RESTAURANT'), next)).toBe(next);
  });

  it('is never below 1 minute, also when the last arrival is over', () => {
    const later = new Date(NOW.getTime() + 600_000);

    expect(smooth(etaAfter(120), etaAfter(120, 'TO_CUSTOMER', later)).eta_seconds).toBe(60);
  });
});
