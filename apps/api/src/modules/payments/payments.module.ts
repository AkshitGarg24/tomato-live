import { Module } from '@nestjs/common';
import { MetricsModule } from '../../common/metrics/metrics.module';
import { OrdersModule } from '../orders/orders.module';
import { MockProviderController } from './mock-provider.controller';
import { MockProviderService } from './mock-provider.service';
import { WebhookMetrics } from './webhook-metrics';
import { WebhookController } from './webhook.controller';
import { WebhookService } from './webhook.service';

@Module({
  imports: [MetricsModule, OrdersModule],
  controllers: [MockProviderController, WebhookController],
  providers: [MockProviderService, WebhookMetrics, WebhookService],
})
export class PaymentsModule {}
