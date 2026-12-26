import { Module } from '@nestjs/common';
import { MetricsModule } from './common/metrics/metrics.module';
import { HealthModule } from './health/health.module';
import { AdminModule } from './modules/admin/admin.module';
import { AuthModule } from './modules/auth/auth.module';
import { EvalModule } from './modules/eval/eval.module';
import { OrdersModule } from './modules/orders/orders.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { RestaurantsModule } from './modules/restaurants/restaurants.module';

/** Everything that answers HTTP requests. Runs in the roles "api" and "all". */
@Module({
  imports: [
    AdminModule,
    AuthModule,
    EvalModule,
    HealthModule,
    MetricsModule,
    OrdersModule,
    PaymentsModule,
    RestaurantsModule,
  ],
})
export class ApiModule {}
