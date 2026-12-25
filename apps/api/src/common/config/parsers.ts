import { TransformFnParams } from 'class-transformer';

// Environment variables and query parameters are always text. A value that cannot be parsed becomes NaN or stays text,
// so the validation decorators reject it.

export function toNumber({ value }: TransformFnParams): number {
  return parseNumber(String(value));
}

export function toBoolean({ value }: TransformFnParams): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

export function toList({ value }: TransformFnParams): string[] {
  return String(value)
    .split(',')
    .map((item) => item.trim());
}

export function toNumberList(params: TransformFnParams): number[] {
  return toList(params).map(parseNumber);
}

// Number() alone would accept '' (as 0), '0x10' and '1e3'.
export function parseNumber(text: string): number {
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : NaN;
}
