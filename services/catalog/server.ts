import { listen } from '../../shared/service.js';
import { createCatalogApp } from './app.js';

const { url } = await listen(createCatalogApp(), Number(process.env.PORT ?? 4001));
console.log(`catalog listening on ${url}`);
