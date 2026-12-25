import { applyDecorators } from '@nestjs/common';
import { IsString, Length } from 'class-validator';

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

/** A new password. It is not trimmed: spaces can be part of it. */
export function IsPassword(): PropertyDecorator {
  return applyDecorators(
    IsString(),
    Length(MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH, {
      message: `$property must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters long`,
    }),
  );
}
