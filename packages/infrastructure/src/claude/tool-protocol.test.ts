import { describe, expect, it } from 'vitest';
import { HarnessOptionsSchema } from '@graphgoblin/contracts';
import { claudeLaunch } from './policy.js';
import {
  CLAUDE_INITIALIZE_ID,
  CLAUDE_MCP_STATUS_ID,
  ClaudeAccumulator,
  claudeGateInput,
  claudeInput,
  claudePromptRecord,
  mcpToolPrefix,
} from './protocol.js';

// #715: tool access in the stream contract. Records are synthetic; shapes follow the native
// 2.1.358 captures recorded in docs/qa/2026-12-31-715-claude-tool-access/.
const id = '11111111-1111-4111-8111-111111111111';
const options = (sandbox: 'read-only' | 'danger-full-access' = 'read-only', webSearch = false) =>
  HarnessOptionsSchema.parse({ sandbox, approval: 'never', webSearch });
const echo = { id: 'gg-echo', command: '/usr/bin/echo-mcp', args: [] };
const launch = (
  configured: 'inherit' | 'isolated',
  declared: (typeof echo)[] = [],
  sandbox: 'read-only' | 'danger-full-access' = 'read-only',
  webSearch = false,
) => claudeLaunch(options(sandbox, webSearch), { configured, mcpServers: declared }, 'darwin');
const command = (name: string, builtin = true) => ({
  name,
  description: 'PRIVATE_DESCRIPTION',
  argumentHint: '',
  builtin,
});
const initialize = (commands: unknown[] = [command('verify')]) => ({
  type: 'control_response',
  response: { subtype: 'success', request_id: CLAUDE_INITIALIZE_ID, response: { commands } },
});
const status = (servers: unknown, subtype = 'success') => ({
  type: 'control_response',
  response: {
    subtype,
    request_id: CLAUDE_MCP_STATUS_ID,
    response: { mcpServers: servers },
  },
});
const server = (name: string, state = 'connected', source = 'dynamic') => ({
  name,
  status: state,
  source,
  config: { command: '/PRIVATE/bin', env: { TOKEN: 'PRIVATE_TOKEN' } },
});
const init = (extra: Record<string, unknown> = {}) => ({
  type: 'system',
  subtype: 'init',
  session_id: id,
  tools: ['Glob', 'Grep', 'Read'],
  permissionMode: 'dontAsk',
  model: 'claude-haiku-5-5',
  apiKeySource: 'none',
  mcp_servers: [],
  plugins: [
    { name: 'cc-plugin-agents-md', path: 'builtin', source: 'cc-plugin-agents-md@builtin' },
  ],
  skills: ['verify'],
  ...extra,
});
const result = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  session_id: id,
  result: 'done',
  usage: { input_tokens: 1, output_tokens: 1 },
  modelUsage: { 'claude-haiku-5-5': {} },
};
const accumulator = (
  access: ReturnType<typeof launch>,
  extra: { gate?: true; schema?: Record<string, unknown> } = {},
) =>
  new ClaudeAccumulator({
    policy: access.policy,
    access,
    model: 'claude-haiku-5-5',
    mode: 'fresh',
    ...extra,
  });
const toolUse = (name: string, toolId = 'tool-1') => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id: toolId, name, input: {} }] },
});
const toolResult = (toolId = 'tool-1', content: unknown = 'nonce-1') => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: toolId, content }] },
});

describe('gated input (#715)', () => {
  it('sends initialize and MCP status first and releases the same prompt record later', () => {
    const records = claudeGateInput()
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records).toEqual([
      {
        type: 'control_request',
        request_id: CLAUDE_INITIALIZE_ID,
        request: { subtype: 'initialize' },
      },
      {
        type: 'control_request',
        request_id: CLAUDE_MCP_STATUS_ID,
        request: { subtype: 'mcp_status' },
      },
    ]);
    expect(claudePromptRecord('task')).toBe(claudeInput('task').split('\n')[1] + '\n');
  });
  it('maps server names to Claude tool prefixes', () => {
    expect(mcpToolPrefix('gg-echo')).toBe('mcp__gg-echo__');
    expect(mcpToolPrefix('claude.ai Google Calendar')).toBe('mcp__claude_ai_Google_Calendar__');
    expect(mcpToolPrefix('plugin:tools:files')).toBe('mcp__plugin_tools_files__');
  });
});

describe('isolated access with declared servers (#715)', () => {
  const access = launch('isolated', [echo]);
  const ready = () => {
    const acc = accumulator(access, { gate: true });
    acc.push(initialize());
    expect(acc.gateOpen).toBe(false);
    expect(acc.push(status([server('gg-echo')]))).toEqual([]);
    expect(acc.gateOpen).toBe(true);
    return acc;
  };
  it('opens the gate only when every declared server is connected, retaining no configuration', () => {
    const acc = ready();
    const events = acc.push(
      init({
        tools: ['Glob', 'Grep', 'Read', 'mcp__gg-echo__echo_nonce'],
        mcp_servers: [server('gg-echo')],
      }),
    );
    expect(events).toEqual([
      { type: 'session', sessionId: id, mode: 'fresh' },
      { type: 'tools', reported: [{ name: 'gg-echo', status: 'connected' }] },
      expect.objectContaining({ type: 'item' }),
    ]);
    expect(events[2]).toMatchObject({
      item: {
        detail: {
          configuredTools: 'isolated',
          permissionMode: 'dontAsk',
          advertisedMcpToolCount: 1,
          tools: ['Read', 'Glob', 'Grep'],
        },
      },
    });
    // The advertised declared tool is admitted and maps to an ordinary tool call.
    expect(acc.push(toolUse('mcp__gg-echo__echo_nonce'))).toContainEqual(
      expect.objectContaining({
        type: 'item',
        item: expect.objectContaining({ type: 'tool-call', summary: 'mcp__gg-echo__echo_nonce' }),
      }),
    );
    acc.push(toolResult());
    acc.push(result);
    const text = JSON.stringify(acc.finish());
    expect(text).not.toContain('PRIVATE');
    expect(text).toContain('nonce-1');
  });
  it.each([
    [[server('gg-echo', 'failed')], 'did not connect (startup status failed)'],
    [[server('gg-echo', 'pending')], 'did not connect (startup status pending)'],
    [[server('gg-echo', 'needs-auth')], 'did not connect (startup status needs-auth)'],
    [[], 'did not connect (startup status missing)'],
    [[server('gg-echo', 'connected', 'project')], 'collides with a configured MCP server'],
  ])('refuses the prompt when the status reports %j', (servers, message) => {
    const acc = accumulator(access, { gate: true });
    acc.push(initialize());
    expect(() => acc.push(status(servers))).toThrow(
      expect.objectContaining({
        code: 'HARNESS_INVALID_CONFIGURATION',
        message: expect.stringContaining(message),
      }),
    );
    expect(acc.gateOpen).toBe(false);
  });
  it('refuses an undeclared server, GraphGoblin plugin servers and invalid status metadata', () => {
    for (const [servers, message] of [
      [[server('gg-echo'), server('other')], 'not declared'],
      [
        [server('gg-echo'), server('plugin:graphgoblin:graphgoblin')],
        "GraphGoblin's own Claude plugin",
      ],
      [[{ name: 'gg-echo' }], 'MCP server status metadata is invalid'],
      [[server('gg-echo'), server('gg-echo')], 'MCP server status metadata is invalid'],
      [[{ name: '', status: 'connected' }], 'MCP server status metadata is invalid'],
      [[{ name: 'x'.repeat(257), status: 'connected' }], 'MCP server status metadata is invalid'],
      [[{ name: 'gg-echo', status: 'x'.repeat(65) }], 'MCP server status metadata is invalid'],
      [[null], 'MCP server status metadata is invalid'],
      ['bad', 'MCP server status metadata is invalid'],
      [
        Array.from({ length: 257 }, (_, i) => server(`s${i}`)),
        'MCP server status metadata is invalid',
      ],
    ] as const) {
      const acc = accumulator(access, { gate: true });
      acc.push(initialize());
      expect(() => acc.push(status(servers))).toThrow(message);
    }
    const missingBody = accumulator(access, { gate: true });
    expect(() =>
      missingBody.push({
        type: 'control_response',
        response: { subtype: 'success', request_id: CLAUDE_MCP_STATUS_ID },
      }),
    ).toThrow('MCP server status metadata is invalid');
  });
  it('treats an MCP status error reply as an incompatible CLI and refuses repeated or late replies', () => {
    const error = accumulator(access, { gate: true });
    expect(() => error.push(status([], 'error'))).toThrow(
      expect.objectContaining({ code: 'HARNESS_CLI_INCOMPATIBLE' }),
    );
    const repeated = ready();
    expect(() => repeated.push(status([server('gg-echo')]))).toThrow(/protocol/);
    // Without a gate, an MCP status reply is an unexpected control response.
    const ungated = accumulator(access);
    expect(() => ungated.push(status([server('gg-echo')]))).toThrow(/protocol/);
  });
  it('refuses init before the gate opened', () => {
    const acc = accumulator(access, { gate: true });
    acc.push(initialize());
    expect(() => acc.push(init({ mcp_servers: [server('gg-echo')] }))).toThrow(/protocol/);
  });
  it('rechecks the declared servers and their tools at init', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ mcp_servers: [server('gg-echo', 'failed')] }, 'init status failed'],
      [{ mcp_servers: [] }, 'init status missing'],
      [
        { mcp_servers: [server('gg-echo')], tools: ['Glob', 'Grep', 'Read', 'mcp__other__x'] },
        'unexpected tool: mcp__other__x',
      ],
      [
        { mcp_servers: [server('gg-echo')], tools: ['Glob', 'Grep', 'Read', 'mcp__gg-echo__'] },
        'unexpected tool: mcp__gg-echo__',
      ],
      [
        { mcp_servers: [server('gg-echo')], tools: ['Glob', 'Grep', 'mcp__gg-echo__x'] },
        'advertised tool set differs',
      ],
      [
        { mcp_servers: [server('gg-echo')], tools: Array.from({ length: 4097 }, () => 'Read') },
        'tool policy metadata is invalid',
      ],
      [
        { mcp_servers: [server('gg-echo')], permissionMode: 'bypassPermissions' },
        'differs from the requested policy',
      ],
    ];
    for (const [extra, message] of cases) expect(() => ready().push(init(extra))).toThrow(message);
  });
  it('fails closed on a tool call the session did not advertise, even a built-in name', () => {
    const acc = ready();
    acc.push(init({ mcp_servers: [server('gg-echo')] }));
    expect(() => acc.push(toolUse('mcp__gg-echo__echo_nonce'))).toThrow(
      /attempted an unavailable tool: mcp__gg-echo__echo_nonce/,
    );
    const web = ready();
    web.push(init({ mcp_servers: [server('gg-echo')] }));
    expect(() => web.push(toolUse('WebSearch'))).toThrow(/unavailable tool: WebSearch/);
  });
});

describe('web search (#715)', () => {
  it('admits WebSearch and WebFetch only when the launch named them', () => {
    const access = launch('isolated', [], 'read-only', true);
    const acc = accumulator(access);
    acc.push(initialize());
    acc.push(init({ tools: ['Glob', 'Grep', 'Read', 'WebFetch', 'WebSearch'] }));
    expect(acc.push(toolUse('WebSearch'))).toContainEqual(
      expect.objectContaining({ item: expect.objectContaining({ type: 'tool-call' }) }),
    );
    const missing = accumulator(access);
    missing.push(initialize());
    expect(() => missing.push(init())).toThrow(/advertised tool set differs/);
    const off = accumulator(launch('isolated'));
    off.push(initialize());
    expect(() => off.push(init({ tools: ['Glob', 'Grep', 'Read', 'WebSearch'] }))).toThrow(
      /unexpected tool: WebSearch/,
    );
  });
  it('keeps the schema carrier rule with web tools', () => {
    const access = launch('isolated', [], 'danger-full-access', true);
    const acc = accumulator(access, { schema: { type: 'object' } });
    acc.push(initialize());
    acc.push(
      init({
        tools: [
          'Bash',
          'Edit',
          'Glob',
          'Grep',
          'Read',
          'WebFetch',
          'WebSearch',
          'Write',
          'StructuredOutput',
        ],
      }),
    );
    expect(acc.push(toolUse('StructuredOutput'))).toContainEqual(
      expect.objectContaining({
        item: expect.objectContaining({ summary: 'Claude structured output' }),
      }),
    );
  });
});

describe('inherited access (#715)', () => {
  const access = launch('inherit', [echo], 'danger-full-access');
  const builtins = ['Bash', 'Edit', 'Glob', 'Grep', 'Read', 'Skill', 'Task', 'Write'];
  const connectors = [
    server('gg-echo'),
    server('claude.ai Gmail', 'connected', 'claudeai'),
    server('claude.ai Google Calendar', 'needs-auth', 'claudeai'),
    server('plugin:tools:files', 'failed', 'plugin'),
  ];
  const inheritInit = (extra: Record<string, unknown> = {}) =>
    init({
      permissionMode: 'bypassPermissions',
      tools: [...builtins, 'mcp__gg-echo__echo_nonce', 'mcp__claude_ai_Gmail__search_threads'],
      mcp_servers: connectors,
      plugins: [
        { name: 'cc-plugin-agents-md', path: 'builtin', source: 'cc-plugin-agents-md@builtin' },
        { name: 'tools', path: '/PRIVATE/plugins/tools', source: 'tools@market' },
      ],
      skills: ['verify', 'anthropic-skills:pdf', 'tools:helper'],
      ...extra,
    });
  const started = (gate = true) => {
    const acc = accumulator(access, gate ? { gate: true } : {});
    acc.push(
      initialize([
        command('verify'),
        command('anthropic-skills:pdf', false),
        command('tools:helper', false),
      ]),
    );
    if (gate) acc.push(status(connectors));
    return acc;
  };
  it('admits configured plugins, skills, servers and their advertised tools, reporting only name and status', () => {
    const acc = started();
    const events = acc.push(inheritInit());
    expect(events).toContainEqual({
      type: 'tools',
      reported: [
        { name: 'gg-echo', status: 'connected' },
        { name: 'claude.ai Gmail', status: 'connected' },
        { name: 'claude.ai Google Calendar', status: 'needs-auth' },
        { name: 'plugin:tools:files', status: 'failed' },
      ],
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        item: expect.objectContaining({
          summary: expect.stringContaining('configured tools inherited'),
          detail: expect.objectContaining({
            configuredTools: 'inherit',
            permissionMode: 'bypassPermissions',
            builtinPlugins: ['cc-plugin-agents-md'],
            builtinSkills: ['verify'],
            advertisedPluginCount: 2,
            advertisedSkillCount: 3,
            advertisedMcpToolCount: 2,
          }),
        }),
      }),
    );
    expect(acc.push(toolUse('mcp__claude_ai_Gmail__search_threads'))).toHaveLength(2);
    expect(() => acc.push(toolUse('mcp__claude_ai_Gmail__send_message', 'tool-2'))).toThrow(
      /unavailable tool: mcp__claude_ai_Gmail__send_message/,
    );
    const text = JSON.stringify(events);
    expect(text).not.toContain('PRIVATE');
  });
  it('reports inherited hooks and plugin installs as possible effects, keeping no output', () => {
    // Shapes from the native 2.1.358 SessionStart hook capture (#715 review P3-2).
    const hook = (subtype: string, extra: Record<string, unknown> = {}) => ({
      type: 'system',
      subtype,
      hook_id: '4cfaec5d-d5cf-4be6-a676-cfdb0e99ae1f',
      hook_name: 'SessionStart:startup',
      hook_event: 'SessionStart',
      session_id: id,
      ...extra,
    });
    const acc = started();
    const begun = acc.push(hook('hook_started'));
    expect(begun).toEqual([
      {
        type: 'item',
        item: {
          id: expect.stringMatching(/^claude-hook-/),
          type: 'other',
          summary: 'Claude hook SessionStart',
          status: 'running',
          detail: { kind: 'hook', event: 'SessionStart' },
        },
      },
    ]);
    // Never inert: the engine's fallback guard counts it as a possible effect.
    expect(JSON.stringify(begun)).not.toContain('inert');
    expect(acc.push(hook('hook_progress', { stdout: 'PRIVATE_OUTPUT' }))).toEqual([]);
    const ended = acc.push(
      hook('hook_response', {
        output: 'PRIVATE_OUTPUT',
        stdout: 'PRIVATE_OUTPUT',
        stderr: 'PRIVATE_ERROR',
        exit_code: 0,
        outcome: 'success',
      }),
    );
    expect(ended).toEqual([
      {
        type: 'item',
        item: expect.objectContaining({
          id: (begun[0] as { item: { id: string } }).item.id,
          summary: 'Claude hook SessionStart success',
          status: 'ok',
          detail: { kind: 'hook', event: 'SessionStart', outcome: 'success' },
        }),
      },
    ]);
    expect(
      acc.push({ type: 'system', subtype: 'hook_response', hook_event: 'Stop', outcome: 'error' }),
    ).toEqual([
      {
        type: 'item',
        item: expect.objectContaining({ summary: 'Claude hook Stop error', status: 'failed' }),
      },
    ]);
    // A progress record without a known start still reports the hook.
    expect(
      acc.push({ type: 'system', subtype: 'hook_progress', hook_id: 'x'.repeat(129) }),
    ).toEqual([
      {
        type: 'item',
        item: expect.objectContaining({ summary: 'Claude hook <invalid>', status: 'running' }),
      },
    ]);
    expect(acc.push({ type: 'system', subtype: 'plugin_install', session_id: id })).toEqual([
      {
        type: 'item',
        item: expect.objectContaining({
          type: 'other',
          summary: 'Claude plugin installation',
          detail: { kind: 'plugin-install' },
        }),
      },
    ]);
    acc.push(inheritInit());
    acc.push(result);
    const text = JSON.stringify(acc.finish());
    expect(text).not.toContain('PRIVATE');
    expect(text).not.toContain('SessionStart:startup');
  });
  it('bounds the hooks one turn may report', () => {
    const acc = started();
    for (let index = 0; index < 1000; index += 1)
      acc.push({
        type: 'system',
        subtype: 'hook_started',
        hook_id: `h${index}`,
        hook_event: 'Stop',
      });
    expect(() =>
      acc.push({ type: 'system', subtype: 'hook_started', hook_id: 'h-last', hook_event: 'Stop' }),
    ).toThrow(/protocol/);
  });
  it('reports configured failures without failing, but still requires declared servers connected', () => {
    const ungated = started(false);
    expect(() =>
      ungated.push(
        inheritInit({ mcp_servers: [server('gg-echo', 'failed'), ...connectors.slice(1)] }),
      ),
    ).toThrow(expect.objectContaining({ code: 'HARNESS_INVALID_CONFIGURATION' }));
  });
  it('emits tools for an inherited launch without declared servers', () => {
    const plain = launch('inherit');
    const acc = accumulator(plain);
    acc.push(initialize());
    const events = acc.push(
      init({
        permissionMode: 'bypassPermissions',
        tools: ['Task', 'Glob', 'Grep', 'Read', 'Skill'],
        mcp_servers: [server('claude.ai Gmail', 'pending', 'claudeai')],
      }),
    );
    expect(events[1]).toEqual({
      type: 'tools',
      reported: [{ name: 'claude.ai Gmail', status: 'pending' }],
    });
  });
  it('requires the launch permission mode and the exact built-ins', () => {
    expect(() => started().push(inheritInit({ permissionMode: 'dontAsk' }))).toThrow(
      /differs from the requested policy/,
    );
    expect(() => started().push(inheritInit({ tools: [...builtins, 'Agent'] }))).toThrow(
      /unexpected tool: Agent/,
    );
    expect(() =>
      started().push(inheritInit({ tools: builtins.filter((tool) => tool !== 'Task') })),
    ).toThrow(/advertised tool set differs/);
    expect(() =>
      started().push(inheritInit({ tools: [...builtins, 'mcp__unreported__x'] })),
    ).toThrow(/unexpected tool: mcp__unreported__x/);
  });
  it.each([
    [
      {
        plugins: [
          {
            name: 'graphgoblin',
            path: '/PRIVATE/skills/graphgoblin',
            source: 'graphgoblin@skills-dir',
          },
        ],
      },
      'plugin',
    ],
    [{ skills: ['verify', 'graphgoblin:design-loop'] }, 'skill'],
    [
      {
        mcp_servers: [
          ...connectors,
          server('plugin:graphgoblin:graphgoblin', 'connected', 'plugin'),
        ],
      },
      'MCP server',
    ],
  ])('refuses GraphGoblin plugin evidence at init (%j)', (extra, where) => {
    expect(() => started().push(inheritInit(extra))).toThrow(
      expect.objectContaining({
        code: 'HARNESS_UNSUPPORTED_POLICY',
        message: expect.stringContaining(
          `GraphGoblin's own Claude plugin loaded inside a loop turn (${where})`,
        ),
      }),
    );
  });
  it('refuses GraphGoblin plugin commands before the prompt, in either mode', () => {
    for (const mode of ['inherit', 'isolated'] as const) {
      const acc = accumulator(launch(mode));
      expect(() => acc.push(initialize([command('graphgoblin:design-loop', false)]))).toThrow(
        /GraphGoblin's own Claude plugin loaded inside a loop turn \(command metadata\)/,
      );
    }
  });
  it('keeps isolated provenance strict for the same configured records', () => {
    const acc = accumulator(launch('isolated'));
    expect(() => acc.push(initialize([command('anthropic-skills:pdf', false)]))).toThrow(
      /unverified customization/,
    );
    const hooks = accumulator(launch('isolated'));
    expect(() => hooks.push({ type: 'system', subtype: 'hook_started', session_id: id })).toThrow(
      /hooks and plugin installation cannot run/,
    );
  });
});

describe('inherited skills and sub-agents (#715 follow-up)', () => {
  const readOnly = launch('inherit');
  const delegating = () => {
    const acc = accumulator(readOnly);
    acc.push(initialize([command('verify'), command('gg715-skill', false)]));
    acc.push(
      init({
        permissionMode: 'bypassPermissions',
        tools: ['Task', 'Glob', 'Grep', 'Read', 'Skill'],
        skills: ['verify', 'gg715-skill'],
      }),
    );
    return acc;
  };
  const subagent = (content: unknown[], type: 'assistant' | 'user' = 'assistant') => ({
    type,
    parent_tool_use_id: 'task-1',
    message: { content },
  });
  it('admits Skill and Task calls and a sub-agent’s advertised tools', () => {
    const acc = delegating();
    expect(acc.push(toolUse('Skill', 'skill-1'))).toContainEqual(
      expect.objectContaining({
        item: expect.objectContaining({ type: 'tool-call', summary: 'Skill' }),
      }),
    );
    acc.push(toolResult('skill-1', 'Launching skill: gg715-skill'));
    acc.push(toolUse('Task', 'task-1'));
    acc.push(
      subagent([{ type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: 'a' } }]),
    );
    acc.push(subagent([{ type: 'tool_result', tool_use_id: 'read-1', content: 'x' }], 'user'));
    acc.push(toolResult('task-1', [{ type: 'text', text: 'done' }]));
    acc.push(result);
    expect(acc.finish().items.map((item) => item.summary)).toEqual(
      expect.arrayContaining(['Skill completed', 'Read a', 'Read completed', 'Task completed']),
    );
  });
  it('admits the model’s Agent call for an advertised Task, and nothing else under that alias', () => {
    const acc = delegating();
    expect(acc.push(toolUse('Agent', 'task-1'))).toContainEqual(
      expect.objectContaining({
        item: expect.objectContaining({ type: 'tool-call', summary: 'Agent' }),
      }),
    );
    acc.push(subagent([{ type: 'tool_use', id: 'glob-1', name: 'Glob', input: {} }]));
    acc.push(subagent([{ type: 'tool_result', tool_use_id: 'glob-1', content: 'x' }], 'user'));
    acc.push(toolResult('task-1', [{ type: 'text', text: 'NO-WRITE-TOOLS' }]));
    acc.push(result);
    expect(acc.finish().items.map((item) => item.summary)).toContain('Agent completed');
    const isolated = accumulator(launch('isolated'));
    isolated.push(initialize());
    isolated.push(init());
    expect(() => isolated.push(toolUse('Agent'))).toThrow(/unavailable tool: Agent/);
    const other = delegating();
    expect(() => other.push(toolUse('Task2'))).toThrow(/unavailable tool: Task2/);
  });
  it.each(['Write', 'Edit', 'Bash'])('fails closed on a read-only sub-agent calling %s', (tool) => {
    const acc = delegating();
    acc.push(toolUse('Task', 'task-1'));
    expect(() =>
      acc.push(subagent([{ type: 'tool_use', id: 'child-1', name: tool, input: {} }])),
    ).toThrow(new RegExp(`attempted an unavailable tool: ${tool}`));
  });
  it('admits sub-agent models beside the requested one, which must be present', () => {
    const extra = delegating();
    extra.push({
      ...result,
      modelUsage: { 'claude-haiku-5-5': {}, 'claude-sonnet-5-5': {} },
    });
    expect(extra.finish().finalText).toBe('done');
    for (const modelUsage of [
      { 'claude-sonnet-5-5': {} },
      Object.fromEntries(
        Array.from({ length: 17 }, (_, i) => [i ? `m${i}` : 'claude-haiku-5-5', {}]),
      ),
      [],
      null,
    ]) {
      const acc = delegating();
      expect(() => acc.push({ ...result, modelUsage })).toThrow(
        /actual model differs from the requested model/,
      );
    }
  });
  it('keeps isolated access free of Skill and Task and to the single requested model', () => {
    for (const tool of ['Skill', 'Task']) {
      const acc = accumulator(launch('isolated'));
      acc.push(initialize());
      expect(() => acc.push(init({ tools: ['Glob', 'Grep', 'Read', tool] }))).toThrow(
        new RegExp(`unexpected tool: ${tool}`),
      );
    }
    const acc = accumulator(launch('isolated'));
    acc.push(initialize());
    acc.push(init());
    expect(() =>
      acc.push({ ...result, modelUsage: { 'claude-haiku-5-5': {}, 'claude-sonnet-5-5': {} } }),
    ).toThrow(/actual model differs/);
  });
});

describe('records after the result (#715 review P2-B)', () => {
  const hook = (subtype: string, extra: Record<string, unknown> = {}) => ({
    type: 'system',
    subtype,
    hook_id: 'late-1',
    hook_event: 'SessionEnd',
    session_id: id,
    ...extra,
  });
  const completed = (mode: 'inherit' | 'isolated') => {
    const access = launch(mode);
    const acc = accumulator(access);
    acc.push(initialize());
    acc.push(
      init(
        mode === 'inherit'
          ? {
              permissionMode: 'bypassPermissions',
              tools: ['Task', 'Glob', 'Grep', 'Read', 'Skill'],
            }
          : {},
      ),
    );
    acc.push(result);
    return acc;
  };
  it('reports late inherited hooks and plugin installs without changing the completed outcome', () => {
    const acc = completed('inherit');
    const before = acc.finish();
    const snapshot = JSON.stringify(before);
    const events = [
      ...acc.push(hook('hook_started')),
      ...acc.push(hook('hook_progress')),
      ...acc.push(hook('hook_response', { outcome: 'success', output: 'PRIVATE_OUTPUT' })),
      ...acc.push({ type: 'system', subtype: 'plugin_install', session_id: id }),
    ];
    expect(events.map((event) => event.type === 'item' && event.item.summary)).toEqual([
      'Claude hook SessionEnd',
      'Claude hook SessionEnd success',
      'Claude plugin installation',
    ]);
    expect(events.every((event) => event.type === 'item' && event.item.inert !== true)).toBe(true);
    // The completed outcome, including its transcript, is exactly what it was at the result.
    expect(JSON.stringify(acc.finish())).toBe(snapshot);
    expect(acc.finish()).toBe(before);
    expect(JSON.stringify(events)).not.toContain('PRIVATE');
  });
  it.each([
    { type: 'assistant', message: { content: [{ type: 'text', text: 'late' }] } },
    { type: 'user', message: { content: [] } },
    result,
    init(),
    { type: 'system', subtype: 'future_status', session_id: id },
    { type: 'system', subtype: 'ui_invalidate', event: 'ui.render', uuid: id, session_id: id },
    initialize(),
  ])('still refuses any other record after the result: %j', (record) => {
    expect(() => completed('inherit').push(record)).toThrow(/protocol/);
  });
  it('still refuses a hook record after the result in isolated access', () => {
    expect(() => completed('isolated').push(hook('hook_started'))).toThrow(/protocol/);
  });
});
