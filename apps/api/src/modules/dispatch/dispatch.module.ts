import { Module } from '@nestjs/common';
import { JobsModule } from '../../queue/jobs.module';
import { LocationModule } from '../location/location.module';
import { OrdersModule } from '../orders/orders.module';
import { Candidates } from './candidates';
import { DispatchService } from './dispatch.service';
import { OffersModule } from './offers.module';

@Module({
  imports: [JobsModule, LocationModule, OffersModule, OrdersModule],
  providers: [Candidates, DispatchService],
  exports: [DispatchService],
})
export class DispatchModule {}
