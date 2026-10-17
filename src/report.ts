import type { Option, ItemResult } from './match.ts';
import type { Plan } from './plan.ts';
import type { Product } from './consum.ts';
import { formatSize } from './size.ts';

const eur = (n: number) => `${n.toFixed(2)} €`;

function unitPrice(p: Product): string {
  return `${eur(p.unitPrice)}/${p.unitPriceUnit.replace(/^1\s*/, '').toLowerCase() || 'ud'}`;
}

function qty(o: Option): string {
  return o.product.soldByWeight ? `${o.units} кг` : `${o.units} шт`;
}

function row(o: Option): string {
  const p = o.product;
  const size = p.size ? formatSize(p.size) : p.soldByWeight ? 'на вес' : '?';
  const name = `[${p.description}](${p.url})`;
  return `| ${name} | ${p.brand || '—'} | ${size} | ${eur(p.price)} | ${unitPrice(p)} | ${qty(o)} | ${eur(o.cost)} | ${o.notes.join('; ')} |`;
}

const HEAD = '| Товар | Бренд | Фасовка | Цена | Цена за ед. | Кол-во | Сумма | Заметки |\n|---|---|---|---|---|---|---|---|';

function itemSection(r: ItemResult, i: number): string {
  const need = r.need ? ` — нужно ${formatSize({ amount: r.need.amount, dim: r.need.dim, packCount: 1 })}` : '';
  const lines = [`### ${i + 1}. ${r.item.query} ×${r.item.quantity ?? 1}${need}`];
  if (r.pick) lines.push('', '**Выбор:**', '', HEAD, row(r.pick));
  else lines.push('', '**Не найдено в наличии.**');
  if (r.alternatives.length) lines.push('', '**Альтернативы:**', '', HEAD, ...r.alternatives.map(row));
  if (r.unavailable.length) lines.push('', `Нет в наличии: ${r.unavailable.map(p => p.description).join(', ')}`);
  if (r.uncertainties.length) lines.push('', ...r.uncertainties.map(u => `> ⚠️ ${u}`));
  return lines.join('\n');
}

export function toMarkdown(plan: Plan): string {
  const missing = plan.items.filter(r => !r.pick).map(r => r.item.query);
  const d = plan.delivery;
  const lines = [
    `# Корзина Consum — ${plan.createdAt.slice(0, 16).replace('T', ' ')} UTC`,
    '',
    `| | |`,
    `|---|---|`,
    `| Зона доставки | ${plan.zone.zip ? `${plan.zone.zip} — ${plan.zone.name}` : '⚠️ не указан zip_code — ассортимент может отличаться'} |`,
    `| Товары | **${eur(plan.subtotal)}** |`,
    `| Доставка | ${eur(plan.deliveryFee)} (${d.feeBelow} € до ${d.threshold} €, ${d.feeAbove} € от ${d.threshold} €${d.verified ? '' : ', ⚠️ не проверено на сайте'}) |`,
    `| Итого | **${eur(plan.total)}** ${plan.totalsSource === 'consum-cart-quote' ? '(посчитано движком корзины Consum)' : '(⚠️ локальная оценка)'} |`,
  ];
  if (plan.budget !== undefined) lines.push(`| Бюджет | ${eur(plan.budget)} — ${plan.withinBudget ? '✅ укладываемся' : '❌ превышен'} |`);
  if (plan.thresholdNote) lines.push('', `💡 ${plan.thresholdNote}`);
  if (missing.length) lines.push('', `❌ Не найдено: ${missing.join(', ')}`);
  lines.push('', 'Цены с сайта на момент запуска; заказ не оформлен — только черновик для проверки человеком.', '');
  lines.push(...plan.items.map(itemSection).flatMap(s => [s, '']));
  return lines.join('\n');
}

export function searchTable(products: Product[]): string {
  return [
    '| Код | Товар | Бренд | Фасовка | Цена | Цена за ед. | Наличие |',
    '|---|---|---|---|---|---|---|',
    ...products.map(p => `| ${p.code} | ${p.description} | ${p.brand || '—'} | ${p.size ? formatSize(p.size) : p.soldByWeight ? 'на вес' : '?'} | ${eur(p.price)}${p.offer ? ` (было ${eur(p.regularPrice)})` : ''} | ${unitPrice(p)} | ${p.available ? '✅' : '❌'} |`),
  ].join('\n');
}
