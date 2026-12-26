import { Inject, Injectable, Logger } from '@nestjs/common';
import { type JobsOptions, Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { AppConfig } from '../common/config/app-config';
import { describeError } from '../common/errors/startup-error';
import { withTimeout } from '../common/with-timeout';
import { REDIS } from '../redis/connect-redis';

export const DISPATCH_QUEUE = 'dispatch';
export const MATCH_RIDER_QUEUE = 'match-rider';
export const EXPIRE_OFFER_QUEUE = 'expire-offer';
export const JOBS_QUEUES = [DISPATCH_QUEUE, MATCH_RIDER_QUEUE, EXPIRE_OFFER_QUEUE] as const;

/** The states of a job that is not finished. */
export const JOB_STATES = ['waiting', 'active', 'delayed'] as const;

export type JobCounts = Record<
  (typeof JOBS_QUEUES)[number],
  Record<(typeof JOB_STATES)[number], number>
>;

export interface DispatchJob {
  order_id: string;
}
export interface MatchRiderJob {
  rider_id: string;
}
export interface ExpireOfferJob {
  offer_id: string;
}

/** How many failed jobs of a queue stay in Redis, to look at them. */
export const KEPT_FAILED_JOBS = 100;

// A request waits for this, so it must be short.
const ADD_LIMIT_MS = 1_000;
// The clocks of Redis and Postgres can differ. A job that starts too early would find an open offer.
const EXPIRY_MARGIN_MS = 200;

const JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  // Repeated after 0.5 s and 1 s.
  backoff: { type: 'exponential', delay: 500 },
  removeOnComplete: true,
  removeOnFail: { count: KEPT_FAILED_JOBS },
};

/**
 * The only place that adds jobs. It calls no other module, so every module can use it. Adding never
 * throws: the change that needs the job is already saved, and a sweeper finds the missing work.
 */
@Injectable()
export class JobsService {
  private readonly logger = new Logger(JobsService.name);
  private readonly dispatchQueue: Queue<DispatchJob>;
  private readonly matchRiderQueue: Queue<MatchRiderJob>;
  private readonly expireOfferQueue: Queue<ExpireOfferJob>;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly config: AppConfig,
  ) {
    this.dispatchQueue = this.createQueue(DISPATCH_QUEUE);
    this.matchRiderQueue = this.createQueue(MATCH_RIDER_QUEUE);
    this.expireOfferQueue = this.createQueue(EXPIRE_OFFER_QUEUE);
  }

  /** Finds a rider for the order. */
  async dispatchOrder(orderId: string): Promise<void> {
    await this.add(this.dispatchQueue, { order_id: orderId }, onceWaiting(`dispatch-${orderId}`));
  }

  /** Finds a waiting order for the rider. */
  async matchRider(riderId: string): Promise<void> {
    await this.add(
      this.matchRiderQueue,
      { rider_id: riderId },
      onceWaiting(`match-rider-${riderId}`),
    );
  }

  /** Ends the offer when its time is over. Must be called right after the offer was created. */
  async expireOffer(offerId: string): Promise<void> {
    await this.add(
      this.expireOfferQueue,
      { offer_id: offerId },
      {
        jobId: `expire-${offerId}`,
        delay: this.config.OFFER_TIMEOUT_SECONDS * 1000 + EXPIRY_MARGIN_MS,
      },
    );
  }

  /** For the metrics. Throws when Redis fails. */
  async countJobs(): Promise<JobCounts> {
    const queues = [this.dispatchQueue, this.matchRiderQueue, this.expireOfferQueue];
    const counts = await Promise.all(
      queues.map(async (queue) => [queue.name, await queue.getJobCounts(...JOB_STATES)] as const),
    );
    return Object.fromEntries(counts) as JobCounts;
  }

  /**
   * On the shared connection, which refuses commands at once while Redis is down. The connections of
   * QueueModule would wait. BullMQ does not close a connection that it did not open.
   */
  private createQueue<T>(name: string): Queue<T> {
    const queue = new Queue<T>(name, {
      connection: this.redis,
      defaultJobOptions: JOB_OPTIONS,
      // The check is one command at the start. If it failed, the queue would never work.
      skipVersionCheck: true,
      skipMetasUpdate: true,
    });
    // Without a listener, BullMQ would print these errors. connect-redis.ts logs an outage.
    queue.on('error', () => undefined);
    return queue;
  }

  private async add(queue: Queue, data: object, options: JobsOptions): Promise<void> {
    try {
      await withTimeout(queue.add(queue.name, data, options), ADD_LIMIT_MS);
    } catch (error) {
      this.logger.warn(
        { queue: queue.name, ...data, reason: describeError(error) },
        'job.add_failed',
      );
    }
  }
}

/**
 * While such a job waits, another one is ignored. While it runs, the newest one is kept and starts
 * afterwards: with a plain job id, it would be lost.
 */
const onceWaiting = (id: string): JobsOptions => ({
  deduplication: { id, keepLastIfActive: true },
});
