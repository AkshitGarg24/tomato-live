import { DynamicModule, Module } from '@nestjs/common';
import { AppConfig } from './common/config/app-config';
import { ConfigModule } from './common/config/config.module';

@Module({})
export class ApiModule {
  static forRoot(config: AppConfig): DynamicModule {
    return { module: ApiModule, imports: [ConfigModule.forRoot(config)] };
  }
}
