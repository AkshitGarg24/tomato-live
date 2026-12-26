import { Inject, Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { MATCH_RIDER_QUEUE, type MatchRiderJob } from '../../../queue/jobs.service';
import { JobProcessor, QueueProcessor } from '../../../queue/queue-processor';
import { REDIS } from '../../../redis/connect-redis';
import { MatcherService } from '../matcher.service';

const CONCURRENCY = 10;

@Injectable()
@JobProcessor(MATCH_RIDER_QUEUE)
export class MatcherProcessor extends QueueProcessor {
  constructor(
    @Inject(REDIS) redis: Redis,
    private readonly matcher: MatcherService,
  ) {
    super(MATCH_RIDER_QUEUE, redis, CONCURRENCY);
  }

  async process({ data }: Job<MatchRiderJob>): Promise<void> {
    await this.matcher.match(data.rider_id);
  }
}
