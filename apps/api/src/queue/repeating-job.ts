import { setTimeout as sleep } from 'node:timers/promises';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { describeError, StartupError } from '../common/errors/startup-error';
import { withTimeout } from '../common/with-timeout';
import { KEPT_FAILED_JOBS } from './jobs.service';
import { QueueProcessor } from './queue-processor';

const START_LIMIT_MS = 10_000;
const RETRY_MS = 5_000;

/**
 * A job that runs again and again, once per interval across all workers. The subclass has
 * @Processor() with the name of the queue, and process() with the work.
 */
export abstract class RepeatingJob extends QueueProcessor {
  private readonly onReady = () => void this.register();
  private isRegistering = false;

  constructor(
    private readonly queue: Queue,
    redis: Redis,
    private readonly intervalMs: number,
  ) {
    super(queue.name, redis);
    queue.on('error', (error) => this.onConnectionError(error));
  }

  override async onApplicationBootstrap(): Promise<void> {
    await super.onApplicationBootstrap();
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

  override async onModuleDestroy(): Promise<void> {
    this.redis.off('ready', this.onReady);
    await super.onModuleDestroy();
    await this.queue.getBackend().close(true);
  }

  /**
   * Does the work for one id after the other. A failure is logged and does not stop the others: the next
   * run tries it again. A shutdown ends the run before the next id.
   */
  protected async forEach(
    field: 'order_id' | 'offer_id',
    ids: string[],
    work: (id: string) => Promise<void>,
  ): Promise<void> {
    for (const id of ids) {
      if (this.isClosing) return;
      try {
        await work(id);
      } catch (error) {
        this.logger.warn({ err: error, queue: this.queueName, [field]: id }, 'sweeper.item_failed');
      }
    }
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
