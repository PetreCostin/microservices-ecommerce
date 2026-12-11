import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ServiceClient } from '../../shared/httpClient.js';
import { HttpError, createService, finalize } from '../../shared/service.js';

const placeOrderSchema = z.object({
  customerId: z.string().min(1),
  items: z
    .array(z.object({ productId: z.string().min(1), quantity: z.number().int().min(1).max(20) }))
    .min(1)
    .max(50),
});

interface Product {
  id: string;
  name: string;
  priceCents: number;
}

export interface Order {
  id: string;
  customerId: string;
  status: 'confirmed' | 'cancelled';
  items: { productId: string; name: string; quantity: number; unitPriceCents: number }[];
  totalCents: number;
  createdAt: string;
}

/**
 * Orders service. Placing an order is a small saga across services:
 *   1. read prices from catalog (price snapshot stored on the order)
 *   2. reserve stock in inventory (idempotent per order id)
 *   3. save the order
 * Cancelling runs the compensating step: release the reservation.
 */
export function createOrdersApp(deps: { catalog: ServiceClient; inventory: ServiceClient }) {
  const { app, log } = createService('orders');
  const orders = new Map<string, Order>();

  app.post('/orders', async (req, res) => {
    const input = placeOrderSchema.parse(req.body);

    // Merge duplicate lines (same product twice).
    const quantities = new Map<string, number>();
    for (const item of input.items) {
      quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
    }
    const ids = [...quantities.keys()];

    // 1. Prices come from the catalog, never from the client.
    const { data } = await deps.catalog.get<{ data: Product[] }>(`/products?ids=${ids.join(',')}`, {
      requestId: req.id,
    });
    const products = new Map(data.data.map((p) => [p.id, p]));
    const missing = ids.filter((id) => !products.has(id));
    if (missing.length) throw new HttpError(422, 'Unknown products', { missing });

    // 2. Reserve stock. Retrying is safe because inventory is idempotent per orderId.
    const orderId = randomUUID();
    const items = ids.map((id) => ({
      productId: id,
      name: products.get(id)!.name,
      quantity: quantities.get(id)!,
      unitPriceCents: products.get(id)!.priceCents,
    }));
    const reservation = await deps.inventory.post('/reservations', {
      body: { orderId, items: items.map(({ productId, quantity }) => ({ productId, quantity })) },
      requestId: req.id,
      retryable: true,
    });
    if (reservation.status === 409) {
      throw new HttpError(409, 'Some items are out of stock', (reservation.data as { details: unknown }).details);
    }
    if (reservation.status >= 400) {
      throw new HttpError(502, 'Inventory rejected the reservation', reservation.data);
    }

    // 3. Persist.
    const order: Order = {
      id: orderId,
      customerId: input.customerId,
      status: 'confirmed',
      items,
      totalCents: items.reduce((sum, i) => sum + i.unitPriceCents * i.quantity, 0),
      createdAt: new Date().toISOString(),
    };
    orders.set(order.id, order);
    log.info('order placed', { requestId: req.id, orderId, totalCents: order.totalCents });
    res.status(201).location(`/orders/${order.id}`).json(order);
  });

  app.get('/orders/:id', (req, res) => {
    const order = orders.get(req.params.id);
    if (!order) throw new HttpError(404, 'Order not found');
    res.json(order);
  });

  app.get('/orders', (req, res) => {
    const customerId = typeof req.query.customerId === 'string' ? req.query.customerId : undefined;
    res.json({ data: [...orders.values()].filter((o) => !customerId || o.customerId === customerId) });
  });

  app.post('/orders/:id/cancel', async (req, res) => {
    const order = orders.get(req.params.id);
    if (!order) throw new HttpError(404, 'Order not found');
    if (order.status === 'cancelled') throw new HttpError(409, 'Order is already cancelled');

    // Compensating action: give the stock back.
    await deps.inventory.delete(`/reservations/${order.id}`, { requestId: req.id, retryable: true });
    order.status = 'cancelled';
    res.json(order);
  });

  return finalize(app, log);
}
