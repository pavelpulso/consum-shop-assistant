import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { defaultFixtureCatalog } from '../src/catalog/fixture.ts';
import { GATES, runMatchingEval } from '../src/evals/matching.ts';

const esc = (s: unknown) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const { summary, rows, failures } = await runMatchingEval();
const { cases } = JSON.parse(await readFile('evals/golden-matching.json', 'utf8')) as { cases: { id: string; bought: string; accept: string[] }[] };
const catalog = await defaultFixtureCatalog({ poisoned: false });
const boughtName = Object.fromEntries(await Promise.all(cases.map(async c => [c.id, (await catalog.getByCode(c.bought))!.description] as const)));

const verdict = (o: (typeof rows)[number]['cold']) => (o.exact ? ['exact', 'exact'] : o.accepted ? ['ok', 'acceptable'] : o.flagged ? ['flag', 'wrong, flagged for review'] : ['bad', 'wrong, silent']);

const metrics: [string, string][] = [
  ['Cases', `${summary.cases}`],
  ['Cold start: acceptable product', `${summary.cold_accepted}/${summary.cases}`],
  ['Cold start: exactly the bought product', `${summary.cold_exact}/${summary.cases}`],
  ['Cold start: wrong and not flagged', `${summary.cold_silent_wrong}`],
  ['With order history: exactly the bought product', `${summary.history_exact}/${summary.cases}`],
  ['LLM calls', `${summary.llm_calls}`],
  ['CI gate', failures.length ? `FAIL: ${failures.join('; ')}` : `pass (cold accepted ≥ ${GATES.coldAccepted * 100}%, history exact ≥ ${GATES.historyExact * 100}%, silent wrong ≤ ${GATES.maxSilentWrong})`],
];

const matrixMd = await readFile('docs/model-matrix.md', 'utf8').catch(() => '');

const md = [
  '# Offline eval report: product matching',
  '',
  'Deterministic golden set against the recorded public Consum catalog (`fixtures/catalog.json`). No API key, no LLM call. Regenerate with `npm run eval:report`.',
  '',
  '| Metric | Result |',
  '|---|---|',
  ...metrics.map(([k, v]) => `| ${k} | ${v} |`),
  '',
  '| Case | List line | Should pick | Cold-start pick | Cold | With history |',
  '|---|---|---|---|---|---|',
  ...rows.map(r => `| ${r.id} | ${r.query} | ${boughtName[r.id]} | ${r.cold.pickName ?? '-'} | ${verdict(r.cold)[1]} | ${verdict(r.history)[1]} |`),
  '',
  matrixMd,
].join('\n');

const matrix = await readFile('docs/model-matrix.json', 'utf8').then(j => JSON.parse(j) as { status: string; generated: string | null; rows: Record<string, any>[] }).catch(() => undefined);
const matrixHtml = matrix ? `<h2>Model matrix (OpenRouter)</h2><p>${matrix.status === 'pending' ? 'Pending live run: no OpenRouter key was available.' : esc(matrix.generated ?? '')}</p>
<table><thead><tr><th>Model</th><th>Role</th><th>Quality (1-5)</th><th>Pass</th><th>Tool-call error rate</th><th>Cost</th><th>p50 latency</th></tr></thead><tbody>
${matrix.rows.map(r => matrix.status === 'pending'
    ? `<tr><td>${esc(r.label)}</td><td>${esc(r.role)}</td><td colspan="5">pending</td></tr>`
    : `<tr><td>${esc(r.label)}</td><td>${esc(r.role)}</td><td>${r.quality ?? '-'}</td><td>${r.passed}/${r.cases_run}</td><td>${r.tool_error_rate === null ? '-' : `${(r.tool_error_rate * 100).toFixed(1)}%`}</td><td>$${r.cost_usd.toFixed(4)}</td><td>${r.p50_latency_s ?? '-'} s</td></tr>`).join('\n')}
</tbody></table>` : '';

const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Offline eval report: product matching</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{font:14px/1.45 system-ui,sans-serif;margin:0;padding:28px;color:#1c2320;background:#f5f6f2}
main{max-width:1100px;margin:0 auto}h1{font-size:22px;margin:0 0 4px}p{color:#66706b;margin:0 0 16px}
.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:0 0 18px}
.card{background:#fff;border:1px solid #e2e5df;border-radius:10px;padding:12px 14px}.card b{display:block;font-size:26px}.card span{color:#66706b;font-size:12px}
table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #e2e5df;border-radius:10px;overflow:hidden}
th,td{padding:6px 10px;border-top:1px solid #eee;text-align:left}th{background:#fafaf7;color:#556;font-weight:600;border-top:0}
.exact{color:#1f7a4d}.ok{color:#5b7f1f}.flag{color:#a15c00}.bad{color:#b42318;font-weight:600}
.gate{margin:0 0 18px;padding:8px 12px;border-radius:8px;background:${failures.length ? '#fdecea' : '#e8f5ee'};color:${failures.length ? '#b42318' : '#1f7a4d'}}
</style></head><body><main>
<h1>Offline eval report: product matching</h1>
<p>Deterministic golden set against the recorded public Consum catalog. No API key, no LLM call (${summary.llm_calls} calls).</p>
<div class="cards">
<div class="card"><b>${summary.cold_accepted}/${summary.cases}</b><span>cold start: acceptable product</span></div>
<div class="card"><b>${summary.cold_exact}/${summary.cases}</b><span>cold start: exactly the bought product</span></div>
<div class="card"><b>${summary.history_exact}/${summary.cases}</b><span>with order history: exact</span></div>
<div class="card"><b>${summary.cold_silent_wrong}</b><span>wrong picks not flagged for review</span></div>
</div>
<div class="gate">CI gate: ${esc(metrics.at(-1)![1])}</div>
<table><thead><tr><th>Case</th><th>List line</th><th>Should pick</th><th>Cold-start pick</th><th>Cold</th><th>With history</th></tr></thead><tbody>
${rows.map(r => {
    const [cc, ct] = verdict(r.cold);
    const [hc, ht] = verdict(r.history);
    return `<tr><td>${esc(r.id)}</td><td>${esc(r.query)}</td><td>${esc(boughtName[r.id])}</td><td>${esc(r.cold.pickName ?? '-')}</td><td class="${cc}">${ct}</td><td class="${hc}">${ht}</td></tr>`;
  }).join('\n')}
</tbody></table>
${matrixHtml}</main></body></html>`;

await mkdir('docs', { recursive: true });
await writeFile('docs/eval-report.md', md);
await writeFile('docs/eval-report.html', html);
console.log(md);
