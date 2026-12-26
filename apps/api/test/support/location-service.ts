import type { Redis } from 'ioredis';
import { AppConfig } from '../../src/common/config/app-config';
import { LocationService } from '../../src/modules/location/location.service';
import { JobsService } from '../../src/queue/jobs.service';

/** The service with the default settings, without starting an app. */
export function createLocationService(redis: Redis): LocationService {
  const config = new AppConfig();
  return new LocationService(redis, config, new JobsService(redis, config));
}
