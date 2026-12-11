import { z } from 'zod';
import { HttpError, createService, finalize } from '../../shared/service.js';

const reservationSchema = z.object({
  orderId: z.string().min(1),
  items: z.array(z.object({ productId: z.string(), quantity: z.number().int().positive() })).min(1),
});

type Items = z.infer<typeof reservationSchema>['items'];

export const seedStock: Record<string, number> = { 'kb-01': 10, 'ms-01': 25, 'mn-27': 3, 'hd-01': 0 };

/**
 * Inventory service: owns stock levels. Reservations are
 *  - all-or-nothing: either every item is reserved or none is, and
 *  - idempotent per orderId: a retried request never reserves twice.
 */
export function createInventoryApp(initialStock: Record<string, number> = seedStock) {
  const { app, log } = createService('inventory');
  const stock = new Map(Object.entries(initialStock));
  const reservations = new Map<string, Items>();

  app.get('/stock/:productId', (req, res) => {
    res.json({ productId: req.params.productId, available: stock.get(req.params.productId) ?? 0 });
  });

  app.post('/reservations', (req, res) => {
    const { orderId, items } = reservationSchema.parse(req.body);

    const existing = reservations.get(orderId);
    if (existing) {
      res.status(200).json({ orderId, items: existing, replayed: true });
      return;
    }

    const insufficient = items
      .map((i) => ({ productId: i.productId, requested: i.quantity, available: stock.get(i.productId) ?? 0 }))
      .filter((i) => i.available < i.requested);
    if (insufficient.length > 0) {
      throw new HttpError(409, 'Insufficient stock', insufficient);
    }

    // Node runs this synchronously, so the check and the update can't interleave.
    for (const item of items) stock.set(item.productId, stock.get(item.productId)! - item.quantity);
    reservations.set(orderId, items);
    log.info('reserved', { requestId: req.id, orderId });
    res.status(201).json({ orderId, items });
  });

  app.delete('/reservations/:orderId', (req, res) => {
    const items = reservations.get(req.params.orderId);
    if (items) {
      for (const item of items) stock.set(item.productId, (stock.get(item.productId) ?? 0) + item.quantity);
      reservations.delete(req.params.orderId);
      log.info('released', { requestId: req.id, orderId: req.params.orderId });
    }
    res.status(204).end(); // idempotent: releasing twice is fine
  });

  return finalize(app, log);
}
