import {
  EdgeRouteSchema,
  type EdgeSchema,
  type LoopDefinitionInput,
  type NodeInput,
  type NodeKind,
} from '@graphgoblin/contracts';
import { renameLoopNode, type NodeRenameResult } from '@graphgoblin/domain';
import type { z } from 'zod';
import { create } from 'zustand';
import { createNoticeOccurrence, type NoticeOccurrence } from '../components/ui/notice.js';
import type { FormChange } from '../forms/changes.js';
import type { ParseError, ParseErrorReason } from '../forms/parse-errors.js';
import {
  hasChatVoiceSteps,
  isProtectedVoiceEdge,
  isProtectedVoiceNode,
  VOICE_STEP_MESSAGE,
} from './chat-protection.js';
import { cleanGateLimits, hasRepeatRoute } from './decision-gates.js';
import { decisionRouteEdges, type DecisionRoutes } from './decision-route-edges.js';
import type { GitHubPresetPreview } from './github-fragment.js';
import {
  recordStep,
  sameValue,
  travel,
  type History,
  type HistoryEntry,
  type HistoryStep,
  type OpenStep,
  type Snapshot,
} from './history.js';
import {
  connectionProblem,
  defaultConfig,
  KIND_INFO,
  nextEdgeId,
  nextNodeId,
  onlyEdge,
  validateDraft,
  type ConnectionRequest,
  type EditorIssue,
} from './model.js';
import { spaceCardsEligible, spacedPositions, withSpacedPositions } from './space-cards.js';

type EdgeInput = z.input<typeof EdgeSchema>;

export type SaveState =
  | 'idle'
  | 'pending'
  | 'saving'
  | 'saved'
  | 'invalid'
  | 'offline'
  | 'error'
  | 'conflict'
  | 'name-conflict';

/**
 * A draft save the API refused because another loop of this owner has an equivalent name (409
 * `LOOP_NAME_CONFLICT`, #209). The draft keeps the authored name and every edit stays on the
 * device; autosave sends nothing while the name is still the refused one, until the user changes
 * it or deliberately tries the same name again.
 */
export interface EditorNameConflict {
  /** The name as the refused save sent it. */
  name: string;
  /** The API's advisory available name at refusal time. */
  suggestedName: string | undefined;
  /**
   * A deliberate Try again is waiting for or in its save, for the notice to show as busy. It
   * permits nothing: the permission travels with that one save (`NameRetry`), which alone ends it.
   */
  retrying: boolean;
  /** This refusal answered a deliberate Try again of the same name. */
  retried: boolean;
}

/**
 * One deliberate Try again of a refused name (#209): permission for a single draft save that sends
 * a name equivalent to `refusal.name`, in this loop and editor load only. Autosave spends it on
 * that save's request; a save that stops before sending (invalid input, a draft conflict, a newer
 * load) drops it. `refusal` is the notice as marked busy for this attempt; the attempt clears that
 * mark when it ends, and only while the store still shows this mark.
 */
export interface NameRetry {
  readonly loopId: string;
  readonly generation: number;
  readonly refusal: EditorNameConflict;
}

/**
 * The error issues of the API's structured refusal of one revision's draft save (400
 * `EVALUATION_INVALID_CONFIGURATION`, #621), shaped as the editor's own issues. The save notice
 * reads a kept effort from it only while that revision is still the editor's.
 */
export interface SaveRefusal {
  revision: number;
  issues: EditorIssue[];
}

export interface EditorState {
  loopId: string | undefined;
  definition: LoopDefinitionInput | undefined;
  systemChat: boolean;
  /** Stable decision rows and owned edge ids, including while their labels are invalid. */
  decisionRoutes: DecisionRoutes;
  selectedNodeId: string | undefined;
  /**
   * Whether the node editor dialog is open for the selected node. Selecting alone does not open
   * it; closing it keeps the selection. It closes when the node is deleted or a loop loads.
   */
  nodeDialogOpen: boolean;
  /**
   * Bumped when the dialog opens on a node (not by a rename), so the editor remounts its forms for
   * that node even when it was already open on another one.
   */
  nodeDialogSession: number;
  /**
   * Where the node editor puts focus when it opens (or at once, when it is already open on the
   * node): the field at an issue's path. The dialog consumes it once and clears it; without one,
   * focus lands on the dialog's heading.
   */
  nodeFocus: NodeFocusTarget | undefined;
  /** Bumped on every edit; autosave compares it with `savedRevision`. */
  revision: number;
  savedRevision: number;
  /**
   * The newest revision whose copy on this device (the IndexedDB mirror) was written, so the
   * editor says "saved on this device" only once that write succeeded. Undefined until one has.
   */
  deviceRevision: number | undefined;
  /** Where the server copy stands (`saveState`), with the server's reason when a save failed. */
  saveState: SaveState;
  saveMessage: string | undefined;
  /** Presentation identity of the latest save result or continuing condition; never persisted. */
  saveOccurrence: NoticeOccurrence | undefined;
  /** A continuing invalid/offline condition survives edits and pending/saving transitions. */
  saveNoticeCondition: 'invalid' | 'offline' | undefined;
  /**
   * The structured refusal behind the latest failed save (`refuseSave`), until the next save
   * result; a load or reset clears it. It describes the draft only while `revision` is its own.
   */
  saveRefusal: SaveRefusal | undefined;
  /** Why the last attempted connection was refused. */
  connectionError: string | undefined;
  /**
   * Which refusal `connectionError` holds (#626). Every refusal is stored there by
   * `refuseConnection` and takes a new number, even in the same words as the one before, so the
   * editor shows and announces each as a notice of its own; closing that notice changes
   * neither. A load or reset clears the refusal, and a successful connection its words.
   */
  connectionErrorId: number;
  connectionOccurrence: NoticeOccurrence | undefined;
  /**
   * Field text that does not parse, per form scope ("node:<id>", "settings", "variables"), by
   * path. It stays here, with the raw text, until the field parses or the user discards it, so
   * leaving the field never drops the publish blocker or the text.
   */
  fieldErrors: Record<string, Record<string, FieldError>>;
  /** Bumped by every load and reset; an autosave that started under another value is stale. */
  generation: number;
  /** The server draft token the edits are based on; autosave sends it as `If-Match`. */
  baseToken: string | undefined;
  /**
   * What the server answered for this load's latest accepted save (#237): the definition as it
   * stored it and its token. It describes the server's copy only while `savedRevision` is its
   * `revision`; a load or reset clears it. Publish compares a published version with it.
   */
  acknowledged: AcknowledgedSave | undefined;
  /**
   * Set when a save was refused because the server draft changed since `baseToken` (409
   * `DRAFT_CONFLICT`). Autosave stops until the user reloads the server draft or overwrites it.
   */
  conflict: { serverToken: string | undefined } | undefined;
  conflictOccurrence: NoticeOccurrence | undefined;
  /** The last name refusal while it may still apply (see `EditorNameConflict`); a load clears it. */
  nameConflict: EditorNameConflict | undefined;
  nameConflictOccurrence: NoticeOccurrence | undefined;
  /**
   * The undo history (#17, `history.ts`): `past` holds the state before each step, newest last;
   * `future` the steps undone since the last change, for redo. A load or reset clears both.
   */
  past: HistoryEntry[];
  future: HistoryEntry[];
  /** The newest step, while a change with the same key may still merge into it. */
  openStep: OpenStep | undefined;
  /**
   * Bumped by every undo and redo. The forms that keep their own state (the node editor's config
   * form, the loop panel's forms) include it in their keys, so they show the restored values.
   */
  historyEpoch: number;
  /**
   * Bumped per form scope ("node:<id>", "settings") when an edit made outside that form replaced
   * values it holds: a rename that repaired references in its fields. The loop settings form
   * includes its count in its key and remounts. The node editor's config form takes the repair in
   * place (`SchemaFormHandle.applyRepair`) and leaves those bumps out of its key, so it remounts
   * only for a repair it could not take. Other forms keep their state and unfinished input. Not
   * undo history.
   */
  formEpochs: Readonly<Record<string, number>>;
  /**
   * What the latest rename changed and what it could not settle (#273), until it is dismissed,
   * undone or redone, replaced by another rename, or the editor loads again. Not undo history.
   */
  renameReport: RenameReport | undefined;

  load: (
    loopId: string,
    definition: LoopDefinitionInput,
    options?: {
      dirty?: boolean;
      deviceSaved?: boolean;
      baseToken?: string | undefined;
      decisionRoutes?: DecisionRoutes | undefined;
    },
  ) => void;
  reset: () => void;
  select: (nodeId: string | undefined) => void;
  /**
   * Select a node and open its editor dialog; with `field`, the dialog focuses the field at that
   * path (an issue's path, such as `config.prompt`) instead of its heading.
   */
  openNode: (nodeId: string, focus?: { field?: string | undefined }) => void;
  /** Close the node editor dialog; the node stays selected. */
  closeNodeDialog: () => void;
  /** Forget the pending focus target once the dialog has used it. */
  clearNodeFocus: () => void;
  addNode: (kind: NodeKind, position: { x: number; y: number }) => string;
  /**
   * Change a node's label or config. `change` says how a config change counts for undo (the
   * config form's `FormChange`): a commit is a step of its own, typing merges per field. A config
   * change without one (a subloop pick) is a step of its own.
   */
  updateNode: (
    nodeId: string,
    changes: { label?: string; config?: unknown },
    change?: FormChange,
  ) => void;
  /**
   * Change a node's id, and in the same undo step and revision its connections, the references
   * to it that the domain understands (`renameLoopNode`), decision route ownership, its unfinished
   * field input, the selection and a pending focus target. Returns why the id cannot change, or
   * undefined when it changed (or was already that id).
   */
  renameNode: (nodeId: string, nextId: string) => string | undefined;
  /** Forget the rename report (the notice's Dismiss). */
  dismissRenameReport: () => void;
  applyChatAudio: (
    source: LoopDefinitionInput,
    next: LoopDefinitionInput,
    expected: Pick<EditorState, 'generation' | 'historyEpoch' | 'fieldErrors'>,
    mode: 'enable' | 'disable',
  ) => string | undefined;
  /** Install an atomically staged voice draft as a saved baseline, retaining one Undo step. */
  applyStagedVoicePreview: (
    source: LoopDefinitionInput,
    next: LoopDefinitionInput,
    expected: Pick<
      EditorState,
      | 'loopId'
      | 'generation'
      | 'revision'
      | 'savedRevision'
      | 'historyEpoch'
      | 'fieldErrors'
      | 'baseToken'
    >,
    token: string,
  ) => string | undefined;
  applyGitHubPreset: (
    preview: GitHubPresetPreview,
    expected: Pick<EditorState, 'fieldErrors' | 'historyEpoch' | 'generation'>,
  ) => string | undefined;
  moveNode: (nodeId: string, position: { x: number; y: number }) => void;
  /**
   * Space cards (#208, ADR-0077): spread a loop whose cards all sit at the origin into columns that
   * follow its connections (`space-cards.ts`), as one ordinary edit labelled "space cards". It
   * reads the current draft and checks it again: unless that draft is still eligible
   * (`spaceCardsEligible`) it changes nothing and returns `'ineligible'`. `measured` holds card
   * heights in flow pixels by node id; a card whose id another card shares gets none, so it never
   * takes another card's height. Only node `ui` changes, and the first node keeps its object.
   */
  spaceCards: (measured?: ReadonlyMap<string, number>) => 'applied' | 'ineligible';
  removeNode: (nodeId: string) => void;
  connect: (connection: ConnectionRequest) => string | null;
  /**
   * Record why a connection action was refused, for the page's "Connection refused" notice
   * (#626): its words in `connectionError`, and a new `connectionErrorId`, so the same words
   * refused again are another refusal, shown and announced afresh. It is how every refusal is
   * stored, the store's own and the canvas's refused drops, click-connects and segment drags.
   * Nothing else changes: not the draft, its history, revision, save state or selection.
   */
  refuseConnection: (message: string) => void;
  removeEdge: (edgeId: string) => void;
  /**
   * Store an edge's manual route (`edge.ui.route`, #44), or with `undefined` remove it so the edge
   * routes automatically again. A drag ends in one call; a run of arrow-key nudges of one edge's
   * segments merges into one step, like a node's; a reset is a step of its own. It changes the one
   * stored edge with that id; an id more than one stored edge holds is refused (`edgeRouteRefusal`)
   * without changing the draft, its history, revision or save state, and the refusal is shown in
   * the connection notice (#481).
   */
  setEdgeRoute: (
    edgeId: string,
    route: readonly number[] | undefined,
    /** Merge into the open step with this key: a node move that resets a route it now crosses. */
    coalesceKey?: string,
  ) => void;
  updateMeta: (changes: { name?: string; description?: string }) => void;
  /** Replace the loop's settings; `change` as for `updateNode`'s config. */
  updateSettings: (settings: unknown, change?: FormChange) => void;
  /** Replace the loop's variables; `change` as for `updateNode`'s config. */
  updateVariables: (variables: unknown, change?: FormChange) => void;
  /** With `acknowledged`, the server's answer for the save of `revision` (see `acknowledged`). */
  setSaveState: (
    state: SaveState,
    message?: string,
    revision?: number,
    acknowledged?: AcknowledgedSave,
    /** Supply the retained handle when observing the same accepted result again. */
    occurrence?: NoticeOccurrence,
  ) => void;
  /**
   * Record a failed save as `setSaveState('error', message)` does, together with the API's
   * structured refusal (`saveRefusal`), in one write, so the save notice appears once with both.
   */
  refuseSave: (message: string, refusal: SaveRefusal) => void;
  setBaseToken: (token: string | undefined) => void;
  /** Record that the device copy of `revision` was written (see `deviceRevision`). */
  setDeviceRevision: (revision: number) => void;
  setConflict: (conflict: { serverToken: string | undefined } | undefined) => void;
  setNameConflict: (conflict: EditorNameConflict | undefined, sameRefusal?: boolean) => void;
  /**
   * Record (or, with `undefined`, clear) the unparsed text of a form field. It is a change like
   * any other for undo: typed text merges into the step of the typing in that field, text a
   * commit moves or drops (a row's removal) is part of that commit's step (`change`), and a
   * discard (`reason` `'discard'`, the user's "Discard the unparsed text") is a step of its own.
   */
  setFieldError: (
    scope: string,
    path: string,
    error: FieldError | undefined,
    reason?: ParseErrorReason,
    change?: FormChange,
  ) => void;
  /**
   * Go back one step, or forward one undone step. Either is an edit of the draft (the revision
   * goes up and autosave runs) unless only unparsed field text changed. The renamed node stays
   * selected; a node that no longer exists is deselected and its editor closes.
   */
  undo: () => void;
  redo: () => void;
  /** End the open step, so the next change starts a new one even with the same key (a new drag). */
  closeStep: () => void;
}

export type FieldError = ParseError;

/** The server's answer to an accepted draft save: what it stored, and that copy's token. */
export interface AcknowledgedSave {
  revision: number;
  definition: LoopDefinitionInput;
  token: string;
}

/** A pending focus request for the node editor: the node, and the issue path to focus there. */
export interface NodeFocusTarget {
  nodeId: string;
  field: string;
}

/** What one accepted rename changed, and the fields it could not settle (#273). */
export interface RenameReport {
  /** Created by the accepted rename, shared by its page and dialog presentations. */
  occurrence: NoticeOccurrence;
  from: string;
  to: string;
  /**
   * Connections with an end on the node, which follow it: the domain's `repairedConnections`, one
   * per edge, so a self-edge counts once although the domain's `repairedEndpoints` counts its two
   * ends.
   */
  connections: number;
  /**
   * References rewritten in expressions, templates and mutation paths: the domain's
   * `repairedSources`, which never includes connection ends.
   */
  references: number;
  /**
   * Fields the rename left for the author: dynamic, inherited or authored keys, and sources it
   * could not verify. Located ones carry the node (by its new id) and the field's path.
   */
  warnings: EditorIssue[];
  /**
   * The draft as the rename left it. A warning's path names the field the rename analyzed only
   * while its node's config is still that same value (undo and redo restore it): after another
   * edit of that node a path can name a different row, so the notice no longer opens it.
   */
  definition: LoopDefinitionInput;
}

/** The node id rule's wording, shared by the node editor's own check. */
export const ID_FORMAT_MESSAGE = 'Use a letter first, then letters, digits, _ or -';

/** Why the domain refused a rename, in the node editor's words. */
function renameRefusal(
  kind: Exclude<NodeRenameResult['kind'], 'renamed' | 'unchanged'>,
  nodeId: string,
  nextId: string,
): string {
  switch (kind) {
    case 'invalid-id':
      return ID_FORMAT_MESSAGE;
    case 'duplicate-id':
      return `"${nextId}" is already used`;
    case 'missing-node':
      return `"${nodeId}" is no longer in this draft`;
    case 'ambiguous-node':
      return `More than one node uses "${nodeId}"; give the others their own ids first`;
  }
}

let generations = 0;
/** Numbers each refusal stored in `connectionError` (`connectionErrorId`), across loads too. */
let refusals = 0;

const INITIAL = {
  loopId: undefined,
  definition: undefined,
  systemChat: false,
  decisionRoutes: {} as DecisionRoutes,
  selectedNodeId: undefined,
  nodeDialogOpen: false,
  nodeDialogSession: 0,
  nodeFocus: undefined,
  revision: 0,
  savedRevision: 0,
  deviceRevision: undefined,
  saveState: 'idle' as SaveState,
  saveMessage: undefined,
  saveOccurrence: undefined as NoticeOccurrence | undefined,
  saveNoticeCondition: undefined as 'invalid' | 'offline' | undefined,
  saveRefusal: undefined as SaveRefusal | undefined,
  connectionError: undefined,
  connectionErrorId: 0,
  connectionOccurrence: undefined as NoticeOccurrence | undefined,
  fieldErrors: {},
  generation: 0,
  baseToken: undefined,
  acknowledged: undefined as AcknowledgedSave | undefined,
  conflict: undefined,
  conflictOccurrence: undefined as NoticeOccurrence | undefined,
  nameConflict: undefined,
  nameConflictOccurrence: undefined as NoticeOccurrence | undefined,
  past: [] as HistoryEntry[],
  future: [] as HistoryEntry[],
  openStep: undefined,
  historyEpoch: 0,
  formEpochs: {} as Readonly<Record<string, number>>,
  renameReport: undefined as RenameReport | undefined,
};

/**
 * The undo step of a change to a form's unparsed text: part of the change that made it (typing in
 * that field unless `change` says otherwise). A discard is a step of its own that never merges, so
 * undo always brings the text back.
 */
function fieldErrorStep(
  scope: string,
  path: string,
  reason: ParseErrorReason | undefined,
  change: FormChange | undefined,
): HistoryStep {
  if (reason === 'discard') return { label: `discard text in ${path} of ${scopeName(scope)}` };
  const typed = change ?? { path, kind: 'typing', id: 0 };
  if (scope.startsWith('node:')) return configStep(scope.slice('node:'.length), typed);
  if (scope === 'settings') return formStep('edit loop settings', 'settings', typed);
  if (scope === 'variables') return formStep('edit variables', 'variables', typed);
  return formStep(`edit ${scope}`, scope, typed);
}

/**
 * The undo step of a form's change (`FormChange`): typing merges with more typing in the same
 * field (the key names the form and the field's path), a commit is a step of its own (the key
 * names that one commit, so the writes it makes are one step). Without a change, a step of its own.
 */
function formStep(label: string, form: string, change: FormChange | undefined): HistoryStep {
  if (!change) return { label };
  return {
    label,
    coalesceKey: change.kind === 'typing' ? `${form}:${change.path}` : `${form}#commit${change.id}`,
  };
}

/** A form scope in an undo label: the node's id, "loop settings", or "variables". */
function scopeName(scope: string): string {
  if (scope.startsWith('node:')) return scope.slice('node:'.length);
  return scope === 'settings' ? 'loop settings' : scope;
}

function configStep(nodeId: string, change: FormChange | undefined): HistoryStep {
  return formStep(`edit config of ${nodeId}`, `config:${nodeId}`, change);
}

/**
 * The measured heights of the current draft's cards, by node index. An id that more than one card
 * uses names no single card, so those cards keep the conservative footprint (`spacedPositions`).
 */
function heightsByIndex(
  nodes: readonly NodeInput[],
  measured: ReadonlyMap<string, number>,
): (number | undefined)[] {
  const uses = new Map<string, number>();
  for (const node of nodes) uses.set(node.id, (uses.get(node.id) ?? 0) + 1);
  return nodes.map((node) => (uses.get(node.id) === 1 ? measured.get(node.id) : undefined));
}

/**
 * What an action by connection id says when more than one stored edge holds `edgeId` (#207, #481),
 * as an imported or API-written draft can (`DUPLICATE_EDGE_ID`): it names no single connection, so
 * the action changes nothing. The selected connection's toolbar shows the same text before any
 * action. It leads with the repair that keeps every other record: removing a Decision route takes
 * only the one connection its row names (`rowConnections`, which its review lists), and a connection
 * drawn again always gets an id of its own. Where no route can tell one apart, or there is no
 * pointer to draw with (the keyboard cannot create connections), the draft is corrected through the
 * API's draft save; an import would create another loop, and deleting a card at either end would
 * also take its settings and every connection at it.
 */
export function sharedEdgeIdRefusal(edgeId: string): string {
  return `More than one connection uses the ID "${edgeId}", so the editor cannot tell which one you mean. To repair it, remove a Decision route one of them starts from (its review should list just that connection), add the route back and draw its connection again, until one keeps the ID. Otherwise, or without a pointer, correct the ID with PUT /loops/{id}/draft.`;
}

/**
 * Why the connection `edgeId` may not be removed from `definition` (#207), or undefined when it may,
 * or when no edge holds the id. The store's `removeEdge` refuses with it, and the selected
 * connection's **Remove connection** is unavailable with it. An id more than one stored edge holds is
 * checked first: it names no single connection, so it is refused the same way whichever of its
 * holders is a protected Chat voice step, and in whichever order they are stored.
 */
export function edgeRemovalRefusal(
  definition: LoopDefinitionInput,
  system: boolean,
  edgeId: string,
): string | undefined {
  const holders = definition.edges.filter((edge) => edge.id === edgeId);
  if (holders.length > 1) return sharedEdgeIdRefusal(edgeId);
  const [edge] = holders;
  return edge && isProtectedVoiceEdge(definition, system, edge) ? VOICE_STEP_MESSAGE : undefined;
}

/**
 * Why the manual route of connection `edgeId` may not be changed in `definition` (#481): an id more
 * than one stored edge holds names no single route. The store's `setEdgeRoute` refuses with it, and
 * the selected connection's toolbar shows it above **Reset route** and **Remove connection**, which
 * are then unavailable and described by it.
 */
export function edgeRouteRefusal(
  definition: LoopDefinitionInput,
  edgeId: string,
): string | undefined {
  return definition.edges.filter((edge) => edge.id === edgeId).length > 1
    ? sharedEdgeIdRefusal(edgeId)
    : undefined;
}

/** An edge in an undo label: "start to done", or "decide yes to infer" from a named port. */
function edgeName(edge: EdgeInput): string {
  const port = edge.from.port === 'out' ? '' : ` ${edge.from.port}`;
  return `${edge.from.node}${port} to ${edge.to.node}`;
}

export const useEditorStore = create<EditorState>((set, get) => {
  const historyOf = (s: EditorState): History => ({
    past: s.past,
    future: s.future,
    openStep: s.openStep,
  });

  /**
   * Store a refusal for the connection notice (#626): its words, and a number of its own, so the
   * same words refused again are another occurrence. Nothing else changes. It is the store's
   * `refuseConnection`, its one refusal operation: the store's own refusals below call it, and
   * the canvas records its refused drops, click-connects and segment drags with it.
   */
  const refuseConnection = (message: string) =>
    set({
      connectionError: message,
      connectionErrorId: (refusals += 1),
      connectionOccurrence: createNoticeOccurrence(),
    });

  /**
   * Apply an edit through the generic, route-normalizing path: bump the revision and record its
   * history step. Most definition changes go through here. The geometry-only `spaceCards` action
   * bypasses this path to preserve existing routes while recording its own step.
   * An edit that changes nothing is not one.
   */
  const edit = (
    fn: (def: LoopDefinitionInput) => LoopDefinitionInput,
    step: HistoryStep,
    change?: FormChange,
    editedNodeId?: string,
  ) => {
    const s = get();
    const def = s.definition;
    if (!def) return;
    const { definition, decisionRoutes } = decisionRouteEdges(fn(def), s.decisionRoutes, {
      source: def,
      change,
      renamed: step.renamed,
      editedNodeId,
    });
    if (sameValue(definition, def)) return;
    const { fieldErrors } = s;
    set({
      definition,
      decisionRoutes,
      revision: s.revision + 1,
      saveState: 'pending',
      ...recordStep(
        historyOf(s),
        { definition: def, fieldErrors, decisionRoutes: s.decisionRoutes },
        { definition, fieldErrors, decisionRoutes },
        step,
        performance.now(),
      ),
    });
  };

  /** Undo or redo one step: restore its state as an edit, and keep the selection meaningful. */
  const travelTo = (direction: 'undo' | 'redo') => {
    const s = get();
    if (!s.definition) return;
    const current: Snapshot = {
      definition: s.definition,
      fieldErrors: s.fieldErrors,
      decisionRoutes: s.decisionRoutes,
    };
    const moved = travel(historyOf(s), current, direction);
    if (!moved) return;
    const { history, entry } = moved;
    let selected = s.selectedNodeId;
    if (entry.renamed) {
      const { from, to } = entry.renamed;
      if (direction === 'undo' && selected === to) selected = from;
      if (direction === 'redo' && selected === from) selected = to;
    }
    const kept = selected !== undefined && entry.definition.nodes.some((n) => n.id === selected);
    set({
      ...history,
      definition: entry.definition,
      decisionRoutes: entry.decisionRoutes,
      fieldErrors: entry.fieldErrors,
      historyEpoch: s.historyEpoch + 1,
      // Only unparsed text changed: nothing for autosave to send.
      ...(sameValue(entry.definition, s.definition)
        ? {}
        : { revision: s.revision + 1, saveState: 'pending' as SaveState }),
      selectedNodeId: kept ? selected : undefined,
      ...(kept ? {} : { nodeDialogOpen: false, nodeFocus: undefined }),
      // The report describes the draft after its rename: undoing (or redoing) that step ends it.
      // Undoing a later edit, such as a fix made while reviewing, keeps it.
      ...(entry.renamed &&
      entry.renamed.from === s.renameReport?.from &&
      entry.renamed.to === s.renameReport.to
        ? { renameReport: undefined }
        : {}),
    });
  };

  return {
    ...INITIAL,

    load: (loopId, definition, options = {}) =>
      set({
        ...INITIAL,
        loopId,
        definition,
        decisionRoutes: decisionRouteEdges(definition, options.decisionRoutes ?? {}).decisionRoutes,
        revision: options.dirty ? 1 : 0,
        saveState: options.dirty ? 'pending' : 'saved',
        deviceRevision: options.deviceSaved ? (options.dirty ? 1 : 0) : undefined,
        baseToken: options.baseToken,
        generation: (generations += 1),
      }),

    reset: () => set({ ...INITIAL, generation: (generations += 1) }),

    select: (nodeId) => set({ selectedNodeId: nodeId }),

    openNode: (nodeId, focus) => {
      if (!get().definition?.nodes.some((n) => n.id === nodeId)) return;
      set((s) => ({
        selectedNodeId: nodeId,
        nodeDialogOpen: true,
        nodeDialogSession:
          s.nodeDialogOpen && s.selectedNodeId === nodeId
            ? s.nodeDialogSession
            : s.nodeDialogSession + 1,
        nodeFocus: focus?.field ? { nodeId, field: focus.field } : undefined,
      }));
    },

    closeNodeDialog: () => set({ nodeDialogOpen: false, nodeFocus: undefined }),

    clearNodeFocus: () => set({ nodeFocus: undefined }),

    addNode: (kind, position) => {
      const def = get().definition;
      const id = def ? nextNodeId(def, kind) : kind;
      edit(
        (d) => ({
          ...d,
          nodes: [
            ...d.nodes,
            {
              id,
              kind,
              label: KIND_INFO[kind].label,
              config: defaultConfig(kind),
              ui: position,
            } as NodeInput,
          ],
        }),
        { label: `add ${KIND_INFO[kind].label.toLowerCase()}` },
      );
      set({ selectedNodeId: id });
      return id;
    },

    updateNode: (nodeId, changes, change) =>
      edit(
        (d) => {
          return {
            ...d,
            edges:
              changes.config !== undefined &&
              !hasRepeatRoute(changes.config) &&
              d.edges.some(
                (edge) => edge.from.node === nodeId && edge.from.port === 'limit-reached',
              )
                ? d.edges.filter(
                    (edge) => edge.from.node !== nodeId || edge.from.port !== 'limit-reached',
                  )
                : d.edges,
            nodes: d.nodes.map((n) =>
              n.id === nodeId
                ? ({
                    ...n,
                    ...(changes.label !== undefined ? { label: changes.label } : {}),
                    ...(changes.config !== undefined
                      ? {
                          config:
                            n.kind === 'decision' && hasRepeatRoute(n.config)
                              ? cleanGateLimits(changes.config)
                              : changes.config,
                        }
                      : {}),
                  } as NodeInput)
                : n,
            ),
          };
        },
        // Typing in one field is one step: the label, and each field of the config form.
        changes.config === undefined
          ? { label: `edit label of ${nodeId}`, coalesceKey: `label:${nodeId}` }
          : changes.label === undefined
            ? configStep(nodeId, change)
            : { label: `edit ${nodeId}`, coalesceKey: `node:${nodeId}` },
        change,
        nodeId,
      ),

    applyChatAudio: (source, next, expected, mode) => {
      const state = get();
      if (
        state.definition !== source ||
        state.generation !== expected.generation ||
        state.historyEpoch !== expected.historyEpoch ||
        state.fieldErrors !== expected.fieldErrors
      )
        return 'The draft changed. Close this dialog and configure audio again.';
      if (Object.values(state.fieldErrors).some((scope) => Object.keys(scope).length > 0))
        return 'Complete or discard unfinished fields before configuring audio.';
      edit(() => next, { label: `${mode} chat audio` });
      if (mode === 'disable') {
        get().closeNodeDialog();
        get().select('chat-input');
      }
      return undefined;
    },
    applyStagedVoicePreview: (source, next, expected, token) => {
      const s = get();
      if (
        s.definition !== source ||
        s.loopId !== expected.loopId ||
        s.generation !== expected.generation ||
        s.revision !== expected.revision ||
        s.savedRevision !== expected.savedRevision ||
        s.revision !== s.savedRevision ||
        s.historyEpoch !== expected.historyEpoch ||
        s.fieldErrors !== expected.fieldErrors ||
        s.baseToken !== expected.baseToken ||
        s.conflict ||
        Object.values(s.fieldErrors).some((scope) => Object.keys(scope).length > 0)
      )
        return 'The gateway staged the voice draft, but this editor changed. Your local work is kept. Reopen the loop to review the server draft.';
      const nextState = decisionRouteEdges(next, s.decisionRoutes, { source });
      const before = {
        definition: source,
        fieldErrors: s.fieldErrors,
        decisionRoutes: s.decisionRoutes,
      };
      const after = { ...nextState, fieldErrors: s.fieldErrors };
      const revision = s.revision + 1;
      set({
        ...after,
        revision,
        savedRevision: revision,
        deviceRevision: undefined,
        baseToken: token,
        saveState: 'saved',
        saveMessage: undefined,
        saveOccurrence: undefined,
        saveNoticeCondition: undefined,
        ...recordStep(
          historyOf(s),
          before,
          after,
          { label: 'apply reviewed voice draft' },
          performance.now(),
        ),
      });
      return undefined;
    },
    applyGitHubPreset: (preview, expected) => {
      const s = get();
      if (
        s.definition !== preview.source ||
        s.fieldErrors !== expected.fieldErrors ||
        s.historyEpoch !== expected.historyEpoch ||
        s.generation !== expected.generation
      )
        return 'The draft changed. Preview the preset again.';
      const errors = validateDraft(preview.definition).issues.filter(
        (issue) => issue.severity === 'error',
      );
      if (errors.length) return errors.map((issue) => issue.message).join(' ');
      const scopes = new Set(
        [preview.triggerId, ...preview.removedNodes.map((node) => node.id)].map(
          (id) => `node:${id}`,
        ),
      );
      const fieldErrors = Object.fromEntries(
        Object.entries(s.fieldErrors).filter(([scope]) => !scopes.has(scope)),
      );
      const next = decisionRouteEdges(preview.definition, s.decisionRoutes, {
        source: preview.source,
      });
      const before = {
        definition: preview.source,
        fieldErrors: s.fieldErrors,
        decisionRoutes: s.decisionRoutes,
      };
      const after = { ...next, fieldErrors };
      set({
        ...after,
        revision: s.revision + 1,
        saveState: 'pending',
        ...recordStep(
          historyOf(s),
          before,
          after,
          { label: `apply GitHub preset to ${preview.triggerId}` },
          performance.now(),
        ),
      });
      return undefined;
    },

    renameNode: (nodeId, nextId) => {
      const s = get();
      const def = s.definition;
      if (!def) return undefined;
      if (isProtectedVoiceNode(def, s.systemChat, nodeId)) {
        refuseConnection(VOICE_STEP_MESSAGE);
        return VOICE_STEP_MESSAGE;
      }
      // The exact current draft: the id, its edge ends and the references the domain understands
      // change together, or nothing changes.
      const result = renameLoopNode(def, nodeId, nextId);
      if (result.kind === 'unchanged') return undefined;
      if (result.kind !== 'renamed') return renameRefusal(result.kind, nodeId, nextId);
      const renamed = { from: nodeId, to: nextId };
      const { definition, decisionRoutes } = decisionRouteEdges(
        result.definition,
        s.decisionRoutes,
        { source: def, renamed },
      );
      // Unparsed field text follows the node to its new id; other forms' text stays as typed.
      const { [`node:${nodeId}`]: moved, ...otherErrors } = s.fieldErrors;
      const fieldErrors = moved ? { ...otherErrors, [`node:${nextId}`]: moved } : s.fieldErrors;
      // Forms holding a repaired source take it in place or remount with it, so a field still
      // showing the old text cannot write it back. The renamed node's own count moves with it.
      const { [`node:${nodeId}`]: ownEpoch, ...formEpochs } = s.formEpochs as Record<
        string,
        number
      >;
      if (ownEpoch !== undefined) formEpochs[`node:${nextId}`] = ownEpoch;
      const bump = (scope: string) => (formEpochs[scope] = (formEpochs[scope] ?? 0) + 1);
      result.definition.nodes.forEach((node, index) => {
        if (node.config !== def.nodes[index]?.config) bump(`node:${node.id}`);
      });
      if (result.definition.settings !== def.settings) bump('settings');
      const before = {
        definition: def,
        fieldErrors: s.fieldErrors,
        decisionRoutes: s.decisionRoutes,
      };
      const after = { definition, fieldErrors, decisionRoutes };
      // One write: autosave, the device mirror and every subscriber see the whole rename at once.
      set({
        ...after,
        revision: s.revision + 1,
        saveState: 'pending',
        selectedNodeId: s.selectedNodeId === nodeId ? nextId : s.selectedNodeId,
        nodeFocus:
          s.nodeFocus?.nodeId === nodeId ? { ...s.nodeFocus, nodeId: nextId } : s.nodeFocus,
        formEpochs,
        renameReport: {
          occurrence: createNoticeOccurrence(),
          from: nodeId,
          to: nextId,
          connections: result.repairedConnections,
          references: result.repairedSources,
          warnings: result.warnings,
          definition,
        },
        ...recordStep(
          historyOf(s),
          before,
          after,
          { label: `rename ${nodeId} to ${nextId}`, renamed },
          performance.now(),
        ),
      });
      return undefined;
    },

    dismissRenameReport: () => set({ renameReport: undefined }),

    // A drag ends in one move; a run of arrow-key nudges of one node merges into one step.
    moveNode: (nodeId, position) =>
      edit(
        (d) => ({
          ...d,
          nodes: d.nodes.map((n) => (n.id === nodeId ? { ...n, ui: position } : n)),
        }),
        { label: `move ${nodeId}`, coalesceKey: `move:${nodeId}` },
      ),

    spaceCards: (measured = new Map()) => {
      const s = get();
      const def = s.definition;
      if (!def || !spaceCardsEligible(def)) return 'ineligible';
      const definition = withSpacedPositions(
        def,
        spacedPositions(def, heightsByIndex(def.nodes, measured)),
      );
      // Not `edit`: its decision-route pass may rewrite edges, and this edit only moves cards. The
      // routes table, held input, selection, the dialog and the save and conflict state stay.
      const { fieldErrors, decisionRoutes } = s;
      set({
        definition,
        revision: s.revision + 1,
        saveState: 'pending',
        ...recordStep(
          historyOf(s),
          { definition: def, fieldErrors, decisionRoutes },
          { definition, fieldErrors, decisionRoutes },
          { label: 'space cards' },
          performance.now(),
        ),
      });
      return 'applied';
    },

    removeNode: (nodeId) => {
      const state = get();
      if (state.definition && isProtectedVoiceNode(state.definition, state.systemChat, nodeId)) {
        refuseConnection(VOICE_STEP_MESSAGE);
        return;
      }
      edit(
        (d) => ({
          ...d,
          nodes: d.nodes.filter((n) => n.id !== nodeId),
          edges: d.edges.filter((e) => e.from.node !== nodeId && e.to.node !== nodeId),
        }),
        { label: `delete ${nodeId}` },
      );
      // Its unparsed field text goes with it (part of the same step, so undo brings it back).
      set((s) => {
        const { [`node:${nodeId}`]: removed, ...fieldErrors } = s.fieldErrors;
        return {
          ...(removed ? { fieldErrors } : {}),
          ...(s.selectedNodeId === nodeId
            ? { selectedNodeId: undefined, nodeDialogOpen: false }
            : {}),
        };
      });
    },

    refuseConnection,

    connect: (connection) => {
      const def = get().definition;
      if (!def) return 'no loop loaded';
      if (
        get().systemChat &&
        hasChatVoiceSteps(def) &&
        (['chat-input', 'chat-normalize'].includes(connection.source) ||
          (connection.source === 'chat-normalize-check' && connection.sourceHandle !== 'valid') ||
          ['chat-normalize', 'chat-normalize-check', 'chat-normalize-invalid'].includes(
            connection.target,
          ))
      ) {
        refuseConnection(VOICE_STEP_MESSAGE);
        return VOICE_STEP_MESSAGE;
      }
      const problem = connectionProblem(def, connection);
      if (problem) {
        refuseConnection(problem);
        return problem;
      }
      set({ connectionError: problem ?? undefined });
      const port = connection.sourceHandle ?? 'out';
      const edge: EdgeInput = {
        id: nextEdgeId(def),
        from: { node: connection.source, port },
        to: { node: connection.target, port: 'in' },
      };
      edit(
        (d) => ({
          ...d,
          edges: [...d.edges, edge],
        }),
        { label: `connect ${edgeName(edge)}` },
      );
      return null;
    },

    removeEdge: (edgeId) => {
      const state = get();
      const def = state.definition;
      if (!def) return;
      const refusal = edgeRemovalRefusal(def, state.systemChat, edgeId);
      if (refusal) {
        refuseConnection(refusal);
        return;
      }
      // Exactly one stored edge holds the id (an absent id changes nothing and says nothing):
      // remove that record alone.
      const edge = onlyEdge(def, edgeId);
      if (!edge) return;
      edit(
        (d) => ({
          ...d,
          edges: d.edges.filter((e) => e !== edge),
        }),
        { label: `remove edge ${edgeName(edge)}` },
      );
    },

    setEdgeRoute: (edgeId, route, coalesceKey) => {
      if (route !== undefined && !EdgeRouteSchema.safeParse(route).success) return;
      const def = get().definition;
      if (!def) return;
      // An id more than one stored edge holds names no single route: refuse, changing nothing but
      // the notice (#481), as `removeEdge` does.
      const refusal = edgeRouteRefusal(def, edgeId);
      if (refusal) {
        refuseConnection(refusal);
        return;
      }
      const edge = onlyEdge(def, edgeId);
      if (!edge) return;
      edit(
        (d) => ({
          ...d,
          edges: d.edges.map((e) => {
            if (e !== edge) return e;
            const { ui: _previous, ...rest } = e;
            return route ? { ...rest, ui: { route: [...route] } } : rest;
          }),
        }),
        route
          ? { label: `reroute ${edgeName(edge)}`, coalesceKey: coalesceKey ?? `route:${edgeId}` }
          : { label: `reset route of ${edgeName(edge)}`, coalesceKey },
      );
    },

    updateMeta: (changes) =>
      edit(
        (d) => {
          const next = { ...d, ...(changes.name !== undefined ? { name: changes.name } : {}) };
          if (changes.description === undefined) return next;
          if (changes.description === '') {
            const { description: _removed, ...rest } = next;
            return rest;
          }
          return { ...next, description: changes.description };
        },
        changes.description === undefined
          ? { label: 'edit loop name', coalesceKey: 'meta:name' }
          : changes.name === undefined
            ? { label: 'edit loop description', coalesceKey: 'meta:description' }
            : { label: 'edit loop name and description', coalesceKey: 'meta' },
      ),

    updateSettings: (settings, change) =>
      edit(
        (d) => ({ ...d, settings: settings as LoopDefinitionInput['settings'] }),
        formStep('edit loop settings', 'settings', change),
      ),

    updateVariables: (variables, change) =>
      edit(
        (d) => ({ ...d, variables: variables as LoopDefinitionInput['variables'] }),
        formStep('edit variables', 'variables', change),
      ),

    setSaveState: (saveState, message, revision, acknowledged, occurrence) =>
      set((s) => {
        const condition =
          saveState === 'invalid' || saveState === 'offline' ? saveState : undefined;
        // An edit/debounce/request does not establish recovery. Keep the closed occurrence
        // across those gaps, regardless of message wording or the device mirror's progress.
        // A different settled condition or a successful save ends it; load/reset also clear it.
        const transient = saveState === 'pending' || saveState === 'saving';
        return {
          saveState,
          saveMessage: message,
          saveRefusal: undefined,
          savedRevision: revision ?? s.savedRevision,
          ...(acknowledged ? { acknowledged } : {}),
          ...(condition
            ? {
                saveNoticeCondition: condition,
                saveOccurrence:
                  occurrence ??
                  (s.saveNoticeCondition === condition ? s.saveOccurrence : undefined) ??
                  createNoticeOccurrence(),
              }
            : saveState === 'error'
              ? {
                  saveNoticeCondition: undefined,
                  saveOccurrence: occurrence ?? createNoticeOccurrence(),
                }
              : transient
                ? {}
                : { saveNoticeCondition: undefined, saveOccurrence: undefined }),
        };
      }),

    refuseSave: (message, refusal) =>
      set({
        saveState: 'error',
        saveMessage: message,
        saveRefusal: refusal,
        saveNoticeCondition: undefined,
        saveOccurrence: createNoticeOccurrence(),
      }),

    setBaseToken: (baseToken) => set({ baseToken }),

    setDeviceRevision: (revision) =>
      set((s) => ({ deviceRevision: Math.max(revision, s.deviceRevision ?? revision) })),

    setConflict: (conflict) =>
      set({ conflict, conflictOccurrence: conflict ? createNoticeOccurrence() : undefined }),

    // Busy/settled metadata belongs to the same refusal. Only an accepted new refusal creates
    // another handle, even if it refused the same name with the same explanation.
    setNameConflict: (nameConflict, sameRefusal = false) =>
      set((s) => ({
        nameConflict,
        nameConflictOccurrence: nameConflict
          ? sameRefusal
            ? s.nameConflictOccurrence
            : createNoticeOccurrence()
          : undefined,
      })),

    setFieldError: (scope, path, error, reason, change) => {
      const s = get();
      const previous = s.fieldErrors[scope]?.[path];
      if (
        previous?.message === error?.message &&
        previous?.text === error?.text &&
        previous?.input === error?.input
      )
        return;
      const { [path]: _previous, ...others } = s.fieldErrors[scope] ?? {};
      const scoped = error ? { ...others, [path]: error } : others;
      const { [scope]: _scope, ...rest } = s.fieldErrors;
      const fieldErrors = Object.keys(scoped).length > 0 ? { ...rest, [scope]: scoped } : rest;
      const { definition } = s;
      // Parent validation can refresh the message/classification of the same held document.
      // That feedback is not an authored edit and must not add steps or erase redo on remount.
      const messageOnly =
        previous !== undefined && error !== undefined && previous.text === error.text;
      set({
        fieldErrors,
        ...(definition && !messageOnly
          ? recordStep(
              historyOf(s),
              { definition, fieldErrors: s.fieldErrors, decisionRoutes: s.decisionRoutes },
              { definition, fieldErrors, decisionRoutes: s.decisionRoutes },
              fieldErrorStep(scope, path, reason, change),
              performance.now(),
            )
          : {}),
      });
    },

    undo: () => travelTo('undo'),

    redo: () => travelTo('redo'),

    closeStep: () => set({ openStep: undefined }),
  };
});
