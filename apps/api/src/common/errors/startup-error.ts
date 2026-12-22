import { types } from 'node:util';

/** A problem that stops the start. Its message is complete: main.ts prints it without a stack trace. */
export class StartupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StartupError';
  }
}

/** A short reason for messages and logs. A refused connection to "localhost" has only a code. */
export function describeError(error: unknown): string {
  if (!types.isNativeError(error)) return String(error);
  if (error.message) return error.message;
  return 'code' in error ? String(error.code) : error.name;
}
