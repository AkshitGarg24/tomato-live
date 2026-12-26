import { Inject, Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { EXPIRE_OFFER_QUEUE, type ExpireOfferJob } from '../../../queue/jobs.service';
import { JobProcessor, QueueProcessor } from '../../../queue/queue-processor';
import { REDIS } from '../../../redis/connect-redis';
import { OfferResponseService } from '../offer-response.service';

const CONCURRENCY = 10;

@Injectable()
@JobProcessor(EXPIRE_OFFER_QUEUE)
export class ExpiryProcessor extends QueueProcessor {
  constructor(
    @Inject(REDIS) redis: Redis,
    private readonly offerResponse: OfferResponseService,
  ) {
    super(EXPIRE_OFFER_QUEUE, redis, CONCURRENCY);
  }

  async process({ data }: Job<ExpireOfferJob>): Promise<void> {
    await this.offerResponse.expire(data.offer_id);
  }
}
