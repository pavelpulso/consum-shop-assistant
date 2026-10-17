import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSize, formatSize } from '../src/size.ts';
import { singularQuery, relevance, matchItem, DEFAULT_RULES } from '../src/match.ts';
import type { Product } from '../src/consum.ts';
import { cartLines } from '../src/plan.ts';

function product(over: Partial<Product>): Product {
  return {
    id: 1, code: '1', ean: '', name: '', description: '', brand: '', url: '', price: 1, regularPrice: 1,
    unitPrice: 1, unitPriceUnit: '1 Kg', soldByWeight: false, minUnit: 1, stepUnit: 1, available: true, category: '',
    ...over,
  };
}

test('parseSize handles grams, litres, packs and decimals', () => {
  assert.deepEqual(parseSize('Tomate Triturado Lata 400 Gr'), { amount: 400, dim: 'mass', packCount: 1 });
  assert.deepEqual(parseSize('Champiñones Laminados Pack de 3 3 x 105 Gr'), { amount: 315, dim: 'mass', packCount: 3 });
  assert.deepEqual(parseSize('Leche Sin Lactosa 1 L'), { amount: 1000, dim: 'volume', packCount: 1 });
  assert.deepEqual(parseSize('Leche Pack 6 x 1,5 L'), { amount: 9000, dim: 'volume', packCount: 6 });
  assert.deepEqual(parseSize('Sopinstant Caja 58,5 Gr'), { amount: 59, dim: 'mass', packCount: 1 });
  assert.equal(parseSize('Champiñón Laminado Peso Variable'), undefined);
  assert.equal(formatSize({ amount: 315, dim: 'mass', packCount: 3 }), '3×105 г');
});

test('singularQuery strips Spanish plurals', () => {
  assert.equal(singularQuery('champiñones laminados'), 'champiñon laminado');
  assert.equal(singularQuery('tomate triturado'), 'tomate triturado');
});

test('relevance ignores accents and plurals', () => {
  assert.equal(relevance('champiñones laminados', product({ description: 'Champiñón Laminado Peso Variable' })), 1);
  assert.equal(relevance('champiñones laminados', product({ description: 'Champiñón Granel' })), 0.5);
});

test('matchItem picks the cheapest way to cover the needed amount', () => {
  const small = product({ code: 's', description: 'Tomate Triturado Lata 400 Gr', price: 0.55, size: { amount: 400, dim: 'mass', packCount: 1 } });
  const big = product({ code: 'b', description: 'Tomate Triturado Lata 800 Gr', price: 1.0, size: { amount: 800, dim: 'mass', packCount: 1 } });
  assert.equal(matchItem({ query: 'tomate triturado', quantity: 1, preferred_size_g: 400 }, [small, big]).pick?.product.code, 's');
  const two = matchItem({ query: 'tomate triturado', quantity: 2, preferred_size_g: 400 }, [small, big]);
  assert.equal(two.pick?.product.code, 'b');
  assert.equal(two.pick?.units, 1);
});

test('matchItem skips unavailable and excluded products', () => {
  const lata = product({ code: 'l', description: 'Champiñones Laminados Lata 185 Gr', price: 1, size: { amount: 185, dim: 'mass', packCount: 1 } });
  const out = product({ code: 'o', description: 'Champiñones Laminados 300 Gr', price: 0.5, available: false, size: { amount: 300, dim: 'mass', packCount: 1 } });
  const fresh = product({ code: 'f', description: 'Champiñón Laminado Bandeja 250 Gr', price: 2, size: { amount: 250, dim: 'mass', packCount: 1 } });
  const r = matchItem({ query: 'champiñones laminados', preferred_size_g: 300, exclude: ['lata'] }, [lata, out, fresh]);
  assert.equal(r.pick?.product.code, 'f');
  assert.deepEqual(r.unavailable.map(p => p.code), ['o']);
});

test('sold-by-weight products round up to the step', () => {
  const granel = product({ description: 'Champiñón Granel', price: 5.79, soldByWeight: true, minUnit: 0.2, stepUnit: 0.1 });
  const r = matchItem({ query: 'champiñon', preferred_size_g: 250 }, [granel]);
  assert.equal(r.pick?.units, 0.3);
  assert.equal(r.pick?.cost, 1.74);
});

test('head word beats products that only mention the query later', () => {
  const tortellini = product({ code: 't', description: 'Tortellini Relleno Requesón y Espinacas 250 Gr', price: 1.95, size: { amount: 250, dim: 'mass', packCount: 1 } });
  const requeson = product({ code: 'r', description: 'Requesón Tarrina 250 Gr', price: 2.1, size: { amount: 250, dim: 'mass', packCount: 1 } });
  const r = matchItem({ query: 'requesón', preferred_size_g: 250 }, [tortellini, requeson]);
  assert.equal(r.pick?.product.code, 'r');
  assert.deepEqual(r.uncertainties, []);
});

test('processed products lose to plain ones and get flagged when nothing else exists', () => {
  const breaded = product({ code: 'e', description: 'Pechuga de Pollo Empanada 500 Gr', price: 3, size: { amount: 500, dim: 'mass', packCount: 1 } });
  const plain = product({ code: 'p', description: 'Pechuga de Pollo 500 Gr', price: 4, size: { amount: 500, dim: 'mass', packCount: 1 } });
  assert.equal(matchItem({ query: 'pechuga de pollo', preferred_size_g: 500 }, [breaded, plain]).pick?.product.code, 'p');
  assert.match(matchItem({ query: 'pechuga de pollo', preferred_size_g: 500 }, [breaded]).uncertainties.join(), /переработанный/);
});

test('majority price unit filters look-alikes (eggs vs chocolate egg)', () => {
  const kinder = product({ code: 'k', description: 'Huevo Kinder Joy 20 Gr', price: 1.69, unitPriceUnit: '100 gr' });
  const eggs = [1, 2].map(i => product({ code: `e${i}`, description: `Huevo L ${6 * i}UD`, price: 1.8 * i, unitPriceUnit: '1 Dc' }));
  assert.equal(matchItem({ query: 'huevos' }, [kinder, ...eggs]).pick?.product.code, 'e1');
});

test('pins and global rules', () => {
  const a = product({ code: '111', description: 'Leche Sin Lactosa 1 L', price: 1, size: { amount: 1000, dim: 'volume', packCount: 1 } });
  const b = product({ code: '222', description: 'Leche Sin Lactosa Proteína 1 L', price: 1.5, size: { amount: 1000, dim: 'volume', packCount: 1 } });
  const rules = { ...DEFAULT_RULES, pins: { 'leche sin lactosa': '222' } };
  const pinned = matchItem({ query: 'Leche  sin lactosa', preferred_size_ml: 1000 }, [a, b], rules);
  assert.equal(pinned.pick?.product.code, '222');
  assert.equal(pinned.pinned, true);
  const gone = matchItem({ query: 'leche sin lactosa', preferred_size_ml: 1000 }, [a, { ...b, available: false }], rules);
  assert.equal(gone.pick?.product.code, '111');
  assert.match(gone.uncertainties.join(), /222/);
  const sesame = product({ code: 'g', description: 'Salsa Soja con Sesamo 150 ml', price: 0.5 });
  const soy = product({ code: 's', description: 'Salsa Soja 150 ml', price: 1 });
  assert.equal(matchItem({ query: 'salsa soja' }, [sesame, soy], { ...DEFAULT_RULES, exclude: ['sesamo'] }).pick?.product.code, 's');
});

test('cartLines merges the same product picked by two list items', () => {
  const shake = product({ id: 7, code: 's', description: 'Batido Proteína Café 250 ml', price: 1.15, size: { amount: 250, dim: 'volume', packCount: 1 } });
  const items = [matchItem({ query: 'batido proteina', quantity: 2 }, [shake]), matchItem({ query: 'batido proteina', quantity: 3 }, [shake])];
  assert.deepEqual(cartLines(items).map(l => [l.id, l.quantity]), [[7, 5]]);
});

test('history: renamed product matches by its old name and wins ties', () => {
  const renamed = product({ code: 'v', description: 'Bebida Láctea Proteína Sabor Vainilla 250 ml', price: 1.49, historyName: 'Batido Proteína Sabor Vainilla 250 ml', size: { amount: 250, dim: 'volume', packCount: 1 } });
  const other = product({ code: 'o', description: 'Batido Proteína Vainilla 250 ml', price: 1.2, size: { amount: 250, dim: 'volume', packCount: 1 } });
  const rules = { ...DEFAULT_RULES, history: { v: 'Batido Proteína Sabor Vainilla 250 ml' } };
  const r = matchItem({ query: 'batido proteina vainilla', quantity: 2, preferred_size_ml: 250 }, [other, renamed], rules);
  assert.equal(r.pick?.product.code, 'v');
});
