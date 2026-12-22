import { DynamicModule, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { Logger } from 'pino';
import { AppConfig } from './common/config/app-config';
import { ConfigModule } from './common/config/config.module';

@Module({})
export class ApiModule {
  static forRoot(config: AppConfig, logger: Logger): DynamicModule {
    return {
      module: ApiModule,
      imports: [
        ConfigModule.forRoot(config),
        // useExisting: configureApp() adds the request logger itself, before the body parser, so
        // that requests with an unreadable body are logged too.
        LoggerModule.forRoot({ pinoHttp: { logger }, useExisting: true }),
      ],
    };
  }
}
