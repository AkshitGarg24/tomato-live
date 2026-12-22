import { Request, Response } from 'express';
import { DestinationStream, Logger, pino, stdTimeFunctions } from 'pino';
import { HttpLogger, pinoHttp } from 'pino-http';

// Requests are logged without headers, so these only matter if code logs such an object by mistake.
const SECRET_FIELDS = [
  'authorization',
  'access_token',
  'headers.authorization',
  'req.headers.authorization',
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
  };
}
