import { Injectable } from '@nestjs/common';
import { Gauge } from '@prometheus-io/client';
import { HttpMetrics } from '../../common/metrics/http-metrics';
import { TrackingService } from './tracking.service';

/** Of this process. For the whole system, a dashboard adds up all API processes. */
@Injectable()
export class TrackingMetrics {
  constructor({ registry }: HttpMetrics, tracking: TrackingService) {
    new Gauge({
      name: 'sse_connections',
      help: 'Open tracking streams',
      registers: [registry],
      collect() {
        this.set(tracking.openStreams);
      },
    });
  }
}
