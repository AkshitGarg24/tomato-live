import { DynamicModule, Module } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { LoggerModule } from 'nestjs-pino';
import { Logger } from 'pino';
import { ApiModule } from './api.module';
import { AppConfig } from './common/config/app-config';
import { ConfigModule } from './common/config/config.module';
import { Database } from './database/connect-database';
import { DatabaseModule } from './database/database.module';
import { RedisModule } from './redis/redis.module';
import { WorkerModule } from './worker.module';

export interface Stores {
  database: Database;
  redis: Redis;
}

const MODULES_BY_ROLE = {
  api: [ApiModule],
  worker: [WorkerModule],
  all: [ApiModule, WorkerModule],
};

/**
 * The root of every process: the shared parts once, plus the modules of its role. The API and the
 * worker must not set up the shared parts themselves: "all" would then close each store twice.
 */
@Module({})
export class AppModule {
  static forRoot(config: AppConfig, logger: Logger, stores: Stores): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        // useExisting: configureApp() adds the request logger itself, before the body parser, so
        // that requests with an unreadable body are logged too.
        LoggerModule.forRoot({ pinoHttp: { logger }, useExisting: true }),
        DatabaseModule.forRoot(stores.database),
        RedisModule.forRoot(stores.redis),
        ...MODULES_BY_ROLE[config.PROCESS_ROLE],
      ],
    };
  }
}
