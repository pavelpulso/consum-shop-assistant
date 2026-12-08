import { DurableObject } from 'cloudflare:workers';
import { Agent } from '../agent/agent.ts';
import { createModel, type ModelClient } from '../agent/model.ts';
import type { Catalog } from '../catalog/catalog.ts';
import { defaultFixtureCatalog } from '../catalog/fixture.ts';
import { LiveCatalog } from '../catalog/live.ts';
import { exportOtlp, parseOtlpHeaders, toOtlp } from '../obs/otlp.ts';
import { renderTraces } from '../obs/viewer.ts';
import type { SqlRunner, SqlValue } from '../store/sql.ts';
import { UserStore, type RunState } from '../store/user-store.ts';

export interface Env {
  SHOPPER: DurableObjectNamespace<ShopperDO>;
  ANTHROPIC_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  LLM_PROVIDER?: 'anthropic' | 'openrouter';
  AGENT_MODEL?: string;
  LLM_MODE?: 'live' | 'replay';
  CATALOG_MODE?: 'fixture' | 'live';
  CONSUM_ZIP?: string;
  DEMO_TOKEN?: string;
  SEND_LIMITER?: RateLimit;
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;
  OTEL_EXPORTER_OTLP_HEADERS?: string;
}

const WATCHDOG_MS = 30_000;

const isLiveMode = (env: Env) => env.LLM_MODE === 'live';

export class ShopperDO extends DurableObject<Env> {
  private readonly store: UserStore;
  private agentPromise?: Promise<Agent>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    const runner: SqlRunner = {
      query: <T>(q: string, ...params: SqlValue[]) => sql.exec(q, ...params).toArray() as T[],
      script: q => void sql.exec(q),
    };
    this.store = new UserStore(runner);
  }

  private agent(): Promise<Agent> {
    this.agentPromise ??= (async () => {
      const catalog: Catalog = isLiveMode(this.env) && this.env.CATALOG_MODE === 'live' ? new LiveCatalog(this.env.CONSUM_ZIP) : await defaultFixtureCatalog();
      const model: ModelClient = await createModel({ mode: isLiveMode(this.env) ? 'live' : 'replay', provider: this.env.LLM_PROVIDER, apiKey: this.env.ANTHROPIC_API_KEY, openRouterApiKey: this.env.OPENROUTER_API_KEY, model: this.env.AGENT_MODEL });
      return new Agent({ store: this.store, catalog, model });
    })();
    return this.agentPromise;
  }

  private async guarded(work: (agent: Agent) => Promise<RunState>): Promise<RunState> {
    await this.ctx.storage.setAlarm(Date.now() + WATCHDOG_MS);
    try {
      const run = await work(await this.agent());
      this.exportTrace(run);
      return run;
    } finally {
      if (!this.store.runsWithStatus('running').length) await this.ctx.storage.deleteAlarm();
    }
  }

  private exportTrace(run: RunState | undefined): void {
    const endpoint = this.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    if (!endpoint || !run || run.status === 'running' || run.status === 'awaiting_confirmation') return;
    const payload = toOtlp([{ run, spans: this.store.spans(run.id) }], this.ctx.id.name ?? 'user');
    this.ctx.waitUntil(exportOtlp(endpoint, parseOtlpHeaders(this.env.OTEL_EXPORTER_OTLP_HEADERS), payload).catch(e => console.error((e as Error).message)));
  }

  async alarm(): Promise<void> {
    if (this.store.runsWithStatus('running').length) await this.guarded(async agent => (await agent.resumeInterrupted())[0]);
  }

  async startSession(): Promise<string> {
    return (await this.agent()).startSession();
  }

  async send(sessionId: string, text: string): Promise<RunState> {
    return this.guarded(agent => agent.send(sessionId, text));
  }

  async confirm(runId: string, approve: boolean): Promise<RunState> {
    return this.guarded(agent => agent.confirm(runId, approve));
  }

  async state() {
    const s = this.store;
    return { replay: !isLiveMode(this.env), profile: s.getProfile(), memory: s.memories(), cart: s.cart().map(l => ({ code: l.code, name: l.product.description, quantity: l.quantity, price: l.product.price })), orders: s.orders(10), sessions: s.sessions() };
  }

  async traces(): Promise<string> {
    return renderTraces(this.store.runs(30).map(run => ({ run, spans: this.store.spans(run.id) })), `Traces for ${this.ctx.id.name ?? 'user'}${!isLiveMode(this.env) ? ' (replay mode: scripted model, no API calls)' : ''}`);
  }

  async reset(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.store.migrate();
  }
}
