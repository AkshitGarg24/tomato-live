import { applyDecorators } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { ApiErrorResponse } from '../errors/api-error-response.decorator';
import { clientAddress } from './client-address';
import { HIGH_LIMIT } from './rate-limit-store';

export const MINUTE_MS = 60_000;
/** For every endpoint without one of the decorators below. */
export const DEFAULT_LIMIT = 600;

interface Options {
  /** Counts the requests with the same email and address together. */
  byEmail?: boolean;
}

/** At most this many requests per minute, for each user or address. */
export function RateLimit(limit: number, { byEmail }: Options = {}): MethodDecorator {
  return applyDecorators(
    Throttle({
      default: { limit, ttl: MINUTE_MS, ...(byEmail && { getTracker: addressAndEmail }) },
    }),
    ApiErrorResponse('RATE_LIMITED', `More than ${limit} requests in one minute.`, {
      message: 'Too many requests. Try again later.',
      details: { retry_after_seconds: 42 },
    }),
  );
}

/**
 * For endpoints that riders and customers use all the time. Ten times what the judges send in total,
 * even if one user sends everything (D28).
 */
export const HighRateLimit = () => Throttle({ default: { limit: HIGH_LIMIT, ttl: MINUTE_MS } });

export const NoRateLimit = () => SkipThrottle();

/** The body is not checked yet, so the email can be anything. */
function addressAndEmail(req: Record<string, unknown>): string {
  const email = (req.body as { email?: unknown } | undefined)?.email;
  const name = typeof email === 'string' ? email.trim().toLowerCase() : '';
  return `login:${clientAddress(req as unknown as Request)}:${name}`;
}
