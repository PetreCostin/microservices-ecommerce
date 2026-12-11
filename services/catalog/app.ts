import { z } from 'zod';
import { HttpError, createService, finalize } from '../../shared/service.js';

export interface Product {
  id: string;
  name: string;
  priceCents: number;
  category: string;
}

export const seedProducts: Product[] = [
  { id: 'kb-01', name: 'Mechanical Keyboard', priceCents: 45_000, category: 'peripherals' },
  { id: 'ms-01', name: 'Wireless Mouse', priceCents: 12_000, category: 'peripherals' },
  { id: 'mn-27', name: '27" 4K Monitor', priceCents: 189_900, category: 'displays' },
  { id: 'hd-01', name: 'Noise-cancelling Headphones', priceCents: 99_900, category: 'audio' },
];

const createProduct = z.object({
  id: z.string().regex(/^[a-z0-9-]{2,20}$/),
  name: z.string().min(1).max(200),
  priceCents: z.number().int().positive(),
  category: z.string().min(1).max(50),
});

/** Catalog service: the source of truth for products and prices. */
export function createCatalogApp(products: Product[] = seedProducts) {
  const { app, log } = createService('catalog');
  const byId = new Map(products.map((p) => [p.id, p]));

  // GET /products?ids=a,b  (batch lookup used by the orders service)
  app.get('/products', (req, res) => {
    const ids = typeof req.query.ids === 'string' ? req.query.ids.split(',').filter(Boolean) : undefined;
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    let result = ids ? ids.map((id) => byId.get(id)).filter((p): p is Product => !!p) : [...byId.values()];
    if (category) result = result.filter((p) => p.category === category);
    res.json({ data: result });
  });

  app.get('/products/:id', (req, res) => {
    const product = byId.get(req.params.id);
    if (!product) throw new HttpError(404, `Product ${req.params.id} not found`);
    res.json(product);
  });

  app.post('/products', (req, res) => {
    const product = createProduct.parse(req.body);
    if (byId.has(product.id)) throw new HttpError(409, `Product ${product.id} already exists`);
    byId.set(product.id, product);
    res.status(201).json(product);
  });

  return finalize(app, log);
}
