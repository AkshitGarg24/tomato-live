import { InjectQueue, Processor } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { RepeatingJob } from '../../../queue/repeating-job';
import { REDIS } from '../../../redis/connect-redis';
import { OfferResponseService } from '../offer-response.service';
import { OffersService } from '../offers.service';

export const EXPIRED_OFFERS_QUEUE = 'expired-offers';

const INTERVAL_MS = 10_000;
const MAX_OFFERS = 500;

/** Ends offers whose expiry job was missed (master plan §12.7). */
@Injectable()
@Processor(EXPIRED_OFFERS_QUEUE)
export class ExpiredOffersSweeper extends RepeatingJob {
  constructor(
    @InjectQueue(EXPIRED_OFFERS_QUEUE) queue: Queue,
    @Inject(REDIS) redis: Redis,
    private readonly offers: OffersService,
    private readonly offerResponse: OfferResponseService,
  ) {
    super(queue, redis, INTERVAL_MS);
  }

  async process(): Promise<void> {
    const ids = await this.offers.findOverdue(MAX_OFFERS);
    await this.forEach('offer_id', ids, (id) => this.offerResponse.expire(id));
  }
}
