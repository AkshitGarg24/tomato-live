import { NextFunction, Request, Response } from 'express';
import { AppException } from '../errors/app.exception';

/**
 * Runs right after the JSON parser. Nest would turn a parse error into a general 400 exception
 * with the parser's own message, so it is recognised here by its type.
 */
export function jsonParseError(
  error: unknown,
  _req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const isParseError =
    error instanceof Error && 'type' in error && error.type === 'entity.parse.failed';

  next(
    isParseError ? new AppException('VALIDATION_FAILED', 'Request body is not valid JSON.') : error,
  );
}
