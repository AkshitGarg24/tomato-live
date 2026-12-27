import { Injectable } from '@nestjs/common';
import { collectDefaultMetrics, Histogram, Registry } from '@prometheus-io/client';
import { NextFunction, Request, Response } from 'express';

// The route that Nest's own middleware sets for a URL that no controller handles.
const NEST_CATCH_ALL = '/{*splat}';

/** The metrics of this process. */
@Injectable()
export class HttpMetrics {
  // Not the library's global registry, which would refuse a second app in the same process (tests).
  readonly registry = new Registry();

  private readonly duration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'Duration of HTTP requests by method, route template and status',
    labelNames: ['method', 'route', 'status'],
    registers: [this.registry],
  });

  constructor() {
    collectDefaultMetrics({ register: this.registry });
  }

  /** Middleware that measures every request, except streams, until its response is sent or the connection is lost. */
  readonly measure = (req: Request, res: Response, next: NextFunction): void => {
    const stopTimer = this.duration.startTimer();
    // Not "finish", which never comes when the client gives up. Those are often the slowest requests.
    res.once('close', () => {
      // A stream stays open for minutes, and would look like a slow request.
      if (String(res.getHeader('Content-Type')).startsWith('text/event-stream')) return;
      const status = res.writableFinished ? res.statusCode : 'aborted';
      stopTimer({ method: req.method, route: routeTemplate(req), status });
    });
    next();
  };
}

/**
 * Such as /api/orders/:id. Never the real URL: every new label value takes memory until the process
 * ends. A request that was refused before routing, such as one with invalid JSON, has no route.
 */
function routeTemplate(req: Request): string {
  const route = (req.route as { path: string } | undefined)?.path;
  return !route || route === NEST_CATCH_ALL ? 'unmatched' : route;
}
