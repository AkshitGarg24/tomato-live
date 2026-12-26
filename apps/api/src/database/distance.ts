import { type AnyColumn, type SQL, sql } from 'drizzle-orm';
import { EARTH_RADIUS_KM, type Position } from '../common/earth';

/** The haversine formula of earth.ts in SQL: the distance from a place to the position in a row. */
export function distanceKm(
  { lat, lng }: Position,
  to: { lat: AnyColumn; lng: AnyColumn },
): SQL<number> {
  return sql<number>`2 * ${EARTH_RADIUS_KM}::float8 * asin(sqrt(least(1,
    sin(radians(${to.lat} - ${lat}::float8) / 2) ^ 2
    + cos(radians(${lat}::float8)) * cos(radians(${to.lat}))
    * sin(radians(${to.lng} - ${lng}::float8) / 2) ^ 2
  )))`;
}
