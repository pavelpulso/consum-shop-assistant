import { writeFile } from 'node:fs/promises';
import { searchProducts, useZip, type Product } from '../src/consum.ts';

const QUERIES = [
  'leche', 'leche sin lactosa', 'leche avena', 'bebida soja', 'yogur natural', 'yogur sin lactosa', 'yogur proteinas',
  'queso fresco', 'queso cottage', 'requeson', 'huevos', 'pechuga pollo', 'carne picada', 'salmon', 'atun lata', 'tofu',
  'garbanzos', 'lentejas', 'arroz', 'pasta', 'pan integral', 'avena', 'tomate triturado', 'tomate', 'cebolla', 'ajo',
  'patata', 'zanahoria', 'calabacin', 'pimiento', 'espinacas', 'brocoli', 'champiñones', 'platano', 'manzana', 'naranja',
  'aguacate', 'aceite oliva', 'mantequilla', 'cafe', 'galletas', 'chocolate', 'pan sin gluten', 'pasta sin gluten',
];

const ZIP = process.env.CONSUM_ZIP ?? '08001';

async function main(): Promise<void> {
  await useZip(ZIP);
  const byCode = new Map<string, Product>();
  const queries: Record<string, string[]> = {};
  for (const q of QUERIES) {
    const found = await searchProducts(q, 12);
    queries[q] = found.map(p => p.code);
    for (const p of found) byCode.set(p.code, p);
    console.error(`${q}: ${found.length}`);
  }
  const fixture = { recordedAt: new Date().toISOString(), zip: ZIP, source: 'tienda.consum.es public catalog API', queries, products: [...byCode.values()] };
  await writeFile('fixtures/catalog.json', JSON.stringify(fixture, null, 1) + '\n');
  console.error(`saved ${byCode.size} products`);
}

main();
