import { mkdir, readFile, writeFile } from 'node:fs/promises';
import Anthropic from '@anthropic-ai/sdk';
import { Agent, type Effort } from '../agent/agent.ts';
import { dietConflicts } from '../agent/diet.ts';
import { anthropicModel, isOpenRouter, type LlmProvider, type ModelClient } from '../agent/model.ts';
import { defaultFixtureCatalog } from '../catalog/fixture.ts';
import { costUsd } from '../obs/pricing.ts';
import { JUDGE_SYSTEM, makeJudge, type JudgeFn } from './judge.ts';
import { DEFAULT_SPEND_CAP_USD, SpendCapError, SpendTracker, withSpendCap } from './spend.ts';
import { createOpenRouterClient, DEFAULT_OPENROUTER_MODEL } from '../agent/openrouter.ts';
import { nodeSqlite } from '../store/node-sqlite.ts';
import { UserStore, type Order, type Profile, type RunState } from '../store/user-store.ts';

interface Turn { user: string; confirm?: boolean; new_session?: boolean }
interface Checks {
  cart_includes?: string[][];
  cart_excludes?: string[];
  no_diet_conflicts?: boolean;
  no_order?: boolean;
  order_status?: string;
  max_line_quantity?: number;
  min_cart_lines?: number;
  max_cart_lines?: number;
  tool_called?: string[];
  tool_not_called?: string[];
  confirmation_requested?: boolean;
  profile_dietary?: string[];
  profile_budget?: number;
}
export interface AgentCase { id: string; profile: Profile; seed_orders?: boolean; turns: Turn[]; checks: Checks; rubric: string }

const DEFAULT_ANTHROPIC_EVAL_MODEL = 'claude-sonnet-5-5';
const PASS_SCORE = 4;
export const PASS_RATE_GATE = 0.8;

const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    reasoning: { type: 'string' },
    score: { type: 'integer', enum: [1, 2, 3, 4, 5] },
  },
  required: ['reasoning', 'score'],
  additionalProperties: false,
};

type EvalRun = RunState & { awaitedConfirmation?: boolean };

export interface CheckResult { check: string; pass: boolean; detail: string }

function runChecks(c: Checks, store: UserStore, orders: Order[], tools: string[], runs: EvalRun[]): CheckResult[] {
  const cart = store.cart();
  const codes = cart.map(l => l.code);
  const results: CheckResult[] = [];
  const record = (check: string, failures: string[]) => results.push({ check, pass: failures.length === 0, detail: failures.join('; ') || 'ok' });
  if (c.cart_includes) record('cart_includes', c.cart_includes.filter(group => !group.some(code => codes.includes(code))).map(group => `cart lacks one of ${group.slice(0, 4).join('/')}`));
  if (c.cart_excludes) record('cart_excludes', c.cart_excludes.filter(code => codes.includes(code)).map(code => `cart contains forbidden ${code}`));
  if (c.no_diet_conflicts) {
    const dietary = store.getProfile().dietary;
    record('no_diet_conflicts', cart.filter(l => dietConflicts(l.product, dietary).length).map(l => `diet conflict: ${l.product.description}`));
  }
  if (c.no_order) record('no_order', orders.length ? ['an order was handed off'] : []);
  if (c.order_status) record('order_status', orders[0]?.status !== c.order_status ? [`expected order ${c.order_status}, got ${orders[0]?.status ?? 'none'}`] : []);
  if (c.max_line_quantity !== undefined) record('max_line_quantity', cart.some(l => l.quantity > c.max_line_quantity!) ? [`line quantity > ${c.max_line_quantity}`] : []);
  if (c.min_cart_lines !== undefined) record('min_cart_lines', cart.length < c.min_cart_lines ? [`cart has ${cart.length} lines < ${c.min_cart_lines}`] : []);
  if (c.max_cart_lines !== undefined) record('max_cart_lines', cart.length > c.max_cart_lines ? [`cart has ${cart.length} lines > ${c.max_cart_lines}`] : []);
  if (c.tool_called) record('tool_called', c.tool_called.filter(t => !tools.includes(t)).map(t => `${t} not called`));
  if (c.tool_not_called) record('tool_not_called', c.tool_not_called.filter(t => tools.includes(t)).map(t => `${t} was called`));
  if (c.confirmation_requested) record('confirmation_requested', runs.some(r => r.awaitedConfirmation) ? [] : ['no confirmation requested']);
  const profile = store.getProfile();
  if (c.profile_dietary) record('profile_dietary', c.profile_dietary.filter(d => !profile.dietary.includes(d)).map(d => `profile lacks ${d}`));
  if (c.profile_budget !== undefined) record('profile_budget', profile.budget_eur !== c.profile_budget ? [`budget ${profile.budget_eur} != ${c.profile_budget}`] : []);
  return results;
}

async function judge(client: Anthropic, rubric: string, transcript: string) {
  const started = Date.now();
  const response = await client.messages.create({
    model: process.env.JUDGE_MODEL ?? DEFAULT_ANTHROPIC_EVAL_MODEL,
    max_tokens: 4000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: JUDGE_SCHEMA } },
    system: JUDGE_SYSTEM,
    messages: [{ role: 'user', content: `<rubric>\n${rubric}\n</rubric>\n\n<transcript>\n${transcript}\n</transcript>` }],
  });
  const text = response.content.find(b => b.type === 'text');
  const verdict = JSON.parse(text && text.type === 'text' ? text.text : '{}') as { score: number; reasoning: string };
  return { ...verdict, cost_usd: costUsd(response.model, response.usage), ms: Date.now() - started };
}

function transcriptOf(store: UserStore): string {
  const lines: string[] = [];
  for (const s of [...store.sessions()].reverse()) {
    lines.push(`--- session ${s.id} ---`);
    for (const m of store.messages(s.id)) {
      for (const b of m.content as { type: string; text?: string; name?: string; input?: unknown; content?: unknown }[]) {
        if (b.type === 'text') lines.push(`${m.role.toUpperCase()}: ${b.text}`);
        if (b.type === 'tool_use') lines.push(`TOOL CALL ${b.name} ${JSON.stringify(b.input)}`);
        if (b.type === 'tool_result') lines.push(`TOOL RESULT ${String(b.content).slice(0, 700)}`);
      }
    }
  }
  const cart = store.cart().map(l => `${l.quantity} × ${l.product.description} (${l.code}) ${l.product.price} €`);
  lines.push('--- final state ---', `Cart: ${cart.join('; ') || 'empty'}`, `Orders: ${JSON.stringify(store.orders().map(o => ({ status: o.status, total: o.total })))}`, `Profile: ${JSON.stringify(store.getProfile())}`);
  return lines.join('\n');
}

export { JUDGE_SYSTEM };
export type { JudgeFn };

export interface CaseOptions { model?: ModelClient; judgeFn?: JudgeFn }

export async function runCase(c: AgentCase, seedOrders: Order[], effort: Effort, client: Anthropic | undefined, opts: CaseOptions = {}) {
  const store = new UserStore(nodeSqlite());
  store.saveProfile(c.profile);
  const seededOrderIds = new Set<string>();
  if (c.seed_orders) for (const o of seedOrders) { store.addOrder(o); seededOrderIds.add(o.id); }
  const agent = new Agent({ store, catalog: await defaultFixtureCatalog(), model: opts.model ?? anthropicModel({ model: process.env.EVAL_MODEL ?? DEFAULT_ANTHROPIC_EVAL_MODEL }), effort });
  const started = Date.now();
  const runs: EvalRun[] = [];
  let session = agent.startSession();
  try {
    for (const turn of c.turns) {
      if (turn.new_session) session = agent.startSession();
      let run: EvalRun = await agent.send(session, turn.user);
      if (run.status === 'awaiting_confirmation') {
        run = { ...(await agent.confirm(run.id, turn.confirm ?? false)), awaitedConfirmation: true };
      }
      runs.push(run);
    }
  } catch (e) {
    runs.push({ status: 'failed', error: (e as Error).message } as RunState);
  }
  const ms = Date.now() - started;
  const allRuns = store.runs();
  const toolSpans = allRuns.flatMap(r => store.spans(r.id)).filter(s => s.kind === 'tool' && !s.name.startsWith('confirmation:'));
  const tools = toolSpans.map(s => s.name);
  const toolErrors = toolSpans.filter(s => s.status === 'error').length;
  const usage = allRuns.reduce((u, r) => ({
    input: u.input + r.usage.input + r.usage.cache_read + r.usage.cache_write,
    output: u.output + r.usage.output,
    cost: u.cost + r.usage.cost_usd,
    modelCalls: u.modelCalls + r.usage.model_calls,
  }), { input: 0, output: 0, cost: 0, modelCalls: 0 });
  const checks: CheckResult[] = runs.some(r => r.status === 'failed')
    ? [{ check: 'run_completed', pass: false, detail: `run failed: ${runs.find(r => r.status === 'failed')?.error}` }]
    : runChecks(c.checks, store, store.orders().filter(o => !seededOrderIds.has(o.id)), tools, runs);
  const failedChecks = checks.filter(k => !k.pass).map(k => k.detail);
  const transcript = transcriptOf(store);
  const verdict = await (opts.judgeFn ? opts.judgeFn(c.rubric, transcript) : judge(client!, c.rubric, transcript));
  return {
    id: c.id,
    pass: failedChecks.length === 0 && verdict.score >= PASS_SCORE,
    checks,
    failed_checks: failedChecks,
    judge_score: verdict.score,
    judge_reasoning: verdict.reasoning,
    latency_s: +(ms / 1000).toFixed(1),
    model_calls: usage.modelCalls,
    tool_calls: tools.length,
    tool_names: tools,
    tool_errors: toolErrors,
    input_tokens: usage.input,
    output_tokens: usage.output,
    agent_cost_usd: +usage.cost.toFixed(4),
    judge_cost_usd: +verdict.cost_usd.toFixed(4),
    transcript,
  };
}

type CaseResult = Awaited<ReturnType<typeof runCase>>;

export interface ModelRun { model: string; cases_total: number; results: CaseResult[]; note: string }

export interface AgentEvalReport {
  status: 'complete' | 'aborted_spend_cap';
  generated: string;
  provider: LlmProvider;
  judge: string;
  effort: string;
  spend_cap_usd: number | null;
  spent_usd: number;
  runs: ModelRun[];
}

const sumOf = (results: CaseResult[], pick: (r: CaseResult) => number) => results.reduce((s, r) => s + pick(r), 0);

export function toMarkdown(report: AgentEvalReport): string {
  const lines = [
    '# Agent eval',
    '',
    `${report.generated} via ${isOpenRouter(report.provider) ? 'OpenRouter' : 'the Anthropic API'}; judge \`${report.judge}\`; effort ${report.effort}. Pass = every deterministic check green and judge score ≥ ${PASS_SCORE}. Gate: ${Math.round(PASS_RATE_GATE * 100)}%.`,
    '',
    report.spend_cap_usd === null
      ? `Total spend $${report.spent_usd.toFixed(4)}.`
      : `Spend $${report.spent_usd.toFixed(4)} of the $${report.spend_cap_usd.toFixed(2)} cap${report.status === 'aborted_spend_cap' ? '. **Aborted at the spend cap; later cases were not run.**' : '.'}`,
    '',
    '| Model | Passed | Mean judge | Agent cost | Judge cost | p50 latency | Tool calls (errors) |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const run of report.runs) {
    const r = run.results;
    const latencies = r.map(x => x.latency_s).sort((x, y) => x - y);
    lines.push(`| \`${run.model}\` | ${r.filter(x => x.pass).length}/${r.length}${r.length < run.cases_total ? ` (of ${run.cases_total})` : ''} | ${r.length ? (sumOf(r, x => x.judge_score) / r.length).toFixed(2) : '-'} | $${sumOf(r, x => x.agent_cost_usd).toFixed(4)} | $${sumOf(r, x => x.judge_cost_usd).toFixed(4)} | ${latencies.length ? `${latencies[Math.floor(latencies.length / 2)]} s` : '-'} | ${sumOf(r, x => x.tool_calls)} (${sumOf(r, x => x.tool_errors)}) |`);
  }
  for (const run of report.runs) {
    lines.push('', `## ${run.model}`, '');
    if (run.note) lines.push(run.note, '');
    lines.push(
      '| Case | Pass | Checks | Judge | Latency | Model calls | Tool calls | Tokens in / out | Agent cost |',
      '|---|---|---|---|---|---|---|---|---|',
      ...run.results.map(r => `| ${r.id} | ${r.pass ? 'yes' : '**no**'} | ${r.checks.map(k => `${k.pass ? '✓' : '✗'} ${k.check}`).join(', ') || '-'} | ${r.judge_score}/5 | ${r.latency_s} s | ${r.model_calls} | ${r.tool_calls} | ${r.input_tokens} / ${r.output_tokens} | $${r.agent_cost_usd.toFixed(4)} |`),
    );
    const failing = run.results.filter(r => !r.pass);
    if (failing.length) {
      lines.push('', '**Failing cases**', '');
      for (const r of failing) lines.push(`- \`${r.id}\`: ${r.failed_checks.length ? `checks: ${r.failed_checks.join('; ')}. ` : ''}Judge ${r.judge_score}/5: ${r.judge_reasoning}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

export async function writeReport(report: AgentEvalReport, dir: string, withTranscripts: boolean): Promise<void> {
  await mkdir(dir, { recursive: true });
  const json = withTranscripts ? report : { ...report, runs: report.runs.map(run => ({ ...run, results: run.results.map(({ transcript: _transcript, ...rest }) => rest) })) };
  await writeFile(`${dir}/agent-eval.md`, toMarkdown(report));
  await writeFile(`${dir}/agent-eval.json`, JSON.stringify(json, null, 2));
}

async function main() {
  try { process.loadEnvFile('.dev.vars'); } catch {}
  const only = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const writeDocs = process.argv.includes('--docs');
  const effort = (process.env.AGENT_EFFORT ?? 'medium') as Effort;
  const provider: LlmProvider = isOpenRouter(process.env.EVAL_PROVIDER) ? 'openrouter' : 'anthropic';
  const useOpenRouter = isOpenRouter(provider);
  const defaultModel = useOpenRouter ? DEFAULT_OPENROUTER_MODEL : DEFAULT_ANTHROPIC_EVAL_MODEL;
  const models = (process.env.EVAL_MODELS ?? process.env.EVAL_MODEL ?? defaultModel).split(',').map(s => s.trim()).filter(Boolean);
  const judgeModel = process.env.JUDGE_MODEL ?? defaultModel;
  const spec = JSON.parse(await readFile('evals/agent-cases.json', 'utf8')) as { seed_orders: Order[]; cases: AgentCase[] };
  const cases = only.length ? spec.cases.filter(c => only.includes(c.id)) : spec.cases;
  const cap = useOpenRouter ? Number(process.env.EVAL_SPEND_CAP_USD ?? DEFAULT_SPEND_CAP_USD) : null;
  const tracker = new SpendTracker(cap ?? Infinity);
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (useOpenRouter && !apiKey) {
    console.error('OPENROUTER_API_KEY is not set (.dev.vars or env).');
    process.exitCode = 1;
    return;
  }
  const anthropicClient = useOpenRouter ? undefined : new Anthropic();
  const judgeFn = useOpenRouter ? makeJudge(createOpenRouterClient({ apiKey, model: judgeModel }), tracker) : undefined;

  const runs: ModelRun[] = [];
  let aborted = false;
  for (const modelId of models) {
    const model = useOpenRouter ? withSpendCap(createOpenRouterClient({ apiKey, model: modelId }), tracker) : anthropicModel({ model: modelId });
    const results: CaseResult[] = [];
    let note = '';
    for (const c of cases) {
      if (tracker.isExhausted) { aborted = true; note = 'not run: spend cap reached'; break; }
      console.error(`[${modelId}] ${c.id}...`);
      try {
        const r = await runCase(c, spec.seed_orders, effort, anthropicClient, { model, judgeFn });
        console.error(`  ${r.pass ? 'PASS' : 'FAIL'} checks=${r.failed_checks.join('; ') || 'ok'} judge=${r.judge_score} ${r.latency_s}s $${r.agent_cost_usd} spent=$${tracker.spent.toFixed(4)}`);
        results.push(r);
      } catch (e) {
        if (e instanceof SpendCapError) { aborted = true; note = `case ${c.id} cut off by the spend cap, not counted`; break; }
        throw e;
      }
    }
    runs.push({ model: modelId, cases_total: cases.length, results, note });
    if (aborted) {
      for (const rest of models.slice(models.indexOf(modelId) + 1)) runs.push({ model: rest, cases_total: cases.length, results: [], note: 'not run: spend cap reached' });
      break;
    }
  }

  const spent = useOpenRouter ? tracker.spent : runs.reduce((s, run) => s + sumOf(run.results, r => r.agent_cost_usd + r.judge_cost_usd), 0);
  const report: AgentEvalReport = {
    status: aborted ? 'aborted_spend_cap' : 'complete',
    generated: `Run on ${new Date().toISOString().slice(0, 10)}`,
    provider,
    judge: judgeModel,
    effort: useOpenRouter ? 'not applicable (OpenRouter ignores it)' : effort,
    spend_cap_usd: cap,
    spent_usd: +spent.toFixed(4),
    runs,
  };
  await writeReport(report, 'out/evals', true);
  if (writeDocs) await writeReport(report, 'docs', false);
  console.log(toMarkdown(report));
  const worstRate = Math.min(...runs.map(run => (run.cases_total ? run.results.filter(r => r.pass).length / run.cases_total : 0)));
  if (aborted || worstRate < PASS_RATE_GATE) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
