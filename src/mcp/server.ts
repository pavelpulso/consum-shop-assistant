import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { permissionFor, ToolError, TOOLS } from '../agent/tools.ts';
import type { Catalog } from '../catalog/catalog.ts';
import { defaultFixtureCatalog } from '../catalog/fixture.ts';
import { LiveCatalog } from '../catalog/live.ts';
import { nodeSqlite } from '../store/node-sqlite.ts';
import { UserStore } from '../store/user-store.ts';

const user = process.env.CONSUM_USER ?? 'local';
const store = new UserStore(nodeSqlite(process.env.CONSUM_DB ?? `.data/${user}.sqlite`));
const catalog: Catalog = process.env.CATALOG_MODE === 'live' ? new LiveCatalog(process.env.CONSUM_ZIP) : await defaultFixtureCatalog();
const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

const server = new Server({ name: 'consum-basket', version: '0.2.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: Object.values(TOOLS).map(t => ({
    name: t.definition.name,
    description: t.definition.description,
    inputSchema: t.definition.input_schema,
    annotations: { readOnlyHint: !t.mutates, destructiveHint: false, openWorldHint: catalog.mode === 'live' },
  })),
}));

async function confirmWithUser(summary: string): Promise<boolean> {
  if (!server.getClientCapabilities()?.elicitation) return false;
  const answer = await server.elicitInput({
    mode: 'form',
    message: `${summary}\n\nApprove handing this basket over? Nothing is ordered or paid: you finish checkout on tienda.consum.es.`,
    requestedSchema: { type: 'object', properties: { approve: { type: 'boolean', title: 'Approve handoff' } }, required: ['approve'] },
  });
  return answer.action === 'accept' && answer.content?.approve === true;
}

server.setRequestHandler(CallToolRequestSchema, async request => {
  const { name, arguments: input = {} } = request.params;
  const spec = TOOLS[name];
  const text = (t: string, isError = false) => ({ content: [{ type: 'text' as const, text: t }], ...(isError ? { isError: true } : {}) });
  const permission = permissionFor(name, store.getProfile().permissions);
  if (!spec || permission === 'deny') return text(`Tool ${name} is not permitted.`, true);
  if (permission === 'confirm') {
    const summary = spec.summarize?.(input, store) ?? `${name} ${JSON.stringify(input)}`;
    if (!(await confirmWithUser(summary))) return text('Not confirmed by the user (or the client cannot ask for confirmation). Nothing was executed.', true);
  }
  try {
    return text(JSON.stringify(await spec.run(input, { store, catalog, toolUseId: newId('mcp'), newId })));
  } catch (e) {
    return text(e instanceof ToolError ? e.message : `Tool failed: ${(e as Error).message}`, true);
  }
});

await server.connect(new StdioServerTransport());
