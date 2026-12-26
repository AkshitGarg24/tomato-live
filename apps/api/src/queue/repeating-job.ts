import { setTimeout as sleep } from 'node:timers/promises';
import { OnWorkerEvent, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { describeError, StartupError } from '../common/errors/startup-error';
import { withTimeout } from '../common/with-timeout';

const START_LIMIT_MS = 10_000;
const RETRY_MS = 5_000;
// Shorter than the limit for the whole shutdown (15 s).
const CLOSE_LIMIT_MS = 5_000;
const KEPT_FAILED_JOBS = 100;

/**
 * A job that runs again and again, once per interval across all workers. The subclass has
 * @Processor() with the name of the queue, and process() with the work.
 */
export abstract class RepeatingJob
  extends WorkerHost
  implements OnApplicationBootstrap, OnModuleDestroy
{
  protected readonly logger = new Logger(this.constructor.name);
  private readonly onReady = () => void this.register();
  private isRegistering = false;
  private isClosing = false;
  private lastError: unknown;

  constructor(
    private readonly queue: Queue,
    /** The shared connection. It must still be open while process() runs. */
    private readonly redis: Redis,
    private readonly intervalMs: number,
  ) {
    super();
    queue.on('error', (error) => this.onConnectionError(error));
  }

  async onApplicationBootstrap(): Promise<void> {
    // The job is stored in Redis. A Redis that restarted without its data has lost it, and the worker
    // does not notice.
    this.redis.on('ready', this.onReady);
    try {
      await withTimeout(this.register(), START_LIMIT_MS);
    } catch (error) {
      const reason = describeError(this.lastError ?? error);
      throw new StartupError(`Cannot register the job ${this.queue.name} (REDIS_URL): ${reason}`);
    }
  }

  /** Here and not later, because the shared connection closes in onApplicationShutdown(). */
  async onModuleDestroy(): Promise<void> {
    this.isClosing = true;
    this.redis.off('ready', this.onReady);
    try {
      // Lets the current run finish. While Redis is down, this would wait forever.
      await withTimeout(this.worker.pause(), CLOSE_LIMIT_MS);
    } catch (error) {
      this.logger.warn(
        { queue: this.queue.name, reason: describeError(error) },
        'BullMQ is closed before it has finished',
      );
    }
    // Not worker.close() before this: a close that hangs cannot be forced afterwards.
    await Promise.all([this.worker.close(true), this.queue.getBackend().close(true)]);
  }

  @OnWorkerEvent('failed')
  protected onFailed(_job: Job | undefined, error: Error): void {
    this.logger.error({ err: error, queue: this.queue.name }, 'job.failed');
  }

  /** Without a listener, BullMQ would print these errors itself. */
  @OnWorkerEvent('error')
  protected onConnectionError(error: Error): void {
    this.lastError = error;
    // During an outage, every attempt to reconnect fails, and connect-redis.ts has already logged it.
    if (this.isClosing || this.redis.status !== 'ready') return;
    this.logger.warn({ queue: this.queue.name, reason: describeError(error) }, 'BullMQ error');
  }

  /** Tries until it works. Registering a job that exists changes nothing. */
  private async register(): Promise<void> {
    if (this.isRegistering) return;
    this.isRegistering = true;
    try {
      while (!this.isClosing && !(await this.tryToRegister())) {
        await sleep(RETRY_MS, undefined, { ref: false });
      }
    } finally {
      this.isRegistering = false;
    }
  }

  private async tryToRegister(): Promise<boolean> {
    const { name } = this.queue;
    try {
      // The fixed id makes it one job, no matter how many workers register it.
      await this.queue.upsertJobScheduler(
        name,
        { every: this.intervalMs },
        { opts: { removeOnComplete: true, removeOnFail: { count: KEPT_FAILED_JOBS } } },
      );
      return true;
    } catch (error) {
      this.lastError = error;
      if (!this.isClosing) {
        this.logger.warn({ queue: name, reason: describeError(error) }, 'job.register_failed');
      }
      return false;
    }
  }
}
