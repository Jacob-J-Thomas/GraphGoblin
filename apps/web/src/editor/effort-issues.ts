import {
  LoopDefinitionSchema,
  type HarnessDefaults,
  type LoopDefinitionInput,
  type ModelCatalogEntry,
} from '@graphgoblin/contracts';
import { inheritedHarnessDefaults } from '@graphgoblin/domain';
import { unsupportedEffortMessage } from '../forms/fields/model.js';
import { issueKey, type EditorIssue } from './model.js';
import type { SaveRefusal } from './store.js';

/**
 * Each inference node and LLM decision whose explicit effort its model does not offer, as an
 * `EFFORT_UNSUPPORTED` error on that node's Effort field. The API refuses to save such a draft,
 * so its own check (which reads only a saved draft) never reports it; the editor finds it from the
 * model catalog as soon as the model or effort changes. The choice itself is left as it is.
 *
 * An inherited model counts only once the owner and process defaults are known.
 */
export function unsupportedEffortIssues(
  definition: LoopDefinitionInput,
  catalog: readonly ModelCatalogEntry[] | undefined,
  defaults: { owner: HarnessDefaults; process: HarnessDefaults } | undefined,
): EditorIssue[] {
  if (!catalog) return [];
  const parsed = LoopDefinitionSchema.safeParse(definition);
  if (!parsed.success) return [];
  return parsed.data.nodes.flatMap((node): EditorIssue[] => {
    const selection =
      node.kind === 'inference'
        ? { harness: node.config.harness, model: node.config.model, effort: node.config.effort }
        : node.kind === 'decision' && node.config.kind === 'llm'
          ? {
              harness: node.config.harness,
              model: node.config.model.mode === 'explicit' ? node.config.model.value : undefined,
              effort: node.config.effort.mode === 'explicit' ? node.config.effort.value : undefined,
            }
          : undefined;
    if (!selection?.effort) return [];
    const model =
      selection.model ??
      (defaults &&
        inheritedHarnessDefaults({
          harness: selection.harness,
          loopDefaults: parsed.data.settings.defaults,
          ownerDefaults: defaults.owner,
          processDefaults: defaults.process,
        }).model);
    const entry = catalog.find((row) => row.harness === selection.harness && row.model === model);
    if (!entry || entry.efforts.includes(selection.effort)) return [];
    return [
      {
        code: 'EFFORT_UNSUPPORTED',
        severity: 'error',
        nodeId: node.id,
        path: 'config.effort',
        message: unsupportedEffortMessage(selection.effort, entry.displayName),
      },
    ];
  });
}

/**
 * The editor's own issues (`own`, from `unsupportedEffortIssues`) for the kept efforts a refused
 * draft save names (#621), so the save notice can name each step and open its Effort field. Only
 * while the refused revision is still the editor's `revision`, and only when every other error in
 * the refusal is one the editor already shows (`shown`). A refusal of an earlier revision, an
 * unsupported effort the editor does not find itself, or any other problem gives none: the notice
 * then keeps the server's words.
 */
export function refusedEffortIssues(
  refusal: SaveRefusal | undefined,
  revision: number,
  shown: readonly EditorIssue[],
  own: readonly EditorIssue[],
): EditorIssue[] {
  if (!refusal || refusal.revision !== revision) return [];
  const known = new Set(shown.map(issueKey));
  const named: EditorIssue[] = [];
  for (const issue of refusal.issues) {
    const match =
      issue.code === 'EFFORT_UNSUPPORTED' && issue.nodeId !== undefined
        ? own.find((candidate) => candidate.nodeId === issue.nodeId)
        : undefined;
    if (match) {
      if (!named.includes(match)) named.push(match);
    } else if (!known.has(issueKey(issue))) return [];
  }
  return named;
}
