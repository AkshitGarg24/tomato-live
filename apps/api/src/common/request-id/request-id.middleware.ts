import { randomUUID } from 'node:crypto';
import { NextFunction, Request, Response } from 'express';

export const REQUEST_ID_HEADER = 'X-Request-Id';

// Anything else could put misleading text into the logs.
const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;

/** Gives every request an id: the client's own if it is safe, otherwise a new UUID. */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const received = req.get(REQUEST_ID_HEADER);
  const id = received && SAFE_ID.test(received) ? received : randomUUID();

  req.id = id;
  res.setHeader(REQUEST_ID_HEADER, id);
  next();
}
