export type Fields = Record<string, unknown>;

export function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Anything that is not an object has no fields, so validation reports the missing ones. */
export function toFields(value: unknown): Fields {
  return isFields(value) ? value : {};
}
