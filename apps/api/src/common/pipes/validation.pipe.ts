import { ValidationError, ValidationPipe } from '@nestjs/common';
import { AppException } from '../errors/app.exception';

/** A body with thousands of invalid items must not produce a response of several megabytes. */
export const MAX_LISTED_PROBLEMS = 50;

interface FieldProblem {
  field: string;
  issue: string;
}

/** Checks all input against its DTO. Unknown fields are removed, not rejected (D14). */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: false,
    transform: true,
    exceptionFactory: (errors) =>
      new AppException('VALIDATION_FAILED', 'Request validation failed.', {
        fields: errors.flatMap((error) => toProblems(error)).slice(0, MAX_LISTED_PROBLEMS),
      }),
  });
}

function toProblems(error: ValidationError, parentPath = ''): FieldProblem[] {
  const field = joinPath(parentPath, error.property);
  const own = Object.values(error.constraints ?? {}).map((message) => ({
    field,
    issue: withoutPropertyName(message, error.property),
  }));
  const nested = (error.children ?? []).flatMap((child) => toProblems(child, field));
  return [...own, ...nested];
}

// The items of a list have their position as property name: items + 0 → items[0].
function joinPath(parentPath: string, property: string): string {
  if (!parentPath) return property;
  return /^\d+$/.test(property) ? `${parentPath}[${property}]` : `${parentPath}.${property}`;
}

// "quantity must be a positive number" → "must be a positive number"
function withoutPropertyName(message: string, property: string): string {
  return message.startsWith(`${property} `) ? message.slice(property.length + 1) : message;
}
