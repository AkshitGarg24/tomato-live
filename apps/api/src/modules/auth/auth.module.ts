import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtSignOptions } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import { AppConfig } from '../../common/config/app-config';
import { DEFAULT_LIMIT, MINUTE_MS } from '../../common/rate-limit/rate-limit.decorator';
import { RateLimitGuard } from '../../common/rate-limit/rate-limit.guard';
import { RateLimitStore } from '../../common/rate-limit/rate-limit-store';
import { REDIS } from '../../redis/connect-redis';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { PasswordService } from './password.service';
import { RolesGuard } from './roles.guard';
import { TokenService } from './token.service';

const ALGORITHM = 'HS256';

@Module({
  imports: [
    JwtModule.registerAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({
        secret: config.JWT_SECRET,
        signOptions: {
          algorithm: ALGORITHM,
          // AppConfig has checked the format.
          expiresIn: config.JWT_EXPIRES_IN as JwtSignOptions['expiresIn'],
        },
        // Without this list, the token itself would choose between several algorithms.
        verifyOptions: { algorithms: [ALGORITHM] },
      }),
    }),
    ThrottlerModule.forRootAsync({
      inject: [REDIS],
      useFactory: (redis: Redis) => ({
        throttlers: [{ limit: DEFAULT_LIMIT, ttl: MINUTE_MS }],
        storage: new RateLimitStore(redis),
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordService,
    TokenService,
    // All apply to every endpoint of the app, in this order.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [AuthService, PasswordService, TokenService],
})
export class AuthModule {}
