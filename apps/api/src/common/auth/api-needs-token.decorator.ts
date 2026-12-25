import { applyDecorators } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { ApiErrorResponse } from '../errors/api-error-response.decorator';

/**
 * Documents in /docs that an endpoint, or all endpoints of a controller, need a token. JwtAuthGuard
 * requires the token also without this decorator.
 */
export function ApiNeedsToken(
  reason = 'The token is missing, invalid or expired.',
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    ApiBearerAuth(),
    ApiErrorResponse('UNAUTHENTICATED', reason, {
      message: 'A valid access token is required.',
    }),
  );
}
