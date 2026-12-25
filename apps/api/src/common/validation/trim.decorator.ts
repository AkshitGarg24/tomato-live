import { Transform } from 'class-transformer';

/** Removes spaces around a text. Any other value stays as it is, so that validation rejects it. */
export function Trim(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
}
