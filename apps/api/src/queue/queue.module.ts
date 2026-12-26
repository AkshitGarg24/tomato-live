import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AppConfig } from '../common/config/app-config';

/**
 * Connects BullMQ to Redis. It opens connections of its own, because a worker blocks its connection
 * while it waits for jobs, and must keep waiting while Redis is down.
 */
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [AppConfig],
      useFactory: ({ REDIS_URL }: AppConfig) => ({
        // family 0: IPv4 and IPv6, as in connect-redis.ts. BullMQ requires the null.
        connection: { url: REDIS_URL, family: 0, maxRetriesPerRequest: null },
      }),
    }),
  ],
})
export class QueueModule {}
