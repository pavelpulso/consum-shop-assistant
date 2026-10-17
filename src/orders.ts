import { BASE } from './consum.ts';
import { openSession, isLoggedIn } from './cart.ts';
import { headMatch, headPosition, normalize, relevance } from './match.ts';
import type { Product } from './consum.ts';
import { log } from './log.ts';

const ORDER_STATUSES = [10, 20, 30, 40, 50, 60];

export interface OrderLine {
  orderId: number;
  date: string;
  code: string;
  name: string;
  shortName: string;
  quantity: number;
  searchTerm: string;
}

interface RawOrderList { orders: { order: { orderId: number; date: string } }[] }
interface RawOrder {
  order: { orderId: number; date: string };
  productDetail: {
    productCategories: {
      products: {
        quantity: number;
        product: { code: string; productData: { shortDescription: string; largeDescription: string; searchTerm?: string } };
      }[];
    }[];
  };
}

export async function fetchOrderLines(): Promise<OrderLine[]> {
  const { browser, page } = await openSession();
  try {
    const authHeaders = new Promise<Record<string, string>>(resolve => {
      page.on('request', async r => {
        if (/\/api\/rest\/V1\.0\/user\//.test(r.url()) && r.headers().authorization) resolve(await r.allHeaders());
      });
    });
    await page.goto(`${BASE}/es`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    if (!(await isLoggedIn(page))) throw new Error('Session expired. Run "consum login" again.');
    const raw = await Promise.race([authHeaders, page.waitForTimeout(20000).then(() => undefined)]);
    if (!raw) throw new Error('Could not capture API auth headers — site may have changed');
    const headers = Object.fromEntries(Object.entries(raw).filter(([k]) => /^(authorization|accept|x-tol-)/i.test(k)));
    const get = async <T>(path: string): Promise<T | undefined> => {
      const res = await page.request.get(BASE + path, { headers });
      if (res.ok()) return (await res.json()) as T;
      log.debug(`GET ${path} -> ${res.status()}`);
      return undefined;
    };

    const ids = new Map<number, string>();
    for (const status of ORDER_STATUSES) {
      const list = await get<RawOrderList>(`/api/rest/V1.0/user/orders?orderStatus=${status}`);
      for (const o of list?.orders ?? []) ids.set(o.order.orderId, o.order.date);
    }
    log.info(`Found ${ids.size} orders`);

    const lines: OrderLine[] = [];
    for (const [orderId, date] of ids) {
      const detail = await get<RawOrder>(`/api/rest/V1.0/user/orders/${orderId}`);
      if (!detail) {
        log.warn(`Order ${orderId}: details not readable, skipped`);
        continue;
      }
      for (const category of detail.productDetail.productCategories) {
        for (const l of category.products) {
          const d = l.product.productData;
          lines.push({ orderId, date, code: l.product.code, name: d.largeDescription, shortName: d.shortDescription, quantity: l.quantity, searchTerm: d.searchTerm ?? '' });
        }
      }
    }
    return lines;
  } finally {
    await browser.close();
  }
}

const key = (s: string) => normalize(s).trim().replace(/\s+/g, ' ');

export function historyFrom(lines: OrderLine[]) {
  const byCode = new Map<string, { name: string; names: Set<string>; shortName: string; quantities: number[]; orders: Set<number>; terms: Set<string> }>();
  for (const l of lines) {
    const entry = byCode.get(l.code) ?? { name: l.name, names: new Set(), shortName: l.shortName, quantities: [], orders: new Set(), terms: new Set() };
    entry.names.add(l.name);
    entry.quantities.push(l.quantity);
    entry.orders.add(l.orderId);
    if (l.searchTerm) entry.terms.add(l.searchTerm);
    byCode.set(l.code, entry);
  }

  const pins: Record<string, string> = {};
  const termCodes = new Map<string, Set<string>>();
  for (const [code, e] of byCode) {
    pins[key(e.shortName)] = code;
    const asProduct = { description: e.name, brand: '' } as Product;
    for (const t of e.terms) {
      const oneWord = key(t).split(' ').length === 1;
      if (relevance(t, asProduct) === 1 && (oneWord ? headPosition(t, asProduct) === 0 : headMatch(t, asProduct))) termCodes.set(key(t), (termCodes.get(key(t)) ?? new Set()).add(code));
    }
  }
  for (const [term, codes] of termCodes) if (codes.size === 1 && !(term in pins)) pins[term] = [...codes][0];

  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const list = [...byCode].sort((a, b) => b[1].orders.size - a[1].orders.size).map(([code, e]) => {
    const q = median(e.quantities);
    const byWeight = !Number.isInteger(q);
    return { query: e.shortName, quantity: byWeight ? 1 : q, ...(byWeight ? { preferred_size_g: Math.round(q * 1000) } : {}), code, _times: e.orders.size };
  });
  return { pins, history: Object.fromEntries([...byCode].map(([code, e]) => [code, [...e.names].join(' | ')])), list };
}
