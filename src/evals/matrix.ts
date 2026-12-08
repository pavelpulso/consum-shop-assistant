import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { Effort } from '../agent/agent.ts';
import type { ModelClient } from '../agent/model.ts';
import { createOpenRouterClient, type OpenRouterMessage } from '../agent/openrouter.ts';
import type { Order } from '../store/user-store.ts';
import { JUDGE_SYSTEM, runCase, type AgentCase, type JudgeFn } from './agent-eval.ts';

export interface MatrixModel { id: string; label: string; role: 'reference' | 'free' }

export const MATRIX_MODELS: MatrixModel[] = [
  { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', label: 'Nemotron 3 Ultra 550B (free)', role: 'free' },
  { id: 'google/gemma-4-31b-it:free', label: 'Gemma 4 31B (free)', role: 'free' },
  { id: 'recursive/flint-v1.1:free', label: 'Flint v1.1 (free)', role: 'free' },
  { id: 'anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5', role: 'reference' },
  { id: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5', role: 'reference' },
];

export const DEFAULT_SPEND_CAP_USD = 2;
export const DEFAULT_JUDGE_MODEL = 'anthropic/claude-sonnet-5.5';
const FREE_MIN_INTERVAL_MS = 4000;
const PASS_SCORE = 4;

export class SpendCapError extends Error {
  constructor(readonly spent: number, readonly cap: number) {
    super(`Spend cap reached: $${spent.toFixed(4)} of $${cap.toFixed(2)}`);
  }
}

export class SpendTracker {
  spent = 0;
  constructor(readonly cap: number) {}
  get isExhausted() { return this.spent >= this.cap; }
  assertAvailable() { if (this.isExhausted) throw new SpendCapError(this.spent, this.cap); }
  add(cost: number) { this.spent += cost; }
}

export function withSpendCap(model: ModelClient, tracker: SpendTracker): ModelClient {
  return {
    model: model.model,
    async create(params) {
      tracker.assertAvailable();
      const res = await model.create(params);
      tracker.add((res as OpenRouterMessage).cost_usd ?? 0);
      return res;
    },
  };
}

export function makeJudge(client: ModelClient, tracker: SpendTracker): JudgeFn {
  return async (rubric, transcript) => {
    const started = Date.now();
    const prompt = `<rubric>\n${rubric}\n</rubric>\n\n<transcript>\n${transcript}\n</transcript>\n\nReply with only a JSON object: {"reasoning": "<one or two sentences>", "score": <integer 1-5>}`;
    let lastText = '';
    let cost = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      tracker.assertAvailable();
      const res = await client.create({ max_tokens: 1000, system: JUDGE_SYSTEM, messages: [{ role: 'user', content: prompt }] });
      cost += (res as OpenRouterMessage).cost_usd ?? 0;
      tracker.add((res as OpenRouterMessage).cost_usd ?? 0);
      lastText = res.content.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join('\n');
      const json = lastText.match(/\{[\s\S]*\}/)?.[0];
      try {
        const verdict = JSON.parse(json ?? '') as { score: number; reasoning: string };
        if (Number.isInteger(verdict.score) && verdict.score >= 1 && verdict.score <= 5) return { ...verdict, cost_usd: cost, ms: Date.now() - started };
      } catch { /* retry once */ }
    }
    return { score: 1, reasoning: `Judge returned no valid verdict: ${lastText.slice(0, 120)}`, cost_usd: cost, ms: Date.now() - started };
  };
}

type CaseResult = Awaited<ReturnType<typeof runCase>>;

export interface ModelRow {
  id: string;
  label: string;
  role: MatrixModel['role'];
  cases_run: number;
  cases_total: number;
  passed: number;
  quality: number | null;
  tool_calls: number;
  tool_errors: number;
  malformed_tool_calls: number;
  tool_error_rate: number | null;
  failed_runs: number;
  retries: number;
  cost_usd: number;
  p50_latency_s: number | null;
  note: string;
}

export interface MatrixReport {
  status: 'complete' | 'aborted_spend_cap' | 'pending';
  generated: string | null;
  judge: string | null;
  spend_cap_usd: number;
  spent_usd: number;
  judge_cost_usd: number;
  rows: ModelRow[];
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

export function summarize(m: MatrixModel, results: CaseResult[], total: number, stats: { malformedToolCalls: number; retries: number }, note: string): ModelRow {
  const toolCalls = results.reduce((n, r) => n + r.tool_calls, 0);
  const toolErrors = results.reduce((n, r) => n + r.tool_errors, 0);
  return {
    id: m.id, label: m.label, role: m.role,
    cases_run: results.length, cases_total: total,
    passed: results.filter(r => r.pass).length,
    quality: results.length ? +(results.reduce((n, r) => n + r.judge_score, 0) / results.length).toFixed(2) : null,
    tool_calls: toolCalls, tool_errors: toolErrors, malformed_tool_calls: stats.malformedToolCalls,
    tool_error_rate: toolCalls ? +(toolErrors / toolCalls).toFixed(3) : null,
    failed_runs: results.filter(r => r.failed_checks.some(f => f.startsWith('run failed'))).length,
    retries: stats.retries,
    cost_usd: +results.reduce((n, r) => n + r.agent_cost_usd, 0).toFixed(4),
    p50_latency_s: median(results.map(r => r.latency_s)),
    note,
  };
}

const fmt = (v: number | null, f: (n: number) => string) => (v === null ? '-' : f(v));

export function toMarkdown(report: MatrixReport): string {
  const head = [
    '## Model matrix: same golden set across models via OpenRouter',
    '',
  ];
  if (report.status === 'pending') {
    return [
      ...head,
      '**Pending live run.** No `OPENROUTER_API_KEY` was available when this was written, so no numbers exist yet. Run `npm run eval:matrix` with the key in `.dev.vars`; it rewrites this section.',
      '',
      '| Model | Role | Quality (judge, 1-5) | Pass | Tool-call error rate | Cost | p50 latency |',
      '|---|---|---|---|---|---|---|',
      ...report.rows.map(r => `| ${r.label} (\`${r.id}\`) | ${r.role} | pending | pending | pending | pending | pending |`),
      '',
    ].join('\n');
  }
  return [
    ...head,
    `${report.generated}. 10 end-to-end cases from \`evals/agent-cases.json\`, identical for every model; judge \`${report.judge}\`, effort setting ignored (OpenRouter chat completions). Spend $${report.spent_usd.toFixed(4)} of the $${report.spend_cap_usd.toFixed(2)} cap (judge $${report.judge_cost_usd.toFixed(4)})${report.status === 'aborted_spend_cap' ? '. **Aborted at the spend cap; rows with fewer than 10 cases are partial.**' : '.'}`,
    '',
    '| Model | Role | Cases | Quality (judge, 1-5) | Pass | Tool-call error rate | Malformed tool JSON | Failed runs | Cost | p50 latency |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...report.rows.map(r => `| ${r.label} (\`${r.id}\`) | ${r.role} | ${r.cases_run}/${r.cases_total} | ${fmt(r.quality, n => n.toFixed(2))} | ${r.passed}/${r.cases_run} | ${fmt(r.tool_error_rate, n => `${(n * 100).toFixed(1)}% (${r.tool_errors}/${r.tool_calls})`)} | ${r.malformed_tool_calls} | ${r.failed_runs} | $${r.cost_usd.toFixed(4)} | ${fmt(r.p50_latency_s, n => `${n} s`)} |`),
    '',
    'Quality is the mean judge score over cases run. Pass needs every deterministic check and judge ≥ 4. Tool-call error rate is tool calls that returned an error (bad arguments, unknown code) over all tool calls. Free models report $0; their rate limits show as latency and retries.',
    '',
    ...report.rows.filter(r => r.note).map(r => `- ${r.label}: ${r.note}`),
    '',
  ].join('\n');
}

export const pendingReport = (): MatrixReport => ({
  status: 'pending', generated: null, judge: null, spend_cap_usd: DEFAULT_SPEND_CAP_USD, spent_usd: 0, judge_cost_usd: 0,
  rows: MATRIX_MODELS.map(m => ({ id: m.id, label: m.label, role: m.role, cases_run: 0, cases_total: 0, passed: 0, quality: null, tool_calls: 0, tool_errors: 0, malformed_tool_calls: 0, tool_error_rate: null, failed_runs: 0, retries: 0, cost_usd: 0, p50_latency_s: null, note: '' })),
});

export async function writeReport(report: MatrixReport, dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/model-matrix.md`, toMarkdown(report));
  await writeFile(`${dir}/model-matrix.json`, JSON.stringify(report, null, 2));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--pending')) {
    await writeReport(pendingReport(), 'docs');
    console.log('wrote pending placeholder to docs/model-matrix.md');
    return;
  }
  try { process.loadEnvFile('.dev.vars'); } catch { /* env may come from the shell */ }
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    console.error('OPENROUTER_API_KEY is not set (.dev.vars or env). Use --pending to write the placeholder table.');
    process.exitCode = 1;
    return;
  }
  const cap = Number(process.env.MATRIX_SPEND_CAP_USD ?? DEFAULT_SPEND_CAP_USD);
  const judgeModel = process.env.MATRIX_JUDGE_MODEL ?? DEFAULT_JUDGE_MODEL;
  const only = (process.env.MATRIX_MODELS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const models = only.length ? MATRIX_MODELS.filter(m => only.includes(m.id)) : MATRIX_MODELS;
  const caseIds = args.filter(a => !a.startsWith('--'));
  const freeInterval = Number(process.env.MATRIX_FREE_INTERVAL_MS ?? FREE_MIN_INTERVAL_MS);
  const effort = 'medium' as Effort;

  const spec = JSON.parse(await readFile('evals/agent-cases.json', 'utf8')) as { seed_orders: Order[]; cases: AgentCase[] };
  const cases = caseIds.length ? spec.cases.filter(c => caseIds.includes(c.id)) : spec.cases;
  const tracker = new SpendTracker(cap);
  const judgeClient = createOpenRouterClient({ apiKey, model: judgeModel });
  let judgeSpend = 0;
  const trackedJudge = makeJudge(judgeClient, tracker);
  const judgeFn: JudgeFn = async (rubric, transcript) => {
    const v = await trackedJudge(rubric, transcript);
    judgeSpend += v.cost_usd;
    return v;
  };

  const rows: ModelRow[] = [];
  let aborted = false;
  for (const m of models) {
    const client = createOpenRouterClient({ apiKey, model: m.id, minIntervalMs: m.role === 'free' ? freeInterval : 0 });
    const model = withSpendCap(client, tracker);
    const results: CaseResult[] = [];
    let note = '';
    for (const c of cases) {
      if (tracker.isExhausted) { aborted = true; note = 'not run: spend cap reached'; break; }
      console.error(`[${m.id}] ${c.id}...`);
      try {
        const r = await runCase(c, spec.seed_orders, effort, undefined, { model, judgeFn });
        console.error(`  ${r.pass ? 'PASS' : 'FAIL'} judge=${r.judge_score} ${r.latency_s}s $${r.agent_cost_usd} spent=$${tracker.spent.toFixed(4)}`);
        results.push(r);
      } catch (e) {
        if (e instanceof SpendCapError) { aborted = true; note = 'case cut off by spend cap, not counted'; break; }
        throw e;
      }
    }
    rows.push(summarize(m, results, cases.length, client.stats, note));
    if (aborted) { for (const rest of models.slice(models.indexOf(m) + 1)) rows.push(summarize(rest, [], cases.length, { malformedToolCalls: 0, retries: 0 }, 'not run: spend cap reached')); break; }
  }

  const report: MatrixReport = {
    status: aborted ? 'aborted_spend_cap' : 'complete',
    generated: `Run on ${new Date().toISOString().slice(0, 10)}`,
    judge: judgeModel, spend_cap_usd: cap, spent_usd: +tracker.spent.toFixed(4), judge_cost_usd: +judgeSpend.toFixed(4), rows,
  };
  await writeReport(report, 'out/evals');
  if (!process.argv.includes('--no-docs')) await writeReport(report, 'docs');
  console.log(toMarkdown(report));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
