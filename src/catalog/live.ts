import { quoteCart, searchProducts, useZip, type Product } from '../consum.ts';
import { DELIVERY, localQuote, type Catalog, type QuoteLine } from './catalog.ts';

export class LiveCatalog implements Catalog {
  readonly mode = 'live' as const;
  private zoneReady?: Promise<unknown>;

  constructor(private readonly zip?: string) {}

  private ready(): Promise<unknown> {
    this.zoneReady ??= this.zip ? useZip(this.zip) : Promise.resolve();
    return this.zoneReady;
  }

  async search(query: string, limit = 12): Promise<Product[]> {
    await this.ready();
    return searchProducts(query, limit);
  }

  async getByCode(code: string): Promise<Product | undefined> {
    await this.ready();
    return (await searchProducts(code, 3)).find(p => p.code === code);
  }

  async quote(lines: QuoteLine[]) {
    await this.ready();
    try {
      const q = await quoteCart(lines.map(l => ({ id: l.product.id, quantity: l.quantity })));
      return { products: q.products, delivery: q.delivery, total: q.total, source: 'consum-cart-quote' as const, deliveryThreshold: DELIVERY.threshold };
    } catch {
      return localQuote(lines);
    }
  }
}
