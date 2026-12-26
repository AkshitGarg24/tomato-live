import { ValidateBy } from 'class-validator';

// Not @IsLatitude() and @IsLongitude(): they also accept text, which would reach the calculations.

/** Redis GEO stores no positions beyond about 85.05 degrees. */
export const MAX_GEO_LAT = 85;

export function IsLat(limit = 90): PropertyDecorator {
  return isWithin('isLat', limit);
}

export function IsLng(): PropertyDecorator {
  return isWithin('isLng', 180);
}

function isWithin(name: string, limit: number): PropertyDecorator {
  return ValidateBy({
    name,
    validator: {
      validate: (value: unknown) => typeof value === 'number' && Math.abs(value) <= limit,
      defaultMessage: () => `$property must be a number from -${limit} to ${limit}`,
    },
  });
}
