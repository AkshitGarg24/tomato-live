import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthUser, Role } from '../../common/auth/auth-user';
import { AppException } from '../../common/errors/app.exception';

interface Claims {
  sub: string;
  role: Role;
  restaurant_id?: string;
}

export interface IssuedToken {
  token: string;
  /** Lifetime in seconds. */
  expiresIn: number;
}

/** Creates and checks access tokens. AuthModule sets the secret, the algorithm and the lifetime. */
@Injectable()
export class TokenService {
  constructor(private readonly jwt: JwtService) {}

  issue({ id, role, restaurantId }: AuthUser): IssuedToken {
    const claims: Claims = { sub: id, role };
    if (restaurantId) claims.restaurant_id = restaurantId;

    const token = this.jwt.sign(claims);
    const { iat, exp } = this.jwt.decode<{ iat: number; exp: number }>(token);
    return { token, expiresIn: exp - iat };
  }

  /** Needs no database query, so a token stays valid until it expires. */
  verify(token: string | undefined): AuthUser {
    try {
      const claims = this.jwt.verify<Claims>(token ?? '');
      return { id: claims.sub, role: claims.role, restaurantId: claims.restaurant_id ?? null };
    } catch {
      throw new AppException('UNAUTHENTICATED', 'A valid access token is required.');
    }
  }
}
