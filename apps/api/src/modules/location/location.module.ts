import { Module } from '@nestjs/common';
import { JobsModule } from '../../queue/jobs.module';
import { LocationService } from './location.service';

@Module({ imports: [JobsModule], providers: [LocationService], exports: [LocationService] })
export class LocationModule {}
