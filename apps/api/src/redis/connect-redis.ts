import { Redis } from 'ioredis';
import { Logger } from 'pino';
import { describeError, StartupError } from '../common/errors/startup-error';
import { withTimeout } from '../common/with-timeout';

/** Injection token: constructor(@Inject(REDIS) private readonly redis: Redis). */
export const REDIS = Symbol('REDIS');

const CONNECT_TIMEOUT_MS = 5_000;
// A request must fail, not wait forever, when Redis stops answering.
const COMMAND_TIMEOUT_MS = 5_000;

/** Connects once, or throws a StartupError that names the variable but never its value. */
export async function connectRedis(url: string, logger: Logger): Promise<Redis> {
  let redis: Redis | undefined;
  let lastError: unknown;

  try {
    redis = new Redis(url, {
      lazyConnect: true,
      // IPv4 and IPv6: Railway's private network can use either.
      family: 0,
      connectTimeout: CONNECT_TIMEOUT_MS,
      commandTimeout: COMMAND_TIMEOUT_MS,
      // While Redis is down, commands fail at once. A waiting command would be sent after the
      // reconnect, even if its caller already got a timeout error.
      enableOfflineQueue: false,
      // The same for a command that was sent but not answered when the connection was lost. Sent
      // again later, an old position could overwrite a newer one.
      autoResendUnfulfilledCommands: false,
    });
    redis.on('error', (error) => (lastError = error));
    redis.on('ready', () => (lastError = undefined));

    await withTimeout(redis.connect(), CONNECT_TIMEOUT_MS);
    logServer(await redis.info(), logger);
  } catch (error) {
    // Otherwise ioredis keeps trying in the background.
    redis?.disconnect();
    // connect() only says "Connection is closed."; the reason is in the error event. The original
    // error is not attached, because it can contain the URL with the password.
    const reason = describeError(lastError ?? error);
    throw new StartupError(`Cannot connect to Redis (REDIS_URL): ${reason}`);
  }

  // One line when the connection is lost and one when it is back, not one for every attempt.
  let lost = false;
  redis.on('reconnecting', () => {
    if (lost) return;
    lost = true;
    logger.warn({ reason: lastError && describeError(lastError) }, 'Redis connection lost');
  });
  redis.on('ready', () => {
    lost = false;
    logger.info('Redis connection is back');
  });
  return redis;
}

// INFO contains both values. Managed Redis services often block CONFIG GET.
function logServer(info: string, logger: Logger): void {
  const version = /^redis_version:(\S+)/m.exec(info)?.[1];
  const policy = /^maxmemory_policy:(\S+)/m.exec(info)?.[1];

  logger.info({ version, maxmemory_policy: policy }, 'Connected to Redis');
  if (policy !== 'noeviction') {
    logger.warn(
      { maxmemory_policy: policy },
      'Redis must use maxmemory-policy noeviction, otherwise it can delete queued jobs',
    );
  }
}
