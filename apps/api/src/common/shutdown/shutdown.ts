import { Server } from 'node:http';
import { INestApplicationContext, ShutdownSignal } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { Logger } from 'pino';

// SIGTERM comes from the hosting platform, SIGINT from Ctrl+C.
const SIGNALS = [ShutdownSignal.SIGTERM, ShutdownSignal.SIGINT];

// Longer than the slowest query (10 s), shorter than the time the platform waits before it kills
// the process (30 s, set in the hosting dashboard).
const SHUTDOWN_LIMIT_MS = 15_000;

/**
 * On a stop signal, Nest closes the HTTP server, waits for open requests, closes the stores and
 * exits with code 0. If that takes too long, the process exits with code 1.
 */
export function enableCleanShutdown(app: INestApplicationContext, logger: Logger): void {
  for (const signal of SIGNALS) {
    process.once(signal, () => {
      logger.info({ signal }, 'Shutting down');
      setTimeout(() => {
        logger.error(`Shutdown took longer than ${SHUTDOWN_LIMIT_MS} ms, exiting now`);
        process.exit(1);
      }, SHUTDOWN_LIMIT_MS).unref();
    });
  }
  // Without useProcessExit, Nest would end the process with the signal instead of exit code 0.
  app.enableShutdownHooks(SIGNALS, { useProcessExit: true });
}

/**
 * A closed server refuses new connections but keeps the open ones for more requests, which would
 * delay the shutdown. "Connection: close" tells the client to stop using its connection, and Node
 * closes it after the response. This is decided when the response is sent, not when the request
 * arrives, because the shutdown can begin in between.
 */
export function closeConnectionsOnShutdown(server: Server) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    // Node calls writeHead for every response, also when our code does not.
    const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => Response;
    res.writeHead = (...args: unknown[]) => {
      if (!server.listening) res.setHeader('Connection', 'close');
      return writeHead(...args);
    };
    next();
  };
}
