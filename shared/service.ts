import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import express, { type ErrorRequestHandler, type Express } from 'express';
import { ZodError } from 'zod';
import { createLogger, type Logger } from './logger.js';

declare global {
  namespace Express {
    interface Request {
      id: string;
    }
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/**
 * Express app with the cross-cutting concerns every service needs:
 * request-id propagation, JSON parsing, access logs and /health.
 */
export function createService(name: string): { app: Express; log: Logger } {
  const log = createLogger(name);
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    req.id = req.get('x-request-id') ?? randomUUID();
    res.set('X-Request-Id', req.id);
    const start = performance.now();
    res.on('finish', () =>
      log.info('request', {
        requestId: req.id,
        method: req.method,
        path: req.originalUrl,
        status: res.statusCode,
        ms: Math.round(performance.now() - start),
      }),
    );
    next();
  });
  app.use(express.json({ limit: '50kb' }));
  app.get('/health', (_req, res) => res.json({ status: 'ok', service: name }));

  return { app, log };
}

/** Adds 404 and error handlers. Call after all routes are registered. */
export function finalize(app: Express, log: Logger): Express {
  app.use((req, _res, next) => next(new HttpError(404, `No route for ${req.method} ${req.path}`)));

  const handler: ErrorRequestHandler = (err, req, res, _next) => {
    if (err instanceof ZodError) {
      res.status(400).json({ error: 'Validation failed', details: err.issues, requestId: req.id });
      return;
    }
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message, details: err.details, requestId: req.id });
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Malformed JSON', requestId: req.id });
      return;
    }
    log.error('unhandled error', { requestId: req.id, error: String(err?.stack ?? err) });
    res.status(500).json({ error: 'Internal server error', requestId: req.id });
  };
  app.use(handler);
  return app;
}

/** Starts listening and resolves with the actual port (0 = random, handy in tests). */
export function listen(app: Express, port: number): Promise<{ server: Server; port: number; url: string }> {
  return new Promise((resolve) => {
    const server = app.listen(port, () => {
      const address = server.address();
      const actual = typeof address === 'object' && address ? address.port : port;
      resolve({ server, port: actual, url: `http://127.0.0.1:${actual}` });
    });
  });
}
