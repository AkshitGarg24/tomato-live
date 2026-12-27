import { Module } from '@nestjs/common';
import { JobsModule } from '../../queue/jobs.module';
import { LocationService } from './location.service';
import { RiderStopsService } from './rider-stops.service';

@Module({
  imports: [JobsModule],
  providers: [LocationService, RiderStopsService],
  exports: [LocationService, RiderStopsService],
})
export class LocationModule {}
