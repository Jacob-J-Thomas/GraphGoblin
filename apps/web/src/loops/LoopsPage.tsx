import { GraphGoblinApiError, loops } from '@graphgoblin/api-client';
import type { ChatDevice } from '@graphgoblin/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from 'react';
import { Link, useNavigate } from 'react-router';
import { useOwnerChatClient } from '../app/useOwnerChatClient.js';
import { useApi } from '../api/context.js';
import { keys, useCreateTemplateDraft, useLoops, useTemplates } from '../api/queries.js';
import { Icon } from '../components/icons/index.js';
import { Page, PageHeader } from '../components/layout/index.js';
import {
  focusById,
  LoopNameRetryForm,
  LoopNameTakenHelp,
  refusedNow,
} from '../components/loop-name-conflict.js';
import { ErrorState, QueryState, RunStatusBadge } from '../components/status.js';
import { TemplateGallery } from './TemplateGallery.js';
import {
  Badge,
  Button,
  Card,
  ConfirmAction,
  buttonStyles,
  createNoticeOccurrence,
  FIELD_ROW,
  FieldGroup,
  FilePicker,
  HelpText,
  Input,
  Label,
  Notice,
  RequiredNote,
  Table,
  Td,
  Th,
  type NoticeOccurrence,
} from '../components/ui/index.js';
import { clearLocalDraft } from '../drafts/local-drafts.js';
import { newLoopDefinition } from '../editor/model.js';
import {
  importedLoopName,
  LOOP_NAME_RULE,
  loopNameConflict,
  type LoopNameConflict,
} from '../lib/loop-names.js';
import {
  cn,
  downloadJson,
  errorMessage,
  fileSlug,
  formatDateTime,
  isOfflineError,
  parseJson,
  problemIssues,
} from '../lib/utils.js';

function PublishState({ loop }: { loop: ListedLoop }) {
  if (!loop.currentVersionId) return <Badge>draft only</Badge>;
  if (loop.draftVersionId) return <Badge tone="warn">published, unpublished changes</Badge>;
  return <Badge tone="good">published</Badge>;
}

function CreateLoop() {
  const client = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  // The API's name refusal, kept while the field still holds the refused name (#209).
  const [conflict, setConflict] = useState<LoopNameConflict>();
  const [failureOccurrence, setFailureOccurrence] = useState<NoticeOccurrence>();
  const create = useMutation({
    mutationFn: (loopName: string) => loops.create(client, newLoopDefinition(loopName) as never),
    onMutate: () => setConflict(undefined),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: keys.loops });
      void navigate(`/loops/${created.loop.id}/edit`);
    },
    onError: (error, loopName) => {
      setConflict(loopNameConflict(error, loopName));
      setFailureOccurrence(createNoticeOccurrence());
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) create.mutate(name.trim());
  };
  const taken = conflict !== undefined && refusedNow(conflict, name);
  const failed = create.isError && conflict === undefined;
  return (
    <form
      onSubmit={submit}
      // The form sits beside Import in a wrapping row; on its own line it takes the whole width.
      className={cn(FIELD_ROW, 'items-end max-sm:w-full')}
      aria-label="Create loop"
    >
      <RequiredNote className="basis-full" />
      <FieldGroup className="w-[300px]">
        <Label htmlFor="new-loop-name" required>
          New loop name
        </Label>
        <Input
          id="new-loop-name"
          value={name}
          aria-required
          aria-invalid={failed || taken || undefined}
          aria-describedby={taken ? 'new-loop-taken' : failed ? 'new-loop-error' : undefined}
          onChange={(e) => setName(e.target.value)}
          placeholder="nightly-triage"
        />
      </FieldGroup>
      <Button type="submit" disabled={!name.trim() || create.isPending}>
        Create
      </Button>
      {failed && failureOccurrence ? (
        <>
          <Notice
            occurrence={failureOccurrence}
            kind="error"
            title="Could not create loop"
            className="basis-full"
          >
            <span className="sr-only">{errorMessage(create.error)}</span>
          </Notice>
          {/* Closing the summary never clears invalidity or the field's non-live reason. */}
          <HelpText id="new-loop-error" tone="bad" className="basis-full">
            {errorMessage(create.error)}
          </HelpText>
        </>
      ) : null}
      {taken && failureOccurrence ? (
        <>
          <Notice
            occurrence={failureOccurrence}
            kind="warning"
            title="Loop name is already in use"
            className="basis-full"
          >
            {/* The field keeps the visible explanation and suggestion; only the notice speaks. */}
            <span className="sr-only">
              {`Another loop already has the name “${conflict.name?.trim()}”.`} {LOOP_NAME_RULE}
            </span>
          </Notice>
          <LoopNameTakenHelp
            id="new-loop-taken"
            className="basis-full"
            conflict={conflict}
            live={false}
            onUseSuggestion={(suggested) => {
              // Replace the text only; Create stays the user's deliberate next attempt.
              setName(suggested);
              focusById('new-loop-name');
            }}
          />
        </>
      ) : null}
    </form>
  );
}

/**
 * One choice of a file in the import picker (#209). The newest choice owns the import's result and
 * its retry panel; the picker stays enabled, and a newer choice or Cancel ends the current one.
 * Whatever an ended choice still has under way (its file read, its request, its retry) then changes
 * neither: an unread file is not sent, and a late answer only refreshes the loop list, since the
 * import may have been created. `key` keeps one retry form per choice.
 */
interface ImportSelection {
  readonly key: number;
}

interface ImportMessage {
  occurrence: NoticeOccurrence;
  kind: 'report' | 'warning' | 'error';
  text: string;
  issues?: string[];
  /** A successful import remains reachable after its report or validation summary closes. */
  created?: { id: string; name: string };
  uncertain?: boolean;
}

/** An import the API refused for its name, kept until the user retries under another or cancels. */
interface HeldImport {
  selection: ImportSelection;
  fileName: string;
  /** The parsed upload, sent unchanged on every retry; the chosen name travels in the query. */
  document: Record<string, unknown>;
  /** The first refusal, of the name the document itself carries. */
  original: LoopNameConflict;
  /** The latest refusal, which may be of a retried name. */
  latest: LoopNameConflict;
  /** The initial name review owns its warning across field edits, retries and list polls. */
  occurrence: NoticeOccurrence;
  /** An uncertain attempt remains relevant even during a retry or a later name refusal. */
  uncertain?: boolean;
  /** Any other failure of the last retry; closing its notice leaves this evidence intact. */
  error?: { text: string; uncertain: boolean; occurrence: NoticeOccurrence } | undefined;
}

/** A failure after which the request may still have reached the API (no answer, or a 5xx). */
function mayHaveCommitted(error: unknown): boolean {
  return !(error instanceof GraphGoblinApiError) || isOfflineError(error) || error.status >= 500;
}

const IMPORT_UNCERTAIN =
  'The request may have created the import; check the loop list before trying again.';

function ImportLoop() {
  const client = useApi();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<ImportMessage>();
  const [held, setHeld] = useState<HeldImport>();
  // The current choice (`ImportSelection`), and the one whose retry is being sent, read at once
  // rather than at the next render so neither a late answer nor a second activation slips by.
  const choicesRef = useRef(0);
  const currentRef = useRef<ImportSelection | undefined>(undefined);
  const retryingRef = useRef<ImportSelection | undefined>(undefined);
  const importLoop = useMutation({
    mutationFn: ({
      document,
      name,
    }: {
      selection: ImportSelection;
      fileName: string;
      document: Record<string, unknown>;
      name?: string;
    }) => loops.import(client, document, name === undefined ? undefined : { name }),
    onSuccess: (created, { selection }) => {
      void queryClient.invalidateQueries({ queryKey: keys.loops });
      if (currentRef.current !== selection) return;
      setHeld(undefined);
      setMessage({
        occurrence: createNoticeOccurrence(),
        kind: created.issues.some((issue) => issue.severity === 'error')
          ? 'error'
          : created.issues.length > 0
            ? 'warning'
            : 'report',
        text: `Imported "${created.loop.name}".`,
        issues: created.issues.map((i) => `${i.code}: ${i.message}`),
        created: { id: created.loop.id, name: created.loop.name },
      });
    },
    onError: (error, { selection, fileName, document, name }) => {
      const refused = loopNameConflict(error, name ?? importedLoopName(document));
      // The list refresh shows the loop that holds the name, or an import that committed without
      // an answer, whether or not this choice is still the current one.
      if (refused || name !== undefined || mayHaveCommitted(error))
        void queryClient.invalidateQueries({ queryKey: keys.loops });
      if (currentRef.current !== selection) return;
      if (name !== undefined) {
        // A retry: keep the held document and say why this attempt failed too.
        const occurrence = createNoticeOccurrence();
        const uncertain = mayHaveCommitted(error);
        setHeld((now) =>
          now?.selection !== selection
            ? now
            : refused
              ? { ...now, latest: refused, error: undefined }
              : {
                  ...now,
                  uncertain: now.uncertain || uncertain,
                  error: { text: errorMessage(error), uncertain, occurrence },
                },
        );
        return;
      }
      if (refused) {
        setHeld({
          selection,
          fileName,
          document,
          original: refused,
          latest: refused,
          occurrence: createNoticeOccurrence(),
        });
        return;
      }
      setMessage({
        occurrence: createNoticeOccurrence(),
        kind: 'error',
        text: errorMessage(error),
        issues: problemIssues(error),
        uncertain: mayHaveCommitted(error),
      });
    },
    onSettled: (_created, _error, { selection, name }) => {
      if (name !== undefined && retryingRef.current === selection) retryingRef.current = undefined;
    },
  });
  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    // A new choice starts over: the last result no longer describes the picker.
    const selection: ImportSelection = { key: (choicesRef.current += 1) };
    currentRef.current = selection;
    setMessage(undefined);
    setHeld(undefined);
    let text: string;
    try {
      // File.text() consumes a leading BOM. Preserve it so only parseJson removes one.
      const bytes = await file.arrayBuffer();
      text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    } catch {
      if (currentRef.current === selection)
        setMessage({
          occurrence: createNoticeOccurrence(),
          kind: 'error',
          text: `${file.name} could not be read.`,
        });
      return;
    }
    // Another file was chosen while this one was read: only that one is sent.
    if (currentRef.current !== selection) return;
    const parsed = parseJson(text);
    if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null) {
      setMessage({
        occurrence: createNoticeOccurrence(),
        kind: 'error',
        text: `${file.name} is not a JSON document.`,
      });
      return;
    }
    importLoop.mutate({
      selection,
      fileName: file.name,
      document: parsed.value as Record<string, unknown>,
    });
  };
  const failed = message !== undefined && message.created === undefined;
  const retryPending =
    held !== undefined && importLoop.isPending && importLoop.variables.selection === held.selection;
  const heldDescription = held
    ? [
        'import-name-conflict-text',
        held.error ? 'import-retry-error' : undefined,
        held.uncertain ? 'import-retry-uncertain' : undefined,
      ]
        .filter(Boolean)
        .join(' ')
    : undefined;
  return (
    <>
      <FieldGroup>
        <Label htmlFor="import-loop">Import an exported loop (JSON)</Label>
        {/* A refused file describes the picker and marks it invalid until the next choice. */}
        <FilePicker
          id="import-loop"
          accept="application/json,.json"
          aria-invalid={failed || undefined}
          aria-describedby={
            failed
              ? cn('import-loop-result', message.uncertain && 'import-loop-uncertain')
              : heldDescription
          }
          onChange={(e) => void onFile(e)}
        />
        {message ? (
          <>
            <Notice
              {...(message.kind === 'report'
                ? ({ kind: 'report', tone: 'good' } as const)
                : { kind: message.kind })}
              occurrence={message.occurrence}
              title={failed ? 'Could not import loop' : message.text}
            >
              {failed ? (
                <span className="sr-only">
                  {message.text} {message.issues?.join(' ')}
                </span>
              ) : message.issues && message.issues.length > 0 ? (
                <ul className="list-disc pl-4 text-xs">
                  {message.issues.map((issue, i) => (
                    <li key={i}>{issue}</li>
                  ))}
                </ul>
              ) : null}
            </Notice>
            {failed ? (
              // Non-live field detail, still linked and available when the summary goes.
              <div id="import-loop-result">
                <HelpText tone="bad">{message.text}</HelpText>
                {message.issues && message.issues.length > 0 ? (
                  <ul className="list-disc pl-4 text-xs">
                    {message.issues.map((issue, i) => (
                      <li key={i}>{issue}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            {message.uncertain ? (
              <p id="import-loop-uncertain" className="text-sm text-muted">
                {IMPORT_UNCERTAIN}
              </p>
            ) : null}
            {message.created ? (
              <Link
                className="justify-self-start text-sm underline"
                to={`/loops/${encodeURIComponent(message.created.id)}/edit`}
              >
                Open imported loop “{message.created.name}”
              </Link>
            ) : null}
          </>
        ) : null}
      </FieldGroup>
      {held ? (
        // Its own full-width line, so the taller panel never pushes the Create form down.
        <section aria-label="Import under another name" className="grid min-w-0 basis-full gap-3">
          <Notice
            occurrence={held.occurrence}
            kind="warning"
            title={`${held.fileName} was not imported`}
          >
            {held.original.name === undefined
              ? 'Another loop already has the name this file uses.'
              : `Another loop already has the name “${held.original.name.trim()}”.`}
          </Notice>
          {/* The review and its guidance outlive the optional warning of the original refusal. */}
          <p id="import-name-conflict-text" className="text-sm text-muted">
            {held.fileName} was not imported under its original name. {LOOP_NAME_RULE} Import it as
            a separate loop under another name, or cancel. Neither the file nor the existing loop is
            changed.
          </p>
          <LoopNameRetryForm
            // One form per choice: the typed name stays across this upload's retries only.
            key={held.selection.key}
            label="Name for the imported loop"
            submitLabel="Import as new loop"
            pendingLabel="Importing…"
            initialName={held.original.suggestedName ?? held.original.name ?? ''}
            conflict={held.latest}
            liveConflict={held.latest !== held.original}
            pending={retryPending}
            describedBy={heldDescription ?? 'import-name-conflict-text'}
            onSubmit={(name) => {
              // One retry at a time, even when activated twice before the next render.
              if (retryingRef.current === held.selection) return;
              retryingRef.current = held.selection;
              // Starting another request is not evidence that the last uncertain one recovered.
              importLoop.mutate({
                selection: held.selection,
                fileName: held.fileName,
                document: held.document,
                name,
              });
            }}
            onCancel={() => {
              // Ends this choice: nothing it still has under way brings the panel back.
              currentRef.current = undefined;
              setHeld(undefined);
              focusById('import-loop');
            }}
          />
          {held.error ? (
            <>
              {!retryPending ? (
                <Notice
                  occurrence={held.error.occurrence}
                  kind="error"
                  title={
                    held.error.uncertain
                      ? 'The import result is uncertain'
                      : 'The import was not completed'
                  }
                >
                  <span className="sr-only">{held.error.text}</span>
                </Notice>
              ) : null}
              <HelpText id="import-retry-error" tone="bad">
                {held.error.text}
              </HelpText>
            </>
          ) : null}
          {held.uncertain ? (
            <p id="import-retry-uncertain" className="text-sm text-muted">
              {IMPORT_UNCERTAIN}
            </p>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

interface LoopExportState {
  pending: boolean;
  failure?: { occurrence: NoticeOccurrence; text: string; name: string };
}

/**
 * The page owns each export attempt, outside the table a failed list poll may temporarily remove.
 * A closed failure, an in-flight guard and an explicit retry therefore survive that absence.
 */
function useLoopExports() {
  const client = useApi();
  const exportingRef = useRef(new Set<string>());
  const [states, setStates] = useState<Record<string, LoopExportState>>({});
  const exportLoop = useMutation({
    mutationFn: (loop: ListedLoop) =>
      loops.export(client, loop.id, { draft: !loop.currentVersionId }),
    onSuccess: (document, loop) => {
      downloadJson(`${fileSlug(loop.name)}.graphgoblin.json`, document);
      setStates((current) => ({ ...current, [loop.id]: { pending: true } }));
    },
    onError: (error, loop) => {
      const failure = {
        occurrence: createNoticeOccurrence(),
        text: errorMessage(error),
        name: loop.name,
      };
      setStates((current) => ({ ...current, [loop.id]: { pending: true, failure } }));
    },
    onSettled: (_document, _error, loop) => {
      exportingRef.current.delete(loop.id);
      setStates((current) => ({
        ...current,
        [loop.id]: { ...current[loop.id], pending: false },
      }));
    },
  });
  return {
    states,
    start: (loop: ListedLoop) => {
      if (exportingRef.current.has(loop.id)) return;
      exportingRef.current.add(loop.id);
      setStates((current) => ({
        ...current,
        [loop.id]: { ...current[loop.id], pending: true },
      }));
      exportLoop.mutate(loop);
    },
  };
}

function LoopActions({
  loop,
  runCount,
  exportState,
  onExport,
}: {
  loop: ListedLoop;
  runCount: number;
  exportState: LoopExportState | undefined;
  onExport: (loop: ListedLoop) => void;
}) {
  const client = useApi();
  const queryClient = useQueryClient();
  const exporting = exportState?.pending ?? false;
  return (
    <div className="relative flex flex-col items-end gap-2 max-lg:items-start max-lg:pt-2">
      <div className="flex items-center justify-end gap-2 max-lg:flex-wrap max-lg:justify-start">
        <Link
          to={`/loops/${loop.id}/edit`}
          className={buttonStyles({ variant: 'outline', size: 'sm' })}
          aria-label={`Edit ${loop.name}`}
        >
          <Icon name="edit" />
          Edit
        </Link>
        <Button
          size="sm"
          variant="outline"
          aria-disabled={exporting}
          aria-busy={exporting}
          onClick={() => onExport(loop)}
          aria-label={`Export ${loop.name}`}
        >
          <Icon name="export" />
          {exporting ? 'Exporting…' : 'Export'}
        </Button>
        {/* The action's actual in-flight progress, not a notice (#626). */}
        <span role="status" className="sr-only">
          {exporting ? `Exporting ${loop.name}…` : ''}
        </span>
        {!loop.system ? (
          <ConfirmAction
            name={loop.name}
            returnFocusTo="loops-heading"
            consequences={
              <p>
                The loop, all its versions, its triggers and all its runs
                {` (${runCount})`} will be deleted, including run history and artifact references.
                Loops using it as a subloop will no longer be able to start it. Cancel active runs
                first.
              </p>
            }
            onConfirm={async () => {
              await loops.remove(client, loop.id);
              await clearLocalDraft(loop.id);
              await queryClient.invalidateQueries({ queryKey: keys.loops });
              await queryClient.invalidateQueries({ queryKey: ['runs'] });
            }}
          />
        ) : null}
      </div>
      {!exporting && exportState?.failure ? (
        <Notice
          occurrence={exportState.failure.occurrence}
          kind="error"
          title={`Could not export “${exportState.failure.name}”.`}
        >
          {exportState.failure.text}
        </Notice>
      ) : null}
    </div>
  );
}

type ListedLoop = NonNullable<ReturnType<typeof useLoops>['data']>[number];
function LoopTable({
  items,
  devices,
  exports,
  system = false,
}: {
  items: ListedLoop[];
  devices: ChatDevice[] | undefined;
  exports: ReturnType<typeof useLoopExports>;
  system?: boolean;
}) {
  return (
    <Card title={system ? 'System loops' : 'Your loops'} flush>
      {system ? (
        <p className="border-b border-default px-5 py-3 text-sm text-muted">
          GraphGoblin keeps one chat loop for this gateway and one for each paired device, including
          revoked ones. Change the steps between the chat trigger and its exits.
        </p>
      ) : null}
      {/* Rows stack below 1024 px; the update time sits under the name, so the name
                  column keeps room for itself at 1024 px. */}
      <Table stack="lg">
        <thead>
          <tr>
            <Th>Name</Th>
            <Th>State</Th>
            <Th>Last run</Th>
            <Th className="w-px text-right">Actions</Th>
          </tr>
        </thead>
        <tbody>
          {items.map((loop) => {
            const run = loop.latestRun;
            return (
              <tr key={loop.id}>
                <Td className="min-w-56 wrap-anywhere">
                  <Link
                    to={`/loops/${loop.id}/edit`}
                    className="touch-target text-[15px] font-semibold text-default no-underline hover:underline"
                  >
                    {loop.name}
                  </Link>
                  {loop.description ? (
                    <p className="mt-0.5 text-sm text-muted">{loop.description}</p>
                  ) : null}
                  {loop.system ? (
                    <p className="mt-1 text-sm text-muted">
                      Answers{' '}
                      <Link
                        className="touch-target"
                        to={
                          loop.system.audience.kind === 'gateway'
                            ? '/chat'
                            : `/chat/devices#device-${loop.system.audience.deviceId}`
                        }
                      >
                        {loop.system.audience.kind === 'gateway'
                          ? 'Chat on this gateway'
                          : (devices?.find(
                              (device) =>
                                loop.system?.audience.kind === 'device' &&
                                device.id === loop.system.audience.deviceId,
                            )?.label ?? 'paired device')}
                      </Link>
                      {devices?.some(
                        (device) =>
                          loop.system?.audience.kind === 'device' &&
                          device.id === loop.system.audience.deviceId &&
                          device.revokedAt,
                      )
                        ? ' · Revoked device'
                        : ''}
                    </p>
                  ) : null}
                  <p className="mt-1 text-xs text-subtle">
                    Updated <time dateTime={loop.updatedAt}>{formatDateTime(loop.updatedAt)}</time>
                  </p>
                </Td>
                <Td label="State">
                  <PublishState loop={loop} />
                </Td>
                <Td label="Last run">
                  {run ? (
                    <Link to={`/runs/${run.id}`} className="touch-target inline-flex w-fit">
                      <RunStatusBadge status={run.status} />
                    </Link>
                  ) : (
                    <div className="text-sm text-muted">
                      <span>{loop.runCount === 0 ? 'never run' : 'latest run unavailable'}</span>
                      {loop.runCount > 0 ? <p>Check run history diagnostics.</p> : null}
                    </div>
                  )}
                </Td>
                <Td>
                  <LoopActions
                    loop={loop}
                    runCount={loop.runCount}
                    exportState={exports.states[loop.id]}
                    onExport={exports.start}
                  />
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </Card>
  );
}

type Catalogue = NonNullable<ReturnType<typeof useTemplates>['data']>;

/** The public guide to connecting an agent to GraphGoblin over MCP (#260). */
const MCP_GUIDE_URL =
  'https://github.com/Jacob-J-Thomas/GraphGoblin/blob/main/docs/guide/05-mcp-and-codex-plugin.md';

/** The gallery's opener: a recovered catalogue returns focus there when it left with Retry. */
const TEMPLATE_OPENER_ID = 'template-gallery-opener';

/**
 * The first-run card (#260), shown only once the loop list has loaded with no loop of the owner's
 * own. Asking an agent to design a loop over GraphGoblin MCP comes first; templates, Create and
 * Import follow. It says how to connect an agent, never that one is connected.
 */
function FirstLoopGuide({ systemOnly }: { systemOnly: boolean }) {
  return (
    <Card title="Start your first loop">
      <div className="grid justify-items-start gap-3 text-sm">
        <p className="text-muted">
          {systemOnly
            ? 'You have no loops of your own yet. System loops are listed below.'
            : 'You have no loops yet.'}
        </p>
        <p>
          <strong>Ask your agent to build one.</strong> Connect your coding agent to GraphGoblin
          with MCP, then ask it to design a loop for your task. It saves an unpublished draft, which
          appears on this page.
        </p>
        <a className={buttonStyles({})} href={MCP_GUIDE_URL}>
          Read the MCP guide
        </a>
        <p className="text-muted">
          Or start below: choose New from template, create a loop by name, or import an export.
        </p>
      </div>
    </Card>
  );
}

/** An explicit retry: its number, the error count it started from, and the failure then shown. */
interface CatalogueRetry {
  attempt: number;
  from: number;
  shown: number;
}

/**
 * The template catalogue's own states (#260): loading, loaded and failed. A loaded catalogue stays
 * through a failed refresh, with the gallery and any review in it. A failed load keeps a line and
 * Retry beside its notice, so closing the notice leaves the way back. Retry asks for the catalogue
 * alone; typed names, drafts and the loop list stay. A re-read without data passes through
 * pending, so the last failure is held while one runs, whether Retry, a reconnect or a refocus
 * started it: Retry stays mounted, busy and focused, and the notice stays as it was. Each explicit
 * retry that fails is a new failure, shown and said once even in the same words (#626); a
 * background re-read that fails the same way is the same failure (see ErrorState). A load ends the
 * hold. While the loop list's Offline warning shows (`listOffline`), it speaks for an offline
 * catalogue too, until a retry fails.
 */
function TemplateCatalogue({
  query,
  listOffline,
  children,
}: {
  query: ReturnType<typeof useTemplates>;
  listOffline: boolean;
  children: (templates: Catalogue) => ReactNode;
}) {
  // One retry at a time, even when activated twice before the next render.
  const retryingRef = useRef(false);
  const focusOpenerRef = useRef(false);
  const [retry, setRetry] = useState<CatalogueRetry>();
  // The last failure without data, held while a re-read passes through pending (#260).
  const [held, setHeld] = useState<{ error: unknown }>();
  const loaded = query.isSuccess;
  useLayoutEffect(() => {
    if (!loaded || !focusOpenerRef.current) return;
    focusOpenerRef.current = false;
    // Only focus that left with the Retry button moves; a deliberate move elsewhere stays.
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) focusById(TEMPLATE_OPENER_ID);
  }, [loaded]);
  if (query.isError && query.data === undefined && held?.error !== query.error) {
    setHeld({ error: query.error });
  } else if (loaded && (held !== undefined || retry !== undefined)) {
    // A load ends the failure: neither its hold nor its retry count outlives it.
    setHeld(undefined);
    setRetry(undefined);
  }
  // A re-read without data passes through pending: the failure it follows stays until it settles.
  const failed =
    query.data === undefined && (query.isError || (query.isPending && held !== undefined));
  if (!failed)
    return (
      <QueryState query={query} what="Templates" keepDataOnError>
        {children}
      </QueryState>
    );
  const error = query.isError ? query.error : held?.error;
  // While the loop list's Offline warning shows, it speaks for an offline catalogue too.
  const quiet = listOffline && isOfflineError(error);
  // The notice shown stays while a retry runs, and is replaced once, by that retry's failure.
  const failure =
    retry === undefined ? 0 : query.errorUpdateCount > retry.from ? retry.attempt : retry.shown;
  const busy = query.fetchStatus !== 'idle';
  return (
    <div className="grid gap-3">
      {!quiet || failure > 0 ? <ErrorState key={failure} error={error} what="Templates" /> : null}
      {/* The failure's lasting words: they describe Retry and outlast the notice. */}
      <p id="template-catalogue-failed" className="text-sm text-muted">
        Templates did not load.
      </p>
      <Button
        variant="outline"
        className="justify-self-start"
        aria-label="Retry loading templates"
        aria-describedby="template-catalogue-failed"
        aria-disabled={busy}
        aria-busy={busy}
        onClick={() => {
          if (retryingRef.current || busy) return;
          retryingRef.current = true;
          focusOpenerRef.current = true;
          setRetry({
            attempt: (retry?.attempt ?? 0) + 1,
            from: query.errorUpdateCount,
            shown: failure,
          });
          void query.refetch({ cancelRefetch: false }).then((result) => {
            retryingRef.current = false;
            if (result.isError) focusOpenerRef.current = false;
          });
        }}
      >
        {busy ? 'Retrying…' : 'Retry'}
      </Button>
      {/* The retry's actual progress, not a notice (#626). */}
      <span role="status" className="sr-only">
        {query.fetchStatus === 'paused'
          ? 'Templates will load when the network returns.'
          : busy
            ? 'Loading templates…'
            : ''}
      </span>
    </div>
  );
}

export function LoopsPage() {
  const exports = useLoopExports();
  const loopsQuery = useLoops(5000);
  const chatClient = useOwnerChatClient();
  const devices = useQuery({
    queryKey: ['chat', 'devices'],
    queryFn: () => chatClient.devices(),
    enabled: Boolean(loopsQuery.data?.some((loop) => loop.system?.audience.kind === 'device')),
    retry: false,
  });
  const templatesQuery = useTemplates();
  const createTemplateDraft = useCreateTemplateDraft();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // Only a loaded list can be empty; loading and a failed load keep their own words (#260).
  const firstRun = loopsQuery.isSuccess && !loopsQuery.data.some((loop) => !loop.system);
  return (
    <Page>
      <PageHeader title="Loops" titleId="loops-heading" />
      {firstRun ? <FirstLoopGuide systemOnly={(loopsQuery.data?.length ?? 0) > 0} /> : null}
      <Card>
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
          <CreateLoop />
          <ImportLoop />
        </div>
        <div className="mt-5 border-t border-default pt-5">
          <TemplateCatalogue
            query={templatesQuery}
            // While the loop list's Offline warning shows, it speaks for an offline catalogue too.
            listOffline={loopsQuery.isError && isOfflineError(loopsQuery.error)}
          >
            {(items) => (
              <TemplateGallery
                openerId={TEMPLATE_OPENER_ID}
                templates={items}
                onCreateDraft={(templateId, name) =>
                  createTemplateDraft.mutateAsync(
                    name === undefined ? { templateId } : { templateId, name },
                  )
                }
                onCreated={async (loopId) => {
                  await queryClient.invalidateQueries({ queryKey: keys.loops });
                  await navigate(`/loops/${loopId}/edit`);
                }}
                onCreateFailed={() => queryClient.invalidateQueries({ queryKey: keys.loops })}
              />
            )}
          </TemplateCatalogue>
        </div>
      </Card>
      <QueryState query={loopsQuery} what="Loops">
        {(items) =>
          // An empty list is said once, by the first-run card above (#260).
          items.length === 0 ? null : (
            <div className="grid gap-section">
              {items.some((loop) => !loop.system) ? (
                <LoopTable
                  items={items.filter((loop) => !loop.system)}
                  devices={devices.data}
                  exports={exports}
                />
              ) : null}
              {items.some((loop) => loop.system) ? (
                <LoopTable
                  system
                  devices={devices.data}
                  exports={exports}
                  items={items
                    .filter((loop) => loop.system)
                    .toSorted((a, b) => {
                      const aDevice = devices.data?.find(
                        (device) =>
                          a.system?.audience.kind === 'device' &&
                          device.id === a.system.audience.deviceId,
                      );
                      const bDevice = devices.data?.find(
                        (device) =>
                          b.system?.audience.kind === 'device' &&
                          device.id === b.system.audience.deviceId,
                      );
                      return (
                        Number(b.system?.audience.kind === 'gateway') -
                          Number(a.system?.audience.kind === 'gateway') ||
                        Number(Boolean(aDevice?.revokedAt)) - Number(Boolean(bDevice?.revokedAt)) ||
                        (aDevice?.label ?? a.name).localeCompare(bDevice?.label ?? b.name)
                      );
                    })}
                />
              ) : null}
            </div>
          )
        }
      </QueryState>
    </Page>
  );
}
