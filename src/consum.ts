import { parseSize, type Size } from './size.ts';
import { log } from './log.ts';

export const BASE = 'https://tienda.consum.es';
const REQUEST_GAP_MS = 400;

export interface Product {
  id: number;
  code: string;
  ean: string;
  name: string;
  description: string;
  brand: string;
  url: string;
  price: number;
  regularPrice: number;
  offer?: { price: number; until: string; label: string };
  unitPrice: number;
  unitPriceUnit: string;
  soldByWeight: boolean;
  minUnit: number;
  stepUnit: number;
  size?: Size;
  sizeSource?: 'description' | 'derived';
  available: boolean;
  category: string;
  historyName?: string;
}

export interface DeliveryRules {
  threshold: number;
  feeBelow: number;
  feeAbove: number;
  source: string;
  verified: boolean;
}

export interface Zone {
  zip?: string;
  zoneId: string;
  shippingZoneId: string;
  name: string;
}

export const DEFAULT_ZONE: Zone = { zoneId: '0', shippingZoneId: '0D', name: 'default (no postal code)' };
let zone = DEFAULT_ZONE;
let lastRequest = 0;
let requests = 0;

export const requestCount = () => requests;

async function getJson<T>(path: string, body?: unknown): Promise<T> {
  const wait = lastRequest + REQUEST_GAP_MS - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastRequest = Date.now();
  requests++;
  const url = BASE + path;
  const method = body === undefined ? 'GET' : 'POST';
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        Accept: 'application/json',
        'Accept-Language': 'es-ES',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        'x-tol-zone': zone.zoneId,
        'x-tol-shipping-zone': zone.shippingZoneId,
        'x-tol-channel': '1',
        'x-tol-locale': 'es',
      },
    });
    if (res.ok) return (await res.json()) as T;
    if (attempt >= 2 || res.status < 500) throw new Error(`${method} ${url} -> HTTP ${res.status}`);
    log.warn(`HTTP ${res.status}, retrying ${url}`);
    await new Promise(r => setTimeout(r, 1500));
  }
}

interface RawPrice { id: string; value: { centAmount: number; centUnitAmount: number } }
interface RawProduct {
  id: number;
  code: string;
  ean: string;
  productData: {
    name: string;
    description: string;
    url: string;
    brand?: { name?: string };
    availability: string;
    temporaryOutOfStock: boolean;
  };
  priceData: {
    prices: RawPrice[];
    unitPriceUnitType: string;
    priceUnitType: string;
    minimumUnit: number;
    intervalUnit: number;
  };
  categories?: { name: string }[];
  offers?: { to: string; shortDescription?: string }[];
}

function toProduct(p: RawProduct): Product {
  const regular = p.priceData.prices.find(x => x.id === 'PRICE') ?? p.priceData.prices[0];
  const offerPrice = p.priceData.prices.find(x => x.id === 'OFFER_PRICE');
  const current = offerPrice ?? regular;
  const soldByWeight = p.priceData.priceUnitType.toLowerCase() === 'kg';
  const product: Product = {
    id: p.id,
    code: p.code,
    ean: p.ean,
    name: p.productData.name,
    description: p.productData.description,
    brand: p.productData.brand?.name ?? '',
    url: p.productData.url,
    price: current.value.centAmount,
    regularPrice: regular.value.centAmount,
    unitPrice: current.value.centUnitAmount,
    unitPriceUnit: p.priceData.unitPriceUnitType,
    soldByWeight,
    minUnit: p.priceData.minimumUnit,
    stepUnit: p.priceData.intervalUnit,
    available: p.productData.availability === '1' && !p.productData.temporaryOutOfStock,
    category: p.categories?.[0]?.name ?? '',
  };
  if (offerPrice) {
    const o = p.offers?.[0];
    product.offer = { price: offerPrice.value.centAmount, until: o?.to ?? '', label: o?.shortDescription ?? '' };
  }
  const parsed = parseSize(product.description);
  if (parsed) {
    product.size = parsed;
    product.sizeSource = 'description';
  } else if (!soldByWeight && product.unitPrice > 0) {
    const dim = /kg/i.test(product.unitPriceUnit) ? 'mass' : /\bl\b|litro/i.test(product.unitPriceUnit) ? 'volume' : null;
    if (dim) {
      product.size = { amount: Math.round((product.price / product.unitPrice) * 1000), dim, packCount: 1 };
      product.sizeSource = 'derived';
    }
  }
  return product;
}

export async function useZip(zip: string): Promise<Zone> {
  const areas = await getJson<{ groupName: string; shippingAreas: { shippingZoneId: string; enabled: boolean; zone: { id: number; name: string } }[] }[]>(
    `/api/rest/V1.0/shipping/area?shippingMethod=D&zipCode=${encodeURIComponent(zip)}`,
  );
  const area = areas.flatMap(g => g.shippingAreas.map(a => ({ ...a, group: g.groupName }))).find(a => a.enabled);
  if (!area) throw new Error(`Consum does not deliver to postal code ${zip}`);
  zone = { zip, zoneId: String(area.zone.id), shippingZoneId: area.shippingZoneId, name: `${area.group} / ${area.zone.name}` };
  log.info(`Delivery zone for ${zip}: ${zone.name} (${zone.shippingZoneId})`);
  return zone;
}

export async function searchProducts(query: string, limit = 30): Promise<Product[]> {
  const qs = new URLSearchParams({
    page: '1', limit: String(limit), offset: '0', orderById: '13', showProducts: 'true', q: query,
  });
  const data = await getJson<{ totalCount: number; products: RawProduct[] }>(`/api/rest/V1.0/catalog/product?${qs}`);
  log.debug(`search "${query}": ${data.totalCount} results`);
  return data.products.map(toProduct);
}

export async function fetchDeliveryRules(): Promise<DeliveryRules> {
  const source = `${BASE}/site/es/faq`;
  const fallback: DeliveryRules = { threshold: 60, feeBelow: 7, feeAbove: 4, source: 'fallback (FAQ 2026-10-17)', verified: false };
  try {
    requests++;
    const res = await fetch(source);
    const text = (await res.text()).replace(/<[^>]+>/g, ' ').replace(/&euro;/g, '€').replace(/\s+/g, ' ');
    const below = text.match(/son de (\d+(?:[.,]\d+)?)\s*€ para importes de compra inferiores a (\d+)\s*€/i);
    const above = text.match(/A partir de (\d+)\s*€ de compra, los gastos de env[ií]o y preparaci[oó]n ser[aá]n de (\d+(?:[.,]\d+)?)\s*€/i);
    if (!below || !above) {
      log.warn('Delivery rules not found in FAQ, using fallback values');
      return fallback;
    }
    const num = (s: string) => Number(s.replace(',', '.'));
    return { threshold: num(below[2]), feeBelow: num(below[1]), feeAbove: num(above[2]), source, verified: true };
  } catch (e) {
    log.warn(`Delivery rules fetch failed: ${(e as Error).message}`);
    return fallback;
  }
}

export interface Quote {
  products: number;
  delivery: number;
  total: number;
  pricedLines: number;
}

interface RawQuote {
  productsData: { products: unknown[]; summary: { totals: { totalsWithTotalPromotions: { totalWithPromotions: number } } } };
  otherItems: { expenses: { deliveryCosts: number; preparationCosts: number } };
  summary: { totals: { totalOrderAmountToPay: number } };
}

export async function quoteCart(lines: { id: number; quantity: number }[]): Promise<Quote> {
  const path = `/api/rest/V2.0/shopping/cart/zone?shippingMethod=D&shippingZoneId=${zone.shippingZoneId}`;
  const q = await getJson<RawQuote>(path, { products: lines.map(l => ({ id: l.id, quantity: l.quantity, remarks: '' })) });
  const products = q.productsData.summary.totals.totalsWithTotalPromotions.totalWithPromotions;
  const total = q.summary.totals.totalOrderAmountToPay;
  return {
    products,
    delivery: +(total - products).toFixed(2),
    total,
    pricedLines: q.productsData.products.length,
  };
}
