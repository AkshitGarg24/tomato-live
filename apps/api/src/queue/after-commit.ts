import { withTimeout } from '../common/with-timeout';

// A request waits for this, so it must be short.
const LIMIT_MS = 1_000;

/**
 * Waits for the work that follows a commit: jobs and messages. All steps have already started, and
 * share one limit. Each step logs its own failure, also after the limit. Never throws, because the
 * change is already saved.
 */
export async function afterCommit(steps: Promise<void>[]): Promise<void> {
  try {
    await withTimeout(Promise.allSettled(steps), LIMIT_MS);
  } catch {
    // Too slow. The steps go on without the caller.
  }
}
