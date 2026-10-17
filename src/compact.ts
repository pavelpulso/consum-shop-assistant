import type { Product } from './consum.ts';
import type { Option } from './match.ts';
import { formatSize } from './size.ts';
import type { Plan } from './plan.ts';

const unit = (p: Product) => `${p.unitPrice}/${p.unitPriceUnit.replace(/^1\s*/, '').toLowerCase() || 'ud'}`;

export const compactProduct = (p: Product) => ({
  code: p.code,
  name: p.description,
  brand: p.brand || undefined,
  price: p.price,
  unit: unit(p),
  size: p.size ? formatSize(p.size) : p.soldByWeight ? 'granel' : undefined,
  ...(p.offer ? { offer_until: p.offer.until.slice(0, 10) } : {}),
  ...(p.available ? {} : { available: false }),
});

const brief = (o: Option) => ({
  code: o.product.code,
  name: o.product.description,
  qty: o.units,
  cost: o.cost,
  unit: unit(o.product),
  ...(o.product.offer ? { offer_until: o.product.offer.until.slice(0, 10) } : {}),
});

export function toCompact(plan: Plan) {
  const items = plan.items.map(r => {
    const review = !r.pick || r.uncertainties.length > 0;
    return {
      q: r.item.query,
      ...(r.pick ? { pick: brief(r.pick) } : {}),
      ...(r.pinned ? { pinned: true } : {}),
      ...(review ? { review: r.uncertainties, alt: r.alternatives.slice(0, 3).map(brief) } : {}),
    };
  });
  return {
    zone: plan.zone.zip ?? null,
    products: plan.subtotal,
    delivery: plan.deliveryFee,
    total: plan.total,
    budget_ok: plan.withinBudget ?? null,
    to_threshold: plan.subtotal < plan.delivery.threshold ? +(plan.delivery.threshold - plan.subtotal).toFixed(2) : 0,
    needs_review: items.filter(i => 'review' in i).length,
    items,
    stats: plan.stats,
  };
}
