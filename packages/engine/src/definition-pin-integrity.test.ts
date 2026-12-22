import { describe, expect, it } from 'vitest';
import type { LoopVersionRecord, RunEvent, RunRecord } from '@graphgoblin/contracts';
import { LoopDefinitionSchema } from '@graphgoblin/contracts';
import { FIXTURE_TS, fakeUlid, samplePin } from '@graphgoblin/contracts/testing';
import { stableHash } from '@graphgoblin/domain';
import { pinMatches, pinOf, versionMatches } from './definition-pin.js';
import type { EventDraft } from './ports.js';
import { singleNodeLoop } from './testing/scenario.js';
import { createInitialThread } from './thread.js';

/** Restart and execution admission compare a run with exactly the definition it pinned. */

const loopId = fakeUlid('integrity-loop');
const versionId = fakeUlid('integrity-version');
const runId = fakeUlid('integrity-run');
const invocationId = fakeUlid('integrity-invocation');

/** The log as storage returns it: each draft with its run, sequence and time. */
const stored = (drafts: readonly EventDraft[]): RunEvent[] =>
  drafts.map((draft, index) => ({ ...draft, runId, seq: index + 1, ts: FIXTURE_TS }));

const inference = {
  id: 'infer',
  kind: 'inference' as const,
  label: 'Infer',
  config: {
    prompt: { template: 'go' },
    model: 'gpt-6-luna',
    effort: 'high',
    harnessOptions: { sandbox: 'read-only', approval: 'never', webSearch: true },
  },
};

function fixture(status: LoopVersionRecord['status'] = 'published') {
  const definition = LoopDefinitionSchema.parse(singleNodeLoop('Pinned', inference));
  const version: LoopVersionRecord = {
    id: versionId,
    loopId,
    version: 1,
    status,
    definition,
    createdAt: FIXTURE_TS,
  };
  const pinned = pinOf(version, samplePin());
  const run: RunRecord = {
    id: runId,
    ownerId: 'local',
    loopId,
    versionId,
    pinned,
    invocationId,
    status: 'running',
    currentNodeId: 'infer',
    iteration: 1,
    createdAt: FIXTURE_TS,
    startedAt: FIXTURE_TS,
    lastEventSeq: 0,
  };
  const thread = createInitialThread({
    runId,
    loopId,
    versionId,
    invocation: {
      id: invocationId,
      source: 'manual.api',
      trigger: { nodeId: 'start', kind: 'manual', payload: null, receivedAt: FIXTURE_TS },
    },
  });
  const node = definition.nodes.find((item) => item.id === 'infer');
  const events = stored([
    { type: 'run.queued', versionId, pinned },
    { type: 'run.started', attempt: 1 },
    {
      type: 'node.started',
      nodeId: 'infer',
      kind: 'inference',
      attempt: 1,
      configHash: stableHash(node?.config),
    },
  ]);
  return { version, run, thread, events };
}

describe('versionMatches', () => {
  it('accepts the published version or draft snapshot the run pinned', () => {
    for (const status of ['published', 'snapshot'] as const) {
      const { version, run, thread } = fixture(status);
      expect(versionMatches(run, version, thread)).toBe(true);
    }
  });

  it('refuses a draft, another version or loop, and a changed pin', () => {
    const { version, run, thread } = fixture();
    expect(versionMatches(run, { ...version, status: 'draft' }, thread)).toBe(false);
    expect(versionMatches(run, { ...version, id: fakeUlid('other-version') }, thread)).toBe(false);
    expect(versionMatches(run, { ...version, loopId: fakeUlid('other-loop') }, thread)).toBe(false);
    expect(
      versionMatches({ ...run, pinned: { ...run.pinned, label: 'Edited v1' } }, version, thread),
    ).toBe(false);
    expect(
      versionMatches(
        run,
        { ...version, definition: { ...version.definition, name: 'Renamed' } },
        thread,
      ),
    ).toBe(false);
  });

  it('refuses a missing or foreign initial thread', () => {
    const { version, run, thread } = fixture();
    expect(versionMatches(run, version, undefined)).toBe(false);
    expect(
      versionMatches(run, version, {
        ...thread,
        run: { ...thread.run, id: fakeUlid('other-run') },
      }),
    ).toBe(false);
    expect(
      versionMatches(run, version, {
        ...thread,
        run: { ...thread.run, loopId: fakeUlid('loop-2') },
      }),
    ).toBe(false);
    expect(
      versionMatches(run, version, {
        ...thread,
        run: { ...thread.run, versionId: fakeUlid('version-2') },
      }),
    ).toBe(false);
    expect(
      versionMatches(run, version, {
        ...thread,
        invocation: { ...thread.invocation, id: fakeUlid('invocation-2') },
      }),
    ).toBe(false);
  });

  it('accepts a stored definition that omits defaulted execution limits', () => {
    // Storage returns the definition as saved; the decoded run pin carries the limits' defaults.
    const { version, run, thread, events } = fixture();
    const defaulted = new Set(['maxNodeVisits', 'runDeadlineSeconds', 'structuredTimeoutMs']);
    const settings = Object.fromEntries(
      Object.entries(version.definition.settings).filter(([key]) => !defaulted.has(key)),
    );
    const saved = {
      ...version,
      definition: { ...version.definition, settings } as LoopVersionRecord['definition'],
    };
    expect(run.pinned.limits).toEqual({
      maxNodeVisits: 10,
      runDeadlineSeconds: null,
      structuredTimeoutMs: null,
    });
    expect(versionMatches(run, saved, thread)).toBe(true);
    expect(pinMatches(run, saved, thread, events)).toBe(true);
    // A saved limit that differs from the pin is still a mismatch.
    const changed = {
      ...version,
      definition: {
        ...version.definition,
        settings: { ...settings, maxNodeVisits: 3 },
      } as LoopVersionRecord['definition'],
    };
    expect(versionMatches(run, changed, thread)).toBe(false);
  });

  it('refuses a stored definition without settings or a node list', () => {
    const { version, run, thread } = fixture();
    const withoutSettings = { ...version.definition, settings: undefined };
    const withoutNodes = { ...version.definition, nodes: null };
    expect(
      versionMatches(
        run,
        { ...version, definition: withoutSettings as unknown as LoopVersionRecord['definition'] },
        thread,
      ),
    ).toBe(false);
    expect(
      versionMatches(
        run,
        { ...version, definition: withoutNodes as unknown as LoopVersionRecord['definition'] },
        thread,
      ),
    ).toBe(false);
  });
});

describe('pinMatches', () => {
  it('accepts a log whose queued pin and node digests match the pinned definition', () => {
    const { version, run, thread, events } = fixture();
    expect(pinMatches(run, version, thread, events)).toBe(true);
  });

  it('accepts an older log entry without a comparable digest', () => {
    const { version, run, thread, events } = fixture();
    const legacy = events.map((event) =>
      event.type === 'node.started' ? { ...event, configHash: 'h' } : event,
    );
    expect(pinMatches(run, version, thread, legacy)).toBe(true);
  });

  it('refuses when the version check fails', () => {
    const { version, run, thread, events } = fixture();
    expect(pinMatches(run, { ...version, status: 'draft' }, thread, events)).toBe(false);
  });

  it('refuses a log that does not start with the same queued pin', () => {
    const { version, run, thread, events } = fixture();
    expect(pinMatches(run, version, thread, events.slice(1))).toBe(false);
    expect(pinMatches(run, version, thread, [])).toBe(false);
    const [queued, ...rest] = events;
    if (queued?.type !== 'run.queued') throw new Error('fixture');
    expect(
      pinMatches(run, version, thread, [
        { ...queued, versionId: fakeUlid('queued-version') },
        ...rest,
      ]),
    ).toBe(false);
    expect(
      pinMatches(run, version, thread, [
        { ...queued, pinned: { ...queued.pinned, label: 'Other v1' } },
        ...rest,
      ]),
    ).toBe(false);
  });

  it('refuses a node whose stored config, kind or presence drifted', () => {
    const { version, run, thread, events } = fixture();
    const started = (change: Partial<Extract<RunEvent, { type: 'node.started' }>>) =>
      events.map((event) => (event.type === 'node.started' ? { ...event, ...change } : event));
    expect(pinMatches(run, version, thread, started({ configHash: '0123456789abcdef' }))).toBe(
      false,
    );
    expect(pinMatches(run, version, thread, started({ kind: 'script' }))).toBe(false);
    expect(pinMatches(run, version, thread, started({ nodeId: 'missing' }))).toBe(false);
  });

  it('checks each node digest once and compares every later start with it', () => {
    const { version, run, thread, events } = fixture();
    const repeat = events.find((event) => event.type === 'node.started');
    if (!repeat || repeat.type !== 'node.started') throw new Error('fixture');
    expect(pinMatches(run, version, thread, [...events, { ...repeat, attempt: 2 }])).toBe(true);
    expect(
      pinMatches(run, version, thread, [
        ...events,
        { ...repeat, attempt: 2, configHash: 'fedcba9876543210' },
      ]),
    ).toBe(false);
  });

  it('refuses a stored graph the engine cannot read', () => {
    const { version, run, thread, events } = fixture();
    const damaged = (change: (nodes: unknown[]) => unknown[]) =>
      ({
        ...version.definition,
        nodes: change([...version.definition.nodes]),
      }) as unknown as LoopVersionRecord['definition'];
    const corrupt = [
      damaged((nodes) => nodes.map((node, index) => (index === 1 ? null : node))),
      damaged((nodes) =>
        nodes.map((node, index) => (index === 1 ? { ...(node as object), kind: 'mystery' } : node)),
      ),
      damaged((nodes) =>
        nodes.map((node, index) => (index === 2 ? { ...(node as object), config: null } : node)),
      ),
      { ...version.definition, edges: [null] } as unknown as LoopVersionRecord['definition'],
    ];
    for (const definition of corrupt)
      expect(pinMatches(run, { ...version, definition }, thread, events)).toBe(false);
  });

  it('runs a node config the current contract refuses, so its handler can refuse it', () => {
    // A version saved before a contract change keeps its pin; the node fails with a typed error.
    const { version, run, thread, events } = fixture();
    const older = {
      ...version.definition,
      nodes: version.definition.nodes.map((node) =>
        node.id === 'done' ? { ...node, config: { destinations: [{ kind: 'mystery' }] } } : node,
      ),
    } as unknown as LoopVersionRecord['definition'];
    expect(pinMatches(run, { ...version, definition: older }, thread, events)).toBe(true);
  });

  it('runs a node config with a key the current contract does not know', () => {
    const { version, run, thread, events } = fixture();
    const withKey = (config: unknown) =>
      ({
        ...version.definition,
        nodes: version.definition.nodes.map((node) =>
          node.id === 'infer' ? { ...node, config } : node,
        ),
      }) as unknown as LoopVersionRecord['definition'];
    const node = version.definition.nodes.find((item) => item.id === 'infer');
    const extended = { ...node?.config, retiredOption: true };
    const started = events.map((event) =>
      event.type === 'node.started' ? { ...event, configHash: stableHash(extended) } : event,
    );
    expect(pinMatches(run, { ...version, definition: withKey(extended) }, thread, started)).toBe(
      true,
    );
    // A config that is not an object is damage, not a refused value.
    for (const config of [[], 'prompt'])
      expect(pinMatches(run, { ...version, definition: withKey(config) }, thread, events)).toBe(
        false,
      );
  });

  it('skips a completed exit whose only destinations are retired events', () => {
    const { version, run, thread, events } = fixture();
    const retired = {
      ...version.definition,
      nodes: version.definition.nodes.map((node) =>
        node.id === 'done' ? { ...node, config: { destinations: [{ kind: 'event' }] } } : node,
      ),
    } as unknown as LoopVersionRecord['definition'];
    const exit = stored([
      {
        type: 'node.started',
        nodeId: 'done',
        kind: 'exit',
        attempt: 1,
        configHash: '0000000000000000',
      },
    ])[0]!;
    const finished = { ...run, status: 'succeeded' as const };
    expect(
      pinMatches(finished, { ...version, definition: retired }, thread, [...events, exit]),
    ).toBe(true);
    expect(pinMatches(run, { ...version, definition: retired }, thread, [...events, exit])).toBe(
      false,
    );
  });
});
