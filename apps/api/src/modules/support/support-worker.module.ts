import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueModule } from '../../queue/queue.module';
import { OrdersModule } from '../orders/orders.module';
import { DELAY_CHECK_QUEUE, DelaySweeper } from './delay-sweeper';
import { DelayModule } from './delay.module';

/** The background part of the module. Only the worker loads it, so that the API runs no delay check. */
@Module({
  imports: [
    DelayModule,
    OrdersModule,
    QueueModule,
    BullModule.registerQueue({ name: DELAY_CHECK_QUEUE }),
  ],
  providers: [DelaySweeper],
})
export class SupportWorkerModule {}
