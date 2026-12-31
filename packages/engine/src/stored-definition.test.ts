/**
 * Stored definitions that predate ADR-0044 (#242): an exit that still publishes an Event is
 * refused before anything executes, at admission, on replay and at every executor start, with
 * the non-resumable `LOOP_UPGRADE_REQUIRED` naming the loop, the version and the destination.
 */
import { describe, expect, it } from 'vitest';
import type { LoopDefinition, LoopVersionRecord } from '@graphgoblin/contracts';
import { LoopUpgradeRequiredError } from './errors.js';
import { RunManager } from './run-manager.js';
import { assertCurrentDefinition, definitionUpgradeRequired } from './stored-definition.js';
import { createTestEngine, singleNodeLoop, type TestEngine } from './testing/scenario.js';

/** The record as a store saved before ADR-0044 would hold it: its exit also publishes an Event. */
function stored(e: TestEngine, record: LoopVersionRecord): LoopVersionRecord {
  const definition = structuredClone(record.definition) as unknown as {
    nodes: { kind: string; config: { destinations?: unknown[] } }[];
  };
  for (const node of definition.nodes)
    if (node.kind === 'exit')
      node.config.destinations = [{ kind: 'event', eventType: 'loop-done' }];
  const old = { ...record, definition: definition as unknown as LoopDefinition };
  e.ports.loops.add(old);
  return old;
}

const waitLoop = singleNodeLoop('emitting wait', {
  id: 'ask',
  kind: 'wait',
  label: 'Ask',
  config: { mode: 'input', prompt: '?' },
});

describe('stored definitions with an Event destination (#242)', () => {
  it('finalizes an already completed old Event return without rewriting history or repeating it', async () => {
    const e = await createTestEngine();
    const version = e.publish(
      singleNodeLoop(
        'completed before upgrade',
        {
          id: 'work',
          kind: 'mutate',
          label: 'Work',
          config: { operations: [{ op: 'delete', path: '/vars/x' }] },
        },
        { returns: 'vars' },
      ),
    );
    const run = await e.runToIdle(version.loopId);
    e.manager.stop();
    // Public storage ports model the crash boundary and the old stored definition.
    await e.ports.runs.clearFinalized(run.id);
    const old = stored(e, version);
    const history = structuredClone(e.events(run.id));
    const recovered = new RunManager(e.ports, e.settings);
    await recovered.start();
    await recovered.waitForIdle();
    recovered.stop();
    expect(await recovered.getRun(run.id)).toMatchObject({ status: 'succeeded', result: {} });
    expect(await e.ports.runs.listRecoveryCandidates()).not.toContainEqual({
      id: run.id,
      terminal: true,
    });
    expect(e.events(run.id)).toEqual(history);
    expect(await e.ports.loops.getVersion(old.id)).toEqual(old);
    expect(e.ports.logger.lines).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        msg: 'retired Event return skipped; loop upgrade required',
        obj: expect.objectContaining({
          code: 'LOOP_UPGRADE_REQUIRED',
          runId: run.id,
          loopId: run.loopId,
          versionId: run.versionId,
        }),
      }),
    );
    expect(e.ports.logger.lines.some((line) => line.msg === 'finalize failed')).toBe(false);
    const logs = structuredClone(e.ports.logger.lines);
    const again = new RunManager(e.ports, e.settings);
    await again.start();
    await again.waitForIdle();
    again.stop();
    expect(e.events(run.id)).toEqual(history);
    expect(e.ports.logger.lines).toEqual(logs);
  });

  it('names the loop, the version and every destination, and says how to repair', async () => {
    const e = await createTestEngine();
    const version = stored(e, e.publish(waitLoop));
    expect(definitionUpgradeRequired(e.publish(waitLoop, { loopId: e.loopId('ok') }))).toBe(
      undefined,
    );
    const refused = definitionUpgradeRequired(version)!;
    expect(refused).toBeInstanceOf(LoopUpgradeRequiredError);
    expect(refused.toFailure()).toEqual({
      code: 'LOOP_UPGRADE_REQUIRED',
      message: expect.stringContaining('/nodes/2/config/destinations/0'),
      resumable: false,
      details: {
        loopId: version.loopId,
        versionId: version.id,
        version: 1,
        paths: ['/nodes/2/config/destinations/0'],
      },
    });
    expect(refused.message).toMatch(/published version 1/);
    expect(definitionUpgradeRequired({ ...version, status: 'snapshot' })?.message).toMatch(
      /draft-run snapshot .* of version 1/,
    );
    expect(() => assertCurrentDefinition(version)).toThrow(LoopUpgradeRequiredError);
  });

  it('refuses admission and replay, creating no run', async () => {
    const e = await createTestEngine();
    const ok = await e.runToIdle(e.publish(waitLoop).loopId);
    expect(ok.status).toBe('waiting');
    const version = stored(e, (await e.ports.loops.getVersion(ok.versionId))!);
    await expect(e.start(version.loopId)).rejects.toBeInstanceOf(LoopUpgradeRequiredError);
    await expect(e.manager.replay({ runId: ok.id, nodeId: 'ask' })).rejects.toMatchObject({
      code: 'DEFINITION_UNAVAILABLE',
    });
    expect([...e.ports.runs.runs.values()]).toHaveLength(1);
  });

  it('fails a run already pinned to such a definition before it executes again, and its parent with it', async () => {
    const e = await createTestEngine({ maxConcurrentRuns: 2 });
    const child = e.publish(waitLoop);
    const parentLoop = e.publish(
      singleNodeLoop('awaiting parent', {
        id: 'sub',
        kind: 'subloop',
        label: 'Sub',
        config: { loopRef: { loopId: child.loopId } },
      }),
    );
    const parent = await e.runToIdle(parentLoop.loopId);
    const [kid] = await e.ports.runs.listChildren(parent.id);
    expect(kid?.status).toBe('waiting');
    // The child was admitted before the upgrade; its pinned definition holds the destination.
    stored(e, child);
    await e.manager.provideInput(kid!.id, kid!.waiting!.waitId, 'go');
    const failedKid = await e.settle(kid!.id);
    expect(failedKid.failure).toMatchObject({
      code: 'LOOP_UPGRADE_REQUIRED',
      resumable: false,
      details: { loopId: child.loopId, versionId: child.id },
    });
    // Nothing after the wait ran.
    expect(e.events(kid!.id).filter((event) => event.type === 'node.finished')).toHaveLength(1);
    // The awaiting parent fails with it (#251), not resumable.
    expect(await e.settle(parent.id)).toMatchObject({
      status: 'failed',
      failure: { code: 'LOOP_UPGRADE_REQUIRED', resumable: false, nodeId: 'sub' },
    });
  });

  it('fails a parent at its subloop node when the child loop it would start holds one', async () => {
    const e = await createTestEngine();
    const child = stored(e, e.publish(waitLoop));
    const parent = await e.runToIdle(
      e.publish(
        singleNodeLoop('calls an old loop', {
          id: 'sub',
          kind: 'subloop',
          label: 'Sub',
          config: { loopRef: { loopId: child.loopId } },
        }),
      ).loopId,
    );
    expect(parent.failure).toMatchObject({
      code: 'LOOP_UPGRADE_REQUIRED',
      resumable: false,
      nodeId: 'sub',
      details: { loopId: child.loopId, versionId: child.id },
    });
    expect(await e.ports.runs.listChildren(parent.id)).toEqual([]);
  });
});

describe('stored definitions with an inference capabilities field (#713)', () => {
  it('names every retired field and refuses admission without rewriting the definition', async () => {
    const e = await createTestEngine();
    const record = e.publish(
      singleNodeLoop('capable', {
        id: 'infer',
        kind: 'inference',
        label: 'Infer',
        config: { prompt: { template: 'Go' } },
      }),
    );
    const definition = structuredClone(record.definition) as unknown as {
      nodes: { kind: string; config: Record<string, unknown> }[];
    };
    for (const node of definition.nodes)
      if (node.kind === 'inference') node.config['capabilities'] = { skills: ['review'] };
      else if (node.kind === 'exit')
        node.config['destinations'] = [{ kind: 'event', eventType: 'loop-done' }];
    const old = { ...record, definition: definition as unknown as LoopDefinition };
    e.ports.loops.add(old);
    const refused = definitionUpgradeRequired(old)!;
    expect(refused.toFailure()).toMatchObject({
      code: 'LOOP_UPGRADE_REQUIRED',
      resumable: false,
      details: { paths: ['/nodes/2/config/destinations/0', '/nodes/1/config/capabilities'] },
    });
    expect(refused.message).toMatch(
      /publishes an Event at \/nodes\/2.* It also has an inference capabilities field at \/nodes\/1\/config\/capabilities/,
    );
    const capabilitiesOnly = structuredClone(definition);
    capabilitiesOnly.nodes[2]!.config['destinations'] = [];
    expect(
      definitionUpgradeRequired({
        ...record,
        definition: capabilitiesOnly as unknown as LoopDefinition,
      })?.message,
    ).toMatch(/^Loop .*: published version 1 \(.*\) has an inference capabilities field/);
    await expect(e.start(old.loopId)).rejects.toBeInstanceOf(LoopUpgradeRequiredError);
    expect(await e.ports.loops.getVersion(old.id)).toEqual(old);
  });
});
