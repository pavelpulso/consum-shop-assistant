import { DEFAULT_ZONE, fetchDeliveryRules, quoteCart, requestCount, searchProducts, useZip, type DeliveryRules, type Product, type Zone } from './consum.ts';
import { DEFAULT_RULES, headMatch, matchItem, pinnedCode, relevance, singularQuery, type ItemResult, type ListItem, type Option, type Rules, type ShoppingList } from './match.ts';
import { log } from './log.ts';

export interface Plan {
  createdAt: string;
  store: 'consum';
  budget?: number;
  zone: Zone;
  delivery: DeliveryRules;
  items: ItemResult[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  totalsSource: 'consum-cart-quote' | 'local-estimate';
  withinBudget?: boolean;
  thresholdNote?: string;
  errors: { query: string; error: string }[];
  stats: { requests: number; seconds: number; llm_calls: 0 };
}

export type Search = (query: string, limit?: number) => Promise<Product[]>;

export async function searchWithVariants(query: string, search: Search = searchProducts): Promise<Product[]> {
  const variants = [...new Set([query, singularQuery(query)])];
  const results: Product[] = [];
  for (const q of variants) results.push(...(await search(q)));
  const words = singularQuery(query).split(/\s+/);
  for (let n = words.length - 1; n >= 1 && !results.some(p => p.available && headMatch(query, p)); n--) {
    const shorter = words.slice(0, n).join(' ');
    log.debug(`no head match for "${query}", trying "${shorter}"`);
    results.push(...(await search(shorter)));
  }
  return results;
}

export function cartLines(items: ItemResult[]): { id: number; quantity: number; option: Option }[] {
  const byId = new Map<number, { id: number; quantity: number; option: Option }>();
  for (const r of items) {
    if (!r.pick) continue;
    const line = byId.get(r.pick.product.id);
    if (line) line.quantity = +(line.quantity + r.pick.units).toFixed(3);
    else byId.set(r.pick.product.id, { id: r.pick.product.id, quantity: r.pick.units, option: r.pick });
  }
  return [...byId.values()];
}

export async function findCandidates(item: ListItem, rules: Rules, search: Search = searchProducts): Promise<Product[]> {
  const code = pinnedCode(item, rules);
  if (code) {
    const exact = (await search(code, 3)).filter(p => p.code === code);
    if (exact.some(p => p.available)) return exact;
    return exact.concat(await searchWithVariants(item.query, search));
  }
  const found = await searchWithVariants(item.query, search);
  for (const [historyCode, historyName] of Object.entries(rules.history)) {
    const asBought = { description: '', historyName, brand: '' } as Product;
    if (found.some(p => p.code === historyCode) || relevance(item.query, asBought) < 1 || !headMatch(item.query, asBought)) continue;
    log.debug(`"${item.query}" matches previously bought "${historyName}", fetching ${historyCode}`);
    found.push(...(await search(historyCode, 3)).filter(p => p.code === historyCode).map(p => ({ ...p, historyName })));
  }
  for (const p of found) if (p.code in rules.history) p.historyName = rules.history[p.code];
  return found;
}

export async function buildPlan(list: ShoppingList, rules: Rules = DEFAULT_RULES): Promise<Plan> {
  const started = Date.now();
  const requestsBefore = requestCount();
  const zone = list.zip_code ? await useZip(list.zip_code) : DEFAULT_ZONE;
  if (!list.zip_code) log.warn('No zip_code given: assortment may differ from your delivery zone');
  const delivery = await fetchDeliveryRules();
  const items: ItemResult[] = [];
  const errors: Plan['errors'] = [];

  for (const item of list.items) {
    try {
      log.info(`Searching "${item.query}"`);
      items.push(matchItem(item, await findCandidates(item, rules), rules));
    } catch (e) {
      const error = (e as Error).message;
      log.error(`"${item.query}": ${error}`);
      errors.push({ query: item.query, error });
      items.push({ item, alternatives: [], unavailable: [], uncertainties: [`search failed: ${error}`] });
    }
  }

  let subtotal = +items.reduce((sum, r) => sum + (r.pick?.cost ?? 0), 0).toFixed(2);
  let deliveryFee = subtotal >= delivery.threshold ? delivery.feeAbove : delivery.feeBelow;
  let total = +(subtotal + deliveryFee).toFixed(2);
  let totalsSource: Plan['totalsSource'] = 'local-estimate';
  const lines = cartLines(items);
  if (lines.length) {
    try {
      const quote = await quoteCart(lines);
      if (quote.pricedLines !== lines.length) throw new Error(`quote priced ${quote.pricedLines}/${lines.length} lines`);
      if (Math.abs(quote.products - subtotal) > 0.01) log.warn(`Consum quote ${quote.products} € differs from local estimate ${subtotal} €`);
      ({ products: subtotal, delivery: deliveryFee, total } = quote);
      totalsSource = 'consum-cart-quote';
    } catch (e) {
      log.warn(`Cart quote failed, using local estimate: ${(e as Error).message}`);
    }
  }
  const plan: Plan = {
    createdAt: new Date().toISOString(),
    store: 'consum',
    budget: list.budget,
    zone,
    delivery,
    items,
    subtotal,
    deliveryFee,
    total,
    totalsSource,
    withinBudget: list.budget === undefined ? undefined : total <= list.budget,
    errors,
    stats: { requests: 0, seconds: 0, llm_calls: 0 },
  };

  if (subtotal < delivery.threshold) {
    const gap = +(delivery.threshold - subtotal).toFixed(2);
    const saving = delivery.feeBelow - delivery.feeAbove;
    plan.thresholdNote = gap <= saving
      ? `${gap.toFixed(2)} € short of ${delivery.threshold} €: topping up with things you need anyway is almost free (delivery gets ${saving} € cheaper).`
      : `${gap.toFixed(2)} € short of ${delivery.threshold} €. Only top up with things you need anyway: delivery gets ${saving} € cheaper.`;
  }
  plan.stats = { requests: requestCount() - requestsBefore, seconds: +((Date.now() - started) / 1000).toFixed(1), llm_calls: 0 };
  return plan;
}
