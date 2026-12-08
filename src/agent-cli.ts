import { mkdir, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { Agent, type Effort } from './agent/agent.ts';
import { createModel } from './agent/model.ts';
import { REPLAY_LABEL } from './agent/replay.ts';
import type { Catalog } from './catalog/catalog.ts';
import { defaultFixtureCatalog } from './catalog/fixture.ts';
import { LiveCatalog } from './catalog/live.ts';
import { exportOtlp, parseOtlpHeaders, toOtlp } from './obs/otlp.ts';
import { renderTraces } from './obs/viewer.ts';
import { nodeSqlite } from './store/node-sqlite.ts';
import { UserStore, type RunState } from './store/user-store.ts';

const USAGE = `Usage:
  agent chat [--user <id>] [--live]   chat with the agent (state in .data/<id>.sqlite; new session each start)
  agent resume [--user <id>]          continue runs interrupted by a crash
  agent traces [--user <id>] [--otlp] write out/traces-<id>.html; --otlp also sends them to OTEL_EXPORTER_OTLP_ENDPOINT (e.g. Langfuse)`;

const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const user = flag('--user') ?? 'local';
const store = new UserStore(nodeSqlite(`.data/${user}.sqlite`));

async function agent(): Promise<Agent> {
  const catalog: Catalog = args.includes('--live') ? new LiveCatalog(process.env.CONSUM_ZIP) : await defaultFixtureCatalog();
  return new Agent({ store, catalog, model: await createModel({ mode: process.env.LLM_MODE, provider: process.env.LLM_PROVIDER, openRouterApiKey: process.env.OPENROUTER_API_KEY, model: process.env.LLM_PROVIDER === 'openrouter' ? process.env.AGENT_MODEL : undefined }), effort: (process.env.AGENT_EFFORT ?? 'medium') as Effort });
}

async function settle(a: Agent, run: RunState, ask: (q: string) => Promise<string>): Promise<void> {
  while (run.status === 'awaiting_confirmation' && run.awaiting) {
    const answer = await ask(`\n[confirmation required] ${run.awaiting.summary}\nApprove handoff? Nothing is ordered or paid. [y/N] `);
    run = await a.confirm(run.id, /^y(es)?$/i.test(answer.trim()));
  }
  if (run.reply) console.log(`\nagent> ${run.reply}`);
  if (run.status === 'failed') console.log(`\n[run failed] ${run.error}`);
  console.log(`[${run.usage.model_calls} model calls, ${run.usage.tool_calls} tool calls, $${run.usage.cost_usd.toFixed(4)}]`);
}

async function main(): Promise<void> {
  const [cmd] = args;
  if (cmd === 'chat') {
    const a = await agent();
    const session = a.startSession();
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    if (process.env.LLM_MODE === 'replay') console.log(`[${REPLAY_LABEL}]\n`);
    console.log(`Session ${session} for user "${user}". Ctrl+D to quit.\n${store.session(session)!.context}\n`);
    for (;;) {
      const text = await rl.question('\nyou> ').catch(() => undefined);
      if (text === undefined) break;
      if (!text.trim()) continue;
      await settle(a, await a.send(session, text), q => rl.question(q));
    }
    rl.close();
    return;
  }
  if (cmd === 'resume') {
    const runs = await (await agent()).resumeInterrupted();
    console.log(runs.length ? runs.map(r => `${r.id}: ${r.status}`).join('\n') : 'No interrupted runs.');
    return;
  }
  if (cmd === 'traces') {
    await mkdir('out', { recursive: true });
    const path = `out/traces-${user}.html`;
    const runs = store.runs(50).map(run => ({ run, spans: store.spans(run.id) }));
    await writeFile(path, renderTraces(runs, `Traces for ${user}`));
    console.log(path);
    if (args.includes('--otlp')) {
      const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
      if (!endpoint) throw new Error('Set OTEL_EXPORTER_OTLP_ENDPOINT (and OTEL_EXPORTER_OTLP_HEADERS for auth)');
      await exportOtlp(endpoint, parseOtlpHeaders(process.env.OTEL_EXPORTER_OTLP_HEADERS), toOtlp(runs, user));
      console.log(`exported ${runs.length} runs to ${endpoint}`);
    }
    return;
  }
  console.log(USAGE);
}

await main();
