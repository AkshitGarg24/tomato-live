import { DynamicModule, Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { ChannelListener, ListenerTimes } from './channel-listener';
import { REDIS } from './connect-redis';

/** Makes the Redis connections injectable everywhere and closes the shared one when the app closes. */
@Global()
@Module({})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  static forRoot(redis: Redis): DynamicModule {
    return {
      module: RedisModule,
      providers: [{ provide: REDIS, useValue: redis }, ChannelListener, ListenerTimes],
      exports: [REDIS, ChannelListener],
    };
  }

  // Nest calls this after the HTTP server has closed. Unlike quit(), disconnect() also works while
  // Redis is down.
  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}
