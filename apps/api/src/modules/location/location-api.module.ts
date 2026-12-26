import { Module } from '@nestjs/common';
import { MetricsModule } from '../../common/metrics/metrics.module';
import { LocationMetrics } from './location-metrics';
import { LocationController } from './location.controller';
import { LocationModule } from './location.module';

/** The HTTP part of the module. Other modules import LocationModule, which has only the service. */
@Module({
  imports: [LocationModule, MetricsModule],
  controllers: [LocationController],
  providers: [LocationMetrics],
})
export class LocationApiModule {}
