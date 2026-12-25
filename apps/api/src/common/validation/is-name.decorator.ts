import { applyDecorators } from '@nestjs/common';
import { IsString, Length, NotContains } from 'class-validator';
import { Trim } from './trim.decorator';

export const MAX_NAME_LENGTH = 100;

/** The name of a person or a thing: 1 to 100 characters, without spaces around it. */
export function IsName(): PropertyDecorator {
  return applyDecorators(
    Trim(),
    IsString(),
    Length(1, MAX_NAME_LENGTH),
    // Postgres cannot store this character, and the request would fail with a 500.
    NotContains('\0', { message: '$property must not contain a zero character' }),
  );
}
