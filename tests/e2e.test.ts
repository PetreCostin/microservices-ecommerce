import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCatalogApp } from '../services/catalog/app.js';
import { createGatewayApp } from '../services/gateway/app.js';
import { createInventoryApp } from '../services/inventory/app.js';
import { createOrdersApp } from '../services/orders/app.js';
import { CircuitBreaker } from '../shared/circuitBreaker.js';
import { createClient } from '../shared/httpClient.js';
import { listen } from '../shared/service.js';

const API_KEY = 'test-key';
let servers: Server[] = [];
let gateway: string;
let urls: Record<string, string>;

/** Starts all four services on random ports, wired together like in production. */
async function startSystem() {
  const catalog = await listen(createCatalogApp(), 0);
  const inventory = await listen(createInventoryApp({ 'kb-01': 5, 'ms-01': 10, 'mn-27': 1 }), 0);
  const orders = await listen(
    createOrdersApp({
      catalog: createClient({
        name: 'catalog',
        baseUrl: catalog.url,
        retries: 1,
        backoffMs: 1,
        breaker: new CircuitBreaker('catalog', { failureThreshold: 2, resetTimeoutMs: 60_000 }),
      }),
      inventory: createClient({ name: 'inventory', baseUrl: inventory.url, retries: 1, backoffMs: 1 }),
    }),
    0,
  );
  const gw = await listen(
    createGatewayApp({
      services: { catalog: catalog.url, inventory: inventory.url, orders: orders.url },
      apiKeys: [API_KEY],
    }),
    0,
  );
  servers = [catalog.server, inventory.server, orders.server, gw.server];
  gateway = gw.url;
  urls = { catalog: catalog.url, inventory: inventory.url, orders: orders.url };
  return { catalog, inventory, orders };
}

const api = (path: string, init: RequestInit & { json?: unknown } = {}) =>
  fetch(gateway + path, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-api-key': API_KEY, ...(init.headers ?? {}) },
    body: init.json === undefined ? init.body : JSON.stringify(init.json),
  });

const placeOrder = (items: { productId: string; quantity: number }[]) =>
  api('/api/orders/orders', { method: 'POST', json: { customerId: 'cust-1', items } });

const stockOf = async (productId: string) =>
  ((await (await fetch(`${urls.inventory}/stock/${productId}`)).json()) as { available: number }).available;

beforeEach(startSystem);
afterEach(() => {
  servers.forEach((s) => s.closeAllConnections?.());
  servers.forEach((s) => s.close());
});

describe('end-to-end through the gateway', () => {
  it('lists the catalog publicly', async () => {
    const res = await fetch(`${gateway}/api/catalog/products?category=peripherals`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { id: string }[] };
    expect(body.data.map((p) => p.id)).toEqual(['kb-01', 'ms-01']);
  });

  it('requires an API key for orders', async () => {
    const res = await fetch(`${gateway}/api/orders/orders`, { method: 'POST' });
    expect(res.status).toBe(401);
  });

  it('places an order with server-side prices and reserves stock', async () => {
    const res = await placeOrder([
      { productId: 'kb-01', quantity: 2 },
      { productId: 'ms-01', quantity: 1 },
      { productId: 'kb-01', quantity: 1 }, // duplicate line gets merged
    ]);
    expect(res.status).toBe(201);
    expect(res.headers.get('location')).toMatch(/^\/api\/orders\/orders\//);

    const order = (await res.json()) as { id: string; totalCents: number; items: unknown[]; status: string };
    expect(order.status).toBe('confirmed');
    expect(order.items).toHaveLength(2);
    expect(order.totalCents).toBe(3 * 45_000 + 12_000);
    expect(await stockOf('kb-01')).toBe(2);

    const fetched = await api(`/api/orders/orders/${order.id}`);
    expect(((await fetched.json()) as { id: string }).id).toBe(order.id);
  });

  it('rejects an order when stock is insufficient and reserves nothing', async () => {
    const res = await placeOrder([
      { productId: 'ms-01', quantity: 2 },
      { productId: 'mn-27', quantity: 5 },
    ]);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { details: { productId: string; available: number }[] };
    expect(body.details).toEqual([{ productId: 'mn-27', requested: 5, available: 1 }]);
    expect(await stockOf('ms-01')).toBe(10); // all-or-nothing
  });

  it('rejects unknown products', async () => {
    const res = await placeOrder([{ productId: 'nope', quantity: 1 }]);
    expect(res.status).toBe(422);
  });

  it('cancelling an order releases its stock (compensation)', async () => {
    const order = (await (await placeOrder([{ productId: 'mn-27', quantity: 1 }])).json()) as { id: string };
    expect(await stockOf('mn-27')).toBe(0);

    const res = await api(`/api/orders/orders/${order.id}/cancel`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await stockOf('mn-27')).toBe(1);
    expect((await api(`/api/orders/orders/${order.id}/cancel`, { method: 'POST' })).status).toBe(409);
  });

  it('propagates the request id across services', async () => {
    const res = await api('/api/orders/orders', {
      method: 'POST',
      headers: { 'x-request-id': 'trace-abc' },
      json: { customerId: 'c', items: [{ productId: 'ms-01', quantity: 1 }] },
    });
    expect(res.headers.get('x-request-id')).toBe('trace-abc');
  });

  it('keeps inventory internal', async () => {
    expect((await api('/api/inventory/stock/kb-01')).status).toBe(404);
  });

  it('returns 503 when the catalog is down, then fails fast via the circuit breaker', async () => {
    servers[0]!.closeAllConnections?.();
    await new Promise<void>((r) => servers[0]!.close(() => r()));

    const first = await placeOrder([{ productId: 'kb-01', quantity: 1 }]);
    expect(first.status).toBe(503);
    await placeOrder([{ productId: 'kb-01', quantity: 1 }]);

    const third = await placeOrder([{ productId: 'kb-01', quantity: 1 }]);
    expect(third.status).toBe(503);
    expect(((await third.json()) as { error: string }).error).toMatch(/circuit open/);
  });

  it('reports aggregated health', async () => {
    const healthy = await fetch(`${gateway}/health/all`);
    expect(healthy.status).toBe(200);

    servers[2]!.closeAllConnections?.();
    await new Promise<void>((r) => servers[2]!.close(() => r()));
    const degraded = await fetch(`${gateway}/health/all`);
    expect(degraded.status).toBe(503);
    expect(await degraded.json()).toMatchObject({
      status: 'degraded',
      services: { catalog: 'up', inventory: 'up', orders: 'down' },
    });
  });
});
