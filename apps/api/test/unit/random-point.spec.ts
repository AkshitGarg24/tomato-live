import { EARTH_RADIUS_KM, Position } from '../../src/common/earth';
import { randomPointWithin } from '../../src/modules/eval/random-point';

const POINTS = 10_000;
const RADIUS_KM = 3;

/** The angle between two places on a sphere, from the positions as vectors. */
function distanceKm(a: Position, b: Position): number {
  const [p, q] = [a, b].map(({ lat, lng }) => {
    const [phi, lambda] = [(lat * Math.PI) / 180, (lng * Math.PI) / 180];
    return [Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi)];
  }) as [number[], number[]];
  const straight = Math.hypot(...p.map((value, axis) => value - q[axis]!));
  return 2 * EARTH_RADIUS_KM * Math.asin(straight / 2);
}

describe('randomPointWithin', () => {
  it.each([
    { lat: 0, lng: 0 },
    { lat: 12.97, lng: 77.59 },
    { lat: 85, lng: 10 },
    { lat: -85, lng: 10 },
    { lat: 20, lng: 180 },
    { lat: 20, lng: -180 },
  ])('spreads points evenly around $lat, $lng', (centre) => {
    const points = Array.from({ length: POINTS }, () => randomPointWithin(centre, RADIUS_KM));
    const distances = points.map((point) => distanceKm(centre, point));

    // The tolerance of 1 mm is for rounding.
    expect(Math.max(...distances)).toBeLessThanOrEqual(RADIUS_KM + 0.000001);
    expect(Math.max(...distances)).toBeGreaterThan(RADIUS_KM * 0.95);
    expect(Math.max(...points.map(({ lng }) => Math.abs(lng)))).toBeLessThanOrEqual(180);
    // Half the radius is a quarter of the area.
    const inner = distances.filter((distance) => distance < RADIUS_KM / 2).length / POINTS;
    expect(inner).toBeGreaterThan(0.2);
    expect(inner).toBeLessThan(0.3);
    // Every direction occurs.
    const north = points.filter(({ lat }) => lat > centre.lat).length / POINTS;
    expect(north).toBeGreaterThan(0.45);
    expect(north).toBeLessThan(0.55);
  });
});
