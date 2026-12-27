import { Injectable } from '@nestjs/common';

/** Not settings: only tests replace them. */
@Injectable()
export class TrackingTimes {
  /** Proxies close a connection on which nothing happens. */
  readonly heartbeatMs: number = 15_000;
  /** How long a new stream waits for its turn to read from Postgres. */
  readonly turnWithinMs: number = 5_000;
  /** How often an open stream looks for what it has missed. */
  readonly checkEveryMs: number = 30_000;
  /** After a lost connection to Redis, every stream checks within this time. */
  readonly backWithinMs: number = 5_000;
}
