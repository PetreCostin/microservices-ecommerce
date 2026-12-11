import { rateLimit } from 'express-rate-limit';
import type { RequestHandler } from 'express';
import { HttpError, createService, finalize } from '../../shared/service.js';

export interface GatewayOptions {
  services: Record<string, string>; // name -> base URL
  apiKeys: string[];
  rateLimitPerMinute?: number;
  timeoutMs?: number;
}

/**
 * API gateway: the only public entry point. It handles auth, rate limiting
 * and request-id assignment in one place, then proxies
 *   /api/<service>/<path>  ->  <service base url>/<path>
 */
export function createGatewayApp(options: GatewayOptions) {
  const { app, log } = createService('gateway');
  const timeoutMs = options.timeoutMs ?? 5000;

  if (options.rateLimitPerMinute) {
    app.use(
      '/api',
      rateLimit({
        windowMs: 60_000,
        limit: options.rateLimitPerMinute,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        handler: (_req, res) => {
          res.status(429).json({ error: 'Too many requests' });
        },
      }),
    );
  }

  // Reading the catalog is public. Everything else needs an API key.
  const auth: RequestHandler = (req, _res, next) => {
    const isPublicRead = req.method === 'GET' && req.path.startsWith('/catalog/');
    if (isPublicRead || options.apiKeys.includes(req.get('x-api-key') ?? '')) return next();
    next(new HttpError(401, 'Missing or invalid X-API-Key'));
  };

  const proxy: RequestHandler = async (req, res, next) => {
    const [, service, ...rest] = req.path.split('/');
    const base = service ? options.services[service] : undefined;
    if (!base || service === 'inventory') {
      return next(new HttpError(404, `Unknown service "${service}"`)); // inventory is internal-only
    }

    const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    const target = `${base}/${rest.join('/')}${query}`;
    try {
      const upstream = await fetch(target, {
        method: req.method,
        headers: { 'content-type': 'application/json', 'x-request-id': req.id },
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(req.body ?? {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
      res.status(upstream.status);
      const location = upstream.headers.get('location');
      if (location) res.set('Location', `/api/${service}${location}`);
      const body = await upstream.text();
      if (body) res.type('application/json').send(body);
      else res.end();
    } catch (err) {
      log.warn('upstream failed', { requestId: req.id, service, error: (err as Error).message });
      next(new HttpError(502, `${service} is unreachable`));
    }
  };

  app.use('/api', auth, proxy);

  // Aggregated health: the gateway reports which downstream services are up.
  app.get('/health/all', async (_req, res) => {
    const checks = await Promise.all(
      Object.entries(options.services).map(async ([name, url]) => {
        try {
          const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1000) });
          return [name, r.ok ? 'up' : 'down'] as const;
        } catch {
          return [name, 'down'] as const;
        }
      }),
    );
    const services = Object.fromEntries(checks);
    const healthy = checks.every(([, s]) => s === 'up');
    res.status(healthy ? 200 : 503).json({ status: healthy ? 'ok' : 'degraded', services });
  });

  return finalize(app, log);
}
