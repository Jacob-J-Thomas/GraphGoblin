import { type LoopDefinitionInput } from '@graphgoblin/contracts';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FakeApi } from '../__fixtures__/fake-api.js';
import { renderApp } from '../__fixtures__/render.js';
import {
  deviceKeys,
  formatThreeDraft,
  storeRawDeviceRecord,
} from '../__fixtures__/device-drafts.js';
import { REPORT_NOTICE_MS } from '../components/ui/notice.js';
import * as drafts from '../drafts/local-drafts.js';
import { newLoopDefinition } from './model.js';
import { useEditorStore } from './store.js';

/** Holds the IndexedDB write of the restored copy until released. */
const gate = vi.hoisted(() => ({
  hold: false,
  failArchive: false,
  release: (): void => undefined,
}));

vi.mock('../drafts/local-drafts.js', async (importOriginal) => {
  const actual = await importOriginal<typeof drafts>();
  return {
    ...actual,
    saveLocalDraft: async (draft: Parameters<typeof actual.saveLocalDraft>[0]) => {
      if (gate.hold && draft.definition.name === 'older local copy') {
        await new Promise<void>((resolve) => (gate.release = resolve));
      }
      return actual.saveLocalDraft(draft);
    },
    saveArchivedDraft: async (draft: Parameters<typeof actual.saveArchivedDraft>[0]) => {
      if (gate.failArchive) throw new Error('simulated archive failure');
      return actual.saveArchivedDraft(draft);
    },
  };
});

const BLOCKED = 'This browser holds a device draft this build cannot open';
const notice = (kind: string, name: string, loopId: string, savedAt: string) =>
  `This browser holds ${kind} of “${name}” (loop ${loopId}), saved ${savedAt}, in format 3. This build opens only format 4 drafts and does not convert older ones. Discarding removes only this copy from this browser; the loop on the server and drafts in other browsers stay as they are.`;
/** Added for an unsaved or set-aside copy: editing waits for its discard, not its export. */
const PAUSED =
  'Editing and autosave stay paused until this unsupported copy is explicitly discarded. Exporting keeps it and does not resume editing.';
const RESTORED = 'Restored unsaved changes from this device.';
/** The save notice of an edit kept on this device while the API cannot be reached. */
const OFFLINE_SAVE = 'Offline: the draft is kept on this device and saved when the API is back.';
/** Notice prose as its notice shows it, not as a shared announcer may repeat it (#626). */
const SHOWN = { selector: '[data-notice] *' };

/** The shared notice (#626) whose title or prose is `text`. */
function noticeWith(text: string) {
  return screen.getByText(text).closest<HTMLElement>('[data-notice]')!;
}

/** A required choice (#626): a decision notice, with no × to close it. */
function expectDecision(element: HTMLElement) {
  expect(element).toHaveAttribute('data-notice', 'decision');
  expect(within(element).queryByRole('button', { name: 'Dismiss notice' })).toBeNull();
}

describe('unsupported device drafts', () => {
  it('pauses editing for an older unsaved draft, never converts or saves it, and opens the editor only after an explicit discard', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(newLoopDefinition('server copy'));
    const old = formatThreeDraft(loop.id, 'legacy device copy', 'yesterday');
    await storeRawDeviceRecord(deviceKeys(loop.id).active, old);
    renderApp(`/loops/${loop.id}/edit`, api);

    expect(await screen.findByText(BLOCKED)).toBeVisible();
    const unsupported = noticeWith('Unsupported device draft (format 3)');
    expect(unsupported).toHaveTextContent(
      notice('an unsaved draft', 'legacy device copy', loop.id, 'yesterday'),
    );
    // Export and Discard are the only way it goes: no × can hide that path.
    expectDecision(unsupported);
    const discard = screen.getByRole('button', { name: 'Discard this device draft' });
    // Discard is described by all of the prose, including that editing waits for the discard.
    expect(discard).toHaveAccessibleDescription(
      `${notice('an unsaved draft', 'legacy device copy', loop.id, 'yesterday')} ${PAUSED}`,
    );
    expect(screen.queryByRole('heading', { name: 'server copy' })).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(api.callsTo('PUT', `/loops/${loop.id}/draft`)).toHaveLength(0);
    expect(await drafts.loadLocalDraft(loop.id)).toEqual(old);
    expect(await drafts.loadArchivedDrafts(loop.id)).toEqual([]);

    // Export hands over the stored record exactly; it does not convert it.
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:old');
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    await user.click(screen.getByRole('button', { name: 'Export this device draft' }));
    const exported = createObjectURL.mock.calls[0]?.[0];
    if (!(exported instanceof Blob)) throw new Error('Expected the export to be a Blob.');
    expect(JSON.parse(await exported.text())).toEqual(old);
    expect(click).toHaveBeenCalled();
    createObjectURL.mockRestore();
    click.mockRestore();
    // Exporting keeps the copy, and the decision about it.
    expect(unsupported).toBeInTheDocument();

    await user.click(discard);
    expect(await screen.findByRole('heading', { name: 'server copy' })).toBeInTheDocument();
    expect(screen.queryByText(BLOCKED)).toBeNull();
    expect(await drafts.loadLocalDraft(loop.id)).toBeUndefined();
    expect(await drafts.loadArchivedDrafts(loop.id)).toEqual([]);
    expect(api.loops.get(loop.id)?.draft?.definition.name).toBe('server copy');
  });

  it('pauses editing for an older set-aside draft and keeps the current device draft', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(newLoopDefinition('server copy'));
    const current = {
      loopId: loop.id,
      definition: newLoopDefinition('current device work'),
      savedAt: '2999-01-01T00:00:00.000Z',
      synced: false,
    };
    await drafts.saveLocalDraft(current);
    const old = formatThreeDraft(loop.id, 'set aside long ago', 'last year');
    await storeRawDeviceRecord(deviceKeys(loop.id).setAside, old);
    renderApp(`/loops/${loop.id}/edit`, api);
    expect(await screen.findByText(BLOCKED)).toBeVisible();
    expect(noticeWith('Unsupported device draft (format 3)')).toHaveTextContent(
      notice('a set-aside draft', 'set aside long ago', loop.id, 'last year'),
    );
    expect(await drafts.loadSetAsideDraft(loop.id)).toEqual(old);
    await user.click(screen.getByRole('button', { name: 'Discard this device draft' }));
    expect(await screen.findByRole('heading', { name: 'current device work' })).toBeInTheDocument();
    expect(await drafts.loadSetAsideDraft(loop.id)).toBeUndefined();
    expect((await drafts.loadLocalDraft(loop.id))?.definition.name).toBe('current device work');
  });

  it('lists an older archived copy without blocking the editor and discards only that copy', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(newLoopDefinition('server copy'));
    const old = formatThreeDraft(loop.id, 'archived original', 'long ago');
    const backup = {
      loopId: loop.id,
      definition: newLoopDefinition('current backup'),
      savedAt: 'backup time',
      synced: false,
    };
    await storeRawDeviceRecord(deviceKeys(loop.id).archive, [old, backup]);
    renderApp(`/loops/${loop.id}/edit`, api);
    expect(await screen.findByRole('heading', { name: 'server copy' })).toBeInTheDocument();
    // The server can open the editor before the separate durable archive read completes.
    // Wait for that inventory's actual presentation before checking its copies and choices.
    await screen.findByRole('group', { name: 'Unsupported device draft (format 3)' });
    expect(screen.queryByText(BLOCKED)).toBeNull();
    expect(noticeWith('Unsupported device draft (format 3)')).toHaveTextContent(
      notice('an archived copy', 'archived original', loop.id, 'long ago'),
    );
    expect(screen.getByText('Saved device backup')).toBeVisible();
    // A backup goes only by its own Discard: it has no ×.
    expectDecision(noticeWith('Saved device backup'));
    await user.click(screen.getByRole('button', { name: 'Discard this device draft' }));
    await waitFor(() =>
      expect(screen.queryByText('Unsupported device draft (format 3)')).toBeNull(),
    );
    expect(await drafts.loadArchivedDrafts(loop.id)).toEqual([backup]);
    expect(screen.getByText('Saved device backup')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Discard this device copy' }));
    await waitFor(() => expect(screen.queryByText('Saved device backup')).toBeNull());
    expect(await drafts.loadArchivedDrafts(loop.id)).toEqual([]);
  });

  it('names an unnamed draft of an unknown format and pauses editing while offline too', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.offline = true;
    const loop = api.addLoop(newLoopDefinition('offline loop'));
    const odd = { loopId: loop.id, definition: { nodes: [] }, savedAt: 'then', synced: false };
    await storeRawDeviceRecord(deviceKeys(loop.id).active, odd);
    renderApp(`/loops/${loop.id}/edit`, api);
    expect(await screen.findByText(BLOCKED)).toBeVisible();
    expect(noticeWith('Unsupported device draft (an unknown format)')).toHaveTextContent(
      `This browser holds an unsaved draft of this loop (loop ${loop.id}), saved then, in an unknown format.`,
    );
    expect(await drafts.loadLocalDraft(loop.id)).toEqual(odd);
    // Closing the paused page's explanation removes its words only: editing stays paused, and
    // the copy and its choices stay.
    const blocked = noticeWith(BLOCKED);
    expect(blocked).toHaveAttribute('data-notice', 'warning');
    await user.click(within(blocked).getByRole('button', { name: 'Dismiss notice' }));
    expect(blocked).not.toBeInTheDocument();
    expect(screen.queryByTestId('save-state')).toBeNull();
    expect(screen.getByRole('button', { name: 'Discard this device draft' })).toBeVisible();
    expect(await drafts.loadLocalDraft(loop.id)).toEqual(odd);
  });

  it.each([
    ['no definition', {}],
    ['a null definition', { definition: null }],
    ['a text definition', { definition: 'not a definition' }],
  ])(
    'keeps export and discard for a record with %s instead of failing to render',
    async (_name, extra) => {
      const user = userEvent.setup();
      const api = new FakeApi();
      const loop = api.addLoop(newLoopDefinition('server copy'));
      const record = { loopId: loop.id, savedAt: 'then', synced: false, ...extra };
      await storeRawDeviceRecord(deviceKeys(loop.id).active, record);
      renderApp(`/loops/${loop.id}/edit`, api);
      expect(await screen.findByText(BLOCKED)).toBeVisible();
      expect(noticeWith('Unsupported device draft (an unknown format)')).toHaveTextContent(
        `This browser holds an unsaved draft of this loop (loop ${loop.id}), saved then, in an unknown format.`,
      );
      const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:record');
      const click = vi
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(() => undefined);
      await user.click(screen.getByRole('button', { name: 'Export this device draft' }));
      const exported = createObjectURL.mock.calls[0]?.[0];
      if (!(exported instanceof Blob)) throw new Error('Expected the export to be a Blob.');
      expect(JSON.parse(await exported.text())).toEqual(record);
      createObjectURL.mockRestore();
      click.mockRestore();
      await user.click(screen.getByRole('button', { name: 'Discard this device draft' }));
      expect(await screen.findByRole('heading', { name: 'server copy' })).toBeInTheDocument();
      expect(await drafts.loadLocalDraft(loop.id)).toBeUndefined();
    },
  );

  it('keeps the copy and says so when a discard cannot be written', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(newLoopDefinition('server copy'));
    const old = formatThreeDraft(loop.id, 'stuck copy', 'earlier');
    await storeRawDeviceRecord(deviceKeys(loop.id).active, old);
    renderApp(`/loops/${loop.id}/edit`, api);
    await screen.findByText(BLOCKED);
    const clearing = vi
      .spyOn(drafts, 'clearActiveLocalDraft')
      .mockRejectedValueOnce(new Error('storage refused'));
    try {
      await user.click(screen.getByRole('button', { name: 'Discard this device draft' }));
      const message = await screen.findByText(
        'The device copy could not be discarded. It is retained; retry when device storage is available.',
        SHOWN,
      );
      expect(message).toBeVisible();
      // A storage failure is a warning, kept until its ×, beside the copy's own choices.
      const failure = message.closest<HTMLElement>('[data-notice]')!;
      expect(failure).toHaveAttribute('data-notice', 'warning');
      expect(within(failure).getByRole('button', { name: 'Dismiss notice' })).toBeVisible();
      expect(screen.getByText(BLOCKED)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Discard this device draft' })).toBeVisible();
      expect(await drafts.loadLocalDraft(loop.id)).toEqual(old);
    } finally {
      clearing.mockRestore();
    }
  });
});

describe('restoring a set-aside copy', () => {
  it('restores unfinished current JSONata into the editor instead of treating it as unsupported', async () => {
    const api = new FakeApi();
    const loop = api.addLoop(newLoopDefinition('server copy'));
    const definition: LoopDefinitionInput = {
      ...newLoopDefinition('unfinished local expression'),
      nodes: [
        { id: 'start', kind: 'trigger', label: 'Start', config: { type: 'manual' } },
        {
          id: 'done',
          kind: 'exit',
          label: 'Done',
          config: { returns: '(' },
        },
      ],
    };
    await drafts.saveLocalDraft({
      loopId: loop.id,
      definition,
      savedAt: '2999-01-01T00:00:00.000Z',
      synced: false,
    });
    renderApp(`/loops/${loop.id}/edit`, api);
    expect(
      await screen.findByRole('heading', { name: 'unfinished local expression' }),
    ).toBeInTheDocument();
    expect(await screen.findByText(RESTORED, SHOWN)).toBeInTheDocument();
    expect(useEditorStore.getState().definition).toEqual(definition);
    expect(screen.queryByText(/Unsupported device draft/)).toBeNull();
    expect(await drafts.loadArchivedDrafts(loop.id)).toEqual([]);
    expect((await drafts.loadLocalDraft(loop.id))?.definition).toEqual(definition);
  });

  it('pauses editing when an earlier set-aside copy cannot be archived, and continues once the blocked copy is discarded', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(newLoopDefinition('server copy'));
    const earlier = {
      loopId: loop.id,
      definition: newLoopDefinition('earlier set-aside'),
      savedAt: '1800-01-01T00:00:00.000Z',
      synced: false,
    };
    const stale = {
      loopId: loop.id,
      definition: newLoopDefinition('stale device work'),
      savedAt: '1900-01-01T00:00:00.000Z',
      synced: false,
      baseToken: 'old-token',
    };
    await drafts.saveSetAsideDraft(earlier);
    await drafts.saveLocalDraft(stale);
    gate.failArchive = true;
    try {
      renderApp(`/loops/${loop.id}/edit`, api);
      expect(await screen.findByText('Device copy preservation failed')).toBeInTheDocument();
      expect(screen.getByText('This device copy could not be preserved')).toBeVisible();
      const unpreserved = noticeWith('This device copy could not be preserved');
      expectDecision(unpreserved);
      // The explanation is an error, kept until its ×. Closing it removes its words only: the
      // editor stays paused, and the copy and its choices stay.
      const failed = noticeWith('Device copy preservation failed');
      expect(failed).toHaveAttribute('data-notice', 'error');
      await user.click(within(failed).getByRole('button', { name: 'Dismiss notice' }));
      expect(failed).not.toBeInTheDocument();
      expect(screen.queryByTestId('save-state')).toBeNull();
      expect(unpreserved).toBeInTheDocument();
      // The stale copy is unsaved work, yet nothing autosaves while the page is paused.
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect(api.callsTo('PUT', `/loops/${loop.id}/draft`)).toHaveLength(0);
      expect(await drafts.loadSetAsideDraft(loop.id)).toEqual(earlier);
      expect(await drafts.loadLocalDraft(loop.id)).toEqual(stale);
      await user.click(screen.getByRole('button', { name: 'Discard this device copy' }));
      expect(await screen.findByRole('heading', { name: 'server copy' })).toBeInTheDocument();
      expect(await screen.findByText('The server has a newer draft')).toBeVisible();
      expect(await drafts.loadLocalDraft(loop.id)).toBeUndefined();
      expect(await drafts.loadSetAsideDraft(loop.id)).toEqual(earlier);
    } finally {
      gate.failArchive = false;
    }
  });

  it('closes the restore report silently and keeps it closed while the restored editor generation is edited', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(newLoopDefinition('server copy'));
    await drafts.saveLocalDraft({
      loopId: loop.id,
      definition: newLoopDefinition('older local copy'),
      savedAt: '2026-10-01T00:00:00.000Z',
      synced: false,
    });
    renderApp(`/loops/${loop.id}/edit`, api);
    const use = await screen.findByRole('button', { name: "Use this device's copy instead" });
    // The set-aside copy is a required choice, which goes once it is answered.
    expectDecision(use.closest<HTMLElement>('[data-notice]')!);
    await user.click(use);
    const shown = await screen.findByText(RESTORED, SHOWN);
    await waitFor(() => expect(screen.queryByText('The server has a newer draft')).toBeNull());
    // The restore is a report: it asks nothing, and its × closes it.
    const restored = shown.closest<HTMLElement>('[data-notice]')!;
    expect(restored).toHaveAttribute('data-notice', 'report');
    const { generation, revision } = useEditorStore.getState();
    expect(useEditorStore.getState().definition).toMatchObject({ name: 'older local copy' });
    const status = screen.getByTestId('save-state');
    expect(status).not.toHaveFocus();

    await user.click(within(restored).getByRole('button', { name: 'Dismiss notice' }));
    // Its × held focus, and no other notice in the editor has a × to take it (#626), so the close
    // itself returns focus to the save status: at once, not to the control after the notices nor
    // by later activity.
    expect(status).toHaveFocus();
    expect(status).toHaveAttribute('tabindex', '-1');
    // Closing removes it only (#626): no words take its place, and the restored draft, its
    // editor generation and revision, and its device copy stay as they were. Nothing publishes.
    expect(restored).not.toBeInTheDocument();
    expect(screen.queryByText(RESTORED)).toBeNull();
    expect(screen.queryByText(/dismissed/i)).toBeNull();
    expect(useEditorStore.getState()).toMatchObject({
      generation,
      revision,
      definition: { name: 'older local copy' },
    });
    expect(api.callsTo('POST', `/loops/${loop.id}/publish`)).toHaveLength(0);
    expect(screen.getByRole('heading', { name: 'older local copy' })).toBeInTheDocument();
    expect(await drafts.loadLocalDraft(loop.id)).toMatchObject({
      definition: { name: 'older local copy' },
    });

    // An edit of the same editor generation does not bring it back.
    act(() => useEditorStore.getState().updateMeta({ description: 'edited after dismissal' }));
    expect(useEditorStore.getState().generation).toBe(generation);
    expect(screen.queryByText(RESTORED)).toBeNull();
  });

  it('lets the restore report clear itself on time without taking focus from another control', async () => {
    // Only what a report's time reads is faked, as in the shared notice's own tests, and it
    // moves on with real time: loading, storage and user events run as usual until the jump.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({
        advanceTimers: (ms) => {
          vi.advanceTimersByTime(ms);
        },
      });
      const api = new FakeApi();
      const loop = api.addLoop(newLoopDefinition('server copy'));
      await drafts.saveLocalDraft({
        loopId: loop.id,
        definition: newLoopDefinition('older local copy'),
        savedAt: '2026-10-01T00:00:00.000Z',
        synced: false,
      });
      renderApp(`/loops/${loop.id}/edit`, api);
      const use = await screen.findByRole('button', { name: "Use this device's copy instead" });
      await user.click(use);
      const shown = await screen.findByText(RESTORED, SHOWN);
      await waitFor(() => expect(screen.queryByText('The server has a newer draft')).toBeNull());
      const restored = shown.closest<HTMLElement>('[data-notice]')!;
      expect(restored).toHaveAttribute('data-notice', 'report');
      const { generation, revision } = useEditorStore.getState();

      // The user is at another control, not in the report, when its time runs out.
      const publish = screen.getByRole('button', { name: 'Publish' });
      act(() => {
        publish.focus();
      });
      expect(publish).toHaveFocus();
      expect(restored).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REPORT_NOTICE_MS);
      });

      // It went silently, and focus stayed where the user had it: the save status was neither
      // focused nor made focusable. Only the report went: the restored draft, its editor
      // generation and revision, and its device copy stay as they were, and nothing published.
      expect(restored).not.toBeInTheDocument();
      expect(screen.queryByText(RESTORED)).toBeNull();
      expect(screen.queryByText(/dismissed/i)).toBeNull();
      expect(publish).toHaveFocus();
      const status = screen.getByTestId('save-state');
      expect(status).not.toHaveFocus();
      expect(status).not.toHaveAttribute('tabindex');
      expect(useEditorStore.getState()).toMatchObject({
        generation,
        revision,
        definition: { name: 'older local copy' },
      });
      expect(api.callsTo('POST', `/loops/${loop.id}/publish`)).toHaveLength(0);
      expect(await drafts.loadLocalDraft(loop.id)).toMatchObject({
        definition: { name: 'older local copy' },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not load into another loop opened while the restore was being persisted', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const a = api.addLoop(newLoopDefinition('server copy'));
    const b = api.addLoop(newLoopDefinition('loop b'));
    await drafts.saveLocalDraft({
      loopId: a.id,
      definition: newLoopDefinition('older local copy'),
      savedAt: '2026-10-01T00:00:00.000Z',
      synced: false,
    });
    renderApp(`/loops/${a.id}/edit`, api);
    expect(await screen.findByText('The server has a newer draft')).toBeInTheDocument();

    gate.hold = true;
    await user.click(screen.getByRole('button', { name: "Use this device's copy instead" }));
    // Navigate to loop B and edit it while A's restore is still being written.
    await user.click(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Loops' }),
    );
    await user.click(await screen.findByRole('link', { name: 'loop b' }));
    expect(await screen.findByRole('heading', { name: 'loop b' })).toBeInTheDocument();
    act(() => useEditorStore.getState().updateMeta({ description: 'work on b' }));

    gate.hold = false;
    gate.release();
    await waitFor(async () => expect(await drafts.loadSetAsideDraft(a.id)).toBeUndefined());

    // B is untouched.
    const state = useEditorStore.getState();
    expect(state.loopId).toBe(b.id);
    expect(state.definition).toMatchObject({ name: 'loop b', description: 'work on b' });
    expect(screen.getByRole('heading', { name: 'loop b' })).toBeInTheDocument();
    await waitFor(() =>
      expect(api.callsTo('PUT', `/loops/${b.id}/draft`).length).toBeGreaterThan(0),
    );
    expect(api.callsTo('PUT', `/loops/${a.id}/draft`)).toHaveLength(0);

    // A's restored copy is durable and comes back on the next visit.
    expect(await drafts.loadLocalDraft(a.id)).toMatchObject({
      synced: false,
      definition: { name: 'older local copy' },
    });
    await user.click(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Loops' }),
    );
    await user.click(await screen.findByRole('link', { name: 'server copy' }));
    expect(await screen.findByRole('heading', { name: 'older local copy' })).toBeInTheDocument();
  });

  /**
   * Use the device's copy, hold its restore report with focus on the report's ×, then make an
   * edit whose save cannot reach the API: the editor's notices then show a second ×, the offline
   * save warning's, as in the Edge run where the restored draft's saves were refused (#626).
   */
  async function restoreBesideOfflineSave() {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(newLoopDefinition('server copy'));
    await drafts.saveLocalDraft({
      loopId: loop.id,
      definition: newLoopDefinition('older local copy'),
      savedAt: '2026-10-01T00:00:00.000Z',
      synced: false,
    });
    renderApp(`/loops/${loop.id}/edit`, api);
    const use = await screen.findByRole('button', { name: "Use this device's copy instead" });
    await user.click(use);
    const shown = await screen.findByText(RESTORED, SHOWN);
    await waitFor(() => expect(screen.queryByText('The server has a newer draft')).toBeNull());
    const restored = shown.closest<HTMLElement>('[data-notice]')!;
    const restoredClose = within(restored).getByRole('button', { name: 'Dismiss notice' });
    // Focus inside the report holds its time while the save fails.
    act(() => {
      restoredClose.focus();
    });
    api.offline = true;
    act(() => useEditorStore.getState().updateMeta({ description: 'edited while offline' }));
    const offline = await screen.findByText(OFFLINE_SAVE, SHOWN, { timeout: 3000 });
    const saveNotice = offline.closest<HTMLElement>('[data-notice]')!;
    expect(saveNotice).toHaveAttribute('data-notice', 'warning');
    expect(restored).toBeInTheDocument();
    expect(restoredClose).toHaveFocus();
    const saveClose = within(saveNotice).getByRole('button', { name: 'Dismiss notice' });
    return { user, api, loop, restored, restoredClose, saveNotice, saveClose };
  }

  it('hands focus from a closed restore report to the next editor notice’s ×, and from the last to the save status', async () => {
    const { user, api, loop, restored, restoredClose, saveNotice, saveClose } =
      await restoreBesideOfflineSave();
    const { generation, revision } = useEditorStore.getState();
    const status = screen.getByTestId('save-state');

    await user.click(restoredClose);
    // Another notice of the editor still has a ×, so focus goes to it, as before #626: neither
    // to the save status, past that notice, nor to the closing report.
    expect(restored).not.toBeInTheDocument();
    expect(saveClose).toHaveFocus();
    expect(status).not.toHaveFocus();
    expect(status).not.toHaveAttribute('tabindex');

    await user.click(saveClose);
    // With no other notice's × left in the editor, focus goes to the save status.
    expect(saveNotice).not.toBeInTheDocument();
    expect(status).toHaveFocus();
    expect(status).toHaveAttribute('tabindex', '-1');
    // Closing moved focus only (#626): no words take either notice's place, the save status still
    // says where the draft is, and the draft, its editor generation and revision stay as they
    // were. Nothing publishes.
    expect(screen.queryByText(RESTORED)).toBeNull();
    expect(screen.queryByText(OFFLINE_SAVE)).toBeNull();
    expect(screen.queryByText(/dismissed/i)).toBeNull();
    expect(status).toHaveTextContent('Offline: saved on this device');
    expect(useEditorStore.getState()).toMatchObject({
      generation,
      revision,
      saveState: 'offline',
      definition: { name: 'older local copy', description: 'edited while offline' },
    });
    expect(api.callsTo('POST', `/loops/${loop.id}/publish`)).toHaveLength(0);
  });

  it.each(['hidden', 'inert'])(
    'hands focus past another notice’s × that is %s to the save status',
    async (attribute) => {
      const { user, restoredClose, saveNotice, saveClose } = await restoreBesideOfflineSave();
      // That × stays among the editor's notices, out of reach.
      act(() => {
        saveNotice.setAttribute(attribute, '');
      });
      await user.click(restoredClose);
      const status = screen.getByTestId('save-state');
      expect(saveClose).not.toHaveFocus();
      expect(status).toHaveFocus();
      expect(status).toHaveAttribute('tabindex', '-1');
    },
  );
});
