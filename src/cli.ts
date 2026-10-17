#!/usr/bin/env -S npx tsx
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { searchWithVariants, buildPlan, type Plan } from './plan.ts';
import { searchTable, toMarkdown } from './report.ts';
import type { ShoppingList } from './match.ts';
import { useZip } from './consum.ts';
import { compactProduct, toCompact } from './compact.ts';
import { loadPreferences, pin, rulesOf } from './prefs.ts';
import { log } from './log.ts';

const USAGE = `Usage:
  consum search "<query>" [--zip <cp>] [--json]   search products (read-only, no login)
  consum plan <list.json> [--zip <cp>] [--out <dir>] [--json]   match a list; writes full JSON + Markdown, prints Markdown or compact JSON
  consum pin "<query>" <code>                pin a query to a product code in preferences.json (deterministic next time)
  consum import-orders [--out <dir>]         read your past orders (login needed) → pins + history in preferences.json, out/history-list.json
  consum login [--remote]                    open a browser, log in manually, save session to .auth/ (--remote: via ssh tunnel + chrome://inspect)
  consum cart                                show the current Consum cart (needs login)
  consum cart-fill <plan.json> [--apply]     add planned items to the cart; dry-run unless --apply
Options: --verbose for debug logs.`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2).filter(a => a !== '--verbose');
  const zip = flag(args, '--zip') ?? process.env.CONSUM_ZIP;
  const positional = args.filter((a, i) => !a.startsWith('--') && !['--zip', '--out', '--cdp'].includes(args[i - 1]));
  switch (cmd) {
    case 'search': {
      const query = positional.join(' ');
      if (!query) throw new Error('search needs a query');
      const searchZip = zip ?? (await loadPreferences()).zip_code;
      if (searchZip) await useZip(searchZip);
      const seen = new Set<string>();
      const products = (await searchWithVariants(query)).filter(p => !seen.has(p.code) && seen.add(p.code));
      console.log(args.includes('--json') ? JSON.stringify(products.map(compactProduct)) : searchTable(products));
      return;
    }
    case 'plan': {
      if (!positional[0]) throw new Error('plan needs a list.json path');
      const list = JSON.parse(await readFile(positional[0], 'utf8')) as ShoppingList;
      if (!Array.isArray(list.items) || !list.items.length) throw new Error('list.items must be a non-empty array');
      const prefs = await loadPreferences();
      list.zip_code = zip ?? list.zip_code ?? prefs.zip_code;
      list.budget ??= prefs.budget;
      const plan = await buildPlan(list, rulesOf(prefs));
      const dir = flag(args, '--out') ?? 'out';
      await mkdir(dir, { recursive: true });
      const stamp = plan.createdAt.replace(/[:.]/g, '-').slice(0, 19);
      const md = toMarkdown(plan);
      await writeFile(join(dir, `plan-${stamp}.json`), JSON.stringify(plan, null, 2));
      await writeFile(join(dir, `plan-${stamp}.md`), md);
      console.log(args.includes('--json') ? JSON.stringify(toCompact(plan)) : md);
      log.info(`Saved ${join(dir, `plan-${stamp}.json`)} and .md`);
      return;
    }
    case 'pin': {
      const [query, code] = [positional.slice(0, -1).join(' '), positional.at(-1)];
      if (!query || !code || !/^\d+$/.test(code)) throw new Error('usage: pin "<query>" <product code>');
      await pin(query, code);
      return;
    }
    case 'import-orders': {
      const { fetchOrderLines, historyFrom } = await import('./orders.ts');
      const { mergeHistory } = await import('./prefs.ts');
      const lines = await fetchOrderLines();
      const { pins, history, list } = historyFrom(lines);
      const { added, kept } = await mergeHistory(pins, history);
      const dir = flag(args, '--out') ?? 'out';
      await mkdir(dir, { recursive: true });
      const listPath = join(dir, 'history-list.json');
      await writeFile(listPath, JSON.stringify({ store: 'consum', items: list }, null, 2));
      console.log(JSON.stringify({ order_lines: lines.length, products: Object.keys(history).length, pins_added: added, pins_kept_existing: kept, list: listPath }));
      return;
    }
    case 'login': {
      const { login } = await import('./cart.ts');
      await login({ remotePort: args.includes('--remote') ? 9222 : undefined, cdp: flag(args, '--cdp') });
      return;
    }
    case 'cart': {
      const { readCart, formatCart } = await import('./cart.ts');
      console.log(formatCart(await readCart()));
      return;
    }
    case 'cart-fill': {
      if (!positional[0]) throw new Error('cart-fill needs a plan.json path');
      const plan = JSON.parse(await readFile(positional[0], 'utf8')) as Plan;
      const { fillCart } = await import('./cart.ts');
      await fillCart(plan, { apply: args.includes('--apply') });
      return;
    }
    default:
      console.log(USAGE);
      if (cmd && cmd !== 'help' && cmd !== '--help') process.exitCode = 1;
  }
}

main().catch(e => {
  log.error((e as Error).message);
  process.exitCode = 1;
});
