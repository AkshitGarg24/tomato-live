/** The same value as in Redis, so that all distances in the app agree. */
export const EARTH_RADIUS_KM = 6372.797560856;

/** A place on the map, in degrees. */
export interface Position {
  lat: number;
  lng: number;
}

export const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

/**
 * The haversine formula: the straight-line distance on the surface of the Earth. database/distance.ts
 * has the same formula in SQL, because Postgres sorts and filters by it.
 */
export function distanceKm(from: Position, to: Position): number {
  const a =
    Math.sin(toRadians(to.lat - from.lat) / 2) ** 2 +
    Math.cos(toRadians(from.lat)) *
      Math.cos(toRadians(to.lat)) *
      Math.sin(toRadians(to.lng - from.lng) / 2) ** 2;
  // Rounding can make it slightly larger than 1 for opposite places, and asin() would return NaN.
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(Math.min(1, a)));
}
