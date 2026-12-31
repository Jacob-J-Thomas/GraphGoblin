import { describe, expect, it } from 'vitest';
import { LoopDefinitionSchema, type OwnerToolSettings } from '@graphgoblin/contracts';
import { minimalLoop } from '@graphgoblin/contracts/testing';
import {
  FALLBACK_READINESS_STATES,
  PROCESS_TOOL_CONFIGURED,
  blockingReadiness,
  fallbackDuplicateIssues,
  resolveToolAccess,
  retiredCapabilities,
  selectedServers,
  toolAccessIssues,
  toolEvidence,
  withoutRetiredCapabilities,
} from './index.js';

const ha = { id: 'home-assistant', command: '/usr/local/bin/ha-mcp', args: [] };
const files = { id: 'files', command: '/usr/local/bin/files-mcp', args: ['--root', '/srv'] };
const owner: OwnerToolSettings = {
  byHarness: { codex: { configured: 'isolated' } },
  mcpServers: [ha, files],
};

describe('tool access resolution', () => {
  it('defaults to inherit with no servers', () => {
    expect(PROCESS_TOOL_CONFIGURED).toBe('inherit');
    expect(
      resolveToolAccess({ harness: 'claude', owner: { byHarness: {}, mcpServers: [ha] } }),
    ).toEqual({
      access: { configured: 'inherit', mcpServers: [] },
      missing: [],
    });
  });

  it.each([
    ['owner', 'codex', undefined, undefined, 'isolated'],
    ['process default for another harness', 'claude', undefined, undefined, 'inherit'],
    [
      'loop over owner',
      'codex',
      undefined,
      { byHarness: { codex: { configured: 'inherit' } } },
      'inherit',
    ],
    [
      'loop for another harness only',
      'codex',
      undefined,
      { byHarness: { claude: { configured: 'inherit' } } },
      'isolated',
    ],
    [
      'step over loop',
      'claude',
      { configured: 'isolated' },
      { byHarness: { claude: { configured: 'inherit' } } },
      'isolated',
    ],
  ] as const)('takes configured availability from the %s', (_, harness, step, loop, configured) => {
    expect(resolveToolAccess({ harness, step, loop, owner }).access.configured).toBe(configured);
  });

  it('takes the step selection over the loop selection, and resolves pinned definitions', () => {
    const loop = { mcpServers: ['files'] };
    expect(resolveToolAccess({ harness: 'codex', loop, owner }).access.mcpServers).toEqual([files]);
    expect(
      resolveToolAccess({ harness: 'codex', step: { mcpServers: ['home-assistant'] }, loop, owner })
        .access.mcpServers,
    ).toEqual([ha]);
    expect(
      resolveToolAccess({ harness: 'codex', step: { mcpServers: [] }, loop, owner }).access
        .mcpServers,
    ).toEqual([]);
    expect(selectedServers(undefined, undefined)).toEqual({ ids: [], source: 'none' });
    expect(selectedServers({ configured: 'inherit' }, loop)).toEqual({
      ids: ['files'],
      source: 'loop',
    });
  });

  it('reports ids the registry does not declare, where they were authored', () => {
    expect(
      resolveToolAccess({ harness: 'codex', step: { mcpServers: ['files', 'gone'] }, owner })
        .missing,
    ).toEqual([{ id: 'gone', path: 'config.tools.mcpServers.1' }]);
    expect(
      resolveToolAccess({ harness: 'claude', loop: { mcpServers: ['gone'] }, owner }).missing,
    ).toEqual([{ id: 'gone', path: 'settings.tools.mcpServers.0' }]);
  });

  it('keeps Ollama isolated with no servers whatever the layers select', () => {
    expect(
      resolveToolAccess({
        harness: 'ollama',
        step: { mcpServers: ['gone'] },
        loop: { mcpServers: ['files'], byHarness: { codex: { configured: 'inherit' } } },
        owner,
      }),
    ).toEqual({ access: { configured: 'isolated', mcpServers: [] }, missing: [] });
  });

  it('records configured availability and server ids as evidence', () => {
    expect(toolEvidence({ configured: 'inherit', mcpServers: [ha, files] })).toEqual({
      configured: 'inherit',
      mcpServers: ['home-assistant', 'files'],
    });
  });
});

function loopWith(
  settings: Record<string, unknown>,
  nodes: { id: string; config: Record<string, unknown> }[],
): ReturnType<typeof LoopDefinitionSchema.parse> {
  const base = minimalLoop();
  return LoopDefinitionSchema.parse({
    ...base,
    settings,
    nodes: [
      base.nodes[0],
      ...nodes.map((node) => ({
        id: node.id,
        kind: 'inference',
        label: node.id,
        config: { prompt: { template: 'Go' }, ...node.config },
      })),
      base.nodes[1],
    ],
  });
}

describe('definition tool access issues', () => {
  it('reports unknown ids once for the loop and per step', () => {
    const definition = loopWith({ tools: { mcpServers: ['gone', 'files'] } }, [
      { id: 'a', config: { tools: { mcpServers: ['home-assistant', 'missing'] } } },
      { id: 'b', config: {} },
    ]);
    expect(toolAccessIssues(definition, owner)).toEqual([
      expect.objectContaining({
        code: 'MCP_SERVER_UNKNOWN',
        severity: 'error',
        path: 'settings.tools.mcpServers.0',
        message: expect.stringMatching(/"gone" is not declared/),
      }),
      expect.objectContaining({
        code: 'MCP_SERVER_UNKNOWN',
        nodeId: 'a',
        path: 'config.tools.mcpServers.1',
      }),
    ]);
    expect(
      toolAccessIssues(definition, {
        ...owner,
        mcpServers: [ha, files, { ...ha, id: 'gone' }, { ...ha, id: 'missing' }],
      }),
    ).toEqual([]);
  });

  it('refuses an Ollama fallback that would lose the servers the step resolves', () => {
    const fallback = [{ harness: 'ollama', model: 'qwen:tag', effort: 'none' }];
    const harnessOptions = { sandbox: 'read-only', approval: 'never' };
    const fromLoop = loopWith({ tools: { mcpServers: ['files'] } }, [
      { id: 'a', config: { harnessOptions, fallback } },
      { id: 'b', config: { harnessOptions, fallback, tools: { mcpServers: [] } } },
      { id: 'c', config: { harness: 'ollama', model: 'q', effort: 'none', harnessOptions } },
    ]);
    expect(toolAccessIssues(fromLoop, owner)).toEqual([
      expect.objectContaining({
        code: 'TOOL_ACCESS_UNSUPPORTED',
        nodeId: 'a',
        path: 'config.fallback.0.harness',
        message: expect.stringMatching(/from the loop settings/),
      }),
    ]);
  });
});

describe('retired capability fields', () => {
  it('finds and strips only inference capabilities fields', () => {
    const stored = {
      nodes: [
        {
          kind: 'inference',
          config: { capabilities: { skills: ['x'] }, prompt: { template: 'a' } },
        },
        { kind: 'script', config: { capabilities: 'kept' } },
        { kind: 'inference', config: { prompt: { template: 'b' } } },
        'damaged',
      ],
    };
    expect(retiredCapabilities(stored)).toEqual(['/nodes/0/config/capabilities']);
    expect(withoutRetiredCapabilities(stored)).toEqual({
      nodes: [
        { kind: 'inference', config: { prompt: { template: 'a' } } },
        { kind: 'script', config: { capabilities: 'kept' } },
        { kind: 'inference', config: { prompt: { template: 'b' } } },
        'damaged',
      ],
    });
    for (const shape of [null, 'x', { nodes: 'x' }]) {
      expect(retiredCapabilities(shape)).toEqual([]);
      expect(withoutRetiredCapabilities(shape)).toBe(shape);
    }
  });
});

describe('resolved fallback duplicates (#906 QA-5)', () => {
  const defaults = {
    owner: { byHarness: { claude: { model: 'claude-sonnet-5-5' } } },
    process: { byHarness: { codex: { model: 'gpt-6-luna' } } },
  };
  const harnessOptions = { sandbox: 'read-only', approval: 'never' };

  it('finds entries that inheritance resolves to the step or an earlier entry', () => {
    const definition = loopWith({}, [
      {
        id: 'a',
        config: { fallback: [{ harness: 'codex', model: 'gpt-6-luna' }] },
      },
      {
        id: 'b',
        config: {
          model: 'gpt-6-sol',
          harnessOptions,
          fallback: [
            { harness: 'claude' },
            { harness: 'claude', model: 'claude-sonnet-5-5' },
            { harness: 'codex' },
          ],
        },
      },
    ]);
    expect(fallbackDuplicateIssues(definition, defaults)).toEqual([
      expect.objectContaining({
        code: 'FALLBACK_DUPLICATE',
        severity: 'error',
        nodeId: 'a',
        path: 'config.fallback.0',
        message: expect.stringMatching(/codex gpt-6-luna, the same harness and model as the step/),
      }),
      expect.objectContaining({
        nodeId: 'b',
        path: 'config.fallback.1',
        message: expect.stringMatching(/as fallback 1/),
      }),
    ]);
  });

  it('ignores unresolved models, steps without fallbacks and loop overrides that differ', () => {
    const definition = loopWith({ defaults: { byHarness: { codex: { model: 'gpt-6-astra' } } } }, [
      { id: 'a', config: { fallback: [{ harness: 'codex', model: 'gpt-6-luna' }] } },
      { id: 'b', config: { harnessOptions, fallback: [{ harness: 'claude' }] } },
      { id: 'c', config: {} },
    ]);
    expect(
      fallbackDuplicateIssues(definition, { owner: { byHarness: {} }, process: { byHarness: {} } }),
    ).toEqual([]);
  });
});

describe('chain readiness (#906 review P3-4)', () => {
  it('lets only a fallback-qualifying unready entry hide behind a later ready one', () => {
    const ready = { ready: true, state: 'ready' as const };
    expect(FALLBACK_READINESS_STATES).toEqual(
      new Set(['cli-missing', 'cli-incompatible', 'auth', 'quota']),
    );
    for (const state of ['cli-missing', 'cli-incompatible', 'auth', 'quota'] as const)
      expect(blockingReadiness([{ ready: false, state }, ready])).toEqual([false, false]);
    for (const state of ['transport', 'unknown'] as const)
      expect(blockingReadiness([{ ready: false, state }, ready])).toEqual([true, false]);
    // A backup after a ready entry runs only if it fails, so it never blocks.
    expect(blockingReadiness([ready, { ready: false, state: 'transport' }])).toEqual([
      false,
      false,
    ]);
    // With nothing ready every unready entry blocks, an unprobed one included.
    expect(blockingReadiness([{ ready: false, state: 'quota' }, { ready: false }])).toEqual([
      true,
      true,
    ]);
  });
});
