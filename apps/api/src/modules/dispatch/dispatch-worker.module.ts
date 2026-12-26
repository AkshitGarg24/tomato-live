import { Module } from '@nestjs/common';
import { QueueModule } from '../../queue/queue.module';
import { DispatchModule } from './dispatch.module';
import { DispatchProcessor } from './processors/dispatch.processor';
import { ExpiryProcessor } from './processors/expiry.processor';

/** The background part of the module. Only the worker loads it, so that the API takes no jobs. */
@Module({
  imports: [DispatchModule, QueueModule],
  providers: [DispatchProcessor, ExpiryProcessor],
})
export class DispatchWorkerModule {}
