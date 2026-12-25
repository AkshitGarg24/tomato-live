import { ValidateBy } from 'class-validator';
import { toPaise, toRupees } from '../money';

export const MIN_PRICE = 0.01;
export const MAX_PRICE = 100_000;

/**
 * A price in rupees with at most 2 decimals. Not @IsNumber({ maxDecimalPlaces: 2 }): it throws on
 * numbers such as 0.0000001, and the request would fail with a 500.
 */
export function IsPrice(): PropertyDecorator {
  return ValidateBy({
    name: 'isPrice',
    validator: {
      validate: isPrice,
      defaultMessage: () =>
        `$property must be a number from ${MIN_PRICE} to ${MAX_PRICE} with at most 2 decimals`,
    },
  });
}

export function isPrice(value: unknown): boolean {
  return (
    typeof value === 'number' &&
    value >= MIN_PRICE &&
    value <= MAX_PRICE &&
    toRupees(toPaise(value)) === value
  );
}
