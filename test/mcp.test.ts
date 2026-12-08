import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';

type TextResult = { isError?: boolean; content: { text: string }[] };

async function connect(answer?: boolean) {
  const client = new Client({ name: 'test', version: '1' }, answer === undefined ? {} : { capabilities: { elicitation: {} } });
  if (answer !== undefined) client.setRequestHandler(ElicitRequestSchema, async () => ({ action: 'accept', content: { approve: answer } }));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', 'src/mcp/server.ts'], env: { ...process.env, CONSUM_DB: ':memory:' } as Record<string, string> }));
  const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as TextResult;
  return { client, call };
}

async function checkoutWith(answer?: boolean) {
  const { client, call } = await connect(answer);
  try {
    await call('add_to_cart', { code: '7300015', quantity: 1 });
    const { proposal_id } = JSON.parse((await call('propose_order')).content[0].text);
    const checkout = await call('checkout', { proposal_id });
    const history = JSON.parse((await call('get_order_history')).content[0].text);
    return { checkout, orders: history.orders as { status: string }[] };
  } finally {
    await client.close();
  }
}

test('MCP server exposes the agent tools', async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  await client.close();
  assert.ok(tools.some(t => t.name === 'search_catalog'));
  assert.equal(tools.find(t => t.name === 'checkout')?.annotations?.readOnlyHint, false);
});

test('MCP checkout without an elicitation-capable client does nothing', async () => {
  const { checkout, orders } = await checkoutWith(undefined);
  assert.equal(checkout.isError, true);
  assert.equal(orders.length, 0);
});

test('MCP checkout declined via elicitation does nothing', async () => {
  const { checkout, orders } = await checkoutWith(false);
  assert.equal(checkout.isError, true);
  assert.equal(orders.length, 0);
});

test('MCP checkout approved via elicitation hands off without ordering', async () => {
  const { checkout, orders } = await checkoutWith(true);
  assert.equal(JSON.parse(checkout.content[0].text).order_placed, false);
  assert.equal(orders[0].status, 'handed_off');
});
