/** For @Transform(). Postgres accepts only lowercase emails (D38). */
export function normalizeEmail({ value }: { value: unknown }): unknown {
  if (typeof value !== 'string') return value;
  // Half of a Unicode pair, such as "\ud800", makes @IsEmail() throw. Null is refused with a 400.
  return /\p{Surrogate}/u.test(value) ? null : value.trim().toLowerCase();
}
