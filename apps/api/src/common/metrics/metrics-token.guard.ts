import { createHash, timingSafeEqual } from 'node:crypto';
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Request } from 'express';
import { bearerToken } from '../auth/bearer-token';
import { AppConfig } from '../config/app-config';
import { AppException } from '../errors/app.exception';

/** Requires "Authorization: Bearer <METRICS_TOKEN>". Without a configured token, access is open. */
@Injectable()
export class MetricsTokenGuard implements CanActivate {
  constructor(private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config.METRICS_TOKEN;
    if (!expected) return true;

    const received = bearerToken(context.switchToHttp().getRequest<Request>());
    if (!received || !timingSafeEqual(sha256(received), sha256(expected))) {
      throw new AppException('UNAUTHENTICATED', 'A valid metrics token is required.');
    }
    return true;
  }
}

// timingSafeEqual needs two values of the same length, and hashes always have the same length.
function sha256(text: string): Buffer {
  return createHash('sha256').update(text).digest();
}
