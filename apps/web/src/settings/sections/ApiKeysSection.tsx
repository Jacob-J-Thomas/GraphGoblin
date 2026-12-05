import { apiKeys, GraphGoblinApiError } from '@graphgoblin/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useApiKeyStore } from '../../api/api-key.js';
import { useApi } from '../../api/context.js';
import { keys, useApiKeys } from '../../api/queries.js';
import { QueryState } from '../../components/status.js';
import {
  Badge,
  Button,
  Card,
  ConfirmAction,
  createNoticeOccurrence,
  FIELD_ROW,
  FieldGroup,
  Input,
  Label,
  Notice,
  RequiredNote,
  type NoticeOccurrence,
} from '../../components/ui/index.js';
import { cn } from '../../lib/utils.js';
import { LIST_ROW, MutationError, useInvalidate, useMutationOccurrence } from '../shared.js';

/**
 * The key just created, shown once (#626). It is the result itself, data the user must copy, and
 * not a notice: not a report that clears itself, nor a warning or error closed with an ×, nor a
 * decision waiting on a choice. So it has no × and no timer: it stays while this result does,
 * until the next Create key or until the section unmounts. Nor is it announced: the key never
 * reaches the shared notice announcer, a live, status or alert region, or an accessible name. The
 * guidance alone names the output; the key follows as plain text, after the form in reading
 * order, for the user to select and copy. That the key was created is said apart from it, by the
 * section's report notice, whose words never hold the key.
 */
function NewApiKey({ token }: { token: string }) {
  const guidanceId = useId();
  return (
    <FieldGroup role="group" aria-labelledby={guidanceId}>
      <p id={guidanceId} className="text-sm leading-[1.3] font-medium text-default">
        Copy this key now. It is shown only once.
      </p>
      <code
        data-testid="new-api-key"
        className="rounded-md border border-default bg-surface-sunken px-3 py-2 text-sm break-all"
      >
        {token}
      </code>
    </FieldGroup>
  );
}

/**
 * API keys for scripts and other clients: create one (the token is shown once), revoke it.
 *
 * Each successful creation is also reported (#626) by a shared report notice that says only that
 * a key was created. It clears itself, has its ×, and is announced through the shared announcer,
 * never with the key. Its occurrence is minted in that creation's onSuccess, never from the token
 * or the words, so a later creation is a new report even when it reads the same; a rerender, a
 * list refresh, another failure or closing a notice repeats nothing. Starting another creation
 * withdraws it, silently, with the result it reported.
 */
export function ApiKeysSection() {
  const client = useApi();
  const queryClient = useQueryClient();
  const invalidate = useInvalidate();
  const query = useApiKeys();
  const stored = useApiKeyStore((s) => s.key);
  const warnStoredKey = Boolean(stored) && !query.data?.some((key) => key.current);
  const [label, setLabel] = useState('');
  /** Create key's focus target and repeat guard while pending (#269). */
  const keyLabelRef = useRef<HTMLInputElement>(null);
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const createPendingRef = useRef(false);
  /** The latest successful creation's report, while the result it reports is shown. */
  const [created, setCreated] = useState<NoticeOccurrence>();
  const createOccurrence = useMutationOccurrence();
  const create = useMutation({
    mutationFn: () => apiKeys.create(client, { label, scopes: ['*'] }),
    onMutate: () => {
      setCreated(undefined);
      createOccurrence.begin();
    },
    onSuccess: () => {
      setLabel('');
      setCreated(createNoticeOccurrence());
      invalidate(keys.apiKeys);
    },
    onSettled: () => {
      createPendingRef.current = false;
    },
  });
  return (
    <Card title="API keys">
      <div className="grid gap-4">
        <form
          className={cn(FIELD_ROW, 'items-end')}
          aria-label="Create API key"
          onSubmit={(e) => {
            e.preventDefault();
            // A repeat Enter or click before the pending state renders sends nothing more.
            if (createPendingRef.current) return;
            createPendingRef.current = true;
            // Disabling the focused button would drop focus to the page (#269): the Label field
            // takes it first. Focus anywhere else stays where the user put it.
            if (document.activeElement === createButtonRef.current) keyLabelRef.current?.focus();
            create.mutate();
          }}
        >
          <RequiredNote className="basis-full" />
          <FieldGroup className="w-[260px]">
            <Label htmlFor="key-label" required>
              Label
            </Label>
            <Input
              ref={keyLabelRef}
              id="key-label"
              aria-required
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </FieldGroup>
          <Button ref={createButtonRef} type="submit" disabled={!label || create.isPending}>
            {create.isPending ? 'Creating…' : 'Create key'}
          </Button>
        </form>
        {created ? (
          <Notice occurrence={created} kind="report" tone="good" title="API key created." />
        ) : null}
        {create.data ? <NewApiKey token={create.data.token} /> : null}
        <MutationError error={create.error} occurrence={createOccurrence.occurrence} />
        <QueryState query={query} what="API keys">
          {(items) => (
            <ul className="text-sm">
              {items.map((k) => (
                <li key={k.id} className={LIST_ROW}>
                  <span>
                    {k.label} <span className="text-xs text-muted">({k.scopes.join(', ')})</span>{' '}
                    {k.revokedAt ? <Badge>revoked</Badge> : null}{' '}
                    {k.current ? <Badge id={`api-key-current-${k.id}`}>This browser</Badge> : null}
                  </span>
                  {k.revokedAt ? null : (
                    <ConfirmAction
                      action="revoke"
                      name={k.label}
                      accessibleName={`Revoke ${k.label}`}
                      aria-describedby={k.current ? `api-key-current-${k.id}` : undefined}
                      onDismiss={(error) => {
                        if (error instanceof GraphGoblinApiError && error.status === 404)
                          return queryClient.invalidateQueries({ queryKey: keys.apiKeys });
                      }}
                      consequences={
                        <>
                          <p>Clients using this API key will get 401 immediately.</p>
                          {k.current ? (
                            <p>
                              Revoking this key will sign this browser out and show the API key
                              panel. Enter another valid key to continue.
                            </p>
                          ) : warnStoredKey ? (
                            <p>
                              This browser still sends a stored API key. If this is that key,
                              revoking it signs this browser out and shows the API key panel; Forget
                              key in Settings also clears it.
                            </p>
                          ) : null}
                        </>
                      }
                      onConfirm={() => apiKeys.revoke(client, k.id)}
                      onConfirmed={() => queryClient.invalidateQueries({ queryKey: keys.apiKeys })}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </QueryState>
      </div>
    </Card>
  );
}

/** The key this browser sends, including in trusted mode. The value itself is never shown. */
export function BrowserKeySection() {
  const stored = useApiKeyStore((s) => s.key);
  const forget = useApiKeyStore((s) => s.forget);
  return (
    <Card title="This browser's API key">
      {stored ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>A key is stored in this browser and sent with every request.</span>
          <Button size="sm" variant="outline" onClick={forget}>
            Forget key
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted">
          No key is stored. The app asks for one if the server requires it.
        </p>
      )}
    </Card>
  );
}
