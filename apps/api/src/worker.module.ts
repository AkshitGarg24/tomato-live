import { Module } from '@nestjs/common';
import { DispatchWorkerModule } from './modules/dispatch/dispatch-worker.module';
import { LocationWorkerModule } from './modules/location/location-worker.module';

/** Background work. Runs in the roles "worker" and "all". */
@Module({ imports: [DispatchWorkerModule, LocationWorkerModule] })
export class WorkerModule {}
