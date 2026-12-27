import { Injectable } from '@nestjs/common';
import { Counter } from '@prometheus-io/client';
import { HttpMetrics } from '../../common/metrics/http-metrics';
import type { SupportAnswer } from './ai.service';

/** Counts the answers. Many with the reason LLM_ERROR mean that the model fails or is at its limit. */
@Injectable()
export class SupportMetrics {
  private readonly answers: Counter<'mode' | 'fallback_reason'>;

  constructor({ registry }: HttpMetrics) {
    this.answers = new Counter({
      name: 'support_answers_total',
      help: 'Answers of the AI support by mode and fallback reason',
      labelNames: ['mode', 'fallback_reason'],
      registers: [registry],
    });
  }

  count({ mode, fallbackReason }: Pick<SupportAnswer, 'mode' | 'fallbackReason'>): void {
    this.answers.inc({ mode, fallback_reason: fallbackReason ?? 'none' });
  }
}
