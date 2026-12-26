import { Module } from '@nestjs/common';
import { MetricsModule } from '../../common/metrics/metrics.module';
import { OrdersModule } from '../orders/orders.module';
import { WebhookMetrics } from './webhook-metrics';
import { WebhookController } from './webhook.controller';
import { WebhookService } from './webhook.service';

@Module({
  imports: [MetricsModule, OrdersModule],
  controllers: [WebhookController],
  providers: [WebhookMetrics, WebhookService],
})
export class PaymentsModule {}
