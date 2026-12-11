import { listen } from '../../shared/service.js';
import { createInventoryApp } from './app.js';

const { url } = await listen(createInventoryApp(), Number(process.env.PORT ?? 4002));
console.log(`inventory listening on ${url}`);
