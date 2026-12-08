import type { Product } from '../consum.ts';

export interface QuoteLine { product: Product; quantity: number }

export interface Quote {
  products: number;
  delivery: number;
  total: number;
  source: 'consum-cart-quote' | 'local-estimate';
  deliveryThreshold: number;
}

export interface Catalog {
  readonly mode: 'live' | 'fixture';
  search(query: string, limit?: number): Promise<Product[]>;
  getByCode(code: string): Promise<Product | undefined>;
  quote(lines: QuoteLine[]): Promise<Quote>;
}

export const DELIVERY = { threshold: 60, feeBelow: 7, feeAbove: 4 };

export function localQuote(lines: QuoteLine[]): Quote {
  const products = +lines.reduce((sum, l) => sum + l.product.price * l.quantity, 0).toFixed(2);
  const delivery = products === 0 ? 0 : products >= DELIVERY.threshold ? DELIVERY.feeAbove : DELIVERY.feeBelow;
  return { products, delivery, total: +(products + delivery).toFixed(2), source: 'local-estimate', deliveryThreshold: DELIVERY.threshold };
}
