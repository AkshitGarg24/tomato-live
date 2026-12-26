import { InjectQueue, Processor } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { RepeatingJob } from '../../queue/repeating-job';
import { REDIS } from '../../redis/connect-redis';
import { LocationService } from './location.service';

export const OFFLINE_RIDERS_QUEUE = 'offline-riders';

const INTERVAL_MS = 5_000;
const MAX_LOGGED_IDS = 20;

/** Takes riders offline who stopped sending their location (master plan §13.2). */
@Injectable()
@Processor(OFFLINE_RIDERS_QUEUE)
export class OfflineSweeper extends RepeatingJob {
  constructor(
    @InjectQueue(OFFLINE_RIDERS_QUEUE) queue: Queue,
    @Inject(REDIS) redis: Redis,
    private readonly location: LocationService,
  ) {
    super(queue, redis, INTERVAL_MS);
  }

  async process(): Promise<void> {
    const ids = await this.location.removeSilent();
    if (ids.length === 0) return;
    this.logger.log(
      { count: ids.length, rider_ids: ids.slice(0, MAX_LOGGED_IDS) },
      'riders.offline',
    );
  }
}
