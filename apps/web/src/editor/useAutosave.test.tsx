import { loops } from '@graphgoblin/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeApi, problem } from '../__fixtures__/fake-api.js';
import { ApiProvider, createAppClient } from '../api/context.js';
import { keys, useLoop } from '../api/queries.js';
import * as drafts from '../drafts/local-drafts.js';
import { startReachability, useReachability } from '../lib/reachability.js';
import type * as Reachability from '../lib/reachability.js';
import { isOfflineError } from '../lib/utils.js';
import { newLoopDefinition, validateDraft } from './model.js';
import { useEditorStore, type EditorState, type SaveState } from './store.js';
import { useAutosave } from './useAutosave.js';

const recoveryListeners = vi.hoisted(() => new Set<() => void>());
vi.mock('../lib/reachability.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Reachability>();
  return {
    ...actual,
    subscribeApiRecovery: (listener: () => void) => {
      recoveryListeners.add(listener);
      const unsubscribe = actual.subscribeApiRecovery(listener);
      return () => {
        recoveryListeners.delete(listener);
        unsubscribe();
      };
    },
  };
});

const queryClients: QueryClient[] = [];
const loopIds: string[] = [];

async function mountAutosave() {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  const api = new FakeApi();
  const definition = newLoopDefinition('draft recovery');
  const loop = api.addLoop(definition);
  loopIds.push(loop.id);
  const token = api.draftToken(loop.id)!;
  const fetch = vi.fn(api.fetch);
  const requests = (method: string) =>
    fetch.mock.calls.map(([request]) => request).filter((request) => request.method === method);
  const client = createAppClient('http://graphgoblin.test', fetch);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: 1, retryDelay: 0, staleTime: Infinity } },
  });
  queryClients.push(queryClient);
  queryClient.setQueryData(keys.loop(loop.id), await loops.get(client, loop.id));
  useEditorStore.getState().load(loop.id, definition, { baseToken: token });
  const view = renderHook(
    () => {
      useLoop(loop.id); // The loaded editor's active read, without mounting its other components.
      return useAutosave(client, 60_000);
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <ApiProvider client={client}>
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </ApiProvider>
      ),
    },
  );
  return { ...view, api, loop, token, queryClient, requests, client };
}

function notifyRecovery() {
  for (const listener of recoveryListeners) listener();
}

async function failSave(view: Awaited<ReturnType<typeof mountAutosave>>) {
  view.api.offline = true;
  act(() => useEditorStore.getState().updateMeta({ description: 'kept while unreachable' }));
  await act(async () => {
    expect(await view.result.current()).toBe(false);
  });
  await waitFor(() =>
    expect(isOfflineError(view.queryClient.getQueryState(keys.loop(view.loop.id))?.error)).toBe(
      true,
    ),
  );
  expect(useEditorStore.getState().saveState).toBe('offline');
  expect(useReachability.getState().apiReachable).toBe(false);
  expect(navigator.onLine).toBe(true);
  expect(view.requests('PUT')).toHaveLength(1);
  await waitFor(async () =>
    expect(await drafts.loadLocalDraft(view.loop.id)).toMatchObject({
      synced: false,
      definition: { description: 'kept while unreachable' },
      baseToken: view.token,
    }),
  );
}

/** How the API answers a held draft save: as it would, or as a network that drops it. */
type SaveAnswer = 'accept' | 'drop';

/** One held save's answer, which the test may give before the save arrives. */
interface HeldSave {
  answered: Promise<SaveAnswer>;
  answer: (answer: SaveAnswer) => void;
}

function heldSave(): HeldSave {
  let answer: (value: SaveAnswer) => void = () => {};
  const answered = new Promise<SaveAnswer>((resolve) => {
    answer = resolve;
  });
  return { answered, answer };
}

/**
 * Hold each draft save that reaches the API until the test answers it, in the order the saves
 * arrive (the first is 0). A dropped save fails as an unreachable network would; an accepted one
 * gets the API's own answer.
 */
function holdSaves(view: Awaited<ReturnType<typeof mountAutosave>>) {
  const saves = new Map<number, HeldSave>();
  const at = (index: number): HeldSave => {
    const held = saves.get(index) ?? heldSave();
    saves.set(index, held);
    return held;
  };
  let arrived = 0;
  view.api.override('PUT /loops/:id/draft', async (call) => {
    const index = arrived;
    arrived += 1;
    const answer = await at(index).answered;
    if (answer === 'drop') throw new TypeError('Failed to fetch');
    return view.api.builtIn(call);
  });
  return {
    answer: (index: number, answer: SaveAnswer) => at(index).answer(answer),
    /** Accept every save held so far and the next to arrive, so none waits after the test. */
    release: () => {
      for (let index = 0; index <= arrived; index += 1) at(index).answer('accept');
    },
  };
}

afterEach(async () => {
  cleanup();
  expect(recoveryListeners.size).toBe(0);
  for (const queryClient of queryClients.splice(0)) queryClient.clear();
  for (const loopId of loopIds.splice(0)) await drafts.clearLocalDraft(loopId);
  useEditorStore.getState().reset();
  useReachability.setState({ apiReachable: true });
  vi.restoreAllMocks();
});

describe('autosave on API recovery', () => {
  it.each(['offline', 'error'] as const)(
    'saves a pending %s draft with If-Match on the recovery notification',
    async (saveState) => {
      const view = await mountAutosave();
      await failSave(view);
      const reads = view.requests('GET').length;
      await act(async () => {
        await view.result.current();
      });
      expect(view.requests('GET')).toHaveLength(reads);
      // Both current and older error-state drafts use the same recovery path.
      act(() => useEditorStore.getState().setSaveState(saveState));
      view.api.offline = false;
      act(notifyRecovery);
      await waitFor(() => expect(useEditorStore.getState().saveState).toBe('saved'));
      const saved = view.api.callsTo('PUT', `/loops/${view.loop.id}/draft`).at(-1)!;
      expect(saved.headers.get('if-match')).toBe(`"${view.token}"`);
      expect(saved.body).toMatchObject({ definition: { description: 'kept while unreachable' } });
      expect(useEditorStore.getState().baseToken).toBe(view.api.draftToken(view.loop.id));
      expect(await drafts.loadLocalDraft(view.loop.id)).toMatchObject({ synced: true });
    },
  );

  it('stops on a 409 from the recovery retry and keeps the device draft and its base token', async () => {
    const view = await mountAutosave();
    await failSave(view);
    view.api.offline = false;
    view.api.saveDraftElsewhere(view.loop.id, {
      ...newLoopDefinition('changed elsewhere'),
      description: 'theirs',
    });
    act(notifyRecovery);
    await waitFor(() => expect(useEditorStore.getState().saveState).toBe('conflict'));
    expect(useEditorStore.getState().conflict).toEqual({
      serverToken: view.api.draftToken(view.loop.id),
    });
    expect(useEditorStore.getState().baseToken).toBe(view.token);
    expect(useEditorStore.getState().definition?.description).toBe('kept while unreachable');
    expect(view.requests('PUT')[1]?.headers.get('if-match')).toBe(`"${view.token}"`);
    await act(async () => {
      notifyRecovery();
      window.dispatchEvent(new Event('online'));
      expect(await view.result.current()).toBe(false);
    });
    expect(view.requests('PUT')).toHaveLength(2);
    view.unmount();
    expect(await drafts.loadLocalDraft(view.loop.id)).toMatchObject({
      synced: false,
      baseToken: view.token,
    });
    expect(view.requests('PUT')).toHaveLength(2);
  });

  it('serializes repeated recovery notifications and the browser event into one save', async () => {
    const view = await mountAutosave();
    await failSave(view);
    view.api.offline = false;
    // The API's own answer, held until released.
    let finish!: () => void;
    const held = new Promise<void>((resolve) => (finish = resolve));
    view.api.override('PUT /loops/:id/draft', async (call) => {
      await held;
      return view.api.builtIn(call);
    });
    act(notifyRecovery);
    await waitFor(() => expect(view.requests('PUT')).toHaveLength(2));
    act(() => {
      notifyRecovery();
      notifyRecovery();
      window.dispatchEvent(new Event('online'));
    });
    expect(view.requests('PUT')).toHaveLength(2);
    finish();
    await waitFor(() => expect(useEditorStore.getState().saveState).toBe('saved'));
    await act(async () => {
      await view.result.current();
    });
    expect(view.requests('PUT')).toHaveLength(2);
  });

  it('does not land a recovered save in a later generation of the same editor', async () => {
    const view = await mountAutosave();
    await failSave(view);
    view.api.offline = false;
    // The API's own answer, held until released.
    let finish!: () => void;
    const held = new Promise<void>((resolve) => (finish = resolve));
    view.api.override('PUT /loops/:id/draft', async (call) => {
      await held;
      return view.api.builtIn(call);
    });
    act(notifyRecovery);
    await waitFor(() => expect(view.requests('PUT')).toHaveLength(2));
    const generation = useEditorStore.getState().generation;
    act(() =>
      useEditorStore
        .getState()
        .load(view.loop.id, newLoopDefinition('later generation'), { baseToken: 'later-token' }),
    );
    finish();
    await act(async () => {
      await view.result.current();
    });
    expect(useEditorStore.getState()).toMatchObject({
      generation: generation + 1,
      definition: { name: 'later generation' },
      baseToken: 'later-token',
      revision: 0,
      savedRevision: 0,
      saveState: 'saved',
    });
  });

  it('does not loop recovery reads and saves when GET succeeds but PUT keeps failing', async () => {
    const view = await mountAutosave();
    const stop = startReachability(view.queryClient, view.client);
    try {
      view.api.override('PUT /loops/:id/draft', () => {
        throw new TypeError('Failed to fetch');
      });
      act(() => useEditorStore.getState().updateMeta({ description: 'kept on this device' }));
      await act(async () => {
        expect(await view.result.current()).toBe(false);
      });
      // The real reachability signal fires on the successful recovery read. One retry is enough:
      // another failed PUT cannot continually refetch a healthy read for the same revision.
      await act(async () => {
        expect(await view.result.current()).toBe(false);
      });
      expect(view.requests('PUT')).toHaveLength(3); // Initial save, recovery, explicit flush.
      expect(view.requests('GET')).toHaveLength(2); // Load and the one recovery read.
      expect(useReachability.getState().apiReachable).toBe(true);
      expect(useEditorStore.getState().saveState).toBe('offline');
      expect(await drafts.loadLocalDraft(view.loop.id)).toMatchObject({ synced: false });
    } finally {
      stop();
    }
  });

  it('unsubscribes on unmount so later recovery cannot retry its offline draft', async () => {
    const view = await mountAutosave();
    await failSave(view);
    view.unmount();
    view.api.offline = false;
    act(notifyRecovery);
    expect(view.requests('PUT')).toHaveLength(1);
    expect(recoveryListeners.size).toBe(0);
    expect(await drafts.loadLocalDraft(view.loop.id)).toMatchObject({ synced: false });
  });
});

it.each([
  ['flush', false],
  ['browser reconnect', false],
  ['API recovery', false],
  ['flush', true],
] as const)(
  "second review F1: %s keeps this editor's newer mirror safe (queued after response=%s)",
  async (savePath, afterResponse) => {
    const view = await mountAutosave();
    const recording = vi.spyOn(drafts, 'recordServerSave');
    const mirrors = vi.spyOn(drafts, 'saveLocalDraft');
    let queued = false;
    if (afterResponse) {
      const get = IDBObjectStore.prototype.get;
      vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (
        this: IDBObjectStore,
        key,
      ) {
        const request = get.call(this, key);
        if (key === view.loop.id && useEditorStore.getState().baseToken !== view.token)
          request.addEventListener(
            'success',
            () => {
              if (queued) return;
              queued = true;
              act(() =>
                useEditorStore.getState().updateMeta({ description: 'newer mirrored edit' }),
              );
            },
            { once: true },
          );
        return request;
      });
    }
    let releaseFirst = () => {};
    let releaseSecond = () => {};
    const first = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const second = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let requests = 0;
    let firstToken: string | undefined;
    view.api.override('PUT /loops/:id/draft', async (call) => {
      const number = ++requests;
      await (number === 1 ? first : second);
      const response = await view.api.builtIn(call);
      if (number === 1) firstToken = view.api.draftToken(view.loop.id);
      return response;
    });
    let flushing: Promise<boolean> | undefined;
    try {
      act(() => {
        useEditorStore.getState().updateMeta({ description: 'sent edit' });
        if (savePath === 'flush') flushing = view.result.current();
        else if (savePath === 'browser reconnect') window.dispatchEvent(new Event('online'));
        else notifyRecovery();
      });
      await waitFor(() => expect(view.requests('PUT')).toHaveLength(1));
      if (!afterResponse) {
        act(() => useEditorStore.getState().updateMeta({ description: 'newer mirrored edit' }));
        await waitFor(async () =>
          expect(await drafts.loadLocalDraft(view.loop.id)).toMatchObject({
            definition: { description: 'newer mirrored edit' },
            baseToken: view.token,
          }),
        );
      }
      act(releaseFirst);
      await waitFor(() => expect(view.requests('PUT')).toHaveLength(2));
      expect(recording).toHaveBeenNthCalledWith(
        1,
        view.loop.id,
        expect.objectContaining({ description: 'sent edit' }),
        firstToken,
        view.token,
      );
      await waitFor(async () =>
        expect(await drafts.loadLocalDraft(view.loop.id)).toMatchObject({
          synced: false,
          definition: { description: 'newer mirrored edit' },
          baseToken: firstToken,
        }),
      );
      if (afterResponse) {
        expect(queued).toBe(true);
        expect(mirrors).toHaveBeenLastCalledWith(
          expect.objectContaining({
            definition: expect.objectContaining({ description: 'newer mirrored edit' }),
            baseToken: firstToken,
          }),
        );
      }
      expect(drafts.cachedLocalDraft(view.loop.id)?.durable).toBe(true);
      await act(async () => {
        releaseSecond();
        await flushing;
      });
      await waitFor(() => expect(useEditorStore.getState().saveState).toBe('saved'));
      expect(recording).toHaveBeenNthCalledWith(
        2,
        view.loop.id,
        expect.objectContaining({ description: 'newer mirrored edit' }),
        view.api.draftToken(view.loop.id),
        firstToken,
      );
    } finally {
      releaseFirst();
      releaseSecond();
    }
  },
);

describe('save notice episodes (#626)', () => {
  /** Loop settings the definition schema refuses, so autosave holds the draft as invalid. */
  const refusedSettings = { maxNodeVisits: 'many' };
  /** The draft saves that reached the API; one made while it is unreachable never does. */
  const reached = (view: Awaited<ReturnType<typeof mountAutosave>>) =>
    view.api.callsTo('PUT', `/loops/${view.loop.id}/draft`);

  it('ends an episode when a different save condition settles, and not before', async () => {
    const view = await mountAutosave();
    await failSave(view);
    const { generation } = useEditorStore.getState();
    const outage = useEditorStore.getState().saveOccurrence;
    expect(outage).toBeDefined();
    const reads = view.requests('GET').length;
    /** Save now; the save fails as `saveState`, after `writes` draft requests in all. */
    const settle = async (
      saveState: SaveState,
      condition: EditorState['saveNoticeCondition'],
      writes: number,
    ) => {
      await act(async () => {
        expect(await view.result.current()).toBe(false);
      });
      const state = useEditorStore.getState();
      expect(state).toMatchObject({
        generation,
        saveState,
        saveNoticeCondition: condition,
        savedRevision: 0,
      });
      expect(view.requests('PUT')).toHaveLength(writes);
      expect(state.saveOccurrence).toBeDefined();
      return state.saveOccurrence;
    };

    // Failing again while the API is still unreachable continues the same outage.
    expect(await settle('offline', 'offline', 2)).toBe(outage);

    // Input the schema refuses is another condition: an episode of its own; nothing is sent.
    act(() => useEditorStore.getState().updateSettings(refusedSettings));
    expect(validateDraft(useEditorStore.getState().definition!).schemaValid).toBe(false);
    const invalid = await settle('invalid', 'invalid', 2);
    expect(invalid).not.toBe(outage);

    // Undone, the draft is valid again, and the API still unreachable: a new outage.
    act(() => useEditorStore.getState().undo());
    const unreachable = await settle('offline', 'offline', 3);
    expect([outage, invalid]).not.toContain(unreachable);

    // Reachable again, the API refuses the save: an error, which ends that outage.
    view.api.offline = false;
    view.api.override('PUT /loops/:id/draft', () =>
      problem(400, 'VALIDATION_FAILED', 'the request did not match the schema'),
    );
    const refused = await settle('error', undefined, 4);
    expect([outage, invalid, unreachable]).not.toContain(refused);
    const sent = useEditorStore.getState().definition;
    const answered = reached(view);
    expect(answered).toHaveLength(1);
    expect(answered[0]?.headers.get('if-match')).toBe(`"${view.token}"`);
    expect(answered[0]?.body).toMatchObject({ definition: sent });

    // Unreachable once more after that error: a new outage, not one before it.
    view.api.offline = true;
    const later = await settle('offline', 'offline', 5);
    expect([outage, invalid, unreachable, refused]).not.toContain(later);
    expect(useEditorStore.getState()).toMatchObject({ revision: 3, baseToken: view.token });
    expect(view.requests('GET')).toHaveLength(reads);
  });

  it('ends an outage when the API accepts an older revision, without calling the newer one saved', async () => {
    const view = await mountAutosave();
    await failSave(view);
    const { generation } = useEditorStore.getState();
    const outage = useEditorStore.getState().saveOccurrence;
    expect(outage).toBeDefined();
    const saves = holdSaves(view);
    try {
      // The recovered save of revision 1 is held, and an edit meanwhile makes revision 2.
      view.api.offline = false;
      act(notifyRecovery);
      await waitFor(() => expect(reached(view)).toHaveLength(1));
      expect(useEditorStore.getState()).toMatchObject({
        revision: 1,
        saveState: 'saving',
        saveNoticeCondition: 'offline',
      });
      act(() => useEditorStore.getState().updateMeta({ description: 'newer edit' }));
      expect(useEditorStore.getState()).toMatchObject({
        revision: 2,
        saveState: 'pending',
        saveNoticeCondition: 'offline',
      });
      expect(useEditorStore.getState().saveOccurrence).toBe(outage);

      // The API accepts revision 1, which ends the outage; revision 2 is sent next, on its base.
      saves.answer(0, 'accept');
      await waitFor(() => expect(reached(view)).toHaveLength(2));
      const accepted = view.api.draftToken(view.loop.id);
      expect(accepted).not.toBe(view.token);
      const sending = useEditorStore.getState();
      expect(sending).toMatchObject({
        generation,
        revision: 2,
        saveState: 'saving',
        saveNoticeCondition: undefined,
        baseToken: accepted,
      });
      expect(sending.savedRevision).not.toBe(sending.revision);
      expect(sending.acknowledged?.revision).not.toBe(sending.revision);
      const [older, newer] = reached(view);
      expect(older?.headers.get('if-match')).toBe(`"${view.token}"`);
      expect(older?.body).toMatchObject({
        definition: { description: 'kept while unreachable' },
      });
      expect(newer?.headers.get('if-match')).toBe(`"${accepted}"`);
      expect(newer?.body).toMatchObject({ definition: { description: 'newer edit' } });

      // Revision 2's save is dropped by the network: the same condition, but a new outage.
      saves.answer(1, 'drop');
      await waitFor(() => expect(useEditorStore.getState().saveState).toBe('offline'));
      const failed = useEditorStore.getState();
      expect(failed).toMatchObject({
        generation,
        revision: 2,
        saveNoticeCondition: 'offline',
        baseToken: accepted,
      });
      expect(failed.savedRevision).not.toBe(failed.revision);
      expect(failed.saveOccurrence).toBeDefined();
      expect(failed.saveOccurrence).not.toBe(outage);
      expect(view.requests('PUT')).toHaveLength(3);
      expect(view.api.draftToken(view.loop.id)).toBe(accepted);
    } finally {
      saves.release();
    }
  });

  it('ends an invalid episode when the API accepts an older revision, so the newer invalid one is new', async () => {
    const view = await mountAutosave();
    const { generation } = useEditorStore.getState();
    act(() => useEditorStore.getState().updateMeta({ description: 'a valid edit' }));
    act(() => useEditorStore.getState().updateSettings(refusedSettings));
    expect(validateDraft(useEditorStore.getState().definition!).schemaValid).toBe(false);
    await act(async () => {
      expect(await view.result.current()).toBe(false);
    });
    expect(useEditorStore.getState()).toMatchObject({
      generation,
      revision: 2,
      savedRevision: 0,
      saveState: 'invalid',
      saveNoticeCondition: 'invalid',
    });
    const episode = useEditorStore.getState().saveOccurrence;
    expect(episode).toBeDefined();
    expect(view.requests('PUT')).toHaveLength(0);
    const saves = holdSaves(view);
    try {
      // Undone, revision 3 is valid again and its save is held; an edit makes revision 4 invalid.
      act(() => useEditorStore.getState().undo());
      const valid = useEditorStore.getState().definition;
      const flushing = view.result.current();
      await waitFor(() => expect(reached(view)).toHaveLength(1));
      expect(useEditorStore.getState()).toMatchObject({
        revision: 3,
        saveState: 'saving',
        saveNoticeCondition: 'invalid',
      });
      act(() => useEditorStore.getState().updateSettings(refusedSettings));
      expect(useEditorStore.getState()).toMatchObject({
        revision: 4,
        saveState: 'pending',
        saveNoticeCondition: 'invalid',
      });
      expect(useEditorStore.getState().saveOccurrence).toBe(episode);

      // The API accepts revision 3, which ends the invalid episode. Revision 4 is not sent: it
      // settles invalid as an episode of its own, in the same condition.
      await act(async () => {
        saves.answer(0, 'accept');
        expect(await flushing).toBe(false);
      });
      const accepted = view.api.draftToken(view.loop.id);
      expect(accepted).not.toBe(view.token);
      const settled = useEditorStore.getState();
      expect(settled).toMatchObject({
        generation,
        revision: 4,
        saveState: 'invalid',
        saveNoticeCondition: 'invalid',
        baseToken: accepted,
      });
      expect(settled.savedRevision).not.toBe(settled.revision);
      expect(settled.acknowledged?.revision).not.toBe(settled.revision);
      expect(settled.saveOccurrence).toBeDefined();
      expect(settled.saveOccurrence).not.toBe(episode);
      const answered = reached(view);
      expect(answered).toHaveLength(1);
      expect(view.requests('PUT')).toHaveLength(1);
      expect(answered[0]?.headers.get('if-match')).toBe(`"${view.token}"`);
      expect(answered[0]?.body).toMatchObject({ definition: valid });
    } finally {
      saves.release();
    }
  });

  it('gives a new editor load an outage of its own, apart from the earlier load and its answer', async () => {
    const view = await mountAutosave();
    await failSave(view);
    const earlier = useEditorStore.getState();
    const outage = earlier.saveOccurrence;
    expect(outage).toBeDefined();
    const saves = holdSaves(view);
    try {
      // The earlier load's recovered save is held when the editor loads again.
      view.api.offline = false;
      act(notifyRecovery);
      await waitFor(() => expect(reached(view)).toHaveLength(1));
      expect(useEditorStore.getState().saveOccurrence).toBe(outage);
      const later = newLoopDefinition('later load');
      act(() => {
        useEditorStore.getState().load(view.loop.id, later, { baseToken: 'later-token' });
      });
      expect(useEditorStore.getState()).toMatchObject({
        generation: earlier.generation + 1,
        revision: 0,
        saveState: 'saved',
        saveNoticeCondition: undefined,
        saveOccurrence: undefined,
      });

      // Unreachable again, the new load's save waits behind the earlier one's, then fails.
      view.api.offline = true;
      act(() => useEditorStore.getState().updateMeta({ description: 'new load edit' }));
      const flushing = view.result.current();
      expect(view.requests('PUT')).toHaveLength(2);
      await act(async () => {
        saves.answer(0, 'accept');
        expect(await flushing).toBe(false);
      });
      const now = useEditorStore.getState();
      expect(now).toMatchObject({
        generation: earlier.generation + 1,
        definition: { name: 'later load', description: 'new load edit' },
        revision: 1,
        savedRevision: 0,
        saveState: 'offline',
        saveNoticeCondition: 'offline',
        baseToken: 'later-token',
      });
      expect(now.saveOccurrence).toBeDefined();
      expect(now.saveOccurrence).not.toBe(outage);

      // Each load's save carried that load's base. Only the earlier one reached the API, which
      // accepted it for that load alone.
      const writes = view.requests('PUT');
      expect(writes).toHaveLength(3);
      expect(writes[1]?.headers.get('if-match')).toBe(`"${view.token}"`);
      expect(writes[2]?.headers.get('if-match')).toBe('"later-token"');
      const answered = reached(view);
      expect(answered).toHaveLength(1);
      expect(answered[0]?.body).toMatchObject({
        definition: { name: 'draft recovery', description: 'kept while unreachable' },
      });
      expect(view.api.draftToken(view.loop.id)).not.toBe(view.token);
    } finally {
      saves.release();
    }
  });
});
