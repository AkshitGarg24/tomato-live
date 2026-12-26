import { Module } from '@nestjs/common';
import { RidersModule } from '../riders/riders.module';
import { OffersModule } from './offers.module';
import { RiderOffersController } from './rider-offers.controller';

/** The HTTP part of the module. */
@Module({ imports: [OffersModule, RidersModule], controllers: [RiderOffersController] })
export class DispatchApiModule {}
