import { Module } from '@nestjs/common';
import { MetricsModule } from '../../common/metrics/metrics.module';
import { JobsModule } from '../../queue/jobs.module';
import { RidersModule } from '../riders/riders.module';
import { DispatchMetrics } from './dispatch-metrics';
import { DispatchModule } from './dispatch.module';
import { OffersModule } from './offers.module';
import { RiderOffersController } from './rider-offers.controller';

/** The HTTP part of the module. */
@Module({
  imports: [DispatchModule, JobsModule, MetricsModule, OffersModule, RidersModule],
  controllers: [RiderOffersController],
  providers: [DispatchMetrics],
})
export class DispatchApiModule {}
