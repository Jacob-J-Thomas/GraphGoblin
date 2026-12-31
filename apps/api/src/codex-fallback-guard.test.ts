/**
 * The fallback guard through the real Codex adapter (#906 QA-2): a command, MCP call or file
 * change that Codex reported as started is a possible effect even when the turn fails before it
 * completes, so a quota refusal after it never moves to the next harness.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { CodexHarness } from '@graphgoblin/adapter-codex';
import {
  CURRENT_DEFINITION_FORMAT,
  LoopDefinitionSchema,
  type RunRecord,
} from '@graphgoblin/contracts';
import { FakeHarness } from '@graphgoblin/engine/testing';
import type { HarnessPort } from '@graphgoblin/engine';
import { createTestApp, type TestApp } from './testing/test-app.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const quota = {
  type: 'turn.failed',
  error: { message: "You've hit your usage limit. Try again later." },
};
const begin = [{ type: 'thread.started', thread_id: 'codex-thread-1' }, { type: 'turn.started' }];
const command = {
  id: 'item_1',
  type: 'command_execution',
  command: 'rm -rf build',
  aggregated_output: '',
  status: 'in_progress',
};

/** The real Codex adapter over a scripted SDK stream, with a fake readiness probe. */
function codex(events: object[]): HarnessPort {
  const sdk = new CodexHarness({
    clientFactory: () => ({
      startThread: () => ({
        runStreamed: () =>
          Promise.resolve({
            events: (async function* () {
              for (const event of events) {
                await Promise.resolve();
                yield event as { type: string };
              }
            })(),
          }),
      }),
      resumeThread: () => {
        throw new Error('unexpected resume');
      },
    }),
  });
  return {
    id: 'codex',
    preflight: () => new FakeHarness([], 'codex').preflight(),
    start: (request, signal) => sdk.start(request, signal),
    resume: (id, request, signal) => sdk.resume(id, request, signal),
  };
}

async function run(events: object[]) {
  const claude = new FakeHarness([{ finalText: 'from claude' }], 'claude');
  t = await createTestApp({ harnesses: { codex: codex(events), claude } });
  const id = await t.publishLoop(
    LoopDefinitionSchema.parse({
      schemaVersion: CURRENT_DEFINITION_FORMAT,
      name: 'Guard',
      nodes: [
        { id: 'start', kind: 'trigger', label: 'Start', config: { type: 'manual' } },
        {
          id: 'think',
          kind: 'inference',
          label: 'Think',
          config: {
            model: 'gpt-6-luna',
            effort: 'low',
            harnessOptions: { sandbox: 'read-only', approval: 'never' },
            prompt: { template: 'Reply OK' },
            fallback: [{ harness: 'claude', model: 'claude-haiku-5-5', effort: 'low' }],
          },
        },
        { id: 'done', kind: 'exit', label: 'Done', config: {} },
      ],
      edges: [
        { id: 'a', from: { node: 'start', port: 'out' }, to: { node: 'think' } },
        { id: 'b', from: { node: 'think', port: 'out' }, to: { node: 'done' } },
      ],
    }),
  );
  const started = await t.app.inject({ method: 'POST', url: `/loops/${id}/runs`, payload: {} });
  expect(started.statusCode, started.body).toBe(202);
  const runId = started.json<{ run: RunRecord }>().run.id;
  await t.idle();
  const record = (await t.app.inject({ method: 'GET', url: `/runs/${runId}` })).json<RunRecord>();
  const events_ = (await t.app.inject({ method: 'GET', url: `/runs/${runId}/events` })).json<{
    items: { type: string }[];
  }>().items;
  return {
    record,
    claude,
    fallbacks: events_.filter((event) => event.type === 'harness.fallback'),
  };
}

describe('the fallback guard through the Codex adapter', () => {
  it('F5: never falls back after a command that started but did not complete', async () => {
    const { record, claude, fallbacks } = await run([
      ...begin,
      { type: 'item.started', item: command },
      quota,
    ]);
    expect(record.failure?.code).toBe('HARNESS_QUOTA_EXHAUSTED');
    expect(fallbacks).toEqual([]);
    expect(claude.started).toEqual([]);
  });

  it.each([
    [
      'an MCP tool call',
      { id: 'm', type: 'mcp_tool_call', server: 'ha', tool: 'lights', status: 'in_progress' },
    ],
    ['a file change', { id: 'f', type: 'file_change', changes: [], status: 'in_progress' }],
  ])('never falls back after %s that started but did not complete', async (_, item) => {
    const { record, claude } = await run([...begin, { type: 'item.started', item }, quota]);
    expect(record.failure?.code).toBe('HARNESS_QUOTA_EXHAUSTED');
    expect(claude.started).toEqual([]);
  });

  it('F4: never falls back after a completed command', async () => {
    const { record, claude } = await run([
      ...begin,
      { type: 'item.started', item: command },
      {
        type: 'item.completed',
        item: { ...command, status: 'completed', exit_code: 0, aggregated_output: 'ok' },
      },
      quota,
    ]);
    expect(record.failure?.code).toBe('HARNESS_QUOTA_EXHAUSTED');
    expect(claude.started).toEqual([]);
  });

  it('F3: falls back after only a message or a plan, then a quota refusal', async () => {
    const { record, claude, fallbacks } = await run([
      ...begin,
      { type: 'item.started', item: { id: 'p', type: 'todo_list', items: [] } },
      { type: 'item.completed', item: { id: 'p', type: 'todo_list', items: [] } },
      { type: 'item.completed', item: { id: 'm', type: 'agent_message', text: 'Working on it' } },
      quota,
    ]);
    expect(record.status).toBe('succeeded');
    expect(fallbacks).toMatchObject([{ reason: 'HARNESS_QUOTA_EXHAUSTED' }]);
    expect(claude.started).toHaveLength(1);
  });
});
