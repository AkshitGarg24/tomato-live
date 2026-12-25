import type { userRole } from '../../database/schema/actors';

export type Role = (typeof userRole.enumValues)[number];

/** The logged-in user, as described by the token. */
export interface AuthUser {
  id: string;
  role: Role;
  /** Only for the role "restaurant". */
  restaurantId: string | null;
}

declare module 'express-serve-static-core' {
  interface Request {
    /** Set by JwtAuthGuard. Missing on public routes. */
    user?: AuthUser;
  }
}
