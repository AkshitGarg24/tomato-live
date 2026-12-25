import { Module } from '@nestjs/common';
import { MetricsModule } from './common/metrics/metrics.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './modules/auth/auth.module';

/** Everything that answers HTTP requests. Runs in the roles "api" and "all". */
@Module({ imports: [AuthModule, HealthModule, MetricsModule] })
export class ApiModule {}
