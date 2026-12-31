// Tiny stdio MCP test server for #715 native qualification. It exposes one harmless tool,
// `echo_nonce`, which returns the nonce given in GG_715_NONCE (or "missing-nonce"). It reads no
// files, opens no network connection and writes only MCP frames to stdout. The SDK is the one the
// repository already depends on, resolved from apps/mcp. Usage: node echo-nonce-server.mjs <repo-root>
import { createRequire } from 'node:module';
import { join } from 'node:path';

const root = process.argv[2];
const require = createRequire(join(root, 'apps/mcp/package.json'));
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');

const nonce = process.env.GG_715_NONCE || 'missing-nonce';
const server = new Server({ name: 'gg-715-echo', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'echo_nonce',
      description: 'Returns the qualification nonce. Takes no input and has no side effects.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
  ],
}));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== 'echo_nonce')
    return { isError: true, content: [{ type: 'text', text: 'unknown tool' }] };
  return { content: [{ type: 'text', text: nonce }] };
});
await server.connect(new StdioServerTransport());
