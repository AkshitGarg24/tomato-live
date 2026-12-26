import { distanceKm, EARTH_RADIUS_KM } from '../../src/common/earth';

const BENGALURU = { lat: 12.9716, lng: 77.5946 };
const DELHI = { lat: 28.6139, lng: 77.209 };
const DEGREE_KM = (EARTH_RADIUS_KM * Math.PI) / 180;

describe('distanceKm', () => {
  it('is 0 for the same place', () => {
    expect(distanceKm(BENGALURU, BENGALURU)).toBe(0);
  });

  it('is about 1,740 km from Bengaluru to Delhi, in both directions', () => {
    expect(Math.abs(distanceKm(BENGALURU, DELHI) - 1_740)).toBeLessThan(5);
    expect(distanceKm(DELHI, BENGALURU)).toBeCloseTo(distanceKm(BENGALURU, DELHI), 6);
  });

  it.each([
    { name: 'one degree to the north', to: { lat: 1, lng: 0 }, degrees: 1 },
    { name: 'one degree to the east on the equator', to: { lat: 0, lng: 1 }, degrees: 1 },
    { name: 'the opposite side of the Earth', to: { lat: 0, lng: 180 }, degrees: 180 },
  ])('is right for $name', ({ to, degrees }) => {
    expect(distanceKm({ lat: 0, lng: 0 }, to)).toBeCloseTo(degrees * DEGREE_KM, 6);
  });

  it('takes the short way across the 180th meridian', () => {
    const distance = distanceKm({ lat: 0, lng: 179.5 }, { lat: 0, lng: -179.5 });

    expect(distance).toBeCloseTo(DEGREE_KM, 6);
  });
});
