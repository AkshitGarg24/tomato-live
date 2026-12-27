import { Module } from '@nestjs/common';
import { MetricsModule } from '../../common/metrics/metrics.module';
import { OrdersModule } from '../orders/orders.module';
import { AiService } from './ai.service';
import { DelayModule } from './delay.module';
import { SupportMetrics } from './support-metrics';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';

/** The HTTP part of the module. */
@Module({
  imports: [DelayModule, MetricsModule, OrdersModule],
  controllers: [SupportController],
  providers: [AiService, SupportMetrics, SupportService],
})
export class SupportApiModule {}
