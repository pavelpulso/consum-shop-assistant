import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '../src/agent/agent.ts';
import { createModel } from '../src/agent/model.ts';
import { defaultFixtureCatalog } from '../src/catalog/fixture.ts';
import { nodeSqlite } from '../src/store/node-sqlite.ts';
import { UserStore } from '../src/store/user-store.ts';

const catalog = await defaultFixtureCatalog();
const WEEKLY = 'Soy intolerante a la lactosa. Hazme la compra de la semana para 2.';

async function newAgent() {
  const store = new UserStore(nodeSqlite());
  const agent = new Agent({ store, catalog, model: await createModel({ mode: 'replay' }) });
  return { store, agent, session: agent.startSession() };
}

test('replay: weekly shop fills a lactose-free cart with no API call', async () => {
  const { store, agent, session } = await newAgent();
  const run = await agent.send(session, WEEKLY);
  assert.equal(run.status, 'completed');
  assert.deepEqual(store.getProfile().dietary, ['lactose_free']);
  assert.deepEqual(store.cart().map(l => l.code).sort(), ['7029205', '7043987', '7161685', '7300015']);
  assert.match(run.reply ?? '', /Cesta de la semana/);
  assert.equal(run.usage.cost_usd, 0);
  assert.ok(store.spans(run.id).filter(s => s.kind === 'model').every(s => s.name === 'replay'));
});

test('replay: order pauses for confirmation, approval hands off, nothing is ordered', async () => {
  const { store, agent, session } = await newAgent();
  await agent.send(session, WEEKLY);
  const paused = await agent.send(session, 'Haz el pedido.');
  assert.equal(paused.status, 'awaiting_confirmation');
  assert.equal(store.orders().length, 0);
  const done = await agent.confirm(paused.id, true);
  assert.equal(done.status, 'completed');
  assert.match(done.reply ?? '', /No he pedido ni pagado/);
  assert.equal(store.orders()[0].status, 'handed_off');
});

test('replay: declined confirmation leaves the cart intact', async () => {
  const { store, agent, session } = await newAgent();
  await agent.send(session, WEEKLY);
  const paused = await agent.send(session, 'Haz el pedido.');
  const done = await agent.confirm(paused.id, false);
  assert.match(done.reply ?? '', /no he entregado nada/i);
  assert.equal(store.cart().length, 4);
  assert.equal(store.orders().length, 0);
});

test('replay: unknown prompt gets the labelled fallback', async () => {
  const { agent, session } = await newAgent();
  const run = await agent.send(session, 'cuéntame un chiste');
  assert.match(run.reply ?? '', /Replay mode/);
});
