import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { describeError } from '../common/errors/startup-error';
import { withTimeout } from '../common/with-timeout';

// For each of the three worker modules, which Nest closes one after the other. Together, they must stay
// below the limit for the whole shutdown (15 s).
const CLOSE_LIMIT_MS = 3_000;

// A worker renews the lock of its jobs while they run. When it crashes, another worker takes them
// over after the lock has ended. With the default of 30 s, an order would wait that long.
const LOCK_MS = 10_000;
const LOCK_CHECK_INTERVAL_MS = 5_000;

/** Marks a QueueProcessor that takes the jobs which JobsService adds to this queue. */
export const JobProcessor = (queueName: string) =>
  Processor(queueName, { lockDuration: LOCK_MS, stalledInterval: LOCK_CHECK_INTERVAL_MS });

/**
 * Takes jobs from a queue. The subclass has @JobProcessor() with the name of the queue, and
 * process() with the work.
 */
export abstract class QueueProcessor
  extends WorkerHost
  implements OnApplicationBootstrap, OnModuleDestroy
{
  protected readonly logger = new Logger(this.constructor.name);
  protected isClosing = false;
  protected lastError: unknown;

  constructor(
    protected readonly queueName: string,
    /** The shared connection. It must still be open while process() runs. */
    protected readonly redis: Redis,
    /** Jobs at once in this process. */
    private readonly concurrency = 1,
  ) {
    super();
  }

  onApplicationBootstrap(): void | Promise<void> {
    // Not in the decorator, which cannot read the configuration.
    this.worker.concurrency = this.concurrency;
  }

  /** Here and not later, because the shared connection closes in onApplicationShutdown(). */
  async onModuleDestroy(): Promise<void> {
    this.isClosing = true;
    try {
      // Lets the running jobs finish. While Redis is down, this would wait forever.
      await withTimeout(this.worker.pause(), CLOSE_LIMIT_MS);
    } catch (error) {
      this.logger.warn(
        { queue: this.queueName, reason: describeError(error) },
        'BullMQ is closed before it has finished',
      );
    }
    // Not worker.close() before this: a close that hangs cannot be forced afterwards.
    await this.worker.close(true);
  }

  @OnWorkerEvent('failed')
  protected onFailed(job: Job<object> | undefined, error: Error): void {
    const fields = { queue: this.queueName, ...job?.data };
    // Only a job that is not repeated again has an end.
    if (job && !job.finishedOn) {
      const reason = describeError(error);
      this.logger.warn({ ...fields, attempt: job.attemptsMade, reason }, 'job.retried');
      return;
    }
    this.logger.error({ err: error, ...fields }, 'job.failed');
  }

  /** Without a listener, BullMQ would print these errors itself. */
  @OnWorkerEvent('error')
  protected onConnectionError(error: Error): void {
    this.lastError = error;
    // During an outage, every attempt to reconnect fails, and connect-redis.ts has already logged it.
    if (this.isClosing || this.redis.status !== 'ready') return;
    this.logger.warn({ queue: this.queueName, reason: describeError(error) }, 'BullMQ error');
  }
}
