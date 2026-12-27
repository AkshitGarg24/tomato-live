import { Module } from '@nestjs/common';
import { MetricsModule } from './common/metrics/metrics.module';
import { HealthModule } from './health/health.module';
import { AdminModule } from './modules/admin/admin.module';
import { AuthModule } from './modules/auth/auth.module';
import { DispatchApiModule } from './modules/dispatch/dispatch-api.module';
import { EvalModule } from './modules/eval/eval.module';
import { LocationApiModule } from './modules/location/location-api.module';
import { OrdersModule } from './modules/orders/orders.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { RestaurantsModule } from './modules/restaurants/restaurants.module';
import { SupportApiModule } from './modules/support/support-api.module';
import { TrackingModule } from './modules/tracking/tracking.module';

/** Everything that answers HTTP requests. Runs in the roles "api" and "all". */
@Module({
  imports: [
    AdminModule,
    AuthModule,
    DispatchApiModule,
    EvalModule,
    HealthModule,
    LocationApiModule,
    MetricsModule,
    OrdersModule,
    PaymentsModule,
    RestaurantsModule,
    SupportApiModule,
    TrackingModule,
  ],
})
export class ApiModule {}
