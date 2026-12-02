import type { QueryClient } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { getCode, setCode } from '../__fixtures__/codemirror.js';
import { FakeApi, problem } from '../__fixtures__/fake-api.js';
import { renderApp } from '../__fixtures__/render.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { loadLocalDraft, saveLocalDraft } from '../drafts/local-drafts.js';
import { newLoopDefinition } from './model.js';
import { useEditorStore } from './store.js';
import { serializeSave } from './useAutosave.js';
import { CONFLICT_REFUSAL } from './usePublish.js';

const SAVE_WAIT = { timeout: 4000 };
const RECONCILING =
  'The editor is available. Checking the server and this device before saving changes.';

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

/** The editor for a new loop named `name`, reconciled and saved once with description `first`. */
async function savedEditor(api: FakeApi, name = 'mine', first = 'A1') {
  const loop = api.addLoop(newLoopDefinition(name));
  renderApp(`/loops/${loop.id}/edit`, api);
  await screen.findByRole('heading', { name });
  await waitFor(() => expect(screen.queryByText(RECONCILING)).toBeNull());
  act(() => useEditorStore.getState().updateMeta({ description: first }));
  await waitFor(
    () => expect(screen.getByTestId('save-state')).toHaveTextContent('All changes saved'),
    SAVE_WAIT,
  );
  return { loop, token: api.draftToken(loop.id)! };
}

const publishButton = () => screen.getByRole('button', { name: /^Publish/ });
const PUBLISH_FEEDBACK =
  /Publish failed|Published version|Publish not confirmed|Nothing to publish|Nothing was published/;
/** A failed check before a retry, as the notice states it in full (#237 review F2). */
const CHECK_FAILED =
  'Checking the server before publishing again failed: The GraphGoblin API cannot be reached. This Publish sent no request, and the outcome of the earlier Publish request is still not known. Publish again checks the server first.';
/** A request with no answer whose check failed too: its outcome is still unknown. */
const CHECK_FAILED_TOO =
  /Checking the server failed too: .* Publish again checks the server first\./;
/** A request lost before admission, as the check after it found: a retry is offered. */
const RETRY_OFFERED = /is not its current published version\. Publish again to retry\./;
/** The title of each Publish outcome the server has not confirmed. */
const NOT_CONFIRMED = 'Publish not confirmed';
/** The durable guidance while an earlier request's outcome is unknown, version 1 read last. */
const UNRESOLVED_V1 =
  'An earlier Publish request still has no confirmed outcome. Publishing again checks the server before sending another request. The latest loop read shows version 1; it does not establish the earlier request’s outcome.';
const RECOVER = 'Choose Reload server draft or Overwrite with this copy before publishing again.';
const posts = (api: FakeApi, loopId: string) => api.callsTo('POST', `/loops/${loopId}/publish`);
const puts = (api: FakeApi, loopId: string) => api.callsTo('PUT', `/loops/${loopId}/draft`);
/** The loop's detail reads, draft saves and Publish requests from call `from` on, in order. */
const loopTraffic = (api: FakeApi, loopId: string, from: number) =>
  api.calls
    .slice(from)
    .filter(
      (call) =>
        (call.method === 'GET' && call.path === `/loops/${loopId}`) ||
        (call.method === 'PUT' && call.path === `/loops/${loopId}/draft`) ||
        (call.method === 'POST' && call.path === `/loops/${loopId}/publish`),
    )
    .map((call) => call.method);
type Version = { id: string; version: number; definition: { description?: string } };
async function read(api: FakeApi, path: string) {
  const response = await api.builtIn({
    method: 'GET',
    path,
    search: new URLSearchParams(),
    body: undefined,
    headers: new Headers(),
  });
  return (await response.json()) as unknown;
}
async function detail(api: FakeApi, loopId: string) {
  return (await read(api, `/loops/${loopId}`)) as { current?: Version; draft?: Version };
}
/** An immutable version, read by its ID. */
async function version(api: FakeApi, loopId: string, versionId: string) {
  return (await read(api, `/loops/${loopId}/versions/${versionId}`)) as Version;
}

/** The durable Publish status (#627): a disclosure apart from the notice that may repeat it. */
const publishStatus = () => screen.getByText('Publish status and recovery').closest('details')!;

/**
 * A Publish outcome still to check (#237, #626): the shared warning its title names, saying
 * `text`, and the durable status disclosure saying the same, which closing the warning leaves.
 */
async function outcomeToCheck(title: string, text: string | RegExp): Promise<HTMLElement> {
  const notice = await waitFor(() => {
    const group = screen.getByRole('group', { name: title });
    expect(within(group).getByText(text)).toBeInTheDocument();
    return group;
  });
  // A warning stays until its × closes it; unlike a report, it never clears itself.
  expect(notice).toHaveAttribute('data-notice', 'warning');
  expect(within(publishStatus()).getByText(text)).toBeInTheDocument();
  return notice;
}

/** An untitled shared notice, such as a plain report, found by exactly what it says. */
function noticeSaying(text: string): HTMLElement {
  const notice = screen.getByText(text).closest('[data-notice]');
  if (!(notice instanceof HTMLElement)) throw new Error(`No shared notice says: ${text}`);
  return notice;
}

/** Close a shared notice with its ×: it goes, and no other words take its place. */
async function closeNotice(user: ReturnType<typeof userEvent.setup>, notice: HTMLElement) {
  await user.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
  expect(notice).not.toBeInTheDocument();
  expect(screen.queryByText(/dismissed/i)).toBeNull();
}

describe('Publish (#237)', () => {
  it('names the stored version when its reply arrives after newer work, and queues that work behind it', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const reply = gate();
    api.override('POST /loops/:id/publish', async (call) => {
      const committed = await api.builtIn(call);
      await reply.promise;
      return committed;
    });
    const { loop } = await savedEditor(api);
    await user.click(publishButton());
    await waitFor(() => expect(posts(api, loop.id)).toHaveLength(1));
    const v1 = (await detail(api, loop.id)).current!;
    expect(v1.definition.description).toBe('A1');
    act(() => useEditorStore.getState().updateMeta({ description: 'A2' }));
    // This editor's own later save waits behind the publish request in the loop's queue.
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(puts(api, loop.id)).toHaveLength(1);
    reply.release();
    const released =
      'Published version 1. It holds the draft saved for this publish, without the changes made after that.';
    expect(await screen.findByText(released)).toBeInTheDocument();
    await waitFor(() => expect(puts(api, loop.id)).toHaveLength(2), SAVE_WAIT);
    const after = await detail(api, loop.id);
    expect(after.current).toMatchObject({ id: v1.id, definition: { description: 'A1' } });
    expect(after.draft?.definition.description).toBe('A2');
    await waitFor(() => expect(screen.getByText('published v1')).toBeInTheDocument());
    // The notice keeps its words once A2 is saved: the reply never relabels A2. Its × removes
    // that notice alone; the release and the queued save stand.
    const report = noticeSaying(released);
    await closeNotice(user, report);
    expect(screen.queryByText(/Published version 1/)).toBeNull();
    expect(screen.getByText('published v1')).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(1);
    expect(puts(api, loop.id)).toHaveLength(2);
  });

  it('shows nothing in a newer load of the editor, though its caches refresh', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(newLoopDefinition('server copy'));
    // An older unsynced device copy, set aside on load: restoring it starts a new editor load.
    await saveLocalDraft({
      loopId: loop.id,
      definition: newLoopDefinition('older local copy'),
      savedAt: '2026-10-01T00:00:00.000Z',
      synced: false,
    });
    const reply = gate();
    api.override('POST /loops/:id/publish', async (call) => {
      const committed = await api.builtIn(call);
      await reply.promise;
      return committed;
    });
    renderApp(`/loops/${loop.id}/edit`, api);
    const restore = await screen.findByRole('button', { name: "Use this device's copy instead" });
    await waitFor(() => expect(screen.queryByText(RECONCILING)).toBeNull());
    await user.click(publishButton());
    await waitFor(() => expect(posts(api, loop.id)).toHaveLength(1));
    const generation = useEditorStore.getState().generation;
    await user.click(restore);
    expect(await screen.findByText('Restored unsaved changes from this device.')).toBeVisible();
    expect(useEditorStore.getState().generation).toBeGreaterThan(generation);
    const reads = api.callsTo('GET', `/loops/${loop.id}`).length;
    reply.release();
    await waitFor(() =>
      expect(api.callsTo('GET', `/loops/${loop.id}`).length).toBeGreaterThan(reads),
    );
    const { current } = await detail(api, loop.id);
    await waitFor(() =>
      expect(screen.getByText(`published v${current!.version}`)).toBeInTheDocument(),
    );
    expect(
      screen.queryByText(
        /Published version|Publish failed|Nothing to publish|Nothing was published/,
      ),
    ).toBeNull();
    expect(useEditorStore.getState().conflict).toBeUndefined();
  });

  it('says a different stored draft was published when another write lands before admission', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const admission = gate();
    api.override('POST /loops/:id/publish', async (call) => {
      await admission.promise;
      return api.builtIn(call);
    });
    const { loop, token } = await savedEditor(api);
    const saved = (await detail(api, loop.id)).draft!;
    await user.click(publishButton());
    await waitFor(() => expect(posts(api, loop.id)).toHaveLength(1));
    api.saveDraftElsewhere(loop.id, { ...newLoopDefinition('mine'), description: 'B' });
    admission.release();
    const different =
      'Version 1 holds a different stored draft from the draft saved for this publish. It does not hold the editor’s current draft.';
    const notice = await outcomeToCheck('A different draft was published', different);
    // The same draft row and number as this editor's save, holding different content.
    expect((await detail(api, loop.id)).current).toMatchObject({
      id: saved.id,
      version: saved.version,
      definition: { description: 'B' },
    });
    // The existing explicit recovery, with this editor's copy kept unsynced on its own base.
    expect(screen.getByText('The draft changed on the server')).toBeInTheDocument();
    expect(screen.getByTestId('save-state')).toHaveTextContent('Draft changed elsewhere');
    await waitFor(async () =>
      expect(await loadLocalDraft(loop.id)).toMatchObject({
        synced: false,
        baseToken: token,
        definition: { description: 'A1' },
      }),
    );
    expect(useEditorStore.getState().definition?.description).toBe('A1');

    // Closing the warning removes that presentation only: the status keeps the outcome, and the
    // decision keeps both of its choices. Closing sends, saves and resets nothing.
    const sent = { posts: posts(api, loop.id).length, puts: puts(api, loop.id).length };
    await closeNotice(user, notice);
    expect(within(publishStatus()).getByText(different)).toBeInTheDocument();
    const decision = screen.getByRole('group', { name: 'The draft changed on the server' });
    for (const choice of ['Reload server draft', 'Overwrite with this copy'])
      expect(within(decision).getByRole('button', { name: choice })).toBeEnabled();
    expect(within(decision).queryByRole('button', { name: 'Dismiss notice' })).toBeNull();
    expect(posts(api, loop.id)).toHaveLength(sent.posts);
    expect(puts(api, loop.id)).toHaveLength(sent.puts);
    expect(screen.getByTestId('save-state')).toHaveTextContent('Draft changed elsewhere');
  });

  it('separates nothing to publish from a competing publication of another draft', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const admission = gate();
    api.override('POST /loops/:id/publish', async (call) => {
      await admission.promise;
      return api.builtIn(call);
    });
    const { loop } = await savedEditor(api);
    await user.click(publishButton());
    await waitFor(() => expect(posts(api, loop.id)).toHaveLength(1));
    api.saveDraftElsewhere(loop.id, { ...newLoopDefinition('mine'), description: 'B' });
    api.publishElsewhere(loop.id);
    admission.release();
    await outcomeToCheck(
      'Nothing was published',
      'The server had no draft to publish. Its current version, version 1, holds a different stored draft from the draft saved for this publish.',
    );
    expect(screen.getByText('The draft changed on the server')).toBeInTheDocument();
  });

  it('confirms a matching no-op without a false mismatch, and clears it on the next edit', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(newLoopDefinition('clean'), { published: true });
    renderApp(`/loops/${loop.id}/edit`, api);
    await screen.findByRole('heading', { name: 'clean' });
    await waitFor(() => expect(screen.queryByText(RECONCILING)).toBeNull());
    await user.click(publishButton());
    expect(
      await screen.findByText('Nothing to publish: version 1 already holds this draft.'),
    ).toBeInTheDocument();
    expect(useEditorStore.getState().conflict).toBeUndefined();
    expect(puts(api, loop.id)).toHaveLength(0);
    act(() => useEditorStore.getState().updateMeta({ description: 'changed' }));
    await waitFor(() => expect(screen.queryByText(/Nothing to publish/)).toBeNull());
  });

  it('reads the server back when the reply is lost after the commit, and claims no failure', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.override('POST /loops/:id/publish', async (call) => {
      await api.builtIn(call);
      throw new TypeError('Failed to fetch');
    });
    const { loop } = await savedEditor(api);
    await user.click(publishButton());
    const found =
      'The GraphGoblin API cannot be reached. A check of the server found that version 1, its current published version, holds the draft saved for this publish.';
    const notice = await outcomeToCheck(NOT_CONFIRMED, found);
    expect(screen.queryByText('Publish failed')).toBeNull();
    expect(useEditorStore.getState().conflict).toBeUndefined();
    // Nothing is resubmitted on its own.
    expect(posts(api, loop.id)).toHaveLength(1);
    // Closing the warning claims and sends nothing more: the status keeps the version it found.
    await closeNotice(user, notice);
    expect(within(publishStatus()).getByText(found)).toBeInTheDocument();
    expect(screen.queryByText(/^Published version/)).toBeNull();
    expect(posts(api, loop.id)).toHaveLength(1);
    expect(useEditorStore.getState().conflict).toBeUndefined();
  });

  it('offers a retry when the check finds the draft unpublished (a request lost before admission)', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    let lose = true;
    api.override('POST /loops/:id/publish', (call) => {
      if (lose) throw new TypeError('Failed to fetch');
      return api.builtIn(call);
    });
    const { loop } = await savedEditor(api);
    await user.click(publishButton());
    await outcomeToCheck(NOT_CONFIRMED, RETRY_OFFERED);
    expect(useEditorStore.getState().conflict).toBeUndefined();
    lose = false;
    await user.click(publishButton());
    expect(await screen.findByText('Published version 1.')).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(2);
  });

  it('reports a server error after the commit as unconfirmed, with the server’s reason', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.override('POST /loops/:id/publish', async (call) => {
      await api.builtIn(call);
      return problem(503, 'UNAVAILABLE', 'the gateway is restarting');
    });
    await savedEditor(api);
    await user.click(publishButton());
    await outcomeToCheck(
      NOT_CONFIRMED,
      /^the gateway is restarting \(UNAVAILABLE\) A check of the server found that version 1/,
    );
  });

  it('never sends another request blind after an unknown outcome whose check failed', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    let reachable = true;
    api.override('POST /loops/:id/publish', async (call) => {
      await api.builtIn(call);
      throw new TypeError('Failed to fetch');
    });
    api.override('GET /loops/:id', (call) => {
      if (!reachable) throw new TypeError('Failed to fetch');
      return api.builtIn(call);
    });
    const { loop } = await savedEditor(api);
    reachable = false;
    await user.click(publishButton());
    await outcomeToCheck(NOT_CONFIRMED, CHECK_FAILED_TOO);
    await user.click(publishButton());
    await outcomeToCheck(NOT_CONFIRMED, CHECK_FAILED);
    expect(posts(api, loop.id)).toHaveLength(1);
    reachable = true;
    await user.click(publishButton());
    expect(
      await screen.findByText('Nothing to publish: version 1 already holds this draft.'),
    ).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(1);
  });

  it('refuses when input is held while the publish’s save is in flight', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(newLoopDefinition('mine'));
    const save = gate();
    api.override('PUT /loops/:id/draft', async (call) => {
      await save.promise;
      return api.builtIn(call);
    });
    renderApp(`/loops/${loop.id}/edit`, api);
    await screen.findByRole('heading', { name: 'mine' });
    await waitFor(() => expect(screen.queryByText(RECONCILING)).toBeNull());
    act(() => useEditorStore.getState().updateMeta({ description: 'H1' }));
    await user.click(publishButton());
    await waitFor(() => expect(puts(api, loop.id)).toHaveLength(1));
    act(() =>
      useEditorStore
        .getState()
        .setFieldError('settings', 'maxNodeVisits', { message: 'Enter a number', text: '1e' }),
    );
    save.release();
    expect(
      await screen.findByText(
        'Some fields hold input that is not a valid value yet; complete or discard it first.',
      ),
    ).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(0);
  });

  it('rechecks the load and held input where the request is sent, behind queued saves', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(newLoopDefinition('mine'));
    renderApp(`/loops/${loop.id}/edit`, api);
    await screen.findByRole('heading', { name: 'mine' });
    await waitFor(() => expect(screen.queryByText(RECONCILING)).toBeNull());
    // While the publish's own save runs, another job for this loop joins the queue behind it.
    let queued = gate();
    api.override('PUT /loops/:id/draft', async (call) => {
      const answer = await api.builtIn(call);
      const blocker = queued;
      void serializeSave(loop.id, () => blocker.promise);
      return answer;
    });

    // Held input arrives in the gap between the save and the request.
    act(() => useEditorStore.getState().updateMeta({ description: 'one' }));
    await user.click(publishButton());
    await waitFor(() => expect(puts(api, loop.id)).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByTestId('save-state')).toHaveTextContent('All changes saved'),
    );
    act(() =>
      useEditorStore
        .getState()
        .setFieldError('variables', 'variables', { message: 'Not JSON', text: '{' }),
    );
    queued.release();
    expect(await screen.findByText(/Some fields hold input/)).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(0);
    act(() => useEditorStore.getState().setFieldError('variables', 'variables', undefined));

    // A new editor load in the gap: nothing is sent and nothing is shown.
    queued = gate();
    act(() => useEditorStore.getState().updateMeta({ description: 'two' }));
    await user.click(publishButton());
    await waitFor(() => expect(puts(api, loop.id)).toHaveLength(2));
    await waitFor(() =>
      expect(screen.getByTestId('save-state')).toHaveTextContent('All changes saved'),
    );
    act(() =>
      useEditorStore.getState().load(loop.id, newLoopDefinition('mine'), {
        baseToken: api.draftToken(loop.id),
      }),
    );
    queued.release();
    await waitFor(() => expect(publishButton()).toHaveTextContent(/^Publish$/));
    expect(posts(api, loop.id)).toHaveLength(0);
    expect(screen.queryByText(/Publish failed|Published version/)).toBeNull();
  });

  it('describes a release that a newer publication has since replaced, and keeps the toolbar current', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const reply = gate();
    api.override('POST /loops/:id/publish', async (call) => {
      const committed = await api.builtIn(call);
      await reply.promise;
      return committed;
    });
    const { loop } = await savedEditor(api);
    await user.click(publishButton());
    await waitFor(() => expect(posts(api, loop.id)).toHaveLength(1));
    api.saveDraftElsewhere(loop.id, { ...newLoopDefinition('mine'), description: 'B' });
    api.publishElsewhere(loop.id);
    reply.release();
    const since = 'Published version 1. Version 2 has been published since.';
    expect(await screen.findByText(since)).toBeInTheDocument();
    expect(screen.getByText('published v2')).toBeInTheDocument();
    // The report carries no run link: the toolbar's opens the loop's current Runs flow.
    const notice = noticeSaying(since);
    expect(notice).toHaveAttribute('data-notice', 'report');
    expect(within(notice).queryByRole('link')).toBeNull();
  });

  /**
   * Version 1's reply is held while the editor moves on to A2, and A2 exactly is saved and
   * published elsewhere as version 2: the reply describes version 1 only (#237 review F3).
   */
  async function laterVersionHoldsTheEdit(api: FakeApi, loopId: string, release: () => void) {
    act(() => useEditorStore.getState().updateMeta({ description: 'A2' }));
    api.saveDraftElsewhere(loopId, useEditorStore.getState().definition!);
    const v2 = api.publishElsewhere(loopId);
    release();
    await waitFor(() => expect(screen.getByText('published v2')).toBeInTheDocument());
    expect(await version(api, loopId, v2.id)).toMatchObject({
      version: 2,
      definition: { description: 'A2' },
    });
    expect((await detail(api, loopId)).current).toMatchObject({
      id: v2.id,
      version: 2,
      definition: { description: 'A2' },
    });
    return v2;
  }

  it('describes a delayed reply by its own version when a later version holds the newer work', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const reply = gate();
    api.override('POST /loops/:id/publish', async (call) => {
      const committed = await api.builtIn(call);
      await reply.promise;
      return committed;
    });
    const { loop } = await savedEditor(api);
    await user.click(publishButton());
    await waitFor(() => expect(posts(api, loop.id)).toHaveLength(1));
    const v1 = (await detail(api, loop.id)).current!;
    await laterVersionHoldsTheEdit(api, loop.id, reply.release);
    expect(
      await screen.findByText(
        'Published version 1. It holds the draft saved for this publish, without the changes made after that. Version 2 has been published since.',
      ),
    ).toBeInTheDocument();
    expect(await version(api, loop.id, v1.id)).toMatchObject({
      version: 1,
      definition: { description: 'A1' },
    });
    expect(useEditorStore.getState().definition?.description).toBe('A2');
  });

  it('describes a returned different draft by its own version when a later version holds the editor’s work', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const admission = gate();
    const reply = gate();
    api.override('POST /loops/:id/publish', async (call) => {
      await admission.promise;
      const committed = await api.builtIn(call);
      await reply.promise;
      return committed;
    });
    const { loop } = await savedEditor(api);
    await user.click(publishButton());
    await waitFor(() => expect(posts(api, loop.id)).toHaveLength(1));
    api.saveDraftElsewhere(loop.id, { ...newLoopDefinition('mine'), description: 'B' });
    admission.release();
    await waitFor(async () => expect((await detail(api, loop.id)).current?.version).toBe(1));
    const v1 = (await detail(api, loop.id)).current!;
    await laterVersionHoldsTheEdit(api, loop.id, reply.release);
    await outcomeToCheck(
      'A different draft was published',
      'Version 1 holds a different stored draft from the draft saved for this publish. It does not hold the editor’s current draft. Version 2 has been published since.',
    );
    expect(await version(api, loop.id, v1.id)).toMatchObject({
      version: 1,
      definition: { description: 'B' },
    });
    // The existing recovery still applies to the mismatch.
    expect(screen.getByText('The draft changed on the server')).toBeInTheDocument();
    expect(useEditorStore.getState().definition?.description).toBe('A2');
  });

  it('sends one request for two clicks in the same task', async () => {
    const api = new FakeApi();
    const { loop } = await savedEditor(api);
    act(() => {
      publishButton().click();
      publishButton().click();
    });
    expect(await screen.findByText('Published version 1.')).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(1);
  });
});

/**
 * Version 1 published and a newer draft saved, whose Publish request was lost before the server
 * admitted it, and whose check after that failed too: the next Publish reads the server first.
 * Once `reads.hold` is set, this loop's detail reads wait for it (`reads.held` counts them).
 */
async function unconfirmedPublish(api: FakeApi) {
  const loop = api.addLoop(newLoopDefinition('mine'), { published: true });
  const reads: { hold: ReturnType<typeof gate> | undefined; held: number } = {
    hold: undefined,
    held: 0,
  };
  let lose = true;
  let failCheck = false;
  api.override('POST /loops/:id/publish', (call) => {
    if (!lose) return api.builtIn(call);
    lose = false;
    failCheck = true;
    throw new TypeError('Failed to fetch');
  });
  api.override('GET /loops/:id', async (call, [id]) => {
    if (id === loop.id && failCheck) {
      failCheck = false;
      throw new TypeError('Failed to fetch');
    }
    if (id === loop.id && reads.hold) {
      reads.held += 1;
      await reads.hold.promise;
    }
    return api.builtIn(call);
  });
  const { queryClient } = renderApp(`/loops/${loop.id}/edit`, api);
  await screen.findByRole('heading', { name: 'mine' });
  await waitFor(() => expect(screen.queryByText(RECONCILING)).toBeNull());
  act(() => useEditorStore.getState().updateMeta({ description: 'A1' }));
  await waitFor(
    () => expect(screen.getByTestId('save-state')).toHaveTextContent('All changes saved'),
    SAVE_WAIT,
  );
  const user = userEvent.setup();
  await user.click(publishButton());
  await outcomeToCheck(NOT_CONFIRMED, CHECK_FAILED_TOO);
  const before = await detail(api, loop.id);
  expect(before.current?.version).toBe(1);
  expect(before.draft?.definition.description).toBe('A1');
  expect(posts(api, loop.id)).toHaveLength(1);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  return { user, loop, reads, v1: before.current!, queryClient };
}

/** Publish again, and wait until its check of the server is held there. */
async function retryHeldAtCheck(
  user: ReturnType<typeof userEvent.setup>,
  api: FakeApi,
  loopId: string,
  reads: Awaited<ReturnType<typeof unconfirmedPublish>>['reads'],
) {
  const hold = gate();
  reads.hold = hold;
  const before = api.callsTo('GET', `/loops/${loopId}`).length;
  await user.click(publishButton());
  await waitFor(() => expect(reads.held).toBe(1));
  expect(api.callsTo('GET', `/loops/${loopId}`)).toHaveLength(before + 1);
  expect(posts(api, loopId)).toHaveLength(1);
  return hold;
}

describe('Publish after an unknown outcome, while its check is answered (#237)', () => {
  it('refuses held input that arrived during the check, and sends nothing', async () => {
    const api = new FakeApi();
    const { user, loop, reads, v1 } = await unconfirmedPublish(api);
    const hold = await retryHeldAtCheck(user, api, loop.id, reads);
    // Variables text that does not parse, typed while the check's answer waits.
    act(() =>
      useEditorStore.getState().setFieldError('variables', 'variables', {
        message: 'invalid JSON',
        text: '{',
        input: 'unparsed text',
      }),
    );
    hold.release();
    expect(
      await screen.findByText(
        'Some fields hold input that is not a valid value yet; complete or discard it first.',
      ),
    ).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(1);
    const after = await detail(api, loop.id);
    expect(after.current).toMatchObject({ id: v1.id, version: 1 });
    expect(after.draft?.definition.description).toBe('A1');
    expect(screen.queryByText(/Published version/)).toBeNull();
    expect(useEditorStore.getState().fieldErrors['variables']?.['variables']?.text).toBe('{');

    // Discarding the text sends nothing by itself; one deliberate Publish sends one request.
    reads.hold = undefined;
    act(() => useEditorStore.getState().setFieldError('variables', 'variables', undefined));
    expect(posts(api, loop.id)).toHaveLength(1);
    await user.click(publishButton());
    expect(await screen.findByText('Published version 2.')).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(2);
  });

  it('sends nothing, and shows nothing, once another editor opened during the check', async () => {
    const api = new FakeApi();
    const other = api.addLoop({ ...newLoopDefinition('other'), description: 'theirs' });
    const { user, loop, reads, v1, queryClient } = await unconfirmedPublish(api);
    const hold = await retryHeldAtCheck(user, api, loop.id, reads);
    const toolbar = screen.getByTestId('save-state').closest('header')!;
    await user.click(within(toolbar).getByRole('link', { name: 'Loops' }));
    await user.click(await screen.findByRole('link', { name: 'other' }));
    await screen.findByRole('heading', { name: 'other' });
    await waitFor(() => expect(screen.queryByText(RECONCILING)).toBeNull());
    hold.release();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(posts(api, loop.id)).toHaveLength(1);
    expect(posts(api, other.id)).toHaveLength(0);
    expect((await detail(api, loop.id)).current).toMatchObject({ id: v1.id, version: 1 });
    expect(screen.queryByText(PUBLISH_FEEDBACK)).toBeNull();
    expect(useEditorStore.getState()).toMatchObject({
      loopId: other.id,
      definition: { description: 'theirs' },
    });
  });

  it('sends one request after the check when nothing changed meanwhile', async () => {
    const api = new FakeApi();
    const { user, loop, reads } = await unconfirmedPublish(api);
    const hold = await retryHeldAtCheck(user, api, loop.id, reads);
    const check = api.calls.indexOf(api.callsTo('GET', `/loops/${loop.id}`).at(-1)!);
    hold.release();
    expect(await screen.findByText('Published version 2.')).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(2);
    expect(api.calls.indexOf(posts(api, loop.id)[1]!)).toBeGreaterThan(check);
    const after = await detail(api, loop.id);
    expect(after.current).toMatchObject({ version: 2, definition: { description: 'A1' } });
    expect(after.draft).toBeUndefined();
  });
});

/** Another writer's draft B, saved without this editor's token. */
const B = { ...newLoopDefinition('mine'), description: 'B' };
/** A retry's check found B, not A1, as the server's draft, so it sent nothing (#237 review F1). */
const CHANGED = `This Publish sent no request: a check found that the server holds a different draft from the draft saved for this publish. Its current version, version 1, does not hold the draft saved for this publish either. ${RECOVER}`;

describe('Publish after an unknown outcome, when the server holds another draft (#237)', () => {
  /** B saved elsewhere after the unknown outcome: the server's draft, as it must stay. */
  async function otherDraft(api: FakeApi, loopId: string) {
    const own = api.draftToken(loopId)!;
    api.saveDraftElsewhere(loopId, B);
    const theirs = { draft: (await detail(api, loopId)).draft!, token: api.draftToken(loopId)! };
    expect(theirs.draft.definition.description).toBe('B');
    expect(theirs.token).not.toBe(own);
    return { own, theirs };
  }

  /** v1 still current, B still the server's draft, A1 kept unsynced here on its own token. */
  async function bothKept(
    api: FakeApi,
    loopId: string,
    v1: Version,
    { own, theirs }: Awaited<ReturnType<typeof otherDraft>>,
  ) {
    const after = await detail(api, loopId);
    expect(after.current).toEqual(v1);
    expect(after.draft).toEqual(theirs.draft);
    expect(api.draftToken(loopId)).toBe(theirs.token);
    expect(useEditorStore.getState().definition?.description).toBe('A1');
    await waitFor(async () =>
      expect(await loadLocalDraft(loopId)).toMatchObject({
        synced: false,
        baseToken: own,
        definition: { description: 'A1' },
      }),
    );
  }

  it('sends nothing when the check before a retry finds another draft, and keeps both copies', async () => {
    const api = new FakeApi();
    const { user, loop, v1, queryClient } = await unconfirmedPublish(api);
    const copies = await otherDraft(api, loop.id);
    await user.click(publishButton());
    const notice = await outcomeToCheck('Nothing was published', CHANGED);
    expect(posts(api, loop.id)).toHaveLength(1);
    // The existing explicit recovery: nothing is resubmitted on its own.
    expect(screen.getByText('The draft changed on the server')).toBeInTheDocument();
    expect(screen.getByTestId('save-state')).toHaveTextContent('Draft changed elsewhere');
    await bothKept(api, loop.id, v1, copies);
    // Closing that warning removes it alone: the status keeps the recovery it names, the decision
    // keeps both choices, and nothing is read, saved or sent.
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const before = api.calls.length;
    await closeNotice(user, notice);
    expect(within(publishStatus()).getByText(CHANGED)).toBeInTheDocument();
    const decision = screen.getByRole('group', { name: 'The draft changed on the server' });
    for (const choice of ['Reload server draft', 'Overwrite with this copy'])
      expect(within(decision).getByRole('button', { name: choice })).toBeEnabled();
    expect(loopTraffic(api, loop.id, before)).toEqual([]);
    await bothKept(api, loop.id, v1, copies);
    await user.click(publishButton());
    expect(await screen.findByText(CONFLICT_REFUSAL)).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(1);
    await bothKept(api, loop.id, v1, copies);
  });

  it('keeps that evidence when held input arrives during the check', async () => {
    const api = new FakeApi();
    const { user, loop, reads, v1 } = await unconfirmedPublish(api);
    const copies = await otherDraft(api, loop.id);
    const hold = await retryHeldAtCheck(user, api, loop.id, reads);
    act(() =>
      useEditorStore.getState().setFieldError('variables', 'variables', {
        message: 'invalid JSON',
        text: '{',
        input: 'unparsed text',
      }),
    );
    hold.release();
    await outcomeToCheck('Nothing was published', CHANGED);
    expect(screen.getByText('The draft changed on the server')).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(1);
    expect(useEditorStore.getState().fieldErrors['variables']?.['variables']?.text).toBe('{');

    // Discarding the text sends nothing, and the next Publish meets the conflict, not B.
    reads.hold = undefined;
    act(() => useEditorStore.getState().setFieldError('variables', 'variables', undefined));
    await user.click(publishButton());
    expect(await screen.findByText(CONFLICT_REFUSAL)).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(1);
    await bothKept(api, loop.id, v1, copies);
  });

  it('applies that evidence to no newer load of the editor, even on the same token (control)', async () => {
    const api = new FakeApi();
    const { user, loop, reads, queryClient } = await unconfirmedPublish(api);
    const a1 = useEditorStore.getState().definition!;
    const { own } = await otherDraft(api, loop.id);
    const hold = await retryHeldAtCheck(user, api, loop.id, reads);
    const generation = useEditorStore.getState().generation;
    act(() => useEditorStore.getState().load(loop.id, a1, { baseToken: own }));
    expect(useEditorStore.getState().generation).toBeGreaterThan(generation);
    hold.release();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(useEditorStore.getState()).toMatchObject({ conflict: undefined, baseToken: own });
    expect(screen.queryByText(PUBLISH_FEEDBACK)).toBeNull();
    expect(screen.queryByText('The draft changed on the server')).toBeNull();
    expect(posts(api, loop.id)).toHaveLength(1);
  });

  it('points to the conflict choice when the check after a lost request finds another draft', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const { loop, token } = await savedEditor(api);
    api.override('POST /loops/:id/publish', () => {
      // Lost before admission; B is saved elsewhere before the editor reads the server back.
      api.saveDraftElsewhere(loop.id, B);
      throw new TypeError('Failed to fetch');
    });
    await user.click(publishButton());
    await outcomeToCheck(
      NOT_CONFIRMED,
      `The GraphGoblin API cannot be reached. A check of the server found that the draft saved for this publish is not its current published version, and that the server holds a different draft from it. ${RECOVER}`,
    );
    expect(screen.getByText('The draft changed on the server')).toBeInTheDocument();
    const after = await detail(api, loop.id);
    expect(after.current).toBeUndefined();
    expect(after.draft?.definition.description).toBe('B');
    await waitFor(async () =>
      expect(await loadLocalDraft(loop.id)).toMatchObject({
        synced: false,
        baseToken: token,
        definition: { description: 'A1' },
      }),
    );
    await user.click(publishButton());
    expect(await screen.findByText(CONFLICT_REFUSAL)).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(1);
  });
});

/**
 * The editor for a loop with one variable (so Loop settings shows its Variables field), saved once
 * with description A1. While `reads.fail` is above zero, each of this loop's detail reads fails and
 * counts it down; while `reads.hold` is set, they wait for it.
 */
async function variablesEditor(api: FakeApi) {
  const loop = api.addLoop({
    ...newLoopDefinition('mine'),
    variables: { key: { type: 'string' } },
  });
  const reads: { fail: number; hold: ReturnType<typeof gate> | undefined } = {
    fail: 0,
    hold: undefined,
  };
  api.override('GET /loops/:id', async (call, [id]) => {
    if (id === loop.id && reads.fail > 0) {
      reads.fail -= 1;
      throw new TypeError('Failed to fetch');
    }
    if (id === loop.id && reads.hold) await reads.hold.promise;
    return api.builtIn(call);
  });
  const { queryClient } = renderApp(`/loops/${loop.id}/edit`, api);
  await screen.findByRole('heading', { name: 'mine' });
  await waitFor(() => expect(screen.queryByText(RECONCILING)).toBeNull());
  act(() => useEditorStore.getState().updateMeta({ description: 'A1' }));
  await waitFor(
    () => expect(screen.getByTestId('save-state')).toHaveTextContent('All changes saved'),
    SAVE_WAIT,
  );
  return { user: userEvent.setup(), loop, reads, queryClient };
}

/**
 * The native diagnostic's start: the first Publish is committed as version 1, its reply is lost,
 * and the check of the server after it fails too.
 */
async function committedButUnconfirmed(api: FakeApi) {
  const editor = await variablesEditor(api);
  let lose = true;
  api.override('POST /loops/:id/publish', async (call) => {
    const committed = await api.builtIn(call);
    if (!lose) return committed;
    lose = false;
    editor.reads.fail = 1;
    throw new TypeError('Failed to fetch');
  });
  await editor.user.click(publishButton());
  await outcomeToCheck(NOT_CONFIRMED, CHECK_FAILED_TOO);
  const committed = await detail(api, editor.loop.id);
  expect(committed.current).toMatchObject({ version: 1, definition: { description: 'A1' } });
  expect(committed.draft).toBeUndefined();
  expect(posts(api, editor.loop.id)).toHaveLength(1);
  // The editor's own refresh after the attempt read the loop successfully meanwhile.
  await waitFor(() => expect(screen.getByText('published v1')).toBeInTheDocument());
  await waitFor(() => expect(editor.queryClient.isFetching()).toBe(0));
  return { ...editor, v1: committed.current! };
}

const HELD_REFUSAL =
  'Some fields hold input that is not a valid value yet; complete or discard it first.';

/** Make the Variables text unparsable, as typing `[` before it would; returns the valid text. */
async function holdVariables(user: ReturnType<typeof userEvent.setup>) {
  const show = screen.queryByRole('button', { name: 'Show loop settings' });
  if (show) await user.click(show);
  const valid = getCode('Variables value 1');
  setCode('Variables value 1', `[${valid}`);
  await screen.findByRole('button', { name: 'Discard the unparsed text' });
  return valid;
}

/** Publish with that text held: refused in this editor, with nothing sent for the loop. */
async function refusedPublish(
  user: ReturnType<typeof userEvent.setup>,
  api: FakeApi,
  loopId: string,
  queryClient: QueryClient,
) {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  const before = api.calls.length;
  await user.click(publishButton());
  expect(await screen.findByText(HELD_REFUSAL)).toBeInTheDocument();
  expect(screen.getByText('Publish failed')).toBeInTheDocument();
  await waitFor(() => expect(publishButton()).toHaveTextContent(/^Publish$/));
  expect(loopTraffic(api, loopId, before)).toEqual([]);
}

async function discardVariables(user: ReturnType<typeof userEvent.setup>, valid: string) {
  await user.click(screen.getByRole('button', { name: 'Discard the unparsed text' }));
  await waitFor(() => expect(getCode('Variables value 1')).toBe(valid));
}

describe('Publish after an unknown outcome and a refusal that sent nothing (#237)', () => {
  it('reads the server first after a held-input refusal, and sends no second request', async () => {
    const api = new FakeApi();
    const { user, loop, v1, queryClient } = await committedButUnconfirmed(api);
    const valid = await holdVariables(user);
    await refusedPublish(user, api, loop.id, queryClient);
    // The refusal is the latest attempt's feedback; the earlier notice is replaced.
    expect(screen.queryByText('Publish not confirmed')).toBeNull();
    // An error stays until its × closes it (#627). Closing removes that notice alone: the
    // unresolved request's guidance, with the version last read, stays, and nothing is sent.
    const refusal = screen.getByRole('group', { name: 'Publish failed' });
    expect(refusal).toHaveAttribute('data-notice', 'error');
    const closing = api.calls.length;
    await closeNotice(user, refusal);
    expect(screen.queryByText(HELD_REFUSAL)).toBeNull();
    expect(screen.getByText(UNRESOLVED_V1)).toBeInTheDocument();
    expect(loopTraffic(api, loop.id, closing)).toEqual([]);
    await discardVariables(user, valid);
    expect(puts(api, loop.id)).toHaveLength(1);

    const before = api.calls.length;
    await user.click(publishButton());
    expect(
      await screen.findByText('Nothing to publish: version 1 already holds this draft.'),
    ).toBeInTheDocument();
    expect(loopTraffic(api, loop.id, before)[0]).toBe('GET');
    expect(posts(api, loop.id)).toHaveLength(1);
    expect(puts(api, loop.id)).toHaveLength(1);
    const after = await detail(api, loop.id);
    expect(after.current).toEqual(v1);
    expect(after.draft).toBeUndefined();
    expect(screen.queryByText('Publish failed')).toBeNull();
    expect(
      screen.queryByText(/An earlier Publish request still has no confirmed outcome/),
    ).toBeNull();
    expect(useEditorStore.getState().conflict).toBeUndefined();
  });

  it('stays unresolved through refusals and a failed check, until a check answers', async () => {
    const api = new FakeApi();
    const { user, loop, reads, queryClient } = await committedButUnconfirmed(api);
    let valid = await holdVariables(user);
    await refusedPublish(user, api, loop.id, queryClient);
    await discardVariables(user, valid);

    // The check fails again: still nothing is sent.
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    reads.fail = 1;
    await user.click(publishButton());
    await outcomeToCheck(NOT_CONFIRMED, CHECK_FAILED);
    expect(posts(api, loop.id)).toHaveLength(1);

    valid = await holdVariables(user);
    await refusedPublish(user, api, loop.id, queryClient);
    await discardVariables(user, valid);

    await user.click(publishButton());
    expect(
      await screen.findByText('Nothing to publish: version 1 already holds this draft.'),
    ).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(1);
  });

  it('stays unresolved through a Publish whose save failed, then sends once after a check', async () => {
    const api = new FakeApi();
    const { user, loop, reads, queryClient } = await committedButUnconfirmed(api);
    let saving = false;
    api.override('PUT /loops/:id/draft', (call) =>
      saving ? api.builtIn(call) : problem(503, 'UNAVAILABLE', 'the gateway is restarting'),
    );
    act(() => useEditorStore.getState().updateMeta({ description: 'A2' }));
    await user.click(publishButton());
    expect(
      await screen.findByText('The draft could not be saved; fix the issues below first.'),
    ).toBeInTheDocument();
    expect(posts(api, loop.id)).toHaveLength(1);

    // The draft saves later on its own; an accepted save says nothing about the publication.
    saving = true;
    act(() => useEditorStore.getState().updateMeta({ description: 'A3' }));
    await waitFor(
      () => expect(screen.getByTestId('save-state')).toHaveTextContent('All changes saved'),
      SAVE_WAIT,
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    reads.fail = 1;
    await user.click(publishButton());
    // The whole notice: it is about the earlier request (for A1), whose outcome is still unknown,
    // and says this click sent nothing; it does not present this click's saved A3 as that request's.
    await outcomeToCheck(NOT_CONFIRMED, CHECK_FAILED);
    expect(screen.queryByText(/the draft saved for this publish/)).toBeNull();
    expect(posts(api, loop.id)).toHaveLength(1);
    const pending = await detail(api, loop.id);
    expect(pending.current).toMatchObject({ version: 1, definition: { description: 'A1' } });
    expect(pending.draft?.definition.description).toBe('A3');

    // A check that answers settles it: version 1 holds A1, so A3 is published, once.
    const before = api.calls.length;
    await user.click(publishButton());
    expect(await screen.findByText('Published version 2.')).toBeInTheDocument();
    expect(loopTraffic(api, loop.id, before).slice(0, 2)).toEqual(['GET', 'POST']);
    expect(posts(api, loop.id)).toHaveLength(2);
    expect((await detail(api, loop.id)).current).toMatchObject({
      version: 2,
      definition: { description: 'A3' },
    });
  });

  it('stays unresolved through a refusal met where the request would be sent', async () => {
    const api = new FakeApi();
    const { user, loop, reads, queryClient } = await committedButUnconfirmed(api);
    // While the publish's own save runs, another job for this loop joins the queue behind it.
    const queued = gate();
    let block = true;
    api.override('PUT /loops/:id/draft', async (call) => {
      const answer = await api.builtIn(call);
      if (block) void serializeSave(loop.id, () => queued.promise);
      block = false;
      return answer;
    });
    act(() => useEditorStore.getState().updateMeta({ description: 'A2' }));
    await user.click(publishButton());
    await waitFor(() => expect(puts(api, loop.id)).toHaveLength(2));
    await waitFor(() =>
      expect(screen.getByTestId('save-state')).toHaveTextContent('All changes saved'),
    );
    const valid = await holdVariables(user);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const before = api.calls.length;
    queued.release();
    expect(await screen.findByText(HELD_REFUSAL)).toBeInTheDocument();
    await waitFor(() => expect(publishButton()).toHaveTextContent(/^Publish$/));
    expect(loopTraffic(api, loop.id, before)).toEqual([]);
    expect(posts(api, loop.id)).toHaveLength(1);
    await discardVariables(user, valid);

    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    reads.fail = 1;
    await user.click(publishButton());
    await outcomeToCheck(NOT_CONFIRMED, CHECK_FAILED);
    expect(posts(api, loop.id)).toHaveLength(1);
    expect((await detail(api, loop.id)).draft?.definition.description).toBe('A2');
  });

  it('sends at once after a refusal when the last outcome was known (control)', async () => {
    const api = new FakeApi();
    const { user, loop, reads, queryClient } = await variablesEditor(api);
    await user.click(publishButton());
    expect(await screen.findByText('Published version 1.')).toBeInTheDocument();
    const valid = await holdVariables(user);
    await refusedPublish(user, api, loop.id, queryClient);
    await discardVariables(user, valid);
    act(() => useEditorStore.getState().updateMeta({ description: 'A2' }));
    await waitFor(
      () => expect(screen.getByTestId('save-state')).toHaveTextContent('All changes saved'),
      SAVE_WAIT,
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    // Reads of the loop wait; the request does not.
    const hold = gate();
    reads.hold = hold;
    await user.click(publishButton());
    await waitFor(() => expect(posts(api, loop.id)).toHaveLength(2));
    hold.release();
    expect(await screen.findByText('Published version 2.')).toBeInTheDocument();
  });

  it('sends at once after a refusal when the check after a lost request answered (control)', async () => {
    const api = new FakeApi();
    const { user, loop, reads, queryClient } = await variablesEditor(api);
    let lose = true;
    api.override('POST /loops/:id/publish', (call) => {
      if (!lose) return api.builtIn(call);
      lose = false;
      throw new TypeError('Failed to fetch');
    });
    await user.click(publishButton());
    await outcomeToCheck(NOT_CONFIRMED, RETRY_OFFERED);
    const valid = await holdVariables(user);
    await refusedPublish(user, api, loop.id, queryClient);
    await discardVariables(user, valid);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    const hold = gate();
    reads.hold = hold;
    await user.click(publishButton());
    await waitFor(() => expect(posts(api, loop.id)).toHaveLength(2));
    hold.release();
    expect(await screen.findByText('Published version 1.')).toBeInTheDocument();
  });

  it('does not carry an unresolved request into a newer load of the editor (control)', async () => {
    const api = new FakeApi();
    const { user, loop, reads, queryClient } = await committedButUnconfirmed(api);
    // Reload server draft starts a newer load, from the server's draft as read now.
    api.saveDraftElsewhere(loop.id, {
      ...newLoopDefinition('mine'),
      variables: { key: { type: 'string' } },
      description: 'B',
    });
    act(() => useEditorStore.getState().updateMeta({ description: 'A2' }));
    expect(
      await screen.findByText('The draft changed on the server', undefined, SAVE_WAIT),
    ).toBeInTheDocument();
    const generation = useEditorStore.getState().generation;
    await user.click(screen.getByRole('button', { name: 'Reload server draft' }));
    await waitFor(() => expect(useEditorStore.getState().generation).toBeGreaterThan(generation));
    expect(useEditorStore.getState().definition?.description).toBe('B');
    expect(screen.queryByText('Publish not confirmed')).toBeNull();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    const hold = gate();
    reads.hold = hold;
    await user.click(publishButton());
    await waitFor(() => expect(posts(api, loop.id)).toHaveLength(2));
    hold.release();
    expect(await screen.findByText('Published version 2.')).toBeInTheDocument();
    expect((await detail(api, loop.id)).current).toMatchObject({
      version: 2,
      definition: { description: 'B' },
    });
  });
});

describe('Publish notices (#626)', () => {
  it('announces each attempt once, closes its warning alone, and shows a new attempt afresh', async () => {
    // The app's one shared announcer, as its entry mounts it: renderApp alone mounts none.
    const { container: announcer } = render(<NoticeAnnouncer />);
    const api = new FakeApi();
    const { user, loop, reads, queryClient } = await committedButUnconfirmed(api);
    const spoken = `${NOT_CONFIRMED}. ${CHECK_FAILED}`;

    reads.fail = 1;
    await user.click(publishButton());
    const notice = await outcomeToCheck(NOT_CONFIRMED, CHECK_FAILED);
    // Its title and words are announced once, through the shared announcer, and not again when
    // the same outcome renders again.
    const announced = await within(announcer).findByText(spoken);
    expect(screen.getByText(spoken)).toBe(announced);
    await act(() => Promise.resolve(useEditorStore.getState().select('start')));
    expect(screen.getByText(spoken)).toBe(announced);

    // Closing the warning withdraws it silently and changes nothing else: the status keeps the
    // outcome and its guidance, it stays closed, and nothing is read, saved or sent.
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const before = api.calls.length;
    await closeNotice(user, notice);
    expect(screen.queryByText(spoken)).toBeNull();
    expect(within(publishStatus()).getByText(CHECK_FAILED)).toBeInTheDocument();
    await act(() => Promise.resolve(useEditorStore.getState().select('done')));
    expect(screen.queryByRole('group', { name: NOT_CONFIRMED })).toBeNull();
    expect(publishButton()).toHaveTextContent(/^Publish$/);
    expect(loopTraffic(api, loop.id, before)).toEqual([]);

    // A new deliberate Publish in the same words is a new outcome, shown and announced afresh;
    // it still reads the server first and sends nothing.
    reads.fail = 1;
    await user.click(publishButton());
    await outcomeToCheck(NOT_CONFIRMED, CHECK_FAILED);
    const again = await within(announcer).findByText(spoken);
    expect(again).not.toBe(announced);
    expect(screen.getByText(spoken)).toBe(again);
    expect(posts(api, loop.id)).toHaveLength(1);
  });
});

describe('Readiness beside a refusal that holds the draft (#237)', () => {
  it('does not claim Ready to publish while another loop has the name', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.addLoop(newLoopDefinition('Nightly Triage'));
    const mine = api.addLoop(newLoopDefinition('Daytime Triage'));
    renderApp(`/loops/${mine.id}/edit`, api);
    await screen.findByRole('heading', { name: 'Daytime Triage' });
    expect(await screen.findByText('Ready to publish')).toBeInTheDocument();
    const show = screen.queryByRole('button', { name: 'Show loop settings' });
    if (show) await user.click(show);
    const field = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(field);
    await user.type(field, 'nightly triage');
    await screen.findByText('Another loop already has this name', undefined, SAVE_WAIT);
    expect(screen.getByTestId('save-state')).toHaveTextContent('Not saved: name in use');
    expect(screen.queryByText('Ready to publish')).toBeNull();
    expect(screen.getByText('Validation unavailable')).toHaveAttribute(
      'title',
      'Another loop already has this name; choose a different name before publishing.',
    );
    // Another name ends the refusal; once saved and checked, the draft is ready again.
    await user.type(field, ' b');
    await waitFor(
      () => expect(screen.getByTestId('save-state')).toHaveTextContent('All changes saved'),
      SAVE_WAIT,
    );
    expect(await screen.findByText('Ready to publish')).toBeInTheDocument();
  });

  it('does not claim Ready to publish in a draft conflict', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const { loop } = await savedEditor(api);
    expect(await screen.findByText('Ready to publish')).toBeInTheDocument();
    api.saveDraftElsewhere(loop.id, { ...newLoopDefinition('mine'), description: 'B' });
    act(() => useEditorStore.getState().updateMeta({ description: 'A2' }));
    expect(
      await screen.findByText('The draft changed on the server', undefined, SAVE_WAIT),
    ).toBeInTheDocument();
    expect(screen.queryByText('Ready to publish')).toBeNull();
    expect(screen.getByText('Validation unavailable')).toHaveAttribute(
      'title',
      'The draft changed on the server; reload it or overwrite it first.',
    );
    await user.click(screen.getByRole('button', { name: 'Reload server draft' }));
    expect(await screen.findByText('Ready to publish')).toBeInTheDocument();
  });
});
