import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { describeError } from '../common/errors/startup-error';
import { withTimeout } from '../common/with-timeout';
import { DATABASE, type Database } from '../database/connect-database';
import { REDIS } from '../redis/connect-redis';
import { StoreChecks, StoreStatus } from './health-response.dto';

export const CHECK_TIMEOUT_MS = 2_000;

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async checkStores(): Promise<StoreChecks> {
    const [postgres, redis] = await Promise.all([
      this.check('postgres', this.database.$client.query('SELECT 1')),
      this.check('redis', this.redis.ping()),
    ]);
    return { postgres, redis };
  }

  private async check(store: string, answer: Promise<unknown>): Promise<StoreStatus> {
    try {
      await withTimeout(answer, CHECK_TIMEOUT_MS);
      return 'up';
    } catch (error) {
      // Only logged: the response is public.
      this.logger.warn(`Readiness check failed for ${store}: ${describeError(error)}`);
      return 'down';
    }
  }
}
