import { Param, ParseUUIDPipe } from '@nestjs/common';
import { AppException } from '../errors/app.exception';

const toLowerCase = { transform: (id: string) => id.toLowerCase() };

/**
 * An id from the URL. A malformed id gets a 400 instead of a database error. The result is in
 * lowercase, as Postgres returns ids, so that it can be compared with the ids in a token.
 */
export function IdParam(name = 'id'): ParameterDecorator {
  const exceptionFactory = () =>
    new AppException('VALIDATION_FAILED', 'Request validation failed.', {
      fields: [{ field: name, issue: 'must be a UUID' }],
    });
  return Param(name, new ParseUUIDPipe({ exceptionFactory }), toLowerCase);
}
