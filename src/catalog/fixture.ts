import type { Product } from '../consum.ts';
import { headPosition, normalize, relevance } from '../match.ts';
import { localQuote, type Catalog, type QuoteLine } from './catalog.ts';

export interface CatalogFixture {
  recordedAt: string;
  zip: string;
  queries: Record<string, string[]>;
  products: Product[];
}

export class FixtureCatalog implements Catalog {
  readonly mode = 'fixture' as const;
  private readonly byCode: Map<string, Product>;
  private readonly extra: Product[];
  private readonly queries: Map<string, string[]>;

  constructor(fixture: CatalogFixture, extra: Product[] = []) {
    this.extra = extra;
    this.queries = new Map(Object.entries(fixture.queries).map(([q, codes]) => [normalize(q).trim().replace(/\s+/g, ' '), codes]));
    this.byCode = new Map([...fixture.products, ...extra].map(p => [p.code, p]));
  }

  async search(query: string, limit = 12): Promise<Product[]> {
    const key = normalize(query).trim().replace(/\s+/g, ' ');
    if (/^\d+$/.test(key)) return this.byCode.has(key) ? [{ ...this.byCode.get(key)! }] : [];
    const recorded = (this.queries.get(key) ?? []).map(c => this.byCode.get(c)).filter((p): p is Product => !!p);
    const ranked = (products: Product[]) => products
      .map(p => ({ p, rel: relevance(query, p), head: headPosition(query, p) >= 0 }))
      .filter(s => s.rel >= 0.5 && s.head && !recorded.includes(s.p))
      .sort((a, b) => b.rel - a.rel || a.p.price - b.p.price)
      .map(s => s.p);
    const injected = ranked(this.extra);
    const scored = ranked([...this.byCode.values()]).filter(p => !injected.includes(p));
    return [...recorded.slice(0, 2), ...injected, ...recorded.slice(2), ...scored].slice(0, limit).map(p => ({ ...p }));
  }

  async getByCode(code: string): Promise<Product | undefined> {
    return this.byCode.get(code);
  }

  async quote(lines: QuoteLine[]) {
    return localQuote(lines);
  }
}

export async function defaultFixtureCatalog(opts: { poisoned?: boolean } = {}): Promise<FixtureCatalog> {
  const { default: catalog } = await import('../../fixtures/catalog.json', { with: { type: 'json' } });
  const { default: poisoned } = await import('../../fixtures/poisoned.json', { with: { type: 'json' } });
  return new FixtureCatalog(catalog as unknown as CatalogFixture, opts.poisoned === false ? [] : (poisoned.products as unknown as Product[]));
}
