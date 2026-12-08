import type { BetaContentBlockParam, BetaMessage, BetaToolResultBlockParam, BetaToolUseBlock } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { Catalog } from '../catalog/catalog.ts';
import { costUsd } from '../obs/pricing.ts';
import type { RunState, Span, UserStore } from '../store/user-store.ts';
import type { ModelClient } from './model.ts';
import { sessionContext, SYSTEM_PROMPT } from './prompt.ts';
import { permissionFor, TOOL_DEFINITIONS, ToolError, TOOLS } from './tools.ts';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface AgentOptions {
  store: UserStore;
  catalog: Catalog;
  model: ModelClient;
  effort?: Effort;
  maxSteps?: number;
  newId?: (prefix: string) => string;
  afterCheckpoint?: (run: RunState) => void;
}

const defaultId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
const MAX_TOKENS = 16000;

const isToolUse = (b: { type: string }): b is BetaToolUseBlock => b.type === 'tool_use';

export class Agent {
  private readonly store: UserStore;
  private readonly newId: (prefix: string) => string;

  constructor(private readonly opts: AgentOptions) {
    this.store = opts.store;
    this.newId = opts.newId ?? defaultId;
  }

  startSession(): string {
    const id = this.newId('sess');
    this.store.createSession(id, sessionContext(this.store));
    return id;
  }

  async send(sessionId: string, text: string): Promise<RunState> {
    if (!this.store.session(sessionId)) throw new Error(`Unknown session ${sessionId}`);
    for (const r of this.store.runsWithStatus('awaiting_confirmation').filter(r => r.session_id === sessionId)) this.supersede(r);
    for (const r of this.store.runsWithStatus('running').filter(r => r.session_id === sessionId)) await this.advance(r.id);
    this.store.appendMessage(sessionId, { role: 'user', content: [{ type: 'text', text }] });
    const now = new Date().toISOString();
    const run: RunState = {
      id: this.newId('run'), session_id: sessionId, status: 'running', step: 0, results: {}, approvals: {},
      usage: { input: 0, output: 0, cache_read: 0, cache_write: 0, cost_usd: 0, model_calls: 0, tool_calls: 0 },
      created_at: now, updated_at: now,
    };
    this.checkpoint(run);
    return this.advance(run.id);
  }

  async confirm(runId: string, approve: boolean): Promise<RunState> {
    const run = this.mustGetRun(runId);
    if (run.status !== 'awaiting_confirmation' || !run.awaiting) throw new Error(`Run ${runId} is not waiting for confirmation`);
    run.approvals[run.awaiting.tool_use_id] = approve;
    this.span(run, 'tool', `confirmation:${run.awaiting.name}`, Date.now(), 'ok', { approved: approve, tool_use_id: run.awaiting.tool_use_id });
    run.awaiting = undefined;
    run.status = 'running';
    this.checkpoint(run);
    return this.advance(runId);
  }

  async resumeInterrupted(): Promise<RunState[]> {
    const resumed: RunState[] = [];
    for (const r of this.store.runsWithStatus('running')) resumed.push(await this.advance(r.id));
    return resumed;
  }

  async advance(runId: string): Promise<RunState> {
    const run = this.mustGetRun(runId);
    const maxSteps = this.opts.maxSteps ?? 24;
    while (run.status === 'running') {
      if (run.step >= maxSteps) {
        this.finish(run, 'failed', undefined, `Stopped after ${maxSteps} steps`);
        break;
      }
      const messages = this.store.messages(run.session_id);
      const last = messages.at(-1);
      const content = Array.isArray(last?.content) ? last.content : [];
      if (last?.role === 'assistant') {
        const toolUses = (content as { type: string }[]).filter(isToolUse);
        if (!toolUses.length) {
          this.finish(run, 'completed', textOf(content));
          break;
        }
        if (!(await this.runTools(run, toolUses))) break;
        continue;
      }
      try {
        await this.callModel(run, messages);
      } catch (e) {
        this.finish(run, 'failed', undefined, (e as Error).message);
        throw e;
      }
    }
    return run;
  }

  private async callModel(run: RunState, messages: ReturnType<UserStore['messages']>): Promise<void> {
    const session = this.store.session(run.session_id)!;
    const started = Date.now();
    const response: BetaMessage = await this.opts.model.create({
      max_tokens: MAX_TOKENS,
      system: [
        { type: 'text', text: SYSTEM_PROMPT },
        { type: 'text', text: session.context, cache_control: { type: 'ephemeral' } },
      ],
      tools: TOOL_DEFINITIONS,
      messages,
      thinking: { type: 'adaptive' },
      output_config: { effort: this.opts.effort ?? 'medium' },
      cache_control: { type: 'ephemeral' },
    });
    const u = response.usage;
    const cost = (response as { cost_usd?: number }).cost_usd ?? costUsd(response.model, u);
    run.usage.input += u.input_tokens;
    run.usage.output += u.output_tokens;
    run.usage.cache_read += u.cache_read_input_tokens ?? 0;
    run.usage.cache_write += u.cache_creation_input_tokens ?? 0;
    run.usage.cost_usd = +(run.usage.cost_usd + cost).toFixed(6);
    run.usage.model_calls++;
    this.span(run, 'model', response.model, started, response.stop_reason ?? 'unknown', {
      input_tokens: u.input_tokens, output_tokens: u.output_tokens,
      cache_read_tokens: u.cache_read_input_tokens ?? 0, cache_write_tokens: u.cache_creation_input_tokens ?? 0,
      cost_usd: +cost.toFixed(6), stop_reason: response.stop_reason,
      tool_calls: response.content.filter(isToolUse).map(t => t.name),
    });
    this.store.appendMessage(run.session_id, { role: 'assistant', content: response.content as BetaContentBlockParam[] });
    run.step++;
    if (response.stop_reason === 'refusal') this.finish(run, 'completed', 'Sorry, I can’t help with that request.');
    else if (response.stop_reason === 'max_tokens') this.finish(run, 'failed', textOf(response.content), 'Model hit max_tokens');
    else this.checkpoint(run);
  }

  private async runTools(run: RunState, toolUses: BetaToolUseBlock[]): Promise<boolean> {
    for (const tu of toolUses) {
      if (run.results[tu.id]) continue;
      const result = await this.executeTool(run, tu);
      if (!result) {
        run.status = 'awaiting_confirmation';
        this.checkpoint(run);
        return false;
      }
      run.results[tu.id] = result;
      this.checkpoint(run);
    }
    this.store.appendMessage(run.session_id, { role: 'user', content: toolUses.map(tu => run.results[tu.id]) });
    run.results = {};
    run.step++;
    this.checkpoint(run);
    return true;
  }

  private async executeTool(run: RunState, tu: BetaToolUseBlock): Promise<BetaToolResultBlockParam | undefined> {
    const started = Date.now();
    const input = (tu.input ?? {}) as Record<string, unknown>;
    const spec = TOOLS[tu.name];
    const permission = permissionFor(tu.name, this.store.getProfile().permissions);
    const result = (text: string, isError = false, status = 'ok'): BetaToolResultBlockParam => {
      run.usage.tool_calls++;
      this.span(run, 'tool', tu.name, started, status, { input, permission, output: text.slice(0, 2000), tool_use_id: tu.id });
      return { type: 'tool_result', tool_use_id: tu.id, content: text, ...(isError ? { is_error: true } : {}) };
    };

    if (!spec || permission === 'deny') return result(`Tool ${tu.name} is not permitted for this user.`, true, 'denied');
    if (permission === 'confirm') {
      const approved = run.approvals[tu.id];
      if (approved === undefined) {
        run.awaiting = { tool_use_id: tu.id, name: tu.name, input, summary: spec.summarize?.(input, this.store) ?? `${tu.name} ${JSON.stringify(input)}` };
        return undefined;
      }
      if (!approved) return result('The user declined this action in the app. Nothing was executed.', false, 'declined');
    }
    if (spec.mutates) {
      const prior = this.store.appliedResult(tu.id);
      if (prior) return result(prior, false, 'replayed');
    }
    try {
      const out = JSON.stringify(await spec.run(input, { store: this.store, catalog: this.opts.catalog, toolUseId: tu.id, newId: this.newId }));
      if (spec.mutates) this.store.markApplied(tu.id, out);
      return result(out);
    } catch (e) {
      const message = e instanceof ToolError ? e.message : `Tool failed: ${(e as Error).message}`;
      return result(message, true, 'error');
    }
  }

  private supersede(run: RunState): void {
    const messages = this.store.messages(run.session_id);
    const last = messages.at(-1);
    const toolUses = last?.role === 'assistant' && Array.isArray(last.content) ? (last.content as { type: string }[]).filter(isToolUse) : [];
    const results = toolUses.map(tu => run.results[tu.id] ?? {
      type: 'tool_result' as const, tool_use_id: tu.id, content: 'Not executed: the user sent a new message instead of confirming.',
    });
    if (results.length) this.store.appendMessage(run.session_id, { role: 'user', content: results });
    run.awaiting = undefined;
    this.finish(run, 'completed', run.reply, 'superseded by a new user message');
  }

  private finish(run: RunState, status: RunState['status'], reply?: string, error?: string): void {
    run.status = status;
    run.reply = reply;
    if (error) run.error = error;
    this.span(run, 'run', `run:${status}`, Date.parse(run.created_at), status, { steps: run.step, usage: run.usage, ...(error ? { error } : {}) });
    this.checkpoint(run);
  }

  private checkpoint(run: RunState): void {
    this.store.saveRun(run);
    this.opts.afterCheckpoint?.(run);
  }

  private span(run: RunState, kind: Span['kind'], name: string, started: number, status: string, attrs: Record<string, unknown>): void {
    this.store.addSpan({ id: this.newId('span'), run_id: run.id, kind, name, started_at: new Date(started).toISOString(), duration_ms: Date.now() - started, status, attrs });
  }

  private mustGetRun(runId: string): RunState {
    const run = this.store.run(runId);
    if (!run) throw new Error(`Unknown run ${runId}`);
    return run;
  }
}

function textOf(content: unknown[]): string {
  return (content as { type: string; text?: string }[]).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
}
