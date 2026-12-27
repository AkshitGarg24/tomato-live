import type { Request } from 'express';

/** The name of the Express setting that allows the header below. */
export const BEHIND_PROXY = 'behind railway proxy';

/**
 * The address of the client. Behind Railway, every connection comes from its proxy, which replaces
 * X-Real-IP in each request. Elsewhere, a client could invent this header.
 */
export function clientAddress(req: Request): string {
  const header = req.app.enabled(BEHIND_PROXY) ? req.get('X-Real-IP') : undefined;
  return header ?? req.ip ?? 'unknown';
}
