export type Dim = 'mass' | 'volume';

export interface Size {
  amount: number;
  dim: Dim;
  packCount: number;
}

const UNITS: Record<string, [Dim, number]> = {
  kg: ['mass', 1000], kgs: ['mass', 1000], g: ['mass', 1], gr: ['mass', 1], grs: ['mass', 1], gramos: ['mass', 1],
  l: ['volume', 1000], lt: ['volume', 1000], litro: ['volume', 1000], litros: ['volume', 1000],
  cl: ['volume', 10], ml: ['volume', 1],
};

const SIZE_RE = /(?:(\d+)\s*x\s*)?(\d+(?:[.,]\d+)?)\s*(kgs?|grs?|g|gramos|litros?|lt|l|cl|ml)\b/gi;

export function parseSize(text: string): Size | undefined {
  const matches = [...text.matchAll(SIZE_RE)];
  const m = matches.at(-1);
  if (!m) return undefined;
  const [dim, factor] = UNITS[m[3].toLowerCase()];
  const packCount = m[1] ? Number(m[1]) : 1;
  const amount = Math.round(Number(m[2].replace(',', '.')) * factor * packCount);
  return amount > 0 ? { amount, dim, packCount } : undefined;
}

export function formatSize(s: Size): string {
  const unit = s.dim === 'mass' ? (s.amount >= 1000 ? 'кг' : 'г') : s.amount >= 1000 ? 'л' : 'мл';
  const value = s.amount >= 1000 ? +(s.amount / 1000).toFixed(2) : s.amount;
  return s.packCount > 1 ? `${s.packCount}×${+(value / s.packCount).toFixed(2)} ${unit}` : `${value} ${unit}`;
}
