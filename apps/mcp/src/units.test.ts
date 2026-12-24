import { CURRENT_DEFINITION_FORMAT } from '@graphgoblin/contracts';
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { GraphGoblinApiError } from '@graphgoblin/api-client';
import { LoopDefinitionSchema } from '@graphgoblin/contracts';
import { kitchenSinkLoop, samplePin } from '@graphgoblin/contracts/testing';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  ConfigError,
  createGatewayClient,
  createMcpServer,
  describeDefinition,
  describeLoop,
  summarizeRun,
  DEFAULT_API_URL,
  describeError,
  isEntryPoint,
  loadConfig,
  McpToolError,
  ok,
  toolError,
} from './index.js';

describe('loadConfig', () => {
  it('uses defaults', () => {
    expect(loadConfig([], {})).toEqual({
      apiUrl: DEFAULT_API_URL,
      transport: 'stdio',
      host: '127.0.0.1',
      port: 4748,
      help: false,
    });
  });

  it('reads the environment', () => {
    expect(
      loadConfig([], {
        GG_API_URL: 'https://gg.example/',
        GG_API_KEY: 'k1',
        GG_MCP_PORT: '9000',
        GG_MCP_HOST: '0.0.0.0',
      }),
    ).toMatchObject({ apiUrl: 'https://gg.example', apiKey: 'k1', port: 9000, host: '0.0.0.0' });
    expect(loadConfig([], { GG_API_KEY: '' })).not.toHaveProperty('apiKey');
  });

  it('enables draft tools only with the explicit stdio flag', () => {
    expect(loadConfig(['--draft-tools'], {})).toMatchObject({
      transport: 'stdio',
      draftTools: true,
    });
    expect(() => loadConfig(['--http', '--draft-tools'], {})).toThrow(/only on stdio/);
  });

  it('lets flags override the environment', () => {
    expect(
      loadConfig(
        [
          '--api-url',
          'http://h:1',
          '--api-key',
          'k2',
          '--http',
          '--port',
          '0',
          '--host',
          '::1',
          '-h',
        ],
        { GG_API_URL: 'http://ignored', GG_API_KEY: 'ignored', GG_MCP_PORT: '5' },
      ),
    ).toEqual({
      apiUrl: 'http://h:1',
      apiKey: 'k2',
      transport: 'http',
      host: '::1',
      port: 0,
      help: true,
    });
  });

  it('rejects bad flags, ports, and URLs', () => {
    expect(() => loadConfig(['--nope'], {})).toThrow(ConfigError);
    expect(() => loadConfig(['extra'], {})).toThrow(ConfigError);
    expect(() => loadConfig(['--port', 'x'], {})).toThrow(/invalid port "x"/);
    expect(() => loadConfig([], { GG_MCP_PORT: '70000' })).toThrow(/invalid port/);
    expect(() => loadConfig(['--api-url', 'not a url'], {})).toThrow(/invalid API URL/);
    expect(() => loadConfig(['--api-url', 'ftp://x'], {})).toThrow(/expected http or https/);
  });

  it.each([
    ['http://127.0.0.1:4747 ', 'http://127.0.0.1:4747'],
    [' https://gg.example/ ', 'https://gg.example'],
    ['http://127.0.0.1:4747/ ', 'http://127.0.0.1:4747'],
    ['https://gg.example/base/', 'https://gg.example/base'],
  ])('normalizes the API URL %j through the environment and --api-url', (raw, expected) => {
    expect(loadConfig([], { GG_API_URL: raw }).apiUrl).toBe(expected);
    expect(loadConfig(['--api-url', raw], {}).apiUrl).toBe(expected);
  });

  it('refuses a query or fragment without repeating it', () => {
    for (const raw of ['http://127.0.0.1:4747/?x=1', 'http://127.0.0.1:4747#top']) {
      for (const load of [
        () => loadConfig(['--api-url', raw], {}),
        () => loadConfig([], { GG_API_URL: raw }),
      ]) {
        let refusal: unknown;
        try {
          load();
        } catch (error) {
          refusal = error;
        }
        expect(refusal).toBeInstanceOf(ConfigError);
        const message = (refusal as Error).message;
        expect(message).toMatch(/must not include a query or fragment/);
        expect(message).not.toContain('x=1');
        expect(message).not.toContain('#top');
      }
    }
  });

  it('drops a bare trailing ? or #', () => {
    for (const raw of ['http://127.0.0.1:4747?', 'http://127.0.0.1:4747#']) {
      expect(loadConfig([], { GG_API_URL: raw }).apiUrl).toBe('http://127.0.0.1:4747');
      expect(loadConfig(['--api-url', raw], {}).apiUrl).toBe('http://127.0.0.1:4747');
    }
  });

  it('keeps the API URL text when it includes a user name or password', () => {
    expect(loadConfig([], { GG_API_URL: 'http://user:pass@127.0.0.1:4747' }).apiUrl).toBe(
      'http://user:pass@127.0.0.1:4747',
    );
    expect(loadConfig(['--api-url', 'http://user@gg.example/base/'], {}).apiUrl).toBe(
      'http://user@gg.example/base',
    );
    expect(loadConfig([], { GG_API_URL: 'http://user:pass@127.0.0.1:4747 ' }).apiUrl).toBe(
      'http://user:pass@127.0.0.1:4747 ',
    );
  });

  it('builds gateway requests from a GG_API_URL with a trailing space', () => {
    const { apiUrl } = loadConfig([], { GG_API_URL: 'http://127.0.0.1:4747 ' });
    expect(new Request(`${apiUrl}/loops`).url).toBe('http://127.0.0.1:4747/loops');
  });
});

describe('tool results', () => {
  it('returns JSON text and structured content for objects only', () => {
    expect(ok({ a: 1 })).toEqual({
      content: [{ type: 'text', text: '{\n  "a": 1\n}' }],
      structuredContent: { a: 1 },
    });
    expect(ok([1])).not.toHaveProperty('structuredContent');
    expect(ok(null)).not.toHaveProperty('structuredContent');
  });

  it('describes every kind of failure with a code first', () => {
    expect(
      describeError(
        new GraphGoblinApiError({
          status: 400,
          code: 'VALIDATION_FAILED',
          detail: 'bad',
          errors: [{ path: 'input' }],
        }),
      ),
    ).toBe(
      'GraphGoblin API error VALIDATION_FAILED (HTTP 400): bad\nerrors: [\n  {\n    "path": "input"\n  }\n]',
    );
    expect(describeError(new GraphGoblinApiError({ status: 503, code: 'HTTP_503' }))).toBe(
      'GraphGoblin API error HTTP_503 (HTTP 503)',
    );
    expect(describeError(new McpToolError('LOOP_NOT_FOUND', 'gone'))).toBe('LOOP_NOT_FOUND: gone');
    expect(describeError(new Error('boom'))).toBe('INTERNAL_ERROR: boom');
    expect(describeError('odd')).toBe('INTERNAL_ERROR: odd');
    expect(toolError(new Error('x'))).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'INTERNAL_ERROR: x' }],
    });
  });

  it('reports an unreachable gateway as NETWORK_ERROR', () => {
    const error = GraphGoblinApiError.network(new Error('ECONNREFUSED'));
    expect(describeError(error)).toBe('GraphGoblin API error NETWORK_ERROR (HTTP 0): ECONNREFUSED');
  });
});

describe('gateway client', () => {
  it('identifies itself as the MCP client and sends the key', async () => {
    const seen: Request[] = [];
    const client = createGatewayClient({
      apiUrl: 'http://gw.test',
      apiKey: 'secret',
      fetch: (request) => {
        seen.push(request);
        return Promise.resolve(Response.json({ items: [] }));
      },
    });
    await client.GET('/loops');
    expect(seen[0]?.headers.get('x-graphgoblin-client')).toBe('mcp');
    expect(seen[0]?.headers.get('authorization')).toBe('Bearer secret');
    expect(createGatewayClient({ client })).toBe(client);
  });
});

describe('isEntryPoint', () => {
  it('compares real paths', () => {
    const here = import.meta.url;
    expect(isEntryPoint(fileURLToPath(here), here)).toBe(true);
    expect(isEntryPoint(undefined, here)).toBe(false);
    expect(isEntryPoint('/definitely/not/here.js', here)).toBe(false);
  });
});

describe('describe helpers', () => {
  it('describes every trigger type, waits, and exits of the kitchen-sink loop', () => {
    const definition = LoopDefinitionSchema.parse(kitchenSinkLoop());
    const described = describeDefinition(definition);
    expect(described.nodeKinds.length).toBe(9);
    expect(described.triggers.find((tr) => tr.type === 'cron')).toEqual({
      nodeId: 'nightly',
      label: 'Nightly',
      type: 'cron',
    });
    expect(described.triggers.find((tr) => tr.type === 'manual')).not.toHaveProperty('inputSchema');
    expect(described.exits.length).toBeGreaterThan(0);
  });

  it('reports wait nodes without an input schema and loops without versions', () => {
    const definition = LoopDefinitionSchema.parse({
      schemaVersion: CURRENT_DEFINITION_FORMAT,
      name: 'w',
      nodes: [
        { id: 'start', kind: 'trigger', label: 'S', config: { type: 'manual' } },
        { id: 'ask', kind: 'wait', label: 'A', config: { mode: 'input', prompt: 'p' } },
        { id: 'nap', kind: 'wait', label: 'N', config: { mode: 'duration', seconds: 1 } },
        { id: 'done', kind: 'exit', label: 'D', config: {} },
      ],
      edges: [],
    });
    expect(describeDefinition(definition).inputWaits).toEqual([
      { nodeId: 'ask', label: 'A', prompt: 'p' },
    ]);
    const loop = {
      id: '01J00000000000000000000000',
      ownerId: 'local',
      name: 'empty',
      createdAt: '2026-10-02T00:00:00.000Z',
      updatedAt: '2026-10-02T00:00:00.000Z',
    };
    expect(describeLoop({ loop })).toEqual({
      loop: {
        id: loop.id,
        name: 'empty',
        published: false,
        hasDraft: false,
        updatedAt: loop.updatedAt,
      },
      version: null,
      note: expect.stringContaining('no published version'),
    });
  });

  it('summarises failed child runs', () => {
    const run = {
      id: '01J00000000000000000000001',
      ownerId: 'local',
      loopId: '01J00000000000000000000000',
      versionId: '01J00000000000000000000002',
      pinned: samplePin({ label: 'Child v1' }),
      parentRunId: '01J00000000000000000000003',
      invocationId: '01J00000000000000000000004',
      status: 'failed',
      iteration: 1,
      failure: { code: 'INTERNAL_ERROR', message: 'x', resumable: false, details: { big: true } },
      createdAt: '2026-10-02T00:00:00.000Z',
      lastEventSeq: 3,
    } as const;
    expect(summarizeRun({ ...run, finalizedAt: run.createdAt })).toHaveProperty(
      'finalizedAt',
      run.createdAt,
    );
    expect(summarizeRun(run)).toEqual({
      id: run.id,
      loopId: run.loopId,
      definition: 'Child v1',
      status: 'failed',
      iteration: 1,
      failure: { code: 'INTERNAL_ERROR', message: 'x' },
      parentRunId: run.parentRunId,
      createdAt: run.createdAt,
    });
  });
});

describe('gateway failures', () => {
  it('surfaces an unreachable gateway as a NETWORK_ERROR tool error', async () => {
    const server = createMcpServer({
      apiUrl: 'http://gw.test',
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    const client = new Client({ name: 'n', version: '1' });
    await client.connect(a);
    const result = await client.callTool({ name: 'describe_loop', arguments: { loopId: 'x' } });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0]?.text).toBe(
      'GraphGoblin API error NETWORK_ERROR (HTTP 0): fetch failed',
    );
    await client.close();
  });
});
