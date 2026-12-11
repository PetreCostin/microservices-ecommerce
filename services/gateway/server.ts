import { listen } from '../../shared/service.js';
import { createGatewayApp } from './app.js';

const apiKeys = (process.env.API_KEYS ?? 'dev-key').split(',').filter(Boolean);

const app = createGatewayApp({
  services: {
    catalog: process.env.CATALOG_URL ?? 'http://localhost:4001',
    inventory: process.env.INVENTORY_URL ?? 'http://localhost:4002',
    orders: process.env.ORDERS_URL ?? 'http://localhost:4003',
  },
  apiKeys,
  rateLimitPerMinute: Number(process.env.RATE_LIMIT_PER_MINUTE ?? 300),
});

const { url } = await listen(app, Number(process.env.PORT ?? 8080));
console.log(`gateway listening on ${url}`);
