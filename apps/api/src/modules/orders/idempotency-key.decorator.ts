import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Request } from 'express';
import { AppException } from '../../common/errors/app.exception';

export const KEY_HEADER = 'Idempotency-Key';
export const MAX_KEY_LENGTH = 255;

/**
 * The Idempotency-Key header as a parameter, or undefined without one. An empty or too long key gets a
 * 400: ignoring it would allow duplicate orders. Node has already removed the spaces around it, and
 * joined several headers to one text.
 */
export const IdempotencyKey = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const key = context.switchToHttp().getRequest<Request>().get(KEY_HEADER);
  if (key !== undefined && (key.length < 1 || key.length > MAX_KEY_LENGTH)) {
    throw new AppException('VALIDATION_FAILED', 'Request validation failed.', {
      fields: [{ field: KEY_HEADER, issue: `must have 1 to ${MAX_KEY_LENGTH} characters` }],
    });
  }
  return key;
});
