import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { Request, Response } from 'express';
import { isDatabaseUnavailable } from '../../database/unavailable';
import { AppException } from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';
import { ErrorResponse } from '../errors/error-response.dto';

/**
 * Codes for errors raised by Nest, Express or a library. Our own code throws AppException, also for
 * a missing record, so any other 404 means that the URL does not exist.
 */
const CODE_BY_STATUS: Partial<Record<number, ErrorCode>> = {
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'ROUTE_NOT_FOUND',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
};

/** Turns everything that is thrown into the one error format (master plan §10.2). */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const error = toAppException(exception, req);
    const status = error.getStatus();

    // The request logger adds this error, with its stack, to the request's log line.
    if (status >= 500) {
      res.err = exception instanceof Error ? exception : new Error(String(exception));
    }

    // Part of the response, such as an SSE stream, was already sent. Closing the connection shows
    // the client that the rest is missing; a normal end would look like a complete response.
    if (res.headersSent) {
      res.destroy();
      return;
    }

    const body: ErrorResponse = {
      error: {
        code: error.code,
        message: error.message,
        details: error.details,
        request_id: req.id as string,
        timestamp: new Date().toISOString(),
      },
    };
    res.status(status).json(body);
  }
}

function toAppException(exception: unknown, req: Request): AppException {
  if (exception instanceof AppException) return exception;
  if (isDatabaseUnavailable(exception)) {
    return new AppException(
      'SERVICE_UNAVAILABLE',
      'The database is busy or not reachable. Nothing was saved, so you can try again.',
    );
  }

  const status = clientErrorStatus(exception);
  if (status === undefined) {
    return new AppException('INTERNAL_ERROR', 'Something went wrong on our side.');
  }

  const code = CODE_BY_STATUS[status] ?? 'VALIDATION_FAILED';
  const message =
    code === 'ROUTE_NOT_FOUND'
      ? `Route ${req.method} ${req.path} does not exist.`
      : (exception as Error).message;
  return new AppException(code, message);
}

/** The 4xx status of an error whose message is meant for the client, or undefined. */
function clientErrorStatus(exception: unknown): number | undefined {
  let status: unknown;
  if (exception instanceof HttpException) {
    status = exception.getStatus();
  } else if (exception instanceof Error && 'expose' in exception && exception.expose === true) {
    // Express middleware, such as the body parser, marks these errors with "expose".
    status = 'statusCode' in exception ? exception.statusCode : undefined;
  }
  return typeof status === 'number' && status >= 400 && status < 500 ? status : undefined;
}
