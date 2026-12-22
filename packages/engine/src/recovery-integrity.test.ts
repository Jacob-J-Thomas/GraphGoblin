import { describe, expect, it, vi } from 'vitest';
import { UnreadableRunHistoryError } from './errors.js';
import { RunManager } from './run-manager.js';
import { createTestEngine, singleNodeLoop } from './testing/scenario.js';

const script = (name: string) =>
  singleNodeLoop(name, {
    id: 'script',
    kind: 'script',
    label: 'effect',
    config: { command: 'effect' },
  });
describe('restart admission and recovery isolation', () => {
  it.each(['graph', 'pin', 'history', 'invalid-node'] as const)(
    'holds a mismatched %s across startup and manual recovery without suppressing valid work',
    async (problem) => {
      const e = await createTestEngine();
      e.manager.stop();
      const version = e.publish(script('first'));
      const other = e.publish(script('other'));
      const run = await e.start(version.loopId);
      const valid = await e.start(other.loopId);
      if (problem === 'graph') e.ports.loops.versions.set(version.id, other);
      if (problem === 'pin')
        e.ports.loops.versions.set(version.id, { ...version, version: version.version + 1 });
      if (problem === 'invalid-node') Object.assign(version.definition, { nodes: [null] });
      if (problem === 'history') {
        const get = e.ports.runs.getInitialThread.bind(e.ports.runs);
        vi.spyOn(e.ports.runs, 'getInitialThread').mockImplementation(async (id) => {
          const original = await get(id);
          return original && id === run.id
            ? { ...original, run: { ...original.run, versionId: other.id } }
            : original;
        });
      }
      const history = structuredClone(e.events(run.id));
      for (let attempt = 0; attempt < 2; attempt++) {
        const recovered = new RunManager(e.ports, e.settings);
        try {
          await recovered.start();
          await recovered.waitForIdle();
          expect(recovered.runtimeActivity()).toMatchObject({ held: 1, state: 'idle' });
          expect(e.ports.scripts.calls).toHaveLength(1);
          expect((await e.ports.runs.get(valid.id))?.status).toBe('succeeded');
          expect((await e.ports.runs.get(run.id))?.status).toBe('queued');
          const recovery = await recovered.getRecovery(run.id);
          expect(recovery.resume).toMatchObject({ allowed: false, code: 'STATE_UNAVAILABLE' });
          expect(recovery.replayDefault).toMatchObject({
            allowed: false,
            code: 'STATE_UNAVAILABLE',
          });
          await expect(recovered.resume(run.id, { kind: 'user', id: 'test' })).rejects.toThrow();
          await recovered.waitForDrain();
          expect(e.events(run.id)).toEqual(history);
        } finally {
          recovered.stop();
        }
      }
    },
  );
  it.each(['consented', 'bare-resume', 'changed-command'] as const)(
    'reconciles a retry interrupted between journal and projection: %s',
    async (mode) => {
      const e = await createTestEngine();
      const version = e.publish(script('effect'));
      let calls = 0;
      e.ports.scripts.respondWith(() => ({
        ...(calls++ === 0
          ? { state: 'outcome-uncertain' as const, exitCode: null }
          : { state: 'completed' as const, exitCode: 0 }),
        stdout: '',
        stderr: '',
        timedOut: false,
        stdoutBytes: 0,
        stderrBytes: 0,
        stdoutOverflow: false,
        stderrOverflow: false,
      }));
      const run = await e.runToIdle(version.loopId);
      expect(run.failure?.code).toBe('SCRIPT_OUTCOME_UNCERTAIN');
      e.manager.stop();
      await e.ports.runs.clearFinalized(run.id);
      await e.ports.events.append(run.id, [
        {
          type: 'run.resumed',
          actor: { kind: 'user', id: 'test' },
          ...(mode === 'bare-resume' ? {} : { retryUncertainScript: true as const }),
        },
      ]);
      if (mode === 'changed-command') {
        const node = version.definition.nodes.find((item) => item.kind === 'script');
        if (!node || node.kind !== 'script') throw new Error('missing script');
        node.config.command = 'different';
      }
      for (let i = 0; i < 2; i++) {
        const recovered = new RunManager(e.ports, e.settings);
        try {
          await recovered.start();
          await recovered.waitForIdle();
          const allowed = mode === 'consented';
          expect((await e.ports.runs.get(run.id))?.status).toBe(allowed ? 'succeeded' : 'failed');
          // A terminal run with inconsistent evidence is kept from resuming and finalizing, but it
          // reads as the failure it recorded and is not counted as uncertain work.
          expect(recovered.runtimeActivity().held).toBe(0);
          expect(calls).toBe(allowed ? 2 : 1);
          if (!allowed)
            expect((await recovered.getRecovery(run.id)).resume).toMatchObject({
              allowed: false,
              code: 'STATE_UNAVAILABLE',
            });
        } finally {
          recovered.stop();
        }
      }
    },
  );
  it('releases a held active run from the uncertain count when it is cancelled', async () => {
    const e = await createTestEngine();
    e.manager.stop();
    const version = e.publish(script('held'));
    const run = await e.start(version.loopId);
    e.ports.loops.versions.set(version.id, { ...version, version: version.version + 1 });
    const recovered = new RunManager(e.ports, e.settings);
    try {
      await recovered.start();
      await recovered.waitForIdle();
      expect(recovered.runtimeActivity().held).toBe(1);
      expect((await recovered.cancel(run.id)).status).toBe('cancelled');
      expect(recovered.runtimeActivity().held).toBe(0);
      expect(e.ports.scripts.calls).toHaveLength(0);
    } finally {
      recovered.stop();
    }
    const restarted = new RunManager(e.ports, e.settings);
    try {
      await restarted.start();
      await restarted.waitForIdle();
      expect(restarted.runtimeActivity().held).toBe(0);
    } finally {
      restarted.stop();
    }
  });
  it('releases a held run whose cancel was requested before a crash when it is cancelled again', async () => {
    const e = await createTestEngine();
    e.manager.stop();
    const version = e.publish(script('requested'));
    const run = await e.start(version.loopId);
    // The process died after recording the request and before finalizing it.
    expect(
      await e.ports.runs.claimCancel(
        run.id,
        ['queued', 'running', 'waiting', 'paused'],
        new Date().toISOString(),
      ),
    ).toBeDefined();
    await e.ports.events.append(run.id, [
      { type: 'run.cancel_requested', actor: { kind: 'user', id: 'test' } },
    ]);
    e.ports.loops.versions.set(version.id, { ...version, version: version.version + 1 });
    const recovered = new RunManager(e.ports, e.settings);
    try {
      await recovered.start();
      await recovered.waitForIdle();
      expect(recovered.runtimeActivity().held).toBe(1);
      expect((await e.ports.runs.get(run.id))?.status).toBe('queued');
      expect((await recovered.cancel(run.id)).status).toBe('cancelled');
      expect(recovered.runtimeActivity().held).toBe(0);
      expect(
        e.events(run.id).filter((event) => event.type === 'run.cancel_requested'),
      ).toHaveLength(1);
      expect(e.ports.scripts.calls).toHaveLength(0);
    } finally {
      recovered.stop();
    }
    const restarted = new RunManager(e.ports, e.settings);
    try {
      await restarted.start();
      await restarted.waitForIdle();
      expect(restarted.runtimeActivity().held).toBe(0);
      expect((await e.ports.runs.get(run.id))?.status).toBe('cancelled');
    } finally {
      restarted.stop();
    }
  });
  it('isolates a run whose history cannot be decoded without counting it as uncertain', async () => {
    const e = await createTestEngine();
    e.manager.stop();
    const version = e.publish(script('damaged'));
    const run = await e.start(version.loopId);
    const read = e.ports.runs.getThreadCheckpoint.bind(e.ports.runs);
    vi.spyOn(e.ports.runs, 'getThreadCheckpoint').mockImplementation(async (id) => {
      if (id === run.id) throw new UnreadableRunHistoryError(id, 'damaged checkpoint');
      return read(id);
    });
    const recovered = new RunManager(e.ports, e.settings);
    try {
      await recovered.start();
      await recovered.waitForIdle();
      expect(recovered.runtimeActivity()).toMatchObject({ held: 0, state: 'idle' });
      expect(e.ports.scripts.calls).toHaveLength(0);
      expect((await e.ports.runs.get(run.id))?.status).toBe('queued');
      expect((await recovered.getRecovery(run.id)).resume).toMatchObject({
        allowed: false,
        code: 'STATE_UNAVAILABLE',
      });
    } finally {
      recovered.stop();
    }
  });
  it('releases the startup queue after a storage failure and reconstructs it exactly once', async () => {
    const e = await createTestEngine();
    e.manager.stop();
    const version = e.publish(script('retry-after-outage'));
    await e.start(version.loopId);
    const second = await e.start(version.loopId);
    const get = e.ports.runs.getInitialThread.bind(e.ports.runs);
    const fault = vi.spyOn(e.ports.runs, 'getInitialThread').mockImplementation(async (id) => {
      if (id === second.id) throw new Error('unavailable store');
      return get(id);
    });
    const manager = new RunManager(e.ports, e.settings);
    await expect(manager.start()).rejects.toThrow('unavailable store');
    await manager.waitForIdle();
    expect(e.ports.scripts.calls).toHaveLength(0);
    fault.mockRestore();
    try {
      await manager.start();
      await manager.waitForIdle();
      expect(e.ports.scripts.calls).toHaveLength(2);
    } finally {
      manager.stop();
    }
  });
  it('preserves deliberate pause, cancellation, input and quota holds over two restarts', async () => {
    const e = await createTestEngine();
    const parked = e.publish(
      singleNodeLoop('input wait', {
        id: 'ask',
        kind: 'wait',
        label: 'Ask',
        config: { mode: 'input', prompt: 'Continue?' },
      }),
    );
    const work = e.publish(
      singleNodeLoop('quota', {
        id: 'infer',
        kind: 'inference',
        label: 'Work',
        config: { prompt: { template: 'work' } },
      }),
    );
    const waiting = await e.runToIdle(parked.loopId);
    const paused = await e.runToIdle(parked.loopId);
    await e.manager.pause(paused.id);
    const canceled = await e.runToIdle(parked.loopId);
    await e.manager.cancel(canceled.id);
    e.ports.harness.script([
      { error: { code: 'usage_limit_reached', message: 'controlled quota' } },
    ]);
    const quota = await e.runToIdle(work.loopId);
    expect(quota.failure?.code).toBe('HARNESS_QUOTA_EXHAUSTED');
    e.manager.stop();
    const ids = [waiting.id, paused.id, canceled.id, quota.id];
    const histories = ids.map((id) => structuredClone(e.events(id)));
    for (let i = 0; i < 2; i++) {
      const manager = new RunManager(e.ports, e.settings);
      try {
        await manager.start();
        await manager.waitForIdle();
        expect((await manager.getRun(waiting.id))?.waiting).toEqual(waiting.waiting);
        expect((await manager.getRun(paused.id))?.status).toBe('paused');
        expect((await manager.getRun(canceled.id))?.status).toBe('cancelled');
        expect((await manager.getRun(quota.id))?.failure).toEqual(quota.failure);
        expect(e.ports.harness.started).toHaveLength(1);
        expect(e.ports.harness.resumed).toHaveLength(0);
        expect(ids.map((id) => e.events(id))).toEqual(histories);
        expect(manager.runtimeActivity()).toMatchObject({ state: 'idle', held: 0 });
      } finally {
        manager.stop();
      }
    }
  });
  it.each(['input', 'signal'] as const)(
    'does not consume a %s wait when the observed definition is quarantined',
    async (mode) => {
      const e = await createTestEngine();
      const version = e.publish(
        singleNodeLoop('quarantined wait', {
          id: 'ask',
          kind: 'wait',
          label: 'Wait',
          config: mode === 'input' ? { mode, prompt: 'Continue?' } : { mode, name: 'next' },
        }),
      );
      const run = await e.runToIdle(version.loopId);
      const wait = run.waiting!;
      e.manager.stop();
      const original = structuredClone(e.events(run.id));
      e.ports.loops.versions.set(version.id, { ...version, version: version.version + 1 });
      const manager = new RunManager(e.ports, e.settings);
      try {
        await manager.start();
        expect(manager.runtimeActivity().held).toBe(1);
        const answer =
          mode === 'input'
            ? manager.provideInput(run.id, wait.waitId, true)
            : manager.signal(run.id, 'next', wait.waitId, true);
        await expect(answer).rejects.toMatchObject({ code: 'INVALID_STATE' });
        await expect(manager.recoverSession(run.id, 'ask', 1)).rejects.toThrow('Recovery is held');
        expect((await manager.getRun(run.id))?.waiting).toEqual(wait);
        expect(e.events(run.id)).toEqual(original);
      } finally {
        manager.stop();
      }
    },
  );
  it('waits for the last startup record before dispatching any queued effect', async () => {
    const e = await createTestEngine();
    e.manager.stop();
    const version = e.publish(script('delayed'));
    await e.start(version.loopId);
    const second = await e.start(version.loopId);
    const get = e.ports.runs.getInitialThread.bind(e.ports.runs);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = vi.fn();
    vi.spyOn(e.ports.runs, 'getInitialThread').mockImplementation(async (id) => {
      if (id === second.id) {
        pending();
        await gate;
      }
      return get(id);
    });
    const manager = new RunManager(e.ports, e.settings);
    const startup = manager.start();
    try {
      await vi.waitFor(() => expect(pending).toHaveBeenCalled());
      expect(manager.runtimeActivity().reconciling).toBe(true);
      expect(e.ports.scripts.calls).toHaveLength(0);
      release();
      await startup;
      await manager.waitForIdle();
      expect(e.ports.scripts.calls).toHaveLength(2);
      expect(manager.runtimeActivity()).toMatchObject({
        state: 'idle',
        reconciling: false,
        held: 0,
      });
    } finally {
      release();
      manager.stop();
    }
  });
});
