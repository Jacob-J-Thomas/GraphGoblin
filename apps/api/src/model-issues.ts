import { readinessOperation, type ReadinessOperation } from './readiness-operation.js';
import type { Effort, HarnessId, LoopDefinition, LoopIssue } from '@graphgoblin/contracts';
import {
  blockingReadiness,
  fallbackDuplicateIssues,
  readinessMessage,
  resolveHarnessModel,
  validateHarnessDefaults,
} from '@graphgoblin/domain';
import type { Container } from './container.js';
import { readOwnerDefaults } from './container.js';

/** One catalog snapshot and the same resolver as execution, for all authoring admission endpoints. */
export async function modelIssues(
  container: Container,
  ownerId: string,
  definition: LoopDefinition,
  readiness: ReadinessOperation | false = readinessOperation(container.ports.harnesses),
): Promise<LoopIssue[]> {
  const catalog = await container.repos.catalog.list();
  const ownerDefaults = await readOwnerDefaults(container.repos.settings, ownerId);
  const shared = {
    loopDefaults: definition.settings.defaults,
    ownerDefaults,
    processDefaults: container.config.defaults,
    catalog,
  };
  const issues: LoopIssue[] = validateHarnessDefaults(shared).map(
    ({ level, harness, resolution }) => ({
      code: resolution.code,
      severity: 'error',
      message: resolution.message,
      path:
        (level === 'loop' ? 'settings.defaults' : level + '.defaults') +
        '.byHarness.' +
        harness +
        '.' +
        resolution.path,
    }),
  );
  /** One harness selection: its resolution, and its readiness when a probe applies. */
  async function select(
    harness: HarnessId,
    model: string | undefined,
    effort: Effort | undefined,
    nodeId: string,
    path: string,
  ) {
    const resolution = resolveHarnessModel({
      ...shared,
      harness,
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
    });
    const preflight =
      readiness && (resolution.status === 'ready' || !container.ports.harnesses[harness])
        ? await readiness.probe(harness)
        : undefined;
    const readinessIssue: LoopIssue | undefined =
      preflight && preflight.state !== 'ready'
        ? {
            code: 'HARNESS_READINESS_' + preflight.state.toUpperCase().replaceAll('-', '_'),
            severity: 'warning',
            nodeId,
            path: path + '.harness',
            message: preflight.problems.join(' ') || readinessMessage(harness, preflight.state),
          }
        : undefined;
    const resolutionIssue: LoopIssue | undefined =
      resolution.status !== 'ready'
        ? {
            code: resolution.code,
            severity: resolution.status === 'invalid' ? 'error' : 'warning',
            nodeId,
            path: path + '.' + resolution.path,
            message: resolution.message,
          }
        : undefined;
    return {
      ready: resolution.status === 'ready' && preflight?.state === 'ready',
      state: preflight?.state,
      readinessIssue,
      resolutionIssue,
    };
  }
  /**
   * A step's harness chain: its own selection, then each fallback entry. Readiness passes when any
   * harness in the chain is ready (#906); each entry's own model and effort must still resolve.
   */
  async function check(
    chain: {
      harness: HarnessId;
      model?: string | undefined;
      effort?: Effort | undefined;
      path: string;
    }[],
    nodeId: string,
  ): Promise<LoopIssue[]> {
    const results = await Promise.all(
      chain.map((entry) => select(entry.harness, entry.model, entry.effort, nodeId, entry.path)),
    );
    const blocking = blockingReadiness(results);
    return results.flatMap((result, index) => [
      ...(result.readinessIssue && blocking[index] ? [result.readinessIssue] : []),
      ...(result.resolutionIssue ? [result.resolutionIssue] : []),
    ]);
  }
  const selections: Promise<LoopIssue[]>[] = [];
  for (const node of definition.nodes) {
    if (node.kind === 'inference')
      selections.push(
        check(
          [
            {
              harness: node.config.harness,
              model: node.config.model,
              effort: node.config.effort,
              path: 'config',
            },
            ...(node.config.fallback ?? []).map((entry, index) => ({
              ...entry,
              path: `config.fallback.${index}`,
            })),
          ],
          node.id,
        ),
      );
    if (node.kind === 'decision' && node.config.kind === 'llm') {
      const evaluation = node.config;
      selections.push(
        check(
          [
            {
              harness: evaluation.harness,
              model: evaluation.model.mode === 'explicit' ? evaluation.model.value : undefined,
              effort: evaluation.effort.mode === 'explicit' ? evaluation.effort.value : undefined,
              path: 'config',
            },
          ],
          node.id,
        ),
      );
    }
  }
  return [
    ...issues,
    ...(await Promise.all(selections)).flat(),
    ...fallbackDuplicateIssues(definition, {
      owner: ownerDefaults,
      process: container.config.defaults,
    }),
  ];
}
export function blocksPublication(issue: LoopIssue): boolean {
  return (
    issue.severity === 'error' ||
    issue.code.startsWith('HARNESS_READINESS_') ||
    [
      'MODEL_DISABLED',
      'MODEL_UNAVAILABLE',
      'CLASSIFIER_MODEL_DISABLED',
      'CLASSIFIER_SECRET_MISSING',
      'CLASSIFIER_SECRET_UNREADABLE',
    ].includes(issue.code)
  );
}
export function rejectsAdmission(issue: LoopIssue): boolean {
  return (
    issue.severity === 'error' &&
    [
      'MODEL_UNRESOLVED',
      'EFFORT_UNRESOLVED',
      'MODEL_NOT_IN_CATALOG',
      'MODEL_HARNESS_MISMATCH',
      'EFFORT_UNSUPPORTED',
      'CLASSIFIER_MODEL_NOT_FOUND',
      'CLASSIFIER_PRIMITIVE_UNSUPPORTED',
    ].includes(issue.code)
  );
}

/** Missing inherited readiness can be fixed after authoring; explicit invalid choices cannot. */
export function rejectsDraftAdmission(definition: LoopDefinition, issue: LoopIssue): boolean {
  if (!rejectsAdmission(issue)) return false;
  if (issue.path?.startsWith('owner.defaults.') || issue.path?.startsWith('process.defaults.'))
    return false;
  const field = issue.path?.endsWith('.model')
    ? 'model'
    : issue.path?.endsWith('.effort')
      ? 'effort'
      : undefined;
  const node = definition.nodes.find((candidate) => candidate.id === issue.nodeId);
  if (!node || !field) return true;
  const entry = /^config\.fallback\.(\d+)\./.exec(issue.path ?? '');
  if (node.kind === 'inference' && entry)
    return node.config.fallback?.[Number(entry[1])]?.[field] !== undefined;
  if (node.kind === 'inference') return node.config[field] !== undefined;
  if (node.kind === 'decision' && node.config.kind === 'llm')
    return node.config[field].mode === 'explicit';

  return true;
}
