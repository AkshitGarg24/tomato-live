import { Inject, Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { AppConfig } from '../../../common/config/app-config';
import { DISPATCH_QUEUE, type DispatchJob } from '../../../queue/jobs.service';
import { JobProcessor, QueueProcessor } from '../../../queue/queue-processor';
import { REDIS } from '../../../redis/connect-redis';
import { DispatchService } from '../dispatch.service';

@Injectable()
@JobProcessor(DISPATCH_QUEUE)
export class DispatchProcessor extends QueueProcessor {
  constructor(
    @Inject(REDIS) redis: Redis,
    { WORKER_CONCURRENCY }: AppConfig,
    private readonly dispatch: DispatchService,
  ) {
    super(DISPATCH_QUEUE, redis, WORKER_CONCURRENCY);
  }

  async process({ data }: Job<DispatchJob>): Promise<void> {
    await this.dispatch.dispatch(data.order_id);
  }
}
