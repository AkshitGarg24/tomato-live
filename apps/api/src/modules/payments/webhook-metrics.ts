import { Injectable } from '@nestjs/common';
import { Counter } from '@prometheus-io/client';
import { HttpMetrics } from '../../common/metrics/http-metrics';

export type WebhookResult =
  | 'processed'
  | 'unknown_type'
  | 'unknown_order'
  | 'duplicate_event'
  | 'invalid_signature'
  | 'signature_expired'
  | 'invalid_body';

/** Counts what happened to each webhook. Requests that end with a 5xx are only in the HTTP metrics. */
@Injectable()
export class WebhookMetrics {
  private readonly webhooks: Counter<'result'>;

  constructor({ registry }: HttpMetrics) {
    this.webhooks = new Counter({
      name: 'payment_webhooks_total',
      help: 'Payment webhooks by result',
      labelNames: ['result'],
      registers: [registry],
    });
  }

  count(result: WebhookResult): void {
    this.webhooks.inc({ result });
  }
}
