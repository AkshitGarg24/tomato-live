import { applyDecorators, SetMetadata } from '@nestjs/common';
import { Role } from '../../common/auth/auth-user';
import { ApiErrorResponse } from '../../common/errors/api-error-response.decorator';

export const ROLES = 'roles';

/**
 * Allows only these roles, and documents the 403 for all others. Without it, every logged-in user
 * may call the endpoint.
 */
export function Roles(...roles: Role[]): MethodDecorator & ClassDecorator {
  return applyDecorators(
    SetMetadata(ROLES, roles),
    ApiErrorResponse('FORBIDDEN', `Only for the roles: ${roles.join(', ')}.`, {
      message: 'Your role is not allowed to do this.',
    }),
  );
}
