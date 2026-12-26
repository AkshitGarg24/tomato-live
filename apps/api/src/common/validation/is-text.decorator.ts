import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, ValidateBy } from 'class-validator';

/** Optional free text, without spaces around it. Missing or blank text becomes null. */
export function IsText(maxLength: number): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim() || null : (value ?? null),
    ),
    IsOptional(),
    IsString(),
    MaxLength(maxLength),
    IsStorable(),
  );
}

/**
 * Refuses text that Postgres cannot store: a zero character, or half of a Unicode pair such as
 * "\ud800", which jsonb columns refuse. The request would fail with a 500.
 */
export function IsStorable(): PropertyDecorator {
  return ValidateBy({
    name: 'isStorable',
    validator: {
      // Other values are the task of @IsString().
      validate: (value: unknown) => typeof value !== 'string' || isStorable(value),
      defaultMessage: () =>
        '$property must not contain a zero character or half of a Unicode character',
    },
  });
}

export function isStorable(text: string): boolean {
  return !(text.includes('\0') || /\p{Surrogate}/u.test(text));
}
