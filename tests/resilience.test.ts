import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { CircuitBreaker, CircuitOpenError } from '../shared/circuitBreaker.js';
import { createClient } from '../shared/httpClient.js';
import { HttpError, listen } from '../shared/service.js';
import type { Server } from 'node:http';

describe('CircuitBreaker', () => {
  const fail = () => Promise.reject(new Error('boom'));
  const ok = () => Promise.resolve('ok');

  it('opens after N failures, then fails fast', async () => {
    const breaker = new CircuitBreaker('test', { failureThreshold: 2 });
    await expect(breaker.call(fail)).rejects.toThrow('boom');
    await expect(breaker.call(fail)).rejects.toThrow('boom');
    expect(breaker.getState()).toBe('open');
    await expect(breaker.call(ok)).rejects.toBeInstanceOf(CircuitOpenError);
  });

  it('half-opens after the timeout and closes on success', async () => {
    let now = 0;
    const breaker = new CircuitBreaker('test', { failureThreshold: 1, resetTimeoutMs: 1000, now: () => now });
    await expect(breaker.call(fail)).rejects.toThrow();
    now = 1000;
    expect(breaker.getState()).toBe('half-open');
    await expect(breaker.call(ok)).resolves.toBe('ok');
    expect(breaker.getState()).toBe('closed');
  });

  it('re-opens if the trial call fails', async () => {
    let now = 0;
    const breaker = new CircuitBreaker('test', { failureThreshold: 3, resetTimeoutMs: 1000, now: () => now });
    for (let i = 0; i < 3; i++) await expect(breaker.call(fail)).rejects.toThrow();
    now = 1000;
    await expect(breaker.call(fail)).rejects.toThrow('boom');
    expect(breaker.getState()).toBe('open');
  });

  it('resets the failure count after a success', async () => {
    const breaker = new CircuitBreaker('test', { failureThreshold: 2 });
    await expect(breaker.call(fail)).rejects.toThrow();
    await breaker.call(ok);
    await expect(breaker.call(fail)).rejects.toThrow();
    expect(breaker.getState()).toBe('closed');
  });
});

describe('service HTTP client', () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  async function flakyServer(responses: number[]) {
    let calls = 0;
    const app = express();
    app.all('/{*path}', (_req, res) => {
      const status = responses[Math.min(calls++, responses.length - 1)]!;
      res.status(status).json({ status });
    });
    const started = await listen(app, 0);
    server = started.server;
    return { url: started.url, calls: () => calls };
  }

  it('retries 5xx answers and succeeds', async () => {
    const upstream = await flakyServer([500, 503, 200]);
    const client = createClient({ name: 'flaky', baseUrl: upstream.url, retries: 2, backoffMs: 1 });
    const res = await client.get('/x');
    expect(res.status).toBe(200);
    expect(upstream.calls()).toBe(3);
  });

  it('does not retry 4xx answers', async () => {
    const upstream = await flakyServer([404]);
    const client = createClient({ name: 'svc', baseUrl: upstream.url, retries: 3, backoffMs: 1 });
    expect((await client.get('/x')).status).toBe(404);
    expect(upstream.calls()).toBe(1);
  });

  it('does not retry non-retryable requests', async () => {
    const upstream = await flakyServer([500, 200]);
    const client = createClient({ name: 'svc', baseUrl: upstream.url, retries: 3, backoffMs: 1 });
    await expect(client.post('/x', { retryable: false })).rejects.toBeInstanceOf(HttpError);
    expect(upstream.calls()).toBe(1);
  });

  it('turns an unreachable service into a 503 and then fails fast', async () => {
    const breaker = new CircuitBreaker('dead', { failureThreshold: 2, resetTimeoutMs: 60_000 });
    const client = createClient({ name: 'dead', baseUrl: 'http://127.0.0.1:1', retries: 0, breaker });

    for (let i = 0; i < 2; i++) {
      await expect(client.get('/x')).rejects.toMatchObject({ status: 503 });
    }
    await expect(client.get('/x')).rejects.toThrow(/circuit open/);
  });
});
