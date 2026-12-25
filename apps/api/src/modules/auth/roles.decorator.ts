import { CustomDecorator, SetMetadata } from '@nestjs/common';
import { Role } from '../../common/auth/auth-user';

export const ROLES = 'roles';

/** Allows only these roles. Without it, every logged-in user may call the endpoint. */
export const Roles = (...roles: Role[]): CustomDecorator => SetMetadata(ROLES, roles);
