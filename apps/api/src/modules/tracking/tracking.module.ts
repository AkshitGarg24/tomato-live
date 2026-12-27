import { Module } from '@nestjs/common';
import { MetricsModule } from '../../common/metrics/metrics.module';
import { LocationModule } from '../location/location.module';
import { OrdersModule } from '../orders/orders.module';
import { TrackingMetrics } from './tracking-metrics';
import { TrackingTimes } from './tracking-times';
import { TrackingController } from './tracking.controller';
import { TrackingService } from './tracking.service';

@Module({
  imports: [LocationModule, MetricsModule, OrdersModule],
  controllers: [TrackingController],
  providers: [TrackingMetrics, TrackingService, TrackingTimes],
})
export class TrackingModule {}
