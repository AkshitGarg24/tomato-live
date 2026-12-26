import { Module } from '@nestjs/common';
import { LocationWorkerModule } from './modules/location/location-worker.module';

/** Background work. Runs in the roles "worker" and "all". Dispatch is added in Section 7. */
@Module({ imports: [LocationWorkerModule] })
export class WorkerModule {}
