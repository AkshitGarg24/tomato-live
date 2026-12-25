import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Request } from 'express';

/** The logged-in user as a parameter: me(@CurrentUser() user: AuthUser). Not for public routes. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext) => context.switchToHttp().getRequest<Request>().user,
);
