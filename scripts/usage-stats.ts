import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Plan } from '../src/plan.ts';

const ADD_ON_MAX_LINES = 3;
const PLAN_FILE = /^plan-.*\.json$/;
const CART_ROW = /^\|\s*(\d+)\s*\|[^|]*\|\s*(\d+)\s*\|/;

const args = process.argv.slice(2);
const getFlag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dir = args[0] && !args[0].startsWith('--') ? args[0] : 'out';
const cartPath = getFlag('--cart');
const cartSession = getFlag('--cart-session');

const roundTo = (n: number, step: number) => Math.round(n / step) * step;
const range = (xs: number[], step = 1) => (xs.length ? `${roundTo(Math.min(...xs), step)}–${roundTo(Math.max(...xs), step)}` : 'not recorded');
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');
const getQueryKey = (q: string) => q.toLowerCase().trim();
const getPickCode = (it: Plan['items'][number]) => it.pick?.product.code;

const files = (await readdir(dir)).filter(f => PLAN_FILE.test(f)).sort();
const plans: Plan[] = await Promise.all(files.map(async f => JSON.parse(await readFile(join(dir, f), 'utf8')) as Plan));
plans.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

const sessions = new Map<string, Plan[]>();
for (const p of plans) {
  const day = p.createdAt.slice(0, 10);
  sessions.set(day, [...(sessions.get(day) ?? []), p]);
}

const outcome = { pinned: 0, matched: 0, removedByUser: 0, kept: 0, keptFlagged: 0, replacedFlagged: 0, replacedSilent: 0 };
const basketLines: number[] = [];
const basketUnits: number[] = [];
const basketSubtotals: number[] = [];
const engineSeconds: number[] = [];
let runErrors = 0;
const finalCodesBySession = new Map<string, Map<string, number>>();

for (const [day, runs] of sessions) {
  for (const r of runs) {
    runErrors += r.errors.length;
    if (r.items.length > ADD_ON_MAX_LINES) engineSeconds.push(r.stats.seconds);
  }
  let lastFull = runs.length - 1;
  while (lastFull > 0 && runs[lastFull].items.length <= ADD_ON_MAX_LINES) lastFull--;
  const finalByQuery = new Map<string, Plan['items'][number]>();
  for (const r of runs.slice(lastFull)) for (const it of r.items) finalByQuery.set(getQueryKey(it.item.query), it);

  const firstByQuery = new Map<string, Plan['items'][number]>();
  for (const r of runs) for (const it of r.items) if (!firstByQuery.has(getQueryKey(it.item.query))) firstByQuery.set(getQueryKey(it.item.query), it);

  for (const [q, first] of firstByQuery) {
    if (first.pinned) {
      outcome.pinned++;
      continue;
    }
    outcome.matched++;
    const isFlagged = first.uncertainties.length > 0;
    const final = finalByQuery.get(q);
    if (!final) outcome.removedByUser++;
    else if (getPickCode(final) === getPickCode(first)) isFlagged ? outcome.keptFlagged++ : outcome.kept++;
    else isFlagged ? outcome.replacedFlagged++ : outcome.replacedSilent++;
  }

  const finals = [...finalByQuery.values()].filter(it => it.pick);
  basketLines.push(finals.length);
  basketUnits.push(finals.reduce((s, it) => s + (it.pick?.units ?? 0), 0));
  basketSubtotals.push(finals.reduce((s, it) => s + (it.pick?.cost ?? 0), 0));
  finalCodesBySession.set(day, new Map(finals.map(it => [getPickCode(it)!, it.pick!.units])));
}

const days = [...sessions.keys()];
const stayed = outcome.matched - outcome.removedByUser;
const rows: [string, string][] = [
  ['Period (plan runs, UTC dates)', days.length ? `${days[0]} → ${days.at(-1)}` : 'not recorded'],
  ['Basket sessions (one per day with plan runs)', `${sessions.size}`],
  ['Plan runs (incl. re-plans after edits)', `${plans.length}`],
  ['Plan runs with errors', `${runErrors}`],
  ['Engine time per full plan run, s (min–max)', range(engineSeconds)],
  ['Final basket lines (min–max, median)', `${range(basketLines)}, ${median(basketLines)}`],
  ['Final basket units (min–max)', range(basketUnits)],
  ['Total basket lines across sessions', `${basketLines.reduce((a, b) => a + b, 0)}`],
  ['Basket subtotal, € (rounded to 10)', range(basketSubtotals, 10)],
  ['Lines resolved by pin (history / earlier choice)', `${outcome.pinned}`],
  ['Lines picked by the matcher', `${outcome.matched}`],
  ['…removed by the user (list change, not a pick error)', `${outcome.removedByUser}`],
  ['…kept as picked', `${outcome.kept + outcome.keptFlagged} of ${stayed} (${pct(outcome.kept + outcome.keptFlagged, stayed)})`],
  ['…replaced, had been flagged for review', `${outcome.replacedFlagged} of ${stayed}`],
  ['…replaced, not flagged (silent miss)', `${outcome.replacedSilent} of ${stayed}`],
];

if (cartPath && cartSession) {
  const cart = new Map<string, number>();
  for (const line of (await readFile(cartPath, 'utf8')).split('\n')) {
    const m = CART_ROW.exec(line);
    if (m) cart.set(m[1], Number(m[2]));
  }
  const planned = finalCodesBySession.get(cartSession) ?? new Map<string, number>();
  const codes = [...planned.keys()];
  rows.push(
    [`Cart after user edits vs plan (${cartSession}): unchanged`, `${codes.filter(c => cart.get(c) === planned.get(c)).length} of ${planned.size}`],
    ['…quantity changed', `${codes.filter(c => cart.has(c) && cart.get(c) !== planned.get(c)).length}`],
    ['…removed in the store', `${codes.filter(c => !cart.has(c)).length}`],
    ['…added by hand in the store', `${[...cart.keys()].filter(c => !planned.has(c)).length}`],
  );
}

console.log('| Metric | Value |\n|---|---|');
for (const [k, v] of rows) console.log(`| ${k} | ${v} |`);
