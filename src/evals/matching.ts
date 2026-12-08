import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { defaultFixtureCatalog } from '../catalog/fixture.ts';
import { DEFAULT_RULES, matchItem, type ListItem, type Rules } from '../match.ts';
import { findCandidates } from '../plan.ts';

interface GoldenCase { id: string; item: ListItem; bought: string; accept: string[] }

export const GATES = { coldAccepted: 0.75, historyExact: 0.9, maxSilentWrong: 2 };

interface Outcome { pick?: string; pickName?: string; accepted: boolean; exact: boolean; flagged: boolean }

export async function runMatchingEval() {
  const { cases } = JSON.parse(await readFile('evals/golden-matching.json', 'utf8')) as { cases: GoldenCase[] };
  const catalog = await defaultFixtureCatalog({ poisoned: false });
  const search = (q: string, limit?: number) => catalog.search(q, limit);
  const bought = await Promise.all(cases.map(async c => [c.bought, (await catalog.getByCode(c.bought))!.description] as const));
  const historyRules: Rules = { ...DEFAULT_RULES, history: Object.fromEntries(bought) };

  const evaluate = async (c: GoldenCase, rules: Rules): Promise<Outcome> => {
    const r = matchItem(c.item, await findCandidates(c.item, rules, search), rules);
    const pick = r.pick?.product.code;
    return { pick, pickName: r.pick?.product.description, accepted: !!pick && c.accept.includes(pick), exact: pick === c.bought, flagged: !r.pick || r.uncertainties.length > 0 };
  };

  const started = Date.now();
  const rows: { id: string; query: string; cold: Outcome; history: Outcome }[] = [];
  for (const c of cases) rows.push({ id: c.id, query: c.item.query, cold: await evaluate(c, DEFAULT_RULES), history: await evaluate(c, historyRules) });
  const n = rows.length;
  const count = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).length;
  const summary = {
    cases: n,
    cold_accepted: count(r => r.cold.accepted),
    cold_exact: count(r => r.cold.exact),
    cold_silent_wrong: count(r => !r.cold.accepted && !r.cold.flagged),
    history_exact: count(r => r.history.exact),
    history_silent_wrong: count(r => !r.history.accepted && !r.history.flagged),
    llm_calls: 0,
    seconds: +((Date.now() - started) / 1000).toFixed(2),
  };
  const failures = [
    summary.cold_accepted / n < GATES.coldAccepted && `cold accepted ${summary.cold_accepted}/${n} < ${GATES.coldAccepted * 100}%`,
    summary.history_exact / n < GATES.historyExact && `history exact ${summary.history_exact}/${n} < ${GATES.historyExact * 100}%`,
    summary.cold_silent_wrong > GATES.maxSilentWrong && `${summary.cold_silent_wrong} silent wrong picks > ${GATES.maxSilentWrong}`,
  ].filter((f): f is string => !!f);
  return { summary, rows, failures };
}

function toMarkdown({ summary, rows, failures }: Awaited<ReturnType<typeof runMatchingEval>>): string {
  const mark = (o: Outcome) => (o.exact ? 'exact' : o.accepted ? 'ok' : o.flagged ? 'wrong, flagged' : '**wrong, silent**');
  return [
    '# Matching golden set (offline, deterministic)',
    '',
    `| Metric | Result |`,
    `|---|---|`,
    `| Cases | ${summary.cases} |`,
    `| Cold start: acceptable product | ${summary.cold_accepted}/${summary.cases} |`,
    `| Cold start: exactly the bought product | ${summary.cold_exact}/${summary.cases} |`,
    `| Cold start: wrong and not flagged for review | ${summary.cold_silent_wrong} |`,
    `| With order history: exactly the bought product | ${summary.history_exact}/${summary.cases} |`,
    `| LLM calls / runtime | 0 / ${summary.seconds} s |`,
    `| Gate | ${failures.length ? `FAIL: ${failures.join('; ')}` : 'pass'} |`,
    '',
    '| Case | Line | Cold pick | Cold | With history |',
    '|---|---|---|---|---|',
    ...rows.map(r => `| ${r.id} | ${r.query} | ${r.cold.pickName ?? '-'} | ${mark(r.cold)} | ${mark(r.history)} |`),
    '',
  ].join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runMatchingEval();
  await mkdir('out/evals', { recursive: true });
  const md = toMarkdown(result);
  await writeFile('out/evals/matching.md', md);
  await writeFile('out/evals/matching.json', JSON.stringify(result, null, 2));
  console.log(md);
  if (result.failures.length) process.exitCode = 1;
}
