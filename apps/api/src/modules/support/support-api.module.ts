import { Module } from '@nestjs/common';
import { AppConfig } from '../../common/config/app-config';
import { MetricsModule } from '../../common/metrics/metrics.module';
import { OrdersModule } from '../orders/orders.module';
import { AiService } from './ai.service';
import { DelayModule } from './delay.module';
import { ANSWER_LIMIT, ANSWER_LIMIT_MS, createGemini, GEMINI } from './gemini-client';
import { SupportMetrics } from './support-metrics';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';

/** The HTTP part of the module. */
@Module({
  imports: [DelayModule, MetricsModule, OrdersModule],
  controllers: [SupportController],
  providers: [
    AiService,
    SupportMetrics,
    SupportService,
    {
      provide: GEMINI,
      inject: [AppConfig],
      useFactory: ({ GEMINI_API_KEY }: AppConfig) => createGemini(GEMINI_API_KEY),
    },
    { provide: ANSWER_LIMIT, useValue: ANSWER_LIMIT_MS },
  ],
})
export class SupportApiModule {}
