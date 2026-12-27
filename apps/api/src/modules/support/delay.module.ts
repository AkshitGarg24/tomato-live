import { Module } from '@nestjs/common';
import { LocationModule } from '../location/location.module';
import { OrdersModule } from '../orders/orders.module';
import { DelayService } from './delay.service';

@Module({
  imports: [LocationModule, OrdersModule],
  providers: [DelayService],
  exports: [DelayService],
})
export class DelayModule {}
