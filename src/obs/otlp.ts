import type { RunState, Span } from '../store/user-store.ts';

type AttrValue = { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean };

const SERVICE = 'consum-basket-agent';
const SPAN_KIND_INTERNAL = 1;
const SPAN_KIND_CLIENT = 3;
const STATUS_OK = 1;
const STATUS_ERROR = 2;
const ERROR_STATUSES = new Set(['failed', 'error', 'denied', 'max_tokens', 'refusal']);

function hexId(seed: string, length: 16 | 32): string {
  let out = '';
  for (let round = 0; out.length < length; round++) {
    let h = 0x811c9dc5 ^ round;
    for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
    out += (h >>> 0).toString(16).padStart(8, '0');
  }
  return out.slice(0, length);
}

function attr(key: string, value: unknown): { key: string; value: AttrValue } | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'boolean') return { key, value: { boolValue: value } };
  if (typeof value === 'number') return { key, value: Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value } };
  return { key, value: { stringValue: typeof value === 'string' ? value : JSON.stringify(value) } };
}

const nanos = (ms: number) => `${BigInt(Math.round(ms)) * 1_000_000n}`;

function genAiAttributes(span: Span): Record<string, unknown> {
  const a = span.attrs as Record<string, unknown>;
  if (span.kind === 'model') {
    return {
      'gen_ai.operation.name': 'chat',
      'gen_ai.system': 'anthropic',
      'gen_ai.request.model': span.name,
      'gen_ai.response.model': span.name,
      'gen_ai.usage.input_tokens': a.input_tokens,
      'gen_ai.usage.output_tokens': a.output_tokens,
      'gen_ai.usage.cache_read_input_tokens': a.cache_read_tokens,
      'gen_ai.usage.cache_creation_input_tokens': a.cache_write_tokens,
      'gen_ai.response.finish_reasons': [a.stop_reason],
      'gen_ai.usage.cost_usd': a.cost_usd,
    };
  }
  if (span.kind === 'tool') {
    return {
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': span.name,
      'gen_ai.tool.call.id': a.tool_use_id,
      'agent.permission': a.permission,
      'agent.tool.status': span.status,
      'input.value': a.input,
      'output.value': a.output,
      'agent.confirmation.approved': a.approved,
    };
  }
  return { 'agent.steps': a.steps, 'agent.error': a.error };
}

export function toOtlp(runs: { run: RunState; spans: Span[] }[], userId: string) {
  const spans = runs.flatMap(({ run, spans }) => {
    const traceId = hexId(run.id, 32);
    const rootId = hexId(`${run.id}:root`, 16);
    const start = Date.parse(run.created_at);
    const end = Math.max(Date.parse(run.updated_at), ...spans.map(s => Date.parse(s.started_at) + s.duration_ms));
    const root = {
      traceId, spanId: rootId, name: `agent.run ${run.status}`, kind: SPAN_KIND_INTERNAL,
      startTimeUnixNano: nanos(start), endTimeUnixNano: nanos(end),
      status: { code: ERROR_STATUSES.has(run.status) ? STATUS_ERROR : STATUS_OK },
      attributes: Object.entries({
        'gen_ai.operation.name': 'invoke_agent', 'session.id': run.session_id, 'user.id': userId, 'agent.run.id': run.id,
        'gen_ai.usage.input_tokens': run.usage.input, 'gen_ai.usage.output_tokens': run.usage.output, 'gen_ai.usage.cost_usd': run.usage.cost_usd,
        'output.value': run.reply,
      }).map(([k, v]) => attr(k, v)).filter(Boolean),
    };
    const children = spans.filter(s => s.kind !== 'run').map(s => ({
      traceId, spanId: hexId(s.id, 16), parentSpanId: rootId,
      name: s.kind === 'model' ? `chat ${s.name}` : `execute_tool ${s.name}`,
      kind: s.kind === 'model' ? SPAN_KIND_CLIENT : SPAN_KIND_INTERNAL,
      startTimeUnixNano: nanos(Date.parse(s.started_at)), endTimeUnixNano: nanos(Date.parse(s.started_at) + s.duration_ms),
      status: { code: ERROR_STATUSES.has(s.status) ? STATUS_ERROR : STATUS_OK },
      attributes: Object.entries(genAiAttributes(s)).map(([k, v]) => attr(k, v)).filter(Boolean),
    }));
    return [root, ...children];
  });
  return {
    resourceSpans: [{
      resource: { attributes: [attr('service.name', SERVICE)] },
      scopeSpans: [{ scope: { name: SERVICE, version: '0.2.0' }, spans }],
    }],
  };
}

export function parseOtlpHeaders(raw = ''): Record<string, string> {
  return Object.fromEntries(raw.split(',').map(pair => pair.split('=')).filter(p => p.length >= 2).map(([k, ...v]) => [k.trim(), decodeURIComponent(v.join('=').trim())]));
}

export async function exportOtlp(endpoint: string, headers: Record<string, string>, payload: ReturnType<typeof toOtlp>): Promise<void> {
  const url = endpoint.replace(/\/+$/, '').endsWith('/v1/traces') ? endpoint : `${endpoint.replace(/\/+$/, '')}/v1/traces`;
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) });
  if (!res.ok) throw new Error(`OTLP export failed: HTTP ${res.status} ${await res.text().catch(() => '')}`.trim());
}
