import { createClient } from '../../shared/httpClient.js';
import { listen } from '../../shared/service.js';
import { createOrdersApp } from './app.js';

const app = createOrdersApp({
  catalog: createClient({ name: 'catalog', baseUrl: process.env.CATALOG_URL ?? 'http://localhost:4001' }),
  inventory: createClient({ name: 'inventory', baseUrl: process.env.INVENTORY_URL ?? 'http://localhost:4002' }),
});

const { url } = await listen(app, Number(process.env.PORT ?? 4003));
console.log(`orders listening on ${url}`);
