import { type ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { AppException } from '../errors/app.exception';
import { clientAddress } from './client-address';

type Detail = Parameters<ThrottlerGuard['throwThrottlingException']>[1];

/** Limits the requests of each user to each endpoint (master plan §17.4). Runs after JwtAuthGuard. */
@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
  protected override headerPrefix = 'RateLimit';

  /** The user, because many of them can share one address. The address only without a token. */
  protected override getTracker(req: Request): Promise<string> {
    return Promise.resolve(req.user ? `user:${req.user.id}` : `ip:${clientAddress(req)}`);
  }

  protected override throwThrottlingException(
    _: ExecutionContext,
    { timeToBlockExpire }: Detail,
  ): Promise<void> {
    throw new AppException('RATE_LIMITED', 'Too many requests. Try again later.', {
      retry_after_seconds: timeToBlockExpire,
    });
  }
}
