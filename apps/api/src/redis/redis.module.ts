import { DynamicModule, Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from './connect-redis';

/** Makes the Redis connection injectable everywhere and closes it when the app closes. */
@Global()
@Module({})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  static forRoot(redis: Redis): DynamicModule {
    return {
      module: RedisModule,
      providers: [{ provide: REDIS, useValue: redis }],
      exports: [REDIS],
    };
  }

  // Nest calls this after the HTTP server has closed. Unlike quit(), disconnect() also works while
  // Redis is down.
  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}
