import type { Option, ItemResult } from './match.ts';
import type { Plan } from './plan.ts';
import type { Product } from './consum.ts';
import { formatSize } from './size.ts';

const eur = (n: number) => `${n.toFixed(2)} €`;

function unitPrice(p: Product): string {
  return `${eur(p.unitPrice)}/${p.unitPriceUnit.replace(/^1\s*/, '').toLowerCase() || 'ud'}`;
}

function qty(o: Option): string {
  return o.product.soldByWeight ? `${o.units} kg` : `${o.units} pcs`;
}

function row(o: Option): string {
  const p = o.product;
  const size = p.size ? formatSize(p.size) : p.soldByWeight ? 'by weight' : '?';
  const name = `[${p.description}](${p.url})`;
  return `| ${name} | ${p.brand || '—'} | ${size} | ${eur(p.price)} | ${unitPrice(p)} | ${qty(o)} | ${eur(o.cost)} | ${o.notes.join('; ')} |`;
}

const HEAD = '| Product | Brand | Size | Price | Unit price | Qty | Total | Notes |\n|---|---|---|---|---|---|---|---|';

function itemSection(r: ItemResult, i: number): string {
  const need = r.need ? ` — need ${formatSize({ amount: r.need.amount, dim: r.need.dim, packCount: 1 })}` : '';
  const lines = [`### ${i + 1}. ${r.item.query} ×${r.item.quantity ?? 1}${need}`];
  if (r.pick) lines.push('', '**Pick:**', '', HEAD, row(r.pick));
  else lines.push('', '**Nothing in stock.**');
  if (r.alternatives.length) lines.push('', '**Alternatives:**', '', HEAD, ...r.alternatives.map(row));
  if (r.unavailable.length) lines.push('', `Out of stock: ${r.unavailable.map(p => p.description).join(', ')}`);
  if (r.uncertainties.length) lines.push('', ...r.uncertainties.map(u => `> ⚠️ ${u}`));
  return lines.join('\n');
}

export function toMarkdown(plan: Plan): string {
  const missing = plan.items.filter(r => !r.pick).map(r => r.item.query);
  const d = plan.delivery;
  const lines = [
    `# Consum basket — ${plan.createdAt.slice(0, 16).replace('T', ' ')} UTC`,
    '',
    `| | |`,
    `|---|---|`,
    `| Delivery zone | ${plan.zone.zip ? `${plan.zone.zip} — ${plan.zone.name}` : '⚠️ no zip_code, assortment may differ'} |`,
    `| Products | **${eur(plan.subtotal)}** |`,
    `| Delivery | ${eur(plan.deliveryFee)} (${d.feeBelow} € under ${d.threshold} €, ${d.feeAbove} € from ${d.threshold} €${d.verified ? '' : ', ⚠️ not verified on the site'}) |`,
    `| Total | **${eur(plan.total)}** ${plan.totalsSource === 'consum-cart-quote' ? '(priced by the Consum cart engine)' : '(⚠️ local estimate)'} |`,
  ];
  if (plan.budget !== undefined) lines.push(`| Budget | ${eur(plan.budget)} — ${plan.withinBudget ? '✅ within' : '❌ over'} |`);
  if (plan.thresholdNote) lines.push('', `💡 ${plan.thresholdNote}`);
  if (missing.length) lines.push('', `❌ Not found: ${missing.join(', ')}`);
  lines.push('', 'Prices from the site at run time. No order was placed: this is a draft for a human to review.', '');
  lines.push(...plan.items.map(itemSection).flatMap(s => [s, '']));
  return lines.join('\n');
}

export function searchTable(products: Product[]): string {
  return [
    '| Code | Product | Brand | Size | Price | Unit price | In stock |',
    '|---|---|---|---|---|---|---|',
    ...products.map(p => `| ${p.code} | ${p.description} | ${p.brand || '—'} | ${p.size ? formatSize(p.size) : p.soldByWeight ? 'by weight' : '?'} | ${eur(p.price)}${p.offer ? ` (was ${eur(p.regularPrice)})` : ''} | ${unitPrice(p)} | ${p.available ? '✅' : '❌'} |`),
  ].join('\n');
}
