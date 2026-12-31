import {
  CURRENT_DEFINITION_FORMAT,
  LoopDefinitionSchema,
  publicRunPin,
  type ContextThread,
  type LoopVersionRecord,
  type RunEvent,
  type RunRecord,
} from '@graphgoblin/contracts';
import { stableStringify } from '@graphgoblin/domain';
import { type RunAdmission, type TriggerAdmissionPort, type WebhookClaim } from '../admission.js';
import { createInitialThread } from '../thread.js';
import { freezeDraft, pinnedFields } from '../definition-pin.js';
import {
  FakeClock,
  FakeIds,
  InMemoryEventStore,
  InMemoryLoopRepository,
  InMemoryRunRepository,
  InMemoryTriggerAdmission,
  type AdmissionWrite,
} from './fakes.js';

/** The adapter supplies storage and fault injection; assertions and scenarios are shared. */
export interface AdmissionContractFixture {
  admission: TriggerAdmissionPort;
  run(id: string): Promise<RunRecord | undefined>;
  thread(id: string): Promise<ContextThread | undefined>;
  events(id: string): Promise<RunEvent[]>;
  /** A stored loop version or draft snapshot. */
  version(id: string): Promise<LoopVersionRecord | undefined>;
  inbound(id: string): Promise<WebhookClaim['inbound'] | undefined>;
  subscribe(id: string, listener: (event: RunEvent) => void): () => void;
  failAt(write: AdmissionWrite | undefined): Promise<void>;
  /** Preserve a historical inbound claim and its endpoint provenance, with no receipt/run. */
  preserveInbound(input: WebhookClaim): Promise<void>;
  close(): void | Promise<void>;
}
export type AdmissionContractFactory = () => Promise<AdmissionContractFixture>;

export function createFakeAdmissionFixture(): Promise<AdmissionContractFixture> {
  const runs = new InMemoryRunRepository();
  const events = new InMemoryEventStore(new FakeClock());
  const loops = new InMemoryLoopRepository();
  let failure: AdmissionWrite | undefined;
  const admission = new InMemoryTriggerAdmission(runs, events, loops, (write) => {
    if (write === failure) throw new Error('injected admission write failure');
  });
  return Promise.resolve<AdmissionContractFixture>({
    admission,
    run: (id) => runs.get(id),
    thread: (id) => runs.getInitialThread(id),
    events: (id) => events.read(id),
    version: (id) => loops.getVersion(id),
    inbound: (id) => Promise.resolve(structuredClone(admission.inbound.get(id))),
    subscribe: (id, listener) => events.subscribe(id, listener),
    failAt(write) {
      failure = write;
      return Promise.resolve();
    },
    preserveInbound(input) {
      admission.inbound.set(input.inbound.id, structuredClone(input.inbound));
      admission.inboundScopes.set(input.inbound.id, {
        ownerId: input.ownerId,
        loopId: input.loopId,
        triggerNodeId: input.triggerNodeId,
      });
      return Promise.resolve();
    },
    close() {},
  });
}

function equal(actual: unknown, expected: unknown): void {
  if (stableStringify(actual) !== stableStringify(expected))
    throw new Error(
      `Admission contract mismatch: ${stableStringify(actual)} != ${stableStringify(expected)}`,
    );
}
async function rejects(work: () => unknown): Promise<void> {
  let rejected = false;
  try {
    await work();
  } catch {
    rejected = true;
  }
  equal(rejected, true);
}

const NO_DEFAULTS = { owner: { byHarness: {} }, process: { byHarness: {} } };

function inputs() {
  const ids = new FakeIds();
  const now = new FakeClock().now().toISOString();
  const run: RunRecord = {
    id: ids.next(),
    ownerId: 'owner',
    loopId: ids.next(),
    versionId: ids.next(),
    pinned: {
      source: 'published',
      version: 1,
      name: 'Contract',
      label: 'Contract v1',
      defaults: NO_DEFAULTS,
      classifiers: {},
      limits: { structuredTimeoutMs: null, maxNodeVisits: 10, runDeadlineSeconds: null },
      tools: { byHarness: {}, mcpServers: [] },
    },
    invocationId: ids.next(),
    status: 'queued',
    iteration: 1,
    createdAt: now,
    lastEventSeq: 0,
  };
  const childId = ids.next();
  const initialThread = createInitialThread({
    runId: run.id,
    loopId: run.loopId,
    versionId: run.versionId,
    invocation: {
      id: run.invocationId,
      source: 'webhook',
      trigger: {
        nodeId: 'hook',
        kind: 'webhook',
        payload: { a: 1, b: 2 },
        receivedAt: now,
        dedupeKey: 'business',
      },
    },
  });
  const intent: RunAdmission = {
    run,
    initialThread,
    queued: {
      type: 'run.queued',
      versionId: run.versionId,
      pinned: publicRunPin(run.pinned),
      initialThread,
      subloopVersions: { [childId]: ids.next() },
    },
    pinnedLoopIds: [run.loopId, childId],
  };
  const claim: WebhookClaim = {
    id: ids.next(),
    ownerId: run.ownerId,
    loopId: run.loopId,
    triggerNodeId: 'hook',
    contentHash: 'a'.repeat(64),
    inbound: {
      id: ids.next(),
      ownerId: run.ownerId,
      type: 'webhook',
      payload: { a: 1, b: 2 },
      dedupeKey: 'business',
      source: 'webhook:endpoint',
      receivedAt: now,
      runIds: [],
    },
  };
  return { intent, claim, ids, childId, now };
}

/** Point an intent at another definition record, everywhere the admission records it. */
function repin(intent: RunAdmission, versionId: string): void {
  intent.run.versionId = versionId;
  intent.initialThread.run.versionId = versionId;
  intent.queued.versionId = versionId;
}

/** A manual draft start: the intent pins and carries a frozen copy of the draft. */
function draftStart(): ReturnType<typeof inputs> & { snapshot: LoopVersionRecord } {
  const base = inputs();
  const { intent, ids, now } = base;
  intent.initialThread.invocation.source = 'manual.api';
  intent.initialThread.invocation.trigger.kind = 'manual';
  const draft: LoopVersionRecord = {
    id: ids.next(),
    loopId: intent.run.loopId,
    version: 3,
    status: 'draft',
    definition: LoopDefinitionSchema.parse({
      schemaVersion: CURRENT_DEFINITION_FORMAT,
      name: 'Contract',
      nodes: [{ id: 'hook', kind: 'trigger', label: 'Hook', config: { type: 'manual' } }],
      edges: [],
    }),
    createdAt: now,
  };
  const snapshot = freezeDraft(draft, ids.next(), now);
  const pin = pinnedFields(snapshot, {
    defaults: NO_DEFAULTS,
    classifiers: {},
    tools: { byHarness: {}, mcpServers: [] },
  });
  repin(intent, pin.versionId);
  intent.run.pinned = pin.pinned;
  intent.queued.pinned = publicRunPin(pin.pinned);
  intent.snapshot = snapshot;
  return { ...base, snapshot };
}

/** A manual start, and a subloop child of it whose admission links it on the parent's log. */
function childStart() {
  const base = inputs();
  const { intent, ids } = base;
  intent.initialThread.invocation.source = 'manual.api';
  intent.initialThread.invocation.trigger.kind = 'manual';
  delete intent.initialThread.invocation.trigger.dedupeKey;
  const child = structuredClone(intent);
  child.run.id = ids.next();
  child.run.invocationId = ids.next();
  child.run.parentRunId = intent.run.id;
  child.initialThread.run = { ...child.initialThread.run, id: child.run.id };
  child.initialThread.run.parentRunId = intent.run.id;
  child.initialThread.invocation = {
    ...child.initialThread.invocation,
    id: child.run.invocationId,
    source: 'subloop',
  };
  child.queued.initialThread = child.initialThread;
  child.parentNodeId = 'sub';
  return { ...base, parent: intent, child };
}

type Scenario = { name: string; run(fixture: AdmissionContractFixture): Promise<void> };
const scenarios: Scenario[] = [
  {
    name: 'Replay admission deduplicates its observed intent atomically without changing the source',
    async run(f) {
      const { intent, ids } = inputs();
      await f.admission.create(intent);
      const before = await f.events(intent.run.id);
      const fork = () => {
        const next = structuredClone(intent);
        next.run.id = ids.next();
        next.run.invocationId = ids.next();
        next.initialThread.run.id = next.run.id;
        next.initialThread.invocation.id = next.run.invocationId;
        const replayOf = { runId: intent.run.id, nodeId: 'hook' };
        next.initialThread.invocation.replayOf = replayOf;
        next.queued = { ...next.queued, initialThread: next.initialThread, replayOf };
        next.replayIntent = { sourceRunId: intent.run.id, nodeId: 'hook', observedSeq: 1 };
        return next;
      };
      const a = fork(),
        b = fork();
      const [first, repeated] = await Promise.all([f.admission.create(a), f.admission.create(b)]);
      equal(first.id, repeated.id);
      equal((await f.admission.findReplay(intent.run.id, 'hook', 1))?.id, first.id);
      equal((await f.events(first.id)).length, 1);
      equal(await f.events(first.id === a.run.id ? b.run.id : a.run.id), []);
      equal(await f.events(intent.run.id), before);
      equal((await f.run(intent.run.id))?.lastEventSeq, 1);
    },
  },
  {
    name: 'Failed Replay admission consumes nothing and rejects a stale source observation',
    async run(f) {
      const { intent, ids } = inputs();
      await f.admission.create(intent);
      const fork = structuredClone(intent);
      fork.run.id = ids.next();
      fork.run.invocationId = ids.next();
      fork.initialThread.run.id = fork.run.id;
      fork.initialThread.invocation.id = fork.run.invocationId;
      const replayOf = { runId: intent.run.id, nodeId: 'hook' };
      fork.initialThread.invocation.replayOf = replayOf;
      fork.queued = { ...fork.queued, initialThread: fork.initialThread, replayOf };
      fork.replayIntent = { sourceRunId: intent.run.id, nodeId: 'hook', observedSeq: 1 };
      await f.failAt('create.event');
      await rejects(() => f.admission.create(fork));
      equal(await f.run(fork.run.id), undefined);
      equal(await f.admission.findReplay(intent.run.id, 'hook', 1), undefined);
      await f.failAt(undefined);
      fork.replayIntent.observedSeq = 0;
      await rejects(() => f.admission.create(fork));
      fork.replayIntent.observedSeq = 1;
      equal((await f.admission.create(fork)).id, fork.run.id);
      equal((await f.events(intent.run.id)).length, 1);
    },
  },
  {
    name: 'historical inbound-only keys are permanent across versions and isolated by owner/loop/node',
    async run(f) {
      const { claim, intent, ids } = inputs();
      claim.inbound.receivedAt = '2000-01-01T00:00:00.000Z';
      await f.preserveInbound(claim);
      repin(intent, ids.next());
      const next = {
        ...claim,
        id: ids.next(),
        inbound: { ...claim.inbound, id: ids.next(), receivedAt: '2099-01-01T00:00:00.000Z' },
      };
      equal((await f.admission.claim(next, intent)).receipt.status, 'deduplicated');
      equal(await f.run(intent.run.id), undefined);
      for (const dimension of ['ownerId', 'loopId', 'triggerNodeId'] as const) {
        const other = {
          ...next,
          id: ids.next(),
          inbound: { ...next.inbound, id: ids.next() },
          [dimension]: dimension === 'triggerNodeId' ? 'other-hook' : ids.next(),
        };
        other.inbound.ownerId = other.ownerId;
        const scoped = structuredClone(intent);
        scoped.run.ownerId = other.ownerId;
        scoped.run.loopId = other.loopId;
        scoped.initialThread.run.loopId = other.loopId;
        scoped.initialThread.invocation.trigger.nodeId = other.triggerNodeId;
        scoped.pinnedLoopIds = [other.loopId];
        equal((await f.admission.claim(other, scoped)).receipt.status, 'pending');
      }
    },
  },
  {
    name: 'racing explicit keys have one pending intent and permanent failure does not reopen the key',
    async run(f) {
      const { claim, intent, ids } = inputs();
      const next = { ...claim, id: ids.next(), inbound: { ...claim.inbound, id: ids.next() } };
      const claimed = await Promise.all([
        f.admission.claim(claim, intent),
        f.admission.claim(next, intent),
      ]);
      equal(claimed.map((value) => value.receipt.status).sort(), ['deduplicated', 'pending']);
      const pending = claimed.find((value) => value.receipt.status === 'pending')!;
      await f.admission.failed(pending.receipt.id, 'WEBHOOK_INTENT_CONFLICT');
      repin(intent, ids.next());
      const repeat = {
        ...claim,
        id: ids.next(),
        inbound: { ...claim.inbound, id: ids.next(), receivedAt: '2099-01-01T00:00:00.000Z' },
      };
      equal((await f.admission.claim(repeat, intent)).receipt.status, 'deduplicated');
    },
  },
  {
    name: 'ordinary create is atomic, canonical and idempotent; notification follows commit',
    async run(f) {
      const { intent } = inputs();
      intent.initialThread.invocation.source = 'manual.api';
      intent.initialThread.invocation.trigger.kind = 'manual';
      const notifications: RunEvent[] = [];
      f.subscribe(intent.run.id, (event) => {
        notifications.push(event);
        throw new Error('listener');
      });
      const run = await f.admission.create(intent);
      equal(run.lastEventSeq, 1);
      equal(await f.thread(run.id), intent.initialThread);
      equal(await f.events(run.id), notifications);
      const reordered = structuredClone(intent);
      reordered.initialThread.invocation.trigger.payload = { b: 2, a: 1 };
      equal(await f.admission.create(reordered), run);
      equal(notifications.length, 1);
      reordered.initialThread.vars = { changed: true };
      await rejects(() => f.admission.create(reordered));
      equal(await f.thread(run.id), intent.initialThread);
    },
  },
  ...(['claim.inbound', 'claim.receipt'] as const).map((write): Scenario => ({
    name: `claim rollback at ${write} leaves no inbound, receipt, pin or key`,
    async run(f) {
      const { intent, claim, childId } = inputs();
      await f.failAt(write);
      await rejects(() => f.admission.claim(claim, intent));
      equal(await f.admission.get(claim.id), undefined);
      equal(await f.inbound(claim.inbound.id), undefined);
      equal(await f.admission.hasPendingPin(childId), false);
      equal(await f.admission.due(claim.inbound.receivedAt, 5), []);
      await f.failAt(undefined);
      equal((await f.admission.claim(claim, intent)).receipt.status, 'pending');
    },
  })),
  ...(['create.run', 'create.event', 'create.receipt', 'create.link'] as const).map(
    (write): Scenario => ({
      name: `create rollback at ${write} preserves the complete pending intent and same-ID recovery`,
      async run(f) {
        const { intent, claim, childId } = inputs();
        const claimed = await f.admission.claim(claim, intent);
        const notifications: RunEvent[] = [];
        const observed: Promise<void>[] = [];
        f.subscribe(intent.run.id, (event) => {
          notifications.push(event);
          observed.push(
            (async () => {
              equal((await f.admission.get(claim.id))?.status, 'admitted');
              equal((await f.inbound(claim.inbound.id))?.runIds, [intent.run.id]);
              equal((await f.run(intent.run.id))?.lastEventSeq, 1);
            })(),
          );
        });
        await f.failAt(write);
        await rejects(() => f.admission.create(intent, claim.id));
        equal(await f.run(intent.run.id), undefined);
        equal(await f.thread(intent.run.id), undefined);
        equal(await f.events(intent.run.id), []);
        equal(await f.admission.get(claim.id), claimed.receipt);
        equal((await f.inbound(claim.inbound.id))?.runIds, []);
        equal(await f.admission.hasPendingPin(childId), true);
        equal(notifications, []);
        await f.failAt(undefined);
        const stored = (await f.admission.get(claim.id))!;
        const admitted = await f.admission.create(stored.intent!, stored.id);
        equal(admitted.id, intent.run.id);
        equal(await f.admission.hasPendingPin(childId), false);
        equal(await f.admission.create(stored.intent!, stored.id), admitted);
        equal(notifications.length, 1);
        await Promise.all(observed);
      },
    }),
  ),
  {
    name: 'claim validates owner, immutable intent, keys and pins before any writes',
    async run(f) {
      const { intent, claim } = inputs();
      const other = structuredClone(claim);
      other.ownerId = 'other';
      await rejects(() => f.admission.claim(other, intent));
      const malformed = structuredClone(intent);
      malformed.pinnedLoopIds = [];
      await rejects(() => f.admission.claim(claim, malformed));
      equal(await f.admission.get(claim.id), undefined);
      equal(await f.inbound(claim.inbound.id), undefined);
      await f.admission.claim(claim, intent);
      const changed = structuredClone(intent);
      changed.initialThread.invocation.trigger.dedupeKey = 'changed';
      await rejects(() => f.admission.create(changed, claim.id));
      equal(await f.run(intent.run.id), undefined);
    },
  },
  {
    name: 'claim freezes caller objects and identical keyed content gets a distinct deduplicated receipt',
    async run(f) {
      const { intent, claim, ids } = inputs();
      const expected = structuredClone(intent);
      const first = await f.admission.claim(claim, intent);
      intent.pinnedLoopIds.push(ids.next());
      intent.initialThread.vars = { changed: true };
      claim.inbound.payload = 'changed';
      equal((await f.admission.get(first.receipt.id))?.intent, expected);
      claim.inbound.payload = { a: 1, b: 2 };
      const duplicate = await f.admission.claim(
        { ...claim, id: ids.next(), inbound: { ...claim.inbound, id: ids.next() } },
        expected,
      );
      equal(duplicate.receipt.status, 'deduplicated');
      equal(duplicate.receipt.id === first.receipt.id, false);
    },
  },
  {
    name: 'pending keys reserve across webhook and poll, permanent failure releases poll pins',
    async run(f) {
      const { intent, claim, ids, childId, now } = inputs();
      await f.admission.claim(claim, intent);
      const poll = structuredClone(intent);
      poll.run.id = ids.next();
      poll.initialThread.run.id = poll.run.id;
      poll.initialThread.invocation.source = 'poll';
      poll.initialThread.invocation.trigger.kind = 'poll';
      equal(await f.admission.createPollItem(poll), undefined);
      await f.admission.failed(claim.id, 'WEBHOOK_ADMISSION_RETRY', now);
      equal((await f.admission.get(claim.id))?.attempts, 1);
      equal(await f.admission.createPollItem(poll), undefined);
      await f.admission.failed(claim.id, 'WEBHOOK_INTENT_CONFLICT');
      equal(await f.admission.hasPendingPin(childId), false);
      equal((await f.admission.createPollItem(poll))?.id, poll.run.id);
      equal(await f.admission.createPollItem(poll), undefined);
      const next = {
        ...claim,
        id: ids.next(),
        contentHash: 'b'.repeat(64),
        inbound: { ...claim.inbound, id: ids.next() },
      };
      equal((await f.admission.claim(next, intent)).receipt.status, 'deduplicated');
      equal((await f.admission.get(next.id))?.intent, undefined);
    },
  },
  {
    name: 'concurrent poll candidates consume one key and webhook sees the committed poll',
    async run(f) {
      const { intent, claim, ids } = inputs();
      const webhook = structuredClone(intent);
      intent.initialThread.invocation.source = 'poll';
      intent.initialThread.invocation.trigger.kind = 'poll';
      const second = structuredClone(intent);
      second.run.id = ids.next();
      second.initialThread.run.id = second.run.id;
      const admitted = await Promise.all([
        f.admission.createPollItem(intent),
        f.admission.createPollItem(second),
      ]);
      equal(admitted.filter(Boolean).length, 1);
      equal((await f.admission.claim(claim, webhook)).receipt.status, 'deduplicated');
    },
  },
  {
    name: 'Allow admits identical unkeyed raw bodies as distinct receipts and runs',
    async run(f) {
      const { intent, claim, ids } = inputs();
      delete claim.inbound.dedupeKey;
      delete intent.initialThread.invocation.trigger.dedupeKey;
      const first = await f.admission.claim(claim, intent);
      const second = structuredClone(intent);
      second.run.id = ids.next();
      second.initialThread.run.id = second.run.id;
      second.queued.initialThread = second.initialThread;
      const next = { ...claim, id: ids.next(), inbound: { ...claim.inbound, id: ids.next() } };
      const repeated = await f.admission.claim(next, second);
      equal(repeated.receipt.status, 'pending');
      await f.admission.create(intent, first.receipt.id);
      await f.admission.create(second, repeated.receipt.id);
      equal((await f.inbound(claim.inbound.id))?.runIds, [intent.run.id]);
      equal((await f.inbound(next.inbound.id))?.runIds, [second.run.id]);
      equal((await f.events(intent.run.id)).length, 1);
      equal((await f.events(second.run.id)).length, 1);
    },
  },
  {
    name: 'a draft snapshot commits with its run or not at all, and is never replaced',
    async run(f) {
      const { intent, snapshot } = draftStart();
      for (const write of ['create.snapshot', 'create.run', 'create.event'] as const) {
        await f.failAt(write);
        await rejects(() => f.admission.create(intent));
        equal(await f.version(snapshot.id), undefined);
        equal(await f.run(intent.run.id), undefined);
      }
      await f.failAt(undefined);
      const run = await f.admission.create(intent);
      equal(await f.version(snapshot.id), snapshot);
      equal((await f.events(run.id))[0], {
        ...intent.queued,
        runId: run.id,
        seq: 1,
        ts: run.createdAt,
      });
      equal(await f.admission.create(structuredClone(intent)), run);
      const changed = structuredClone(intent);
      changed.snapshot!.definition.name = 'Changed';
      await rejects(() => f.admission.create(changed));
      const unpinned = structuredClone(intent);
      unpinned.run.pinned.source = 'published';
      unpinned.queued.pinned = publicRunPin(unpinned.run.pinned);
      await rejects(() => f.admission.create(unpinned));
      const missing = structuredClone(intent);
      delete missing.snapshot;
      equal(await f.admission.create(missing), run);
      equal(await f.version(snapshot.id), snapshot);
    },
  },
  {
    name: "a child commits with its parent's child_run.started or not at all (#320)",
    async run(f) {
      const { parent, child, ids } = childStart();
      const admittedParent = await f.admission.create(parent);
      const parentLog = await f.events(admittedParent.id);
      const notifications: RunEvent[] = [];
      f.subscribe(parent.run.id, (event) => {
        notifications.push(event);
      });
      for (const write of ['create.run', 'create.event', 'create.parent'] as const) {
        await f.failAt(write);
        await rejects(() => f.admission.create(child));
        equal(await f.run(child.run.id), undefined);
        equal(await f.events(child.run.id), []);
        equal(await f.events(parent.run.id), parentLog);
      }
      equal(notifications, []);
      await f.failAt(undefined);
      const admitted = await f.admission.create(child);
      const link = {
        type: 'child_run.started',
        nodeId: 'sub',
        childRunId: admitted.id,
        runId: parent.run.id,
        seq: parentLog.length + 1,
        ts: child.run.createdAt,
      };
      equal(await f.events(parent.run.id), [...parentLog, link]);
      equal((await f.run(parent.run.id))?.lastEventSeq, link.seq);
      equal((await f.events(admitted.id)).length, 1);
      equal(notifications, [link]);
      // The same child again is the same commit, never a second link.
      equal(await f.admission.create(structuredClone(child)), admitted);
      equal((await f.events(parent.run.id)).length, parentLog.length + 1);
      equal(notifications.length, 1);
      // A link needs its parent run, and a parent run needs a node to link from.
      const orphan = structuredClone(child);
      orphan.run.id = ids.next();
      orphan.initialThread.run.id = orphan.run.id;
      orphan.queued.initialThread = orphan.initialThread;
      orphan.run.parentRunId = ids.next();
      orphan.initialThread.run.parentRunId = orphan.run.parentRunId;
      await rejects(() => f.admission.create(orphan));
      equal(await f.run(orphan.run.id), undefined);
      const unparented = structuredClone(orphan);
      delete unparented.run.parentRunId;
      delete unparented.initialThread.run.parentRunId;
      await rejects(() => f.admission.create(unparented));
      equal(await f.run(orphan.run.id), undefined);
      // Every child names its parent's node: a parented admission without one is refused, so no
      // child can exist without its parent's record of it (the independent QA's finding).
      const unlinked = structuredClone(orphan);
      unlinked.run.parentRunId = parent.run.id;
      unlinked.initialThread.run.parentRunId = parent.run.id;
      delete unlinked.parentNodeId;
      await rejects(() => f.admission.create(unlinked));
      equal(await f.run(unlinked.run.id), undefined);
      // The same child admitted again must name the node whose link it committed with.
      await rejects(() => f.admission.create({ ...child, parentNodeId: 'other' }));
      equal((await f.events(parent.run.id)).length, parentLog.length + 1);
    },
  },
  {
    name: 'due selection is deterministic, nonnegative and bounded at five',
    async run(f) {
      const { intent, claim, ids, now } = inputs();
      delete claim.inbound.dedupeKey;
      delete intent.initialThread.invocation.trigger.dedupeKey;
      for (let index = 0; index < 7; index++)
        await f.admission.claim(
          {
            ...claim,
            id: ids.next(),
            contentHash: String(index).repeat(64),
            inbound: { ...claim.inbound, id: ids.next() },
          },
          intent,
        );
      equal((await f.admission.due(now, 100)).length, 5);
      equal(await f.admission.due(now, -1), []);
      equal(await f.admission.due('2020-01-01T00:00:00.000Z', 5), []);
    },
  },
];

/** Register with any test framework; neither this runner nor the engine imports Vitest. */
export function admissionContractCases(factory: AdmissionContractFactory) {
  return scenarios.map((scenario) => ({
    name: scenario.name,
    async run(): Promise<void> {
      const fixture = await factory();
      try {
        await scenario.run(fixture);
      } finally {
        await fixture.close();
      }
    },
  }));
}

/** Also runnable without a test framework, e.g. by an adapter's conformance command. */
export async function runAdmissionContract(factory: AdmissionContractFactory): Promise<string[]> {
  const passed: string[] = [];
  for (const test of admissionContractCases(factory)) {
    await test.run();
    passed.push(test.name);
  }
  return passed;
}
