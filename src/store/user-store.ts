import type { BetaContentBlockParam, BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { Product } from '../consum.ts';
import { SCHEMA, type SqlRunner } from './sql.ts';

export interface Profile {
  name?: string;
  dietary: string[];
  budget_eur?: number;
  zip_code?: string;
  notes: string[];
  permissions?: Record<string, 'auto' | 'confirm' | 'deny'>;
}

export interface CartLine { code: string; quantity: number; product: Product }
export interface OrderLine { code: string; name: string; quantity: number; price: number }
export interface Order { id: string; created_at: string; status: string; total: number; lines: OrderLine[] }
export interface Proposal { id: string; created_at: string; status: string; lines: OrderLine[]; products: number; delivery: number; total: number; warnings: string[] }
export interface Span { id: string; run_id: string; kind: 'model' | 'tool' | 'run'; name: string; started_at: string; duration_ms: number; status: string; attrs: Record<string, unknown> }

export type RunStatus = 'running' | 'awaiting_confirmation' | 'completed' | 'failed';

export interface PendingConfirmation { tool_use_id: string; name: string; input: Record<string, unknown>; summary: string }

export interface RunState {
  id: string;
  session_id: string;
  status: RunStatus;
  step: number;
  results: Record<string, BetaContentBlockParam>;
  awaiting?: PendingConfirmation;
  approvals: Record<string, boolean>;
  reply?: string;
  error?: string;
  usage: { input: number; output: number; cache_read: number; cache_write: number; cost_usd: number; model_calls: number; tool_calls: number };
  created_at: string;
  updated_at: string;
}

const now = () => new Date().toISOString();
const json = (v: unknown) => JSON.stringify(v);

export const EMPTY_PROFILE: Profile = { dietary: [], notes: [] };

export class UserStore {
  constructor(private readonly sql: SqlRunner) {
    this.migrate();
  }

  migrate(): void {
    this.sql.script(SCHEMA);
  }

  getProfile(): Profile {
    const row = this.sql.query<{ value: string }>('SELECT value FROM kv WHERE key = ?', 'profile')[0];
    return row ? { ...EMPTY_PROFILE, ...JSON.parse(row.value) } : { ...EMPTY_PROFILE };
  }

  saveProfile(profile: Profile): void {
    this.sql.query('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'profile', json(profile));
  }

  remember(fact: string): void {
    this.sql.query('INSERT INTO memory (fact, created_at) VALUES (?, ?)', fact, now());
  }

  memories(): string[] {
    return this.sql.query<{ fact: string }>('SELECT fact FROM memory ORDER BY id').map(r => r.fact);
  }

  cart(): CartLine[] {
    return this.sql.query<{ code: string; quantity: number; product: string }>('SELECT code, quantity, product FROM cart ORDER BY updated_at, code')
      .map(r => ({ code: r.code, quantity: r.quantity, product: JSON.parse(r.product) }));
  }

  setCartLine(product: Product, quantity: number): void {
    if (quantity <= 0) this.sql.query('DELETE FROM cart WHERE code = ?', product.code);
    else this.sql.query(
      'INSERT INTO cart (code, quantity, product, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(code) DO UPDATE SET quantity = excluded.quantity, product = excluded.product',
      product.code, quantity, json(product), now(),
    );
  }

  clearCart(): void {
    this.sql.query('DELETE FROM cart');
  }

  appliedResult(toolUseId: string): string | undefined {
    return this.sql.query<{ result: string }>('SELECT result FROM applied_ops WHERE tool_use_id = ?', toolUseId)[0]?.result;
  }

  markApplied(toolUseId: string, result: string): void {
    this.sql.query('INSERT OR REPLACE INTO applied_ops (tool_use_id, result) VALUES (?, ?)', toolUseId, result);
  }

  orders(limit = 20): Order[] {
    return this.sql.query<{ id: string; created_at: string; status: string; total: number; lines: string }>(
      'SELECT * FROM orders ORDER BY created_at DESC LIMIT ?', limit,
    ).map(r => ({ ...r, lines: JSON.parse(r.lines) }));
  }

  addOrder(order: Order): void {
    this.sql.query('INSERT OR REPLACE INTO orders (id, created_at, status, total, lines) VALUES (?, ?, ?, ?, ?)', order.id, order.created_at, order.status, order.total, json(order.lines));
  }

  saveProposal(p: Proposal): void {
    this.sql.query('INSERT OR REPLACE INTO proposals (id, created_at, status, data) VALUES (?, ?, ?, ?)', p.id, p.created_at, p.status, json(p));
  }

  proposal(id: string): Proposal | undefined {
    const row = this.sql.query<{ data: string; status: string }>('SELECT data, status FROM proposals WHERE id = ?', id)[0];
    return row ? { ...JSON.parse(row.data), status: row.status } : undefined;
  }

  setProposalStatus(id: string, status: string): void {
    this.sql.query('UPDATE proposals SET status = ? WHERE id = ?', status, id);
  }

  createSession(id: string, context: string): void {
    this.sql.query('INSERT INTO sessions (id, created_at, context) VALUES (?, ?, ?)', id, now(), context);
  }

  session(id: string): { id: string; context: string } | undefined {
    return this.sql.query<{ id: string; context: string }>('SELECT id, context FROM sessions WHERE id = ?', id)[0];
  }

  sessions(): { id: string; created_at: string }[] {
    return this.sql.query<{ id: string; created_at: string }>('SELECT id, created_at FROM sessions ORDER BY created_at DESC');
  }

  messages(sessionId: string): BetaMessageParam[] {
    return this.sql.query<{ role: string; content: string }>('SELECT role, content FROM messages WHERE session_id = ? ORDER BY seq', sessionId)
      .map(r => ({ role: r.role as BetaMessageParam['role'], content: JSON.parse(r.content) }));
  }

  appendMessage(sessionId: string, message: BetaMessageParam): void {
    this.sql.query(
      'INSERT INTO messages (session_id, seq, role, content) VALUES (?, (SELECT COALESCE(MAX(seq), -1) + 1 FROM messages WHERE session_id = ?), ?, ?)',
      sessionId, sessionId, message.role, json(message.content),
    );
  }

  saveRun(run: RunState): void {
    run.updated_at = now();
    this.sql.query(
      'INSERT INTO runs (id, session_id, status, step, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status = excluded.status, step = excluded.step, state = excluded.state, updated_at = excluded.updated_at',
      run.id, run.session_id, run.status, run.step, json(run), run.created_at, run.updated_at,
    );
  }

  run(id: string): RunState | undefined {
    const row = this.sql.query<{ state: string }>('SELECT state FROM runs WHERE id = ?', id)[0];
    return row ? JSON.parse(row.state) : undefined;
  }

  runs(limit = 50): RunState[] {
    return this.sql.query<{ state: string }>('SELECT state FROM runs ORDER BY created_at DESC LIMIT ?', limit).map(r => JSON.parse(r.state));
  }

  runsWithStatus(status: RunStatus): RunState[] {
    return this.sql.query<{ state: string }>('SELECT state FROM runs WHERE status = ? ORDER BY created_at', status).map(r => JSON.parse(r.state));
  }

  addSpan(span: Span): void {
    this.sql.query(
      'INSERT INTO spans (id, run_id, kind, name, started_at, duration_ms, status, attrs) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      span.id, span.run_id, span.kind, span.name, span.started_at, span.duration_ms, span.status, json(span.attrs),
    );
  }

  spans(runId: string): Span[] {
    return this.sql.query<{ id: string; run_id: string; kind: string; name: string; started_at: string; duration_ms: number; status: string; attrs: string }>(
      'SELECT * FROM spans WHERE run_id = ? ORDER BY rowid', runId,
    ).map(r => ({ ...r, kind: r.kind as Span['kind'], attrs: JSON.parse(r.attrs) }));
  }
}
