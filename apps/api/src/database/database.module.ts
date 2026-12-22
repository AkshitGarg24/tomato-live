import { DynamicModule, Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { DATABASE, type Database } from './connect-database';

/** Makes the database injectable everywhere and closes it when the app closes. */
@Global()
@Module({})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  static forRoot(database: Database): DynamicModule {
    return {
      module: DatabaseModule,
      providers: [{ provide: DATABASE, useValue: database }],
      exports: [DATABASE],
    };
  }

  // Nest calls this after the HTTP server has closed, so open requests can still finish.
  async onApplicationShutdown(): Promise<void> {
    await this.database.$client.end();
  }
}
