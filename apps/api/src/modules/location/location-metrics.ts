import { Injectable } from '@nestjs/common';
import { Counter, Gauge } from '@prometheus-io/client';
import { HttpMetrics } from '../../common/metrics/http-metrics';
import { valueOrNothing } from '../../common/metrics/value-or-nothing';
import { LocationService } from './location.service';

/**
 * Pings of this process, and riders of the whole system: every API process reports the same number of
 * riders, so a dashboard must take the maximum, not the sum.
 */
@Injectable()
export class LocationMetrics {
  private readonly pings: Counter;

  constructor({ registry }: HttpMetrics, location: LocationService) {
    const registers = [registry];
    this.pings = new Counter({
      name: 'rider_pings_total',
      help: 'Stored location pings',
      registers,
    });
    new Gauge({
      name: 'riders_online',
      help: 'Riders whose last ping is recent enough',
      registers,
      async collect() {
        this.set((await valueOrNothing(() => location.countOnline())) ?? NaN);
      },
    });
    new Gauge({
      name: 'riders_overdue',
      help: 'Riders whom the offline sweeper should have removed. Above 0: it has stopped',
      registers,
      async collect() {
        this.set((await valueOrNothing(() => location.countOverdue())) ?? NaN);
      },
    });
  }

  countPing(): void {
    this.pings.inc();
  }
}
