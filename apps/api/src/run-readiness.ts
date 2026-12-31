import type {
  Effort,
  HarnessId,
  HarnessReadinessState,
  LoopIssue,
  LoopVersionRecord,
  ModelCatalogEntry,
} from '@graphgoblin/contracts';
import {
  blockingReadiness,
  fallbackDuplicateIssues,
  readinessMessage,
  resolveHarnessModel,
  toolAccessIssues,
} from '@graphgoblin/domain';
import type { RunStartPlan } from '@graphgoblin/engine';
import type { ReadinessOperation } from './readiness-operation.js';

type RunReadinessIssue = LoopIssue & { loopId: string; versionId: string };
export class RunReadinessError extends Error {
  constructor(readonly issues: RunReadinessIssue[]) {
    super('Harness readiness checks failed. Fix the listed problems, then start the run again.');
  }
}
export class RunToolAccessError extends Error {
  constructor(readonly issues: RunReadinessIssue[]) {
    super(
      'Tool access checks failed against the Settings this run would pin. Fix the listed problems, then start the run again.',
    );
  }
}

/**
 * Every definition a start pinned that its subloops can reach within their depth limits, breadth
 * first, so a repeated version is visited at its shallowest depth and a cycle adds no work.
 */
function pinnedVersions(plan: RunStartPlan): LoopVersionRecord[] {
  const numbered = new Map(
    [...plan.versions.values()]
      .filter((version) => version.status === 'published')
      .map((version) => [`${version.loopId}:${version.version}`, version]),
  );
  const pending = [{ version: plan.root, depth: 0 }];
  const visited = new Set<string>([plan.root.id]);
  // Use the handler's configured per-edge limit (including overrides); schemas cap it at 64.
  for (let i = 0; i < pending.length; i++) {
    const { version, depth } = pending[i]!;
    for (const node of version.definition.nodes) {
      if (node.kind !== 'subloop') continue;
      const limit = node.config.depthLimitOverride ?? version.definition.settings.subloopDepthLimit;
      if (depth + 1 > limit) continue;
      const ref = node.config.loopRef;
      const target =
        ref.version === 'latest'
          ? plan.versions.get(plan.subloopVersions[ref.loopId] ?? '')
          : numbered.get(`${ref.loopId}:${ref.version}`);
      // Unresolved references keep their existing SUBLOOP_NOT_FOUND execution behavior.
      if (!target || visited.has(target.id)) continue;
      visited.add(target.id);
      pending.push({ version: target, depth: depth + 1 });
    }
  }
  return pending.map((item) => item.version);
}

/** A nested loop's message names the loop and node, since the start names only the root. */
function nested(
  plan: RunStartPlan,
  version: LoopVersionRecord,
  nodeId: string | undefined,
  text: string,
) {
  return version.id === plan.root.id
    ? text
    : `Loop "${version.definition.name}" (${version.loopId})${nodeId ? `, node "${nodeId}"` : ''}: ${text}`;
}

function located(version: LoopVersionRecord, issue: LoopIssue): RunReadinessIssue {
  return { ...issue, loopId: version.loopId, versionId: version.id };
}

export class RunFallbackError extends Error {
  constructor(readonly issues: RunReadinessIssue[]) {
    super(
      'A fallback repeats a harness and model the chain already tries, with the defaults this run would pin. Fix the listed entries, then start the run again.',
    );
  }
}

/** Fallback chains are checked against the defaults the run pins: no resolved repeat. */
export function assertRunFallbacks(plan: RunStartPlan): void {
  const issues = pinnedVersions(plan).flatMap((version) =>
    fallbackDuplicateIssues(version.definition, plan.defaults).map((issue) =>
      located(version, { ...issue, message: nested(plan, version, issue.nodeId, issue.message) }),
    ),
  );
  if (issues.length) throw new RunFallbackError(issues);
}

/** Selected servers resolve against the tool settings the run pins, never later Settings. */
export function assertRunToolAccess(plan: RunStartPlan): void {
  const issues = pinnedVersions(plan).flatMap((version) =>
    toolAccessIssues(version.definition, plan.tools).map((issue) =>
      located(version, { ...issue, message: nested(plan, version, issue.nodeId, issue.message) }),
    ),
  );
  if (issues.length) throw new RunToolAccessError(issues);
}

interface ChainEntry {
  harness: HarnessId;
  model: string | undefined;
  effort: Effort | undefined;
  path: string;
}

/**
 * Manual admission checks the engine's pins, never a mutable draft or a later publication. A step
 * passes readiness when any harness of its chain (its own, then its fallbacks) is ready; each ready
 * harness's model checks still apply. Each harness is probed once per request.
 */
export async function assertRunReadiness(
  plan: RunStartPlan,
  readiness: ReadinessOperation,
  catalog: readonly ModelCatalogEntry[],
): Promise<void> {
  const groups: { version: LoopVersionRecord; nodeId: string; chain: ChainEntry[] }[] = [];
  for (const version of pinnedVersions(plan))
    for (const node of version.definition.nodes) {
      if (node.kind === 'inference')
        groups.push({
          version,
          nodeId: node.id,
          chain: [
            {
              harness: node.config.harness,
              model: node.config.model,
              effort: node.config.effort,
              path: 'config',
            },
            ...(node.config.fallback ?? []).map((entry, index) => ({
              harness: entry.harness,
              model: entry.model,
              effort: entry.effort,
              path: `config.fallback.${index}`,
            })),
          ],
        });
      if (node.kind === 'decision' && node.config.kind === 'llm')
        groups.push({
          version,
          nodeId: node.id,
          chain: [
            {
              harness: node.config.harness,
              model: node.config.model.mode === 'explicit' ? node.config.model.value : undefined,
              effort: node.config.effort.mode === 'explicit' ? node.config.effort.value : undefined,
              path: 'config',
            },
          ],
        });
    }
  const check = async (
    version: LoopVersionRecord,
    nodeId: string,
    { harness, model, effort, path }: ChainEntry,
  ): Promise<{ ready: boolean; state: HarnessReadinessState; issues: LoopIssue[] }> => {
    const result = await readiness.probe(harness);
    if (result.state !== 'ready') {
      const detail = result.problems.join(' ') || readinessMessage(harness, result.state);
      return {
        ready: false,
        state: result.state,
        issues: [
          {
            code: 'HARNESS_READINESS_' + result.state.toUpperCase().replaceAll('-', '_'),
            severity: 'warning',
            nodeId,
            path: path + '.harness',
            message: nested(plan, version, nodeId, detail),
          },
        ],
      };
    }
    const inherited = {
      harness,
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      loopDefaults: version.definition.settings.defaults,
      ownerDefaults: plan.defaults.owner,
      processDefaults: plan.defaults.process,
      catalog,
    };
    if (harness === 'ollama') {
      const resolution = resolveHarnessModel(inherited);
      if (resolution.status !== 'ready')
        return {
          ready: true,
          state: 'ready',
          issues: [
            {
              code: resolution.code,
              severity: resolution.status === 'invalid' ? 'error' : 'warning',
              nodeId,
              path: path + '.' + resolution.path,
              message: resolution.message,
            },
          ],
        };
      return { ready: true, state: 'ready', issues: [] };
    }
    if (harness !== 'claude' || result.models === undefined)
      return { ready: true, state: 'ready', issues: [] };
    const resolution = resolveHarnessModel({ ...inherited, claudeCapabilities: result.models });
    // Other catalog/configuration failures keep their existing execution-time handling.
    if (resolution.status !== 'invalid' || resolution.code !== 'EFFORT_UNSUPPORTED')
      return { ready: true, state: 'ready', issues: [] };
    return {
      ready: true,
      state: 'ready',
      issues: [
        {
          code: resolution.code,
          severity: 'error',
          nodeId,
          path: path + '.effort',
          message: resolution.message,
        },
      ],
    };
  };
  const results = await Promise.all(
    groups.map(async ({ version, nodeId, chain }) => {
      const entries = await Promise.all(chain.map((entry) => check(version, nodeId, entry)));
      const blocking = blockingReadiness(entries);
      return entries
        .filter((entry, index) => entry.ready || blocking[index])
        .flatMap((entry) => entry.issues)
        .map((issue) => located(version, issue));
    }),
  );
  const issues = results.flat();
  if (issues.length) throw new RunReadinessError(issues);
}
