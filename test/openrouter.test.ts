import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '../src/agent/agent.ts';
import { createModel } from '../src/agent/model.ts';
import { createOpenRouterClient, OpenRouterError } from '../src/agent/openrouter.ts';
import { TOOL_DEFINITIONS } from '../src/agent/tools.ts';
import { defaultFixtureCatalog } from '../src/catalog/fixture.ts';
import { nodeSqlite } from '../src/store/node-sqlite.ts';
import { UserStore } from '../src/store/user-store.ts';

type Reply = { status?: number; headers?: Record<string, string>; body: unknown };

function fakeFetch(replies: Reply[]) {
  const requests: { url: string; headers: Record<string, string>; body: Record<string, any> }[] = [];
  const fn = async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    const r = replies[requests.length - 1];
    if (!r) throw new Error('no more replies');
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: r.headers });
  };
  return { fn: fn as typeof fetch, requests };
}

const toolReply = (args: string, id = 'call_1') => ({
  body: {
    id: 'gen-1',
    choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id, type: 'function', function: { name: 'search_catalog', arguments: args } }] } }],
    usage: { prompt_tokens: 120, completion_tokens: 15, cost: 0.0004 },
  },
});
const textReply = (text: string) => ({
  body: { choices: [{ finish_reason: 'stop', message: { content: text } }], usage: { prompt_tokens: 150, completion_tokens: 8, cost: 0.0002 } },
});

const sleeps: number[] = [];
const client = (replies: Reply[], extra: Record<string, unknown> = {}) => {
  const f = fakeFetch(replies);
  return { ...f, model: createOpenRouterClient({ apiKey: 'k', model: 'vendor/model', fetch: f.fn, sleep: async ms => void sleeps.push(ms), ...extra }) };
};

test('openrouter: tool-call round trip through the agent loop, both mappings', async () => {
  const { model, requests } = client([toolReply('{"query":"tomate"}'), textReply('Done.')]);
  const store = new UserStore(nodeSqlite());
  const agent = new Agent({ store, catalog: await defaultFixtureCatalog(), model });
  const run = await agent.send(agent.startSession(), 'busca tomate');
  assert.equal(run.status, 'completed');
  assert.equal(run.reply, 'Done.');
  assert.equal(run.usage.tool_calls, 1);
  assert.equal(run.usage.model_calls, 2);
  assert.equal(run.usage.cost_usd, 0.0006);

  const first = requests[0];
  assert.equal(first.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(first.headers.authorization, 'Bearer k');
  assert.equal(first.body.model, 'vendor/model');
  assert.equal(first.body.tools.length, TOOL_DEFINITIONS.length);
  assert.equal(first.body.tools[0].type, 'function');
  assert.ok(first.body.tools[0].function.parameters);
  assert.equal(first.body.messages[0].role, 'system');

  const second = requests[1].body.messages as Record<string, any>[];
  const assistant = second.find(m => m.role === 'assistant')!;
  assert.deepEqual(assistant.tool_calls[0], { id: 'call_1', type: 'function', function: { name: 'search_catalog', arguments: '{"query":"tomate"}' } });
  const tool = second.find(m => m.role === 'tool')!;
  assert.equal(tool.tool_call_id, 'call_1');
  assert.equal(typeof tool.content, 'string');
});

test('openrouter: malformed tool-call JSON is counted and surfaces as a tool error, not a crash', async () => {
  const { model } = client([toolReply('{"query": "tom'), textReply('Sorry.')]);
  const store = new UserStore(nodeSqlite());
  const agent = new Agent({ store, catalog: await defaultFixtureCatalog(), model });
  const run = await agent.send(agent.startSession(), 'busca tomate');
  assert.equal(run.status, 'completed');
  assert.equal(model.stats.malformedToolCalls, 1);
  assert.equal(model.stats.toolCalls, 1);
  assert.deepEqual(store.spans(run.id).filter(s => s.kind === 'tool').map(s => s.status), ['error']);
});

test('openrouter: 429 retries with backoff and honours retry-after', async () => {
  sleeps.length = 0;
  const { model, requests } = client([
    { status: 429, body: { error: { message: 'rate limited' } } },
    { status: 429, headers: { 'retry-after': '7' }, body: { error: { message: 'rate limited' } } },
    textReply('ok'),
  ], { baseBackoffMs: 100 });
  const res = await model.create({ max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(requests.length, 3);
  assert.deepEqual(sleeps, [100, 7000]);
  assert.equal(model.stats.retries, 2);
  assert.equal(res.content[0].type, 'text');
});

test('openrouter: gives up after max attempts with the status in the error', async () => {
  const { model, requests } = client(Array.from({ length: 3 }, () => ({ status: 429, body: { error: { message: 'slow down' } } })), { maxAttempts: 3 });
  await assert.rejects(() => model.create({ max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }), (e: OpenRouterError) => e.status === 429 && /slow down/.test(e.message));
  assert.equal(requests.length, 3);
});

test('openrouter: non-retryable 401 fails immediately', async () => {
  const { model, requests } = client([{ status: 401, body: { error: { message: 'bad key' } } }]);
  await assert.rejects(() => model.create({ max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }), /401/);
  assert.equal(requests.length, 1);
});

test('openrouter: missing key errors before any request', async () => {
  const f = fakeFetch([]);
  const model = createOpenRouterClient({ fetch: f.fn });
  await assert.rejects(() => model.create({ max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] }), /OPENROUTER_API_KEY is not set/);
  assert.equal(f.requests.length, 0);
});

test('createModel: LLM_PROVIDER selects the adapter; anthropic stays the default', async () => {
  const viaRouter = await createModel({ provider: 'openrouter', openRouterApiKey: 'k', model: 'vendor/model' });
  assert.equal(viaRouter.model, 'vendor/model');
  const defaultModel = await createModel({ apiKey: 'sk-test', model: 'claude-sonnet-5-5' });
  assert.equal(defaultModel.model, 'claude-sonnet-5-5');
});

test('matrix: spend cap stops further model calls once reached', async () => {
  const { SpendCapError, SpendTracker, withSpendCap } = await import('../src/evals/matrix.ts');
  const tracker = new SpendTracker(0.0005);
  const { model } = client([toolReply('{}'), textReply('x'), textReply('y')]);
  const capped = withSpendCap(model, tracker);
  await capped.create({ max_tokens: 10, messages: [{ role: 'user', content: 'a' }] });
  assert.equal(tracker.spent, 0.0004);
  await capped.create({ max_tokens: 10, messages: [{ role: 'user', content: 'b' }] });
  await capped.create({ max_tokens: 10, messages: [{ role: 'user', content: 'c' }] }).then(
    () => assert.fail('expected cap'),
    e => assert.ok(e instanceof SpendCapError),
  );
});
