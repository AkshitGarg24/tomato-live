import { DynamicModule, Module } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { LoggerModule } from 'nestjs-pino';
import { Logger } from 'pino';
import { AppConfig } from './common/config/app-config';
import { ConfigModule } from './common/config/config.module';
import { Database } from './database/connect-database';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { RedisModule } from './redis/redis.module';

export interface Stores {
  database: Database;
  redis: Redis;
}

@Module({})
export class ApiModule {
  static forRoot(config: AppConfig, logger: Logger, stores: Stores): DynamicModule {
    return {
      module: ApiModule,
      imports: [
        ConfigModule.forRoot(config),
        // useExisting: configureApp() adds the request logger itself, before the body parser, so
        // that requests with an unreadable body are logged too.
        LoggerModule.forRoot({ pinoHttp: { logger }, useExisting: true }),
        DatabaseModule.forRoot(stores.database),
        RedisModule.forRoot(stores.redis),
        HealthModule,
      ],
    };
  }
}
