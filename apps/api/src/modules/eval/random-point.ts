import { EARTH_RADIUS_KM, Position } from '../../common/earth';

/** A random place at most this far from the centre. Every place in the circle is equally likely. */
export function randomPointWithin(centre: Position, radiusKm: number): Position {
  // Without the square root, half of the points would be in the inner quarter of the area.
  const distance = (radiusKm * Math.sqrt(Math.random())) / EARTH_RADIUS_KM;
  const direction = 2 * Math.PI * Math.random();

  // The place that is reached from the centre in this direction, on the surface of a sphere.
  const lat = toRadians(centre.lat);
  const newLat = Math.asin(
    Math.sin(lat) * Math.cos(distance) + Math.cos(lat) * Math.sin(distance) * Math.cos(direction),
  );
  const lngChange = Math.atan2(
    Math.sin(direction) * Math.sin(distance) * Math.cos(lat),
    Math.cos(distance) - Math.sin(lat) * Math.sin(newLat),
  );
  return { lat: toDegrees(newLat), lng: wrapLng(centre.lng + toDegrees(lngChange)) };
}

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
const toDegrees = (radians: number) => (radians * 180) / Math.PI;

/** East of 180 degrees, the longitude continues at -180. */
function wrapLng(lng: number): number {
  if (lng > 180) return lng - 360;
  if (lng < -180) return lng + 360;
  return lng;
}
