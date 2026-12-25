/** The same value as in Redis, so that all distances in the app agree. */
export const EARTH_RADIUS_KM = 6372.797560856;

/** A place on the map, in degrees. */
export interface Position {
  lat: number;
  lng: number;
}
