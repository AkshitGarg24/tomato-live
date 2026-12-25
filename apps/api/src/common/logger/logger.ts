import { DrizzleQueryError } from 'drizzle-orm/errors';
import { Request, Response } from 'express';
import { DestinationStream, LogFn, Logger, pino, stdTimeFunctions } from 'pino';
import { HttpLogger, pinoHttp } from 'pino-http';

// Requests are logged without headers, so these only matter if code logs such an object by mistake.
const SECRET_FIELDS = [
  'authorization',
  'access_token',
  'headers.authorization',
  'req.headers.authorization',
  'token',
  'password',
  'passwordHash',
  'password_hash',
];

/** The one logger of the process. It writes JSON lines to stdout, or to the given destination. */
export function createLogger(destination?: DestinationStream): Logger {
  const options = {
    level: 'info',
    // The hosting platform (Railway) reads "message" and a text "level".
    messageKey: 'message',
    formatters: { level: (label: string) => ({ level: label }) },
    timestamp: stdTimeFunctions.isoTime,
    base: null,
    redact: SECRET_FIELDS,
    hooks: { logMethod: hideQueryValues },
  };
  return destination ? pino(options, destination) : pino(options);
}

/** Middleware that writes one line per request when its response ends. */
export function httpLogger(logger: Logger): HttpLogger<Request, Response> {
  return pinoHttp<Request, Response>({
    logger,
    // Lines written during a request carry only its id, not the whole request and response.
    quietReqLogger: true,
    quietResLogger: true,
    customAttributeKeys: { reqId: 'request_id' },
    // A crash after the response has started keeps its status, such as 200, but sets res.err.
    customLogLevel: (_req, res) => (res.statusCode >= 500 || res.err ? 'error' : 'info'),
    customSuccessObject: (req, res, value: { responseTime: number }) =>
      requestFields(req, res, value.responseTime),
    customErrorObject: (req, res, err, value: { responseTime: number }) => ({
      ...requestFields(req, res, value.responseTime),
      err,
    }),
  });
}

function requestFields(req: Request, res: Response, durationMs: number) {
  return {
    method: req.method,
    // Without the query string, which could contain a token.
    path: req.originalUrl.split('?')[0],
    status: res.statusCode,
    duration_ms: durationMs,
    // Both are missing when the request had no valid token.
    user_id: req.user?.id,
    role: req.user?.role,
  };
}

// Deeper causes are not logged. This also ends the search when causes form a circle.
const MAX_CAUSES = 5;

/**
 * Drizzle puts all values of a failed query into its error, such as an email and a password hash.
 * This runs before every log call and leaves only the SQL text, the reason from Postgres and the
 * stack. A serializer is not enough: pino also uses the error's message as the text of the line.
 * An error must be logged directly or as "err"; under any other name it is not cleaned.
 */
function hideQueryValues(this: Logger, args: Parameters<LogFn>, method: LogFn): void {
  const [first, ...rest] = args as unknown[];
  const safe =
    first && typeof first === 'object' && 'err' in first
      ? { ...first, err: withoutValues(first.err) }
      : withoutValues(first);
  method.apply(this, [safe, ...rest] as Parameters<LogFn>);
}

/** Returns the same value if neither it nor one of its causes is a failed query. */
function withoutValues(error: unknown, depth = 0): unknown {
  if (!(error instanceof Error)) return error;

  const cause = depth < MAX_CAUSES ? withoutValues(error.cause, depth + 1) : undefined;
  if (error instanceof DrizzleQueryError) {
    const safe = new Error(`Failed query: ${error.query}`, { cause });
    // The stack begins with the message.
    safe.stack = error.stack?.replace(error.message, () => safe.message);
    return safe;
  }
  if (cause === error.cause) return error;

  // A copy, because the caller may still use the original.
  const copy = Object.assign(new Error(error.message), error, { cause });
  copy.stack = error.stack;
  return copy;
}
