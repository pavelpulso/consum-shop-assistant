import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Agent } from '../src/agent/agent.ts';
import { defaultFixtureCatalog } from '../src/catalog/fixture.ts';
import { exportOtlp, parseOtlpHeaders, toOtlp } from '../src/obs/otlp.ts';
import { nodeSqlite } from '../src/store/node-sqlite.ts';
import { UserStore } from '../src/store/user-store.ts';
import { scriptedModel } from './helpers.ts';

test('runs export as OTLP/JSON with GenAI attributes and reach a collector', async () => {
  const store = new UserStore(nodeSqlite());
  const model = scriptedModel([
    () => ({ tools: [{ name: 'search_catalog', input: { query: 'tofu' } }] }),
    () => ({ text: 'Tofu Bio, 3.45 €' }),
  ]);
  const agent = new Agent({ store, catalog: await defaultFixtureCatalog(), model });
  const run = await agent.send(agent.startSession(), 'tofu?');
  const payload = toOtlp([{ run, spans: store.spans(run.id) }], 'tester');
  const spans = payload.resourceSpans[0].scopeSpans[0].spans;

  assert.deepEqual(spans.map(s => s.name), ['agent.run completed', 'chat claude-opus-5-5', 'execute_tool search_catalog', 'chat claude-opus-5-5']);
  assert.ok(spans.every(s => s.traceId === spans[0].traceId && /^[0-9a-f]{32}$/.test(s.traceId)));
  assert.ok(spans.slice(1).every(s => 'parentSpanId' in s && s.parentSpanId === spans[0].spanId));
  const model1 = Object.fromEntries(spans[1].attributes.map(a => [a!.key, Object.values(a!.value)[0]]));
  assert.equal(model1['gen_ai.system'], 'anthropic');
  assert.equal(model1['gen_ai.usage.input_tokens'], '100');

  let received: { auth?: string; path?: string; body?: unknown } = {};
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', c => (body += c)).on('end', () => {
      received = { auth: req.headers.authorization, path: req.url, body: JSON.parse(body) };
      res.end('{}');
    });
  });
  await new Promise<void>(r => server.listen(0, r));
  const { port } = server.address() as { port: number };
  try {
    await exportOtlp(`http://127.0.0.1:${port}/api/public/otel`, parseOtlpHeaders('Authorization=Basic%20abc'), payload);
  } finally {
    server.close();
  }
  assert.equal(received.path, '/api/public/otel/v1/traces');
  assert.equal(received.auth, 'Basic abc');
  assert.deepEqual(received.body, JSON.parse(JSON.stringify(payload)));
});
