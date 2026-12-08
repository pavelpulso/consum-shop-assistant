import type { Product } from './consum.ts';
import type { Dim } from './size.ts';

export interface ListItem {
  query: string;
  quantity?: number;
  preferred_size_g?: number;
  preferred_size_ml?: number;
  exclude?: string[];
  prefer_brand?: string;
  code?: string;
}

export interface Rules {
  exclude: string[];
  avoid_brands: string[];
  prefer_brands: string[];
  pins: Record<string, string>;
  history: Record<string, string>;
  min_cover: number;
  max_oversize: number;
  processed_markers: string[];
}

export const DEFAULT_RULES: Rules = {
  exclude: [],
  avoid_brands: [],
  prefer_brands: [],
  pins: {},
  history: {},
  min_cover: 0.9,
  max_oversize: 2,
  processed_markers: [
    'empanado', 'rebozado', 'relleno', 'crema', 'chocolate', 'sabor', 'tortilla', 'yogur', 'pouch', 'pouche', 'snack',
    'preparado', 'marinado', 'marinada', 'kebab', 'ahumado', 'lonchas', 'croqueta', 'nugget', 'precocinado',
    'sopa', 'granizado', 'refresco', 'canelones', 'tortellini', 'pasta', 'aceite', 'zumo', 'galleta', 'salsa', 'brasa', 'ciruela',
  ],
};

const STOPWORDS = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'con', 'en', 'y', 'sin', 'al']);

export interface ShoppingList {
  store: 'consum';
  budget?: number;
  zip_code?: string;
  items: ListItem[];
}

export interface Option {
  product: Product;
  relevance: number;
  head: boolean;
  headPos: number;
  processed: boolean;
  bought: boolean;
  offUnit?: boolean;
  packDeviation?: number;
  units: number;
  cost: number;
  coveredAmount?: number;
  overshoot?: number;
  notes: string[];
}

export interface ItemResult {
  item: ListItem;
  need?: { amount: number; dim: Dim };
  pick?: Option;
  alternatives: Option[];
  unavailable: Product[];
  uncertainties: string[];
  pinned?: boolean;
}

export function normalize(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ');
}

function stem(word: string): string {
  if (word.length > 4 && /[^aeiou]es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && /[aeiou]s$/.test(word)) return word.slice(0, -1);
  return word;
}

function tokens(s: string): string[] {
  return normalize(s).split(/\s+/).filter(w => w.length > 1).map(stem);
}

const content = (s: string) => tokens(s).filter(t => !STOPWORDS.has(t));

const same = (a: string, b: string) => a === b || (Math.abs(a.length - b.length) <= 2 && Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

export function singularQuery(q: string): string {
  return q.split(/\s+/).map(w => {
    const lower = w.toLowerCase();
    if (lower.length > 4 && /[nrldñz]es$/.test(lower)) return w.slice(0, -2);
    if (lower.length > 3 && /[aeiou]s$/.test(lower)) return w.slice(0, -1);
    return w;
  }).join(' ');
}

const names = (p: Product) => [...new Set([p.description, ...(p.historyName?.split(' | ') ?? [])])];

export function relevance(query: string, p: Product): number {
  const q = content(query);
  if (!q.length) return 0;
  return Math.max(...names(p).map(name => {
    const hay = tokens(`${name} ${p.brand}`);
    return q.filter(t => hay.some(h => same(t, h))).length / q.length;
  }));
}

export function headPosition(query: string, p: Product): number {
  const head = content(query)[0];
  if (!head) return -1;
  const positions = names(p).map(name => content(name).slice(0, 2).findIndex(t => same(head, t))).filter(i => i >= 0);
  return positions.length ? Math.min(...positions) : -1;
}

export const headMatch = (query: string, p: Product) => headPosition(query, p) >= 0;

export function isProcessed(query: string, p: Product, rules: Rules = DEFAULT_RULES): boolean {
  const genderless = (w: string) => stem(normalize(w).trim()).replace(/[oa]$/, '');
  const q = tokens(query).map(genderless);
  const name = tokens(p.description).map(genderless);
  return rules.processed_markers.map(genderless).some(m => name.includes(m) && !q.includes(m));
}

function needOf(item: ListItem): ItemResult['need'] {
  const qty = item.quantity ?? 1;
  if (item.preferred_size_g) return { amount: item.preferred_size_g * qty, dim: 'mass' };
  if (item.preferred_size_ml) return { amount: item.preferred_size_ml * qty, dim: 'volume' };
  return undefined;
}

export function pinnedCode(item: ListItem, rules: Rules): string | undefined {
  return item.code ?? rules.pins[normalize(item.query).trim().replace(/\s+/g, ' ')];
}

export function priceOption(item: ListItem, need: ItemResult['need'], p: Product, rel: number, rules: Rules = DEFAULT_RULES): Option {
  const notes: string[] = [];
  const qty = item.quantity ?? 1;
  const headPos = headPosition(item.query, p);
  const base = { product: p, relevance: rel, head: headPos >= 0, headPos, processed: isProcessed(item.query, p, rules), bought: p.code in rules.history };
  if (p.offer) notes.push(`offer: ${p.offer.price.toFixed(2)} € instead of ${p.regularPrice.toFixed(2)} €${p.offer.until ? ` until ${p.offer.until.slice(0, 10)}` : ''}`);

  if (p.soldByWeight) {
    const kg = need?.dim === 'mass' ? need.amount / 1000 : qty * p.minUnit;
    const units = Math.max(p.minUnit, Math.ceil(kg / p.stepUnit - 1e-9) * p.stepUnit);
    notes.push('sold by weight');
    return { ...base, units: +units.toFixed(3), cost: +(units * p.price).toFixed(2), coveredAmount: units * 1000, overshoot: need ? (units * 1000) / need.amount : undefined, notes };
  }

  if (need && p.size && p.size.dim === need.dim) {
    const units = Math.max(1, Math.ceil((need.amount * rules.min_cover) / p.size.amount - 1e-9));
    const covered = units * p.size.amount;
    const overshoot = covered / need.amount;
    if (p.sizeSource === 'derived') notes.push('weight derived from price per kg (varies)');
    if (overshoot > rules.max_oversize) notes.push(`${overshoot.toFixed(1)}× more than needed`);
    return { ...base, units, cost: +(units * p.price).toFixed(2), coveredAmount: covered, overshoot, notes };
  }

  if (need) notes.push('size unknown, quantity = packs');
  return { ...base, units: qty, cost: +(qty * p.price).toFixed(2), notes };
}

function rank(a: Option, b: Option, rules: Rules): number {
  const waste = (o: Option) => (o.overshoot !== undefined && o.overshoot > rules.max_oversize ? 1 : 0);
  const unknown = (o: Option) => (o.coveredAmount === undefined ? 1 : 0);
  return +b.head - +a.head || b.relevance - a.relevance || +b.bought - +a.bought || +a.processed - +b.processed || unknown(a) - unknown(b)
    || +!!a.offUnit - +!!b.offUnit || waste(a) - waste(b) || (a.packDeviation ?? 0) - (b.packDeviation ?? 0) || a.cost - b.cost || a.headPos - b.headPos;
}

const getPackQuantity = (p: Product) => (p.unitPrice > 0 ? p.price / p.unitPrice : undefined);

function markTypicalPacks(options: Option[]) {
  const quantities = options.map(o => getPackQuantity(o.product)).filter((q): q is number => q !== undefined && q > 0).sort((a, b) => a - b);
  if (quantities.length < 3) return;
  const median = quantities[Math.floor((quantities.length - 1) / 2)];
  for (const o of options) {
    const quantity = getPackQuantity(o.product);
    if (quantity) o.packDeviation = +Math.abs(Math.log(quantity / median)).toFixed(1);
  }
}

export function matchItem(item: ListItem, products: Product[], rules: Rules = DEFAULT_RULES): ItemResult {
  const need = needOf(item);
  const uncertainties: string[] = [];
  const seen = new Set<string>();
  const unique = products.filter(p => !seen.has(p.code) && seen.add(p.code));

  const code = pinnedCode(item, rules);
  if (code) {
    const pinned = unique.find(p => p.code === code);
    if (pinned?.available) return { item, need, pick: priceOption(item, need, pinned, 1, rules), alternatives: [], unavailable: [], uncertainties, pinned: true };
    uncertainties.push(`pinned product ${code} ${pinned ? 'out of stock' : 'not found'}, picked a substitute`);
  }

  const excluded = [...(item.exclude ?? []), ...rules.exclude].map(normalize);
  const avoided = rules.avoid_brands.map(normalize);
  const pool = unique.filter(p => !excluded.some(x => normalize(`${p.description} ${p.brand}`).includes(x)) && !avoided.includes(normalize(p.brand).trim()));

  const all = pool.map(p => ({ p, rel: relevance(item.query, p) }));
  const headed = all.filter(s => s.rel > 0 && headMatch(item.query, s.p));
  const strongHeaded = headed.filter(s => s.rel >= 0.5);
  const weakHeadOnly = !strongHeaded.length && headed.length > 0 && !all.some(s => s.rel >= 0.5);
  const scored = strongHeaded.length ? strongHeaded : weakHeadOnly ? headed : all;
  const best = Math.max(0, ...scored.map(s => s.rel));
  if (best < 1) uncertainties.push(best === 0 ? 'no products found' : `no product matches every word (best ${Math.round(best * 100)}%)`);
  const relevant = scored.filter(s => s.rel >= (weakHeadOnly ? best : Math.max(0.5, best)));

  const options = relevant.filter(s => s.p.available).map(s => priceOption(item, need, s.p, s.rel, rules));
  const counts = new Map<string, number>();
  for (const o of options) counts.set(o.product.unitPriceUnit, (counts.get(o.product.unitPriceUnit) ?? 0) + 1);
  const top = Math.max(0, ...counts.values());
  if (top > 1) for (const o of options) o.offUnit = counts.get(o.product.unitPriceUnit) !== top;
  if (!need) markTypicalPacks(options);
  options.sort((a, b) => rank(a, b, rules));
  const brands = item.prefer_brand ? [item.prefer_brand] : rules.prefer_brands;
  const idx = options.findIndex(o => brands.some(b => normalize(o.product.brand).includes(normalize(b))));
  if (idx > 0) options.unshift(...options.splice(idx, 1));
  if (item.prefer_brand && idx < 0) uncertainties.push(`brand "${item.prefer_brand}" not found`);

  const pick = options[0];
  if (pick && !pick.head) uncertainties.push('product name does not start with the requested word, check it');
  if (pick?.processed) uncertainties.push('looks like a ready-made/processed product');
  if (pick && need && pick.coveredAmount === undefined) uncertainties.push('could not compare size with preferred_size');
  if (pick?.overshoot !== undefined && pick.overshoot > rules.max_oversize) uncertainties.push('no suitable pack size, only a larger one');

  return {
    item,
    need,
    pick,
    alternatives: options.slice(1, 5),
    unavailable: relevant.filter(s => !s.p.available).map(s => s.p),
    uncertainties,
  };
}
