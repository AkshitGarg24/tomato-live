import { Injectable } from '@nestjs/common';
import { Gauge, Histogram } from '@prometheus-io/client';
import { HttpMetrics } from '../../common/metrics/http-metrics';
import { valueOrNothing } from '../../common/metrics/value-or-nothing';
import { offerStatus } from '../../database/schema/offers';
import { JOB_STATES, JOBS_QUEUES, JobsService } from '../../queue/jobs.service';
import { type OfferCounts, OffersService } from './offers.service';

// The target of §1.4 is 2 s, an offer lasts 30 s, and after 30 minutes the order is cancelled.
const ASSIGN_SECONDS = [0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 1_800];

// Counting reads the whole table, so frequent requests must not repeat it.
const COUNTS_LIFETIME_MS = 10_000;

/**
 * The worker has no port, so the API also reports its work. The offers and jobs are those of the whole
 * system: every API process reports the same numbers, so a dashboard must take the maximum, not the sum.
 */
@Injectable()
export class DispatchMetrics {
  private readonly timeToAssign: Histogram;
  /** The latest query, also while it runs, so that simultaneous requests share it. */
  private latest?: { counts: Promise<OfferCounts>; startedAt: number };

  constructor(
    { registry }: HttpMetrics,
    private readonly offers: OffersService,
    jobs: JobsService,
  ) {
    const registers = [registry];
    const countOffers = () => this.countOffers();
    this.timeToAssign = new Histogram({
      name: 'dispatch_time_to_assign_seconds',
      help: 'Time from READY to the accept, with the time that riders need to decide',
      buckets: ASSIGN_SECONDS,
      registers,
    });
    new Gauge({
      name: 'dispatch_offers',
      help: 'Offers by status, at most 10 s old',
      labelNames: ['status'],
      registers,
      async collect() {
        const counts = await valueOrNothing(countOffers);
        for (const status of offerStatus.enumValues) this.set({ status }, counts?.[status] ?? NaN);
      },
    });
    new Gauge({
      name: 'queue_jobs',
      help: 'Background jobs of dispatch by queue and state',
      labelNames: ['queue', 'state'],
      registers,
      async collect() {
        const counts = await valueOrNothing(() => jobs.countJobs());
        for (const queue of JOBS_QUEUES) {
          for (const state of JOB_STATES) this.set({ queue, state }, counts?.[queue][state] ?? NaN);
        }
      },
    });
  }

  countAssignment(seconds: number): void {
    this.timeToAssign.observe(seconds);
  }

  private countOffers(): Promise<OfferCounts> {
    const now = performance.now();
    if (!this.latest || now - this.latest.startedAt >= COUNTS_LIFETIME_MS) {
      const latest = { counts: this.offers.countByStatus(), startedAt: now };
      this.latest = latest;
      // A failure is not kept: the next request tries again.
      latest.counts.catch(() => {
        if (this.latest === latest) this.latest = undefined;
      });
    }
    return this.latest.counts;
  }
}
