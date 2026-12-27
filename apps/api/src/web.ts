import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express, { type Request, type Response } from 'express';

// The same from src and from dist.
const WEB_FOLDER = join(__dirname, '../../web/dist');
const PAGES = ['/', '/ops'];

/** Rules for the browser. Map tiles come from OpenStreetMap, and the map library starts a worker. */
export const HELMET_OPTIONS = {
  contentSecurityPolicy: {
    directives: {
      'connect-src': ["'self'", 'https://tile.openstreetmap.org'],
      'img-src': ["'self'", 'data:', 'blob:', 'https://tile.openstreetmap.org'],
      'worker-src': ["'self'", 'blob:'],
    },
  },
  // OpenStreetMap refuses requests that do not say which site they come from.
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' as const },
};

/** Serves the dashboard, if it was built. Other URLs are not touched, so a ping reads no file. */
export function serveWeb(app: NestExpressApplication, folder = WEB_FOLDER): void {
  if (!existsSync(folder)) return;
  // The name of each file contains a hash of its content, so a browser never needs to ask again.
  app.use(
    '/assets',
    express.static(join(folder, 'assets'), { immutable: true, maxAge: '1y', index: false }),
  );
  app
    .getHttpAdapter()
    .getInstance()
    .get(PAGES, (_: Request, res: Response) => {
      res.set('Cache-Control', 'no-cache');
      res.sendFile('index.html', { root: folder });
    });
}
