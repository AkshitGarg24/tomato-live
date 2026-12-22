import { createHash } from 'node:crypto';
import { Logger } from 'pino';
import { AppConfig } from './config/app-config';

/**
 * One line that shows which settings reached this process. The hash proves that the webhook secret
 * is the right one without printing it.
 */
export function logStartupLine(config: AppConfig, logger: Logger): void {
  logger.info(
    {
      role: config.PROCESS_ROLE,
      eval_hooks_enabled: config.EVAL_HOOKS_ENABLED,
      webhook_secret_sha256: createHash('sha256')
        .update(config.WEBHOOK_SECRET)
        .digest('hex')
        .slice(0, 8),
    },
    'Process started',
  );
}
