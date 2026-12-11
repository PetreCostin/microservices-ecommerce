import { CircuitBreaker, CircuitOpenError } from './circuitBreaker.js';
import { HttpError } from './service.js';

export interface ClientOptions {
  name: string;
  baseUrl: string;
  timeoutMs?: number;
  retries?: number;
  backoffMs?: number;
  breaker?: CircuitBreaker;
}

export interface RequestOptions {
  body?: unknown;
  requestId?: string;
  /** Only retry requests that are safe to repeat (GET, or idempotent by design). */
  retryable?: boolean;
}

class RetryableError extends Error {}

/**
 * Service-to-service HTTP client with a timeout per attempt, retries with
 * exponential backoff, a circuit breaker and request-id propagation.
 * 4xx answers are returned to the caller. Network errors and 5xx after the
 * last retry become 503s, so the failure is clear to the end user.
 */
export function createClient(options: ClientOptions) {
  const { name, baseUrl, timeoutMs = 2000, retries = 2, backoffMs = 100 } = options;
  const breaker = options.breaker ?? new CircuitBreaker(name);

  async function attempt(method: string, path: string, opts: RequestOptions) {
    let res: Response;
    try {
      res = await fetch(baseUrl + path, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(opts.requestId ? { 'x-request-id': opts.requestId } : {}),
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new RetryableError(`${name} unreachable: ${(err as Error).message}`);
    }
    if (res.status >= 500) throw new RetryableError(`${name} answered ${res.status}`);
    const text = await res.text();
    return { status: res.status, data: text ? (JSON.parse(text) as unknown) : undefined };
  }

  async function request<T = unknown>(method: string, path: string, opts: RequestOptions = {}) {
    const maxAttempts = opts.retryable === false ? 1 : retries + 1;
    try {
      return await breaker.call(async () => {
        let lastError: unknown;
        for (let i = 0; i < maxAttempts; i++) {
          if (i > 0) await new Promise((r) => setTimeout(r, backoffMs * 2 ** (i - 1)));
          try {
            return (await attempt(method, path, opts)) as { status: number; data: T };
          } catch (err) {
            lastError = err;
          }
        }
        throw lastError;
      });
    } catch (err) {
      if (err instanceof CircuitOpenError) {
        throw new HttpError(503, `${name} is temporarily unavailable (circuit open)`);
      }
      throw new HttpError(503, `${name} is unavailable`, { reason: (err as Error).message });
    }
  }

  return {
    breaker,
    get: <T>(path: string, opts?: RequestOptions) => request<T>('GET', path, opts),
    post: <T>(path: string, opts?: RequestOptions) => request<T>('POST', path, opts),
    delete: <T>(path: string, opts?: RequestOptions) => request<T>('DELETE', path, opts),
  };
}

export type ServiceClient = ReturnType<typeof createClient>;
