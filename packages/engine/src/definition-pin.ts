import { LoopDefinitionSchema, RunPinSchema, publicRunPin } from '@graphgoblin/contracts';
import type {
  ClassifierBinding,
  ContextThread,
  RunEvent,
  LoopDefinition,
  LoopVersionRecord,
  RunPin,
  RunRecord,
} from '@graphgoblin/contracts';
import {
  nodesOfKind,
  retiredEventDestinations,
  stableHash,
  stableStringify,
} from '@graphgoblin/domain';
import type { ClassifierRegistryPort } from './ports.js';

/**
 * Run definition pins (ADR-0041). Every run executes one immutable definition record for its whole
 * life, through waits, wakes, resume, replay forks and process restart: a published version, or a
 * snapshot of the draft frozen when the run was created. The engine reads the definition only
 * through the run's `versionId`, and the inherited model defaults and classifier bindings only from
 * `run.pinned`.
 */

/**
 * What a start pins besides the definition record: inherited defaults, classifier bindings and the
 * owner's tool settings.
 */
export type PinnedSelections = Pick<RunPin, 'defaults' | 'classifiers' | 'tools'>;

/** `<name> v<n>` for a published version, `<name> draft v<n>` for a draft snapshot. */
export function pinLabel(source: RunPin['source'], name: string, version: number): string {
  return `${name} ${source === 'draft' ? 'draft ' : ''}v${version}`;
}

/** The pin of a run that executes `record` (a published version or a draft snapshot). */
export function pinOf(record: LoopVersionRecord, selections: PinnedSelections): RunPin {
  const source = record.status === 'published' ? 'published' : 'draft';
  const { name } = record.definition;
  return {
    source,
    version: record.version,
    name,
    label: pinLabel(source, name, record.version),
    defaults: selections.defaults,
    limits: {
      structuredTimeoutMs: record.definition.settings.structuredTimeoutMs,
      maxNodeVisits: record.definition.settings.maxNodeVisits,
      runDeadlineSeconds: record.definition.settings.runDeadlineSeconds,
    },
    classifiers: selections.classifiers,
    tools: selections.tools,
  };
}

/**
 * The binding a pin holds for classifier `id`. Catalog ids such as `constructor` are valid, and the
 * map is plain JSON, so only the map's own entries count, never what an object inherits.
 */
export function pinnedBinding(
  classifiers: RunPin['classifiers'],
  id: string,
): ClassifierBinding | undefined {
  return Object.hasOwn(classifiers, id) ? classifiers[id] : undefined;
}

/**
 * The classifier bindings a run of `def` pins: one per catalog id its decisions reference. An id the
 * parent already pinned keeps the parent's binding, so one run tree calls one classifier
 * configuration; any other id is bound to the catalog entry as it is now, and an id with no entry
 * stays unbound (its decision then fails explicitly).
 */
export async function bindClassifiers(
  def: LoopDefinition,
  ownerId: string,
  registry: Pick<ClassifierRegistryPort, 'bind'>,
  inherited: RunPin['classifiers'] = {},
): Promise<RunPin['classifiers']> {
  const ids = new Set(
    nodesOfKind(def, 'decision').flatMap((node) =>
      node.config.kind === 'classifier' ? [node.config.model] : [],
    ),
  );
  const bindings: RunPin['classifiers'] = {};
  for (const id of [...ids].sort()) {
    const binding = pinnedBinding(inherited, id) ?? (await registry.bind(ownerId, id));
    if (binding) bindings[id] = binding;
  }
  return bindings;
}

/**
 * The immutable copy of a draft that a draft run pins: the definition exactly as the start read and
 * validated it, under a new id, with the draft's number. Storage commits it with the run.
 */
export function freezeDraft(draft: LoopVersionRecord, id: string, at: string): LoopVersionRecord {
  return {
    id,
    loopId: draft.loopId,
    version: draft.version,
    status: 'snapshot',
    definition: structuredClone(draft.definition),
    createdAt: at,
  };
}

/**
 * Two pins compared as storage decodes them. A stored definition may omit a defaulted execution
 * limit, which a decoded run pin always carries, so both sides get the contract's defaults first.
 */
function samePin(left: unknown, right: unknown): boolean {
  const a = RunPinSchema.safeParse(left);
  const b = RunPinSchema.safeParse(right);
  return a.success && b.success && stableStringify(a.data) === stableStringify(b.data);
}

/** Recovery never retargets a run to another version, even when the replacement graph is valid. */
export function versionMatches(
  run: RunRecord,
  version: LoopVersionRecord,
  initial: ContextThread | undefined,
): boolean {
  return (
    version.id === run.versionId &&
    version.loopId === run.loopId &&
    (version.status === 'published' || version.status === 'snapshot') &&
    initial?.run.id === run.id &&
    initial.run.loopId === run.loopId &&
    initial.run.versionId === run.versionId &&
    initial.invocation.id === run.invocationId &&
    !!version.definition?.settings &&
    Array.isArray(version.definition.nodes) &&
    samePin(pinOf(version, run.pinned), run.pinned)
  );
}

/**
 * An issue within `nodes[i].config`: a value below it, or the config object itself when it is an
 * object, such as a key the current contract no longer knows. A config that is not an object is
 * damage to the node envelope.
 */
function insideNodeConfig(path: readonly PropertyKey[], definition: unknown): boolean {
  const [nodes, index, config] = path;
  if (nodes !== 'nodes' || typeof index !== 'number' || config !== 'config') return false;
  if (path.length > 3) return true;
  const node: unknown = (definition as { nodes?: unknown[] }).nodes?.[index];
  const value: unknown =
    typeof node === 'object' && node !== null ? (node as { config?: unknown }).config : undefined;
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Only at restart and execution boundaries, where the log is already loaded.
 * Older log formats have no comparable node digest; they retain their immutable
 * version and admission checks. A config digest is evidence of drift, not a MAC.
 */
export function pinMatches(
  run: RunRecord,
  version: LoopVersionRecord,
  initial: ContextThread | undefined,
  events: readonly RunEvent[],
): boolean {
  const queued = events[0];
  if (
    !versionMatches(run, version, initial) ||
    queued?.type !== 'run.queued' ||
    queued.versionId !== run.versionId ||
    !samePin(queued.pinned, publicRunPin(run.pinned))
  )
    return false;
  // SQLite can return a syntactically valid JSON value with invalid fields. Hold a graph the
  // engine cannot read: a damaged node envelope, edge, setting or definition field. A value inside
  // one node's config that the current contract refuses is not damage. A version saved before the
  // contract changed runs as pinned, and that node's handler or adapter refuses the value with a
  // typed run failure, including the retired-destination diagnostic of a legacy exit.
  const parsed = LoopDefinitionSchema.safeParse(version.definition);
  if (
    !parsed.success &&
    parsed.error.issues.some((issue) => !insideNodeConfig(issue.path, version.definition))
  )
    return false;
  const digests = new Map<string, string>();
  for (const event of events) {
    if (event.type !== 'node.started' || !/^[0-9a-f]{16}$/.test(event.configHash)) continue;
    let hash = digests.get(event.nodeId);
    if (hash === undefined) {
      const node = version.definition.nodes.find((item) => item?.id === event.nodeId);
      if (node?.kind !== event.kind || !node.config) return false;
      // ADR-0044 still finalizes an already completed legacy exit with only
      // retired Event targets. The finalizer skips every such target. Never
      // exempt an executable node, active run or deliverable destination.
      if (
        run.status === 'succeeded' &&
        node.kind === 'exit' &&
        Array.isArray(node.config.destinations) &&
        node.config.destinations.length > 0 &&
        retiredEventDestinations({ nodes: [node] }).length === node.config.destinations.length
      )
        continue;
      hash = stableHash(node.config);
      digests.set(event.nodeId, hash);
    }
    if (event.configHash !== hash) return false;
  }
  return true;
}

/** The run fields a definition pin sets: what the run executes and how it is described. */
export function pinnedFields(
  record: LoopVersionRecord,
  selections: PinnedSelections,
): Pick<RunRecord, 'versionId' | 'pinned'> {
  return { versionId: record.id, pinned: pinOf(record, selections) };
}
