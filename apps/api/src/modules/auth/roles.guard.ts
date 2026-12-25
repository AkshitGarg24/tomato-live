import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { Role } from '../../common/auth/auth-user';
import { AppException } from '../../common/errors/app.exception';
import { ROLES } from './roles.decorator';

/**
 * Checks the role only. Whether a resource belongs to the user is checked by the service that loads
 * it, and answered with 404 (D2). Runs after JwtAuthGuard, which sets the user.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const allowed = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!allowed) return true;

    const { user } = context.switchToHttp().getRequest<Request>();
    if (!user || !allowed.includes(user.role)) {
      throw new AppException('FORBIDDEN', 'Your role is not allowed to do this.');
    }
    return true;
  }
}
