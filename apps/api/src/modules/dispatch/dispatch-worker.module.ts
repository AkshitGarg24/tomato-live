import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { JobsModule } from '../../queue/jobs.module';
import { QueueModule } from '../../queue/queue.module';
import { LocationModule } from '../location/location.module';
import { OrdersModule } from '../orders/orders.module';
import { DispatchModule } from './dispatch.module';
import { OffersModule } from './offers.module';
import { DispatchProcessor } from './processors/dispatch.processor';
import { ExpiryProcessor } from './processors/expiry.processor';
import { MatcherProcessor } from './processors/matcher.processor';
import { EXPIRED_OFFERS_QUEUE, ExpiredOffersSweeper } from './sweepers/expired-offers.sweeper';
import { HOUSEKEEPING_QUEUE, HousekeepingSweeper } from './sweepers/housekeeping.sweeper';
import { ORDER_TIMEOUTS_QUEUE, OrderTimeoutsSweeper } from './sweepers/order-timeouts.sweeper';
import { STUCK_ORDERS_QUEUE, StuckOrdersSweeper } from './sweepers/stuck-orders.sweeper';

/**
 * The background part of the module. Only the worker loads it, so that the API takes no jobs. All in one
 * module, because Nest closes the providers of a module at the same time, but the modules in turn.
 */
@Module({
  imports: [
    DispatchModule,
    OffersModule,
    OrdersModule,
    LocationModule,
    JobsModule,
    QueueModule,
    BullModule.registerQueue(
      { name: EXPIRED_OFFERS_QUEUE },
      { name: STUCK_ORDERS_QUEUE },
      { name: ORDER_TIMEOUTS_QUEUE },
      { name: HOUSEKEEPING_QUEUE },
    ),
  ],
  providers: [
    DispatchProcessor,
    ExpiryProcessor,
    MatcherProcessor,
    ExpiredOffersSweeper,
    StuckOrdersSweeper,
    OrderTimeoutsSweeper,
    HousekeepingSweeper,
  ],
})
export class DispatchWorkerModule {}
