import type { TemplateCatalogEntry, TemplateDraftResponse } from '@graphgoblin/contracts';
import { useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { focusById, LoopNameRetryForm } from '../components/loop-name-conflict.js';
import {
  Badge,
  Button,
  Card,
  createNoticeOccurrence,
  Notice,
  type NoticeOccurrence,
} from '../components/ui/index.js';
import { LOOP_NAME_RULE, loopNameConflict, type LoopNameConflict } from '../lib/loop-names.js';
import { errorMessage } from '../lib/utils.js';

export interface TemplateGalleryProps {
  templates: readonly TemplateCatalogEntry[];
  /** A fixed opener id, so the page can return focus there (#260); otherwise generated. */
  openerId?: string;
  /** Create a draft; `name` is the user's explicit choice after a name refusal, else the template's. */
  onCreateDraft: (templateId: string, name?: string) => Promise<TemplateDraftResponse>;
  onCreated: (loopId: string) => void | Promise<void>;
  onCreateFailed?: () => void | Promise<void>;
}

/**
 * A failed attempt on one card (#626): its words and the occurrence its notice presents. Every
 * explicit attempt that fails gets a new occurrence, even in the same words. The gallery keeps it,
 * outside the body that Hide templates unmounts and the card a new template version remounts, so
 * closing its notice lasts until the next attempt on that card.
 */
interface Failure {
  message: string;
  occurrence: NoticeOccurrence;
}

function failure(error: unknown): Failure {
  return { message: errorMessage(error), occurrence: createNoticeOccurrence() };
}

/**
 * A name refusal under review (#209): the first (of the template's own name), the latest, and its
 * warning's occurrence. The field's own help reports a refusal of a retried name, so the review
 * keeps one occurrence until the draft is created or the user cancels.
 */
interface NameReview {
  first: LoopNameConflict;
  latest: LoopNameConflict;
  occurrence: NoticeOccurrence;
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!Object.hasOwn(record, key)) return record;
  const { [key]: _removed, ...rest } = record;
  return rest;
}

export function TemplateGallery({
  templates,
  openerId: fixedOpenerId,
  onCreateDraft,
  onCreated,
  onCreateFailed,
}: TemplateGalleryProps) {
  const [open, setOpen] = useState(false);
  const [pendingTemplateId, setPendingTemplateId] = useState<string>();
  const actionInFlightRef = useRef(false);
  const [createdDrafts, setCreatedDrafts] = useState<Record<string, string>>({});
  // Per card, and outside the body that Hide templates unmounts: each failure and name review owns
  // its notice's occurrence, so a closed notice stays closed and is not announced again (#626).
  const [draftErrors, setDraftErrors] = useState<Record<string, Failure>>({});
  const [handoffErrors, setHandoffErrors] = useState<Record<string, Failure>>({});
  const [nameConflicts, setNameConflicts] = useState<Record<string, NameReview>>({});
  const generatedOpenerId = useId();
  const openerId = fixedOpenerId ?? generatedOpenerId;
  const actionId = (templateId: string) => `${openerId}-use-${templateId}`;

  const openCreatedDraft = async (templateId: string, loopId: string) => {
    if (actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    setPendingTemplateId(templateId);
    setHandoffErrors((current) => without(current, templateId));
    try {
      await onCreated(loopId);
    } catch (error) {
      const failed = failure(error);
      setHandoffErrors((current) => ({ ...current, [templateId]: failed }));
    } finally {
      actionInFlightRef.current = false;
      setPendingTemplateId(undefined);
    }
  };

  const createDraft = async (entry: TemplateCatalogEntry, name?: string) => {
    const templateId = entry.manifest.id;
    if (actionInFlightRef.current || createdDrafts[templateId]) return;
    actionInFlightRef.current = true;
    setPendingTemplateId(templateId);
    setDraftErrors((current) => without(current, templateId));
    setHandoffErrors((current) => without(current, templateId));
    try {
      const result = await (name === undefined
        ? onCreateDraft(templateId)
        : onCreateDraft(templateId, name));
      const loopId = result.loop.id;
      setCreatedDrafts((current) => ({ ...current, [templateId]: loopId }));
      setNameConflicts(({ [templateId]: _resolved, ...rest }) => rest);
      try {
        await onCreated(loopId);
      } catch (error) {
        const failed = failure(error);
        setHandoffErrors((current) => ({ ...current, [templateId]: failed }));
      }
    } catch (error) {
      const refused = loopNameConflict(error, name);
      if (refused) {
        // Nothing was created. The card asks for a name; a retry is the user's next submission.
        // A later refusal in the same review keeps its first refusal and its warning's occurrence.
        const occurrence = createNoticeOccurrence();
        setNameConflicts((current) => {
          const held = current[templateId];
          return {
            ...current,
            [templateId]: held
              ? { ...held, latest: refused }
              : { first: refused, latest: refused, occurrence },
          };
        });
      } else {
        const failed = failure(error);
        setDraftErrors((current) => ({ ...current, [templateId]: failed }));
      }
      try {
        // Reconcile the visible loop list after a failed or interrupted response. Never retry the
        // creation mutation automatically; a timed-out request may already have committed.
        await onCreateFailed?.();
      } catch {
        // Preserve the original creation error if the list refresh also fails.
      }
    } finally {
      actionInFlightRef.current = false;
      setPendingTemplateId(undefined);
    }
  };

  return (
    <div className="grid gap-4">
      <Button
        id={openerId}
        type="button"
        variant="outline"
        aria-expanded={open}
        aria-controls={`${openerId}-gallery`}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? 'Hide templates' : 'New from template'}
      </Button>
      {open ? (
        <section
          id={`${openerId}-gallery`}
          aria-labelledby={`${openerId}-heading`}
          className="grid gap-3"
        >
          <div>
            <h2 id={`${openerId}-heading`} className="text-md font-semibold text-heading">
              Choose a template
            </h2>
            <p className="mt-1 text-sm text-muted">
              Use a template to create an independent loop, then customize it in the editor.
              Templates are starting graphs; publish and run each copy separately.
            </p>
          </div>
          {templates.length === 0 ? (
            <p className="text-sm text-muted">No templates are available right now.</p>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {templates.map((entry) => {
                const templateId = entry.manifest.id;
                const createdId = createdDrafts[templateId];
                const conflict = createdId ? undefined : nameConflicts[templateId];
                const draftError = draftErrors[templateId];
                const handoffError = createdId ? handoffErrors[templateId] : undefined;
                const pending = pendingTemplateId === templateId;
                const explanationId = `${actionId(templateId)}-name-taken`;
                // What a failure leaves after its notice closes; it describes the action.
                const adviceId = `${actionId(templateId)}-check-loops`;
                const reopenId = `${actionId(templateId)}-reopen`;
                const describedBy =
                  [draftError && adviceId, handoffError && reopenId].filter(Boolean).join(' ') ||
                  undefined;
                return (
                  <Card
                    key={`${templateId}:${entry.manifest.version}`}
                    title={entry.manifest.title}
                    titleLevel={3}
                    className="md:row-span-4 md:grid md:grid-rows-subgrid md:gap-y-3"
                    bodyClassName="grid grid-cols-1 gap-3 md:row-span-3 md:grid-rows-subgrid md:gap-y-3"
                  >
                    <div className="text-sm text-muted">
                      <p>{entry.manifest.description}</p>
                    </div>
                    <div
                      className="flex flex-wrap content-start gap-2"
                      aria-label={`${entry.manifest.title} tags`}
                    >
                      {entry.manifest.tags.map((tag) => (
                        <Badge key={tag}>{tag}</Badge>
                      ))}
                    </div>
                    <div className="grid min-w-0 grid-cols-1 content-start gap-2">
                      {conflict ? (
                        // The refused Use action gives way to a deliberate, named second attempt.
                        // Closing its warning leaves the explanation, the field and every choice.
                        <>
                          <Notice
                            occurrence={conflict.occurrence}
                            kind="warning"
                            title={`Name the new ${entry.manifest.title} draft`}
                          >
                            {conflict.first.name === undefined
                              ? 'Another loop already has the name this template uses.'
                              : `Another loop already has the name “${conflict.first.name.trim()}”.`}
                          </Notice>
                          <p id={explanationId} className="text-sm text-muted">
                            {LOOP_NAME_RULE} Choose a name for the new draft. Existing loops and the
                            template are not changed.
                          </p>
                          <LoopNameRetryForm
                            label="Name for the new draft"
                            submitLabel="Create draft"
                            pendingLabel="Creating draft…"
                            initialName={conflict.first.suggestedName ?? ''}
                            conflict={conflict.latest}
                            pending={pending}
                            describedBy={
                              draftError ? `${explanationId} ${adviceId}` : explanationId
                            }
                            onSubmit={(name) => void createDraft(entry, name)}
                            onCancel={() => {
                              setNameConflicts(({ [templateId]: _cancelled, ...rest }) => rest);
                              focusById(actionId(templateId));
                            }}
                          />
                        </>
                      ) : (
                        <>
                          <Button
                            id={actionId(templateId)}
                            type="button"
                            className="w-full"
                            onClick={() => {
                              if (actionInFlightRef.current) return;
                              const createdLoopId = createdDrafts[templateId];
                              if (createdLoopId) {
                                void openCreatedDraft(templateId, createdLoopId);
                              } else {
                                void createDraft(entry);
                              }
                            }}
                            aria-disabled={pendingTemplateId !== undefined || undefined}
                            aria-busy={pending || undefined}
                            aria-describedby={describedBy}
                          >
                            {pending
                              ? createdDrafts[templateId]
                                ? 'Opening draft…'
                                : 'Creating draft…'
                              : `Use ${entry.manifest.title}`}
                          </Button>
                          {pending ? (
                            <p role="status" aria-live="polite" className="text-sm text-muted">
                              {createdDrafts[templateId] ? 'Opening draft…' : 'Creating draft…'}
                            </p>
                          ) : null}
                        </>
                      )}
                      {draftError ? (
                        <>
                          <Notice
                            occurrence={draftError.occurrence}
                            kind="error"
                            title={`Could not create the ${entry.manifest.title} draft`}
                          >
                            <p>{draftError.message}</p>
                          </Notice>
                          {/* Advice outlasts its notice: the request may have committed. */}
                          <p id={adviceId} className="text-sm text-muted">
                            If the request timed out, check the loop list for a draft before trying
                            again.
                          </p>
                        </>
                      ) : null}
                      {createdId && handoffError ? (
                        <>
                          <Notice
                            occurrence={handoffError.occurrence}
                            kind="error"
                            title={`${entry.manifest.title} draft created, but the editor could not be opened`}
                          >
                            <p>{handoffError.message}</p>
                          </Notice>
                          {/* The created draft outlasts its notice. */}
                          <p id={reopenId} className="text-sm text-muted">
                            Use {entry.manifest.title} again to open the same draft.
                          </p>
                          <Link
                            className="justify-self-start underline"
                            to={`/loops/${encodeURIComponent(createdId)}/edit`}
                          >
                            Open the created draft
                          </Link>
                        </>
                      ) : null}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
