import { Module } from '@nestjs/common';
import { OffersService } from './offers.service';

/** Separate from the rest of dispatch, which calls the orders module: otherwise a circle. */
@Module({ providers: [OffersService], exports: [OffersService] })
export class OffersModule {}
