import { firstStageEta, FirstStageInput } from '../../src/modules/tracking/eta';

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
