import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueModule } from '../../queue/queue.module';
import { LocationModule } from './location.module';
import { OFFLINE_RIDERS_QUEUE, OfflineSweeper } from './offline-sweeper';

/** The background part of the module. Only the worker loads it, so that the API runs no sweeper. */
@Module({
  imports: [LocationModule, QueueModule, BullModule.registerQueue({ name: OFFLINE_RIDERS_QUEUE })],
  providers: [OfflineSweeper],
})
export class LocationWorkerModule {}
