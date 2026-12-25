import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LocationModule } from '../location/location.module';
import { RestaurantsModule } from '../restaurants/restaurants.module';
import { RidersModule } from '../riders/riders.module';
import { EvalController } from './eval.controller';
import { EvalService } from './eval.service';

/** Always loaded. EvalEnabledGuard decides whether the endpoints answer. */
@Module({
  imports: [AuthModule, LocationModule, RestaurantsModule, RidersModule],
  controllers: [EvalController],
  providers: [EvalService],
})
export class EvalModule {}
