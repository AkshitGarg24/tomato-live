import { Module } from '@nestjs/common';
import { JobsModule } from '../../queue/jobs.module';
import { LocationModule } from '../location/location.module';
import { OrdersModule } from '../orders/orders.module';
import { RidersModule } from '../riders/riders.module';
import { Candidates } from './candidates';
import { DispatchMessages } from './dispatch-messages';
import { DispatchService } from './dispatch.service';
import { MatcherService } from './matcher.service';
import { OfferResponseService } from './offer-response.service';
import { OffersModule } from './offers.module';

@Module({
  imports: [JobsModule, LocationModule, OffersModule, OrdersModule, RidersModule],
  providers: [Candidates, DispatchMessages, DispatchService, MatcherService, OfferResponseService],
  exports: [DispatchService, MatcherService, OfferResponseService],
})
export class DispatchModule {}
