import {
  LoopDefinitionSchema,
  VoicePreviewSchema,
  VOICE_NORMALIZER_COMMAND,
  type SystemChatBinding,
} from '@graphgoblin/contracts';
import { createSystemChatDefinition, enableChatAudio, stableHash } from '@graphgoblin/domain';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes, useLocation, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeApi } from '../__fixtures__/fake-api.js';
import { renderWith } from '../__fixtures__/render.js';
import { NoticeAnnouncer, REPORT_NOTICE_MS } from '../components/ui/index.js';
import { voiceErrorMessage, voiceSetup } from '../settings/voice-client.js';
import { saveLocalDraft } from '../drafts/local-drafts.js';
import * as deviceDrafts from '../drafts/local-drafts.js';
import { EditorPage } from './EditorPage.js';
import { useEditorStore } from './store.js';

const source = LoopDefinitionSchema.parse(
  createSystemChatDefinition({ name: 'Customized chat', harness: 'codex' }),
);
const next = enableChatAudio(source, {
  id: 'chat-normalize',
  kind: 'script',
  label: 'Normalize voice',
  ui: { x: 160, y: 0 },
  config: {
    command: VOICE_NORMALIZER_COMMAND,
    args: [],
    cwd: 'workspace',
    stdin: 'thread',
    stdout: 'last-output',
  },
});
function OpenPreview({ loopId, state }: { loopId: string; state: unknown }) {
  const navigate = useNavigate();
  return (
    <button onClick={() => void navigate(`/loops/${loopId}/edit`, { state })}>
      Open voice preview
    </button>
  );
}
function HistoryProbe() {
  const navigate = useNavigate();
  const location = useLocation();
  const state: unknown = location.state;
  const preview = Boolean(state && typeof state === 'object' && 'voicePreview' in state);
  const marker =
    state && typeof state === 'object' && 'marker' in state ? String(state.marker) : '';
  return (
    <>
      <output
        data-testid="preview-route-state"
        data-preview={String(preview)}
        data-marker={marker}
      />
      <button onClick={() => void navigate(-1)}>Test back</button>
      <button onClick={() => void navigate(1)}>Test forward</button>
    </>
  );
}
/** Chat on this gateway: the fake API seeds no system binding, so a test marks its loop. */
const gateway: SystemChatBinding = {
  kind: 'chat',
  protocol: 'graphgoblin.chat.v1',
  audience: { kind: 'gateway' },
};
function addSystemLoop(api: FakeApi) {
  const loop = api.addLoop(source, { published: true });
  const entry = api.loops.get(loop.id)!;
  entry.loop = { ...entry.loop, system: gateway };
  return loop;
}
function previewFor(loopId: string) {
  return VoicePreviewSchema.parse({
    loopId,
    baseHash: stableHash(source),
    configRevision: 1,
    previewHash: stableHash(next),
    definition: next,
    message: 'Review this draft.',
  });
}
/** The gateway's stage: the server's draft becomes the preview, and its hash is answered. */
function stageOnServer(api: FakeApi, loopId: string) {
  return vi.spyOn(voiceSetup, 'stage').mockImplementation(() => {
    api.saveDraftElsewhere(loopId, next);
    return Promise.resolve({
      loopId,
      draftHash: stableHash(next),
      editorUrl: `/app/loops/${loopId}/edit`,
    });
  });
}
/** The test-local announcer's polite region: words read out, never shown on screen. */
function politeWords(): HTMLElement {
  const region = document.querySelector<HTMLElement>(
    '[data-notice-announcer] [aria-live="polite"]',
  );
  if (!region) throw new Error('No notice announcer is mounted.');
  return region;
}
/**
 * A stage the gateway holds until the test settles it: `succeed` stages the preview on the
 * server, as the gateway does, and answers its hash; `fail` refuses it, with nothing staged.
 */
function holdStage(api: FakeApi, loopId: string) {
  type Staged = Awaited<ReturnType<typeof voiceSetup.stage>>;
  let answer!: (staged: Staged) => void;
  let refuse!: (cause: Error) => void;
  const stage = vi.spyOn(voiceSetup, 'stage').mockImplementation(
    () =>
      new Promise<Staged>((resolve, reject) => {
        answer = resolve;
        refuse = reject;
      }),
  );
  return {
    stage,
    succeed: () => {
      api.saveDraftElsewhere(loopId, next);
      answer({ loopId, draftHash: stableHash(next), editorUrl: `/app/loops/${loopId}/edit` });
    },
    fail: (cause: Error) => {
      refuse(cause);
    },
  };
}
/**
 * The words in one of the announcer's channels that begin with `start`. The channel is found by
 * its own mark, so this reads it also while a silent move has muted it.
 */
function channelWords(channel: 'polite' | 'assertive', start = ''): Element[] {
  const region = document.querySelector(
    `[data-notice-announcer] [data-notice-channel="${channel}"]`,
  );
  if (!region) throw new Error('No notice announcer is mounted.');
  return Array.from(region.children).filter((node) => (node.textContent ?? '').startsWith(start));
}
/** Let time pass on the faked clock that a report's time reads. */
function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}
/**
 * The Open Chat link of the system chat loop's own context: the sentence above the canvas saying
 * which chat the loop answers. Chat may be linked elsewhere on the page too, so this is the link
 * beside that sentence, in the nearest container of it that holds exactly one.
 */
function systemChatLink(): HTMLElement {
  const context = screen.getByText(/^System chat loop for Chat on this gateway\./);
  for (let scope = context.parentElement; scope; scope = scope.parentElement) {
    const links = within(scope).queryAllByRole('link', { name: 'Open Chat' });
    if (links.length === 1) return links[0]!;
    if (links.length > 1) break;
  }
  throw new Error('The system chat context has no Open Chat link of its own.');
}
/**
 * Providers mounts no NoticeAnnouncer. A test asserting what notices announce mounts its own, after
 * the page as the app's entries do; the others render none.
 */
function open(api: FakeApi, loopId: string, state: unknown, announcer = false) {
  const view = renderWith(
    <>
      <Routes>
        <Route path="/" element={<OpenPreview loopId={loopId} state={state} />} />
        <Route path="/loops/:loopId/edit" element={<EditorPage />} />
      </Routes>
      <HistoryProbe />
      {announcer ? <NoticeAnnouncer /> : null}
    </>,
    '/',
    api,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open voice preview' }));
  return view;
}
describe('editor voice route handoff', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it('consumes validated route state without applying, freezes editing for CAS, and keeps Undo after the authoritative reload', async () => {
    const api = new FakeApi();
    const loop = api.addLoop(source, { published: true });
    const preview = VoicePreviewSchema.parse({
      loopId: loop.id,
      baseHash: stableHash(source),
      configRevision: 1,
      previewHash: stableHash(next),
      definition: next,
      message: 'Review this draft.',
    });
    let finish!: () => void;
    const stage = vi.spyOn(voiceSetup, 'stage').mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      api.saveDraftElsewhere(loop.id, next);
      return {
        loopId: loop.id,
        draftHash: preview.previewHash,
        editorUrl: `/app/loops/${loop.id}/edit`,
      };
    });
    open(api, loop.id, { voicePreview: preview, marker: 'keep this state' });
    const apply = await screen.findByRole('button', { name: 'Apply reviewed voice draft' });
    await waitFor(() => expect(apply).toBeEnabled());
    expect(stage).not.toHaveBeenCalled();
    expect(useEditorStore.getState().definition).toEqual(source);
    const generation = useEditorStore.getState().generation;
    fireEvent.click(apply);
    await waitFor(() => expect(stage).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: 'Publish' }).closest('[inert]')).toBeInTheDocument();
    await act(() => Promise.resolve(finish()));
    await screen.findByText('Voice draft applied');
    expect(screen.getByTestId('preview-route-state')).toHaveAttribute('data-preview', 'false');
    expect(screen.getByTestId('preview-route-state')).toHaveAttribute(
      'data-marker',
      'keep this state',
    );
    expect(screen.getByTestId('location')).toHaveTextContent(`/loops/${loop.id}/edit`);
    expect(useEditorStore.getState().generation).toBe(generation);
    expect(screen.queryByText('Proposed voice step')).not.toBeInTheDocument();
    await waitFor(() => expect(api.callsTo('GET', `/loops/${loop.id}`).length).toBeGreaterThan(1));
    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(useEditorStore.getState().revision).toBe(useEditorStore.getState().savedRevision);
    expect(api.callsTo('PUT', `/loops/${loop.id}/draft`)).toHaveLength(0);
    act(() => useEditorStore.getState().undo());
    await waitFor(() => expect(api.callsTo('PUT', `/loops/${loop.id}/draft`)).toHaveLength(1));
    expect(api.loops.get(loop.id)?.draft?.definition).toEqual(source);
    expect(api.callsTo('POST', `/loops/${loop.id}/publish`)).toHaveLength(0);
  });
  it('keeps restored device work and prevents applying a routed preview over it', async () => {
    const api = new FakeApi();
    const loop = api.addLoop(source, { published: true });
    await saveLocalDraft({
      loopId: loop.id,
      definition: { ...source, description: 'My recovered local prompt' },
      savedAt: '2999-01-01T00:00:00.000Z',
      synced: false,
      baseToken: stableHash(source),
    });
    const stage = vi.spyOn(voiceSetup, 'stage');
    const preview = VoicePreviewSchema.parse({
      loopId: loop.id,
      baseHash: stableHash(source),
      configRevision: 1,
      previewHash: stableHash(next),
      definition: next,
      message: 'Review this draft.',
    });
    open(api, loop.id, { voicePreview: preview });
    expect(await screen.findByText(/A restored device draft is open/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Apply reviewed voice draft' })).toBeDisabled();
    expect(useEditorStore.getState().definition?.description).toBe('My recovered local prompt');
    expect(stage).not.toHaveBeenCalled();
  });
  it('reloads the staged server definition without restoring the previous clean mirror as unsaved work', async () => {
    const api = new FakeApi();
    const loop = api.addLoop(source, { published: true });
    const preview = VoicePreviewSchema.parse({
      loopId: loop.id,
      baseHash: stableHash(source),
      configRevision: 1,
      previewHash: stableHash(next),
      definition: next,
      message: 'Review this draft.',
    });
    vi.spyOn(voiceSetup, 'stage').mockImplementation(() => {
      api.saveDraftElsewhere(loop.id, next);
      return Promise.resolve({
        loopId: loop.id,
        draftHash: preview.previewHash,
        editorUrl: `/app/loops/${loop.id}/edit`,
      });
    });
    const first = open(api, loop.id, { voicePreview: preview });
    const apply = await screen.findByRole('button', { name: 'Apply reviewed voice draft' });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await screen.findByText('Voice draft applied');
    first.unmount();
    act(() => useEditorStore.getState().reset());
    open(api, loop.id, {});
    await waitFor(() => expect(useEditorStore.getState().definition).toEqual(next));
    expect(
      screen.queryByText('Restored unsaved changes from this device.'),
    ).not.toBeInTheDocument();
    expect(useEditorStore.getState().baseToken).toBe(preview.previewHash);
    expect(useEditorStore.getState().revision).toBe(useEditorStore.getState().savedRevision);
  });
  it('explains a failed device draft read and recovers after a read-only retry', async () => {
    const api = new FakeApi();
    const loop = api.addLoop(source, { published: true });
    const preview = VoicePreviewSchema.parse({
      loopId: loop.id,
      baseHash: stableHash(source),
      configRevision: 1,
      previewHash: stableHash(next),
      definition: next,
      message: 'Review this draft.',
    });
    const read = vi
      .spyOn(deviceDrafts, 'loadLocalDraft')
      .mockRejectedValue(new Error('Device storage refused this read.'));
    const stage = vi.spyOn(voiceSetup, 'stage');
    open(api, loop.id, { voicePreview: preview });
    expect(
      await screen.findByText(/This device’s draft storage is unavailable, so Apply is paused/),
    ).toBeVisible();
    expect(
      screen.queryByText(/Wait for the server and this device’s draft to finish loading/),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply reviewed voice draft' })).toBeDisabled();
    read.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Retry device draft storage' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Apply reviewed voice draft' })).toBeEnabled(),
    );
    expect(stage).not.toHaveBeenCalled();
    expect(useEditorStore.getState().definition).toEqual(source);
  });
  it('removes a consumed preview from its history entry so it does not return on Back and Forward', async () => {
    const api = new FakeApi();
    const loop = api.addLoop(source, { published: true });
    const preview = VoicePreviewSchema.parse({
      loopId: loop.id,
      baseHash: stableHash(source),
      configRevision: 1,
      previewHash: stableHash(next),
      definition: next,
      message: 'Review this draft.',
    });
    const stage = vi.spyOn(voiceSetup, 'stage').mockImplementation(() => {
      api.saveDraftElsewhere(loop.id, next);
      return Promise.resolve({
        loopId: loop.id,
        draftHash: preview.previewHash,
        editorUrl: `/app/loops/${loop.id}/edit`,
      });
    });
    open(api, loop.id, { voicePreview: preview, marker: 'preserved' });
    const apply = await screen.findByRole('button', { name: 'Apply reviewed voice draft' });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await screen.findByText('Voice draft applied');
    fireEvent.click(screen.getByRole('button', { name: 'Test back' }));
    await screen.findByRole('button', { name: 'Open voice preview' });
    fireEvent.click(screen.getByRole('button', { name: 'Test forward' }));
    await screen.findByRole('heading', { name: 'Customized chat' });
    expect(screen.getByTestId('preview-route-state')).toHaveAttribute('data-preview', 'false');
    expect(screen.getByTestId('preview-route-state')).toHaveAttribute('data-marker', 'preserved');
    expect(
      screen.queryByRole('button', { name: 'Apply reviewed voice draft' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Voice draft applied' })).not.toBeInTheDocument();
    expect(stage).toHaveBeenCalledOnce();
  });
  it('keeps one applied report after its route state is consumed, for six active seconds held by focus and hover', async () => {
    const api = new FakeApi();
    const loop = addSystemLoop(api);
    const stage = stageOnServer(api, loop.id);
    open(api, loop.id, { voicePreview: previewFor(loop.id), marker: 'kept' }, true);
    const apply = await screen.findByRole('button', { name: 'Apply reviewed voice draft' });
    await waitFor(() => expect(apply).toBeEnabled());
    const generation = useEditorStore.getState().generation;
    // A report counts its time by Date: frozen now, focus later holds it with all six seconds left.
    vi.useFakeTimers({ toFake: ['Date'] });
    fireEvent.click(apply);
    const reports = await screen.findAllByRole('group', { name: 'Voice draft applied' });
    expect(reports).toHaveLength(1);
    const report = reports[0]!;
    const close = within(report).getByRole('button', { name: 'Dismiss notice' });
    act(() => close.focus());
    expect(close).toHaveFocus();
    expect(report).toHaveAttribute('data-notice', 'report');
    expect(report).toHaveTextContent(
      'Saved as a draft. Undo restores the previous draft. Publish when you are ready to use it.',
    );
    // Its own × follows its words, on the right.
    expect(report.lastElementChild).toContainElement(close);
    await waitFor(() => expect(api.callsTo('GET', `/loops/${loop.id}`).length).toBeGreaterThan(1));
    // The route state is consumed, its other state kept, and the one report outlives it. Apply
    // replaces its history entry's state as it settles: wait for that navigation to commit.
    await waitFor(() =>
      expect(screen.getByTestId('preview-route-state')).toHaveAttribute('data-preview', 'false'),
    );
    expect(screen.getByTestId('preview-route-state')).toHaveAttribute('data-marker', 'kept');
    expect(screen.queryByRole('group', { name: 'Review the voice draft' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Voice draft applied' })).toBe(report);
    const said = Array.from(politeWords().children).filter((words) =>
      (words.textContent ?? '').startsWith('Voice draft applied'),
    );
    expect(said).toHaveLength(1);
    expect(said[0]).toHaveTextContent(
      'Voice draft applied. Saved as a draft. Undo restores the previous draft. Publish when you are ready to use it.',
    );
    expect(politeWords()).not.toHaveTextContent('Review the voice draft');
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    advance(10 * REPORT_NOTICE_MS);
    expect(report).toBeInTheDocument();
    // Hover holds it too, once focus has moved on to the system chat link.
    fireEvent.mouseEnter(report);
    const chat = systemChatLink();
    act(() => chat.focus());
    advance(10 * REPORT_NOTICE_MS);
    expect(report).toBeInTheDocument();
    // Released, it has its six active seconds, then goes by itself.
    fireEvent.mouseLeave(report);
    advance(REPORT_NOTICE_MS - 1);
    expect(report).toBeInTheDocument();
    advance(1);
    expect(report).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Voice draft applied' })).not.toBeInTheDocument();
    expect(screen.queryByText(/dismissed/i)).not.toBeInTheDocument();
    expect(politeWords()).not.toHaveTextContent('Voice draft applied');
    expect(chat).toHaveFocus();
    // Going replays nothing: no stage, save, publish or Undo, and the preview stays gone.
    expect(stage).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole('button', { name: 'Apply reviewed voice draft' }),
    ).not.toBeInTheDocument();
    expect(useEditorStore.getState().definition).toEqual(next);
    expect(useEditorStore.getState().generation).toBe(generation);
    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(useEditorStore.getState().revision).toBe(useEditorStore.getState().savedRevision);
    expect(api.loops.get(loop.id)?.draft?.definition).toEqual(next);
    expect(api.callsTo('PUT', `/loops/${loop.id}/draft`)).toHaveLength(0);
    expect(api.callsTo('POST', `/loops/${loop.id}/publish`)).toHaveLength(0);
    // The system chat context's link and voice controls stay reachable, for the applied draft.
    expect(chat).toHaveAttribute('href', '/chat');
    expect(chat.closest('[inert]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Turn off voice messages' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Edit normalizer' })).toBeEnabled();
    expect(screen.getByText('Not in published v1.')).toBeInTheDocument();
  });
  it('closes the applied report by its × only, leaving the system chat link and voice controls reachable', async () => {
    const api = new FakeApi();
    const loop = addSystemLoop(api);
    const stage = stageOnServer(api, loop.id);
    open(api, loop.id, { voicePreview: previewFor(loop.id), marker: 'kept' }, true);
    expect(await screen.findByText('Voice messages: off.')).toBeInTheDocument();
    const apply = await screen.findByRole('button', { name: 'Apply reviewed voice draft' });
    await waitFor(() => expect(apply).toBeEnabled());
    const generation = useEditorStore.getState().generation;
    fireEvent.click(apply);
    const report = await screen.findByRole('group', { name: 'Voice draft applied' });
    const close = within(report).getByRole('button', { name: 'Dismiss notice' });
    // As from the keyboard: focus on its × holds the report's time until it is pressed.
    act(() => close.focus());
    await waitFor(() => expect(api.callsTo('GET', `/loops/${loop.id}`).length).toBeGreaterThan(1));
    // Its route state is consumed as Apply's navigation commits; the report outlives that state.
    await waitFor(() =>
      expect(screen.getByTestId('preview-route-state')).toHaveAttribute('data-preview', 'false'),
    );
    expect(politeWords()).toHaveTextContent('Voice draft applied. Saved as a draft.');
    const chat = systemChatLink();
    fireEvent.click(close);
    // Only the report goes: no words take its place and none are left to announce.
    expect(report).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Voice draft applied' })).not.toBeInTheDocument();
    expect(screen.queryByText(/dismissed/i)).not.toBeInTheDocument();
    expect(politeWords()).not.toHaveTextContent('Voice draft applied');
    // Focus moves on past where the report was, never back up to the context above it.
    expect(document.body).not.toHaveFocus();
    expect(
      chat.compareDocumentPosition(document.activeElement!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Closing replays nothing: no stage, save, publish or Undo, and the preview stays gone.
    expect(stage).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole('button', { name: 'Apply reviewed voice draft' }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('preview-route-state')).toHaveAttribute('data-preview', 'false');
    expect(screen.getByTestId('preview-route-state')).toHaveAttribute('data-marker', 'kept');
    expect(useEditorStore.getState().definition).toEqual(next);
    expect(useEditorStore.getState().generation).toBe(generation);
    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(useEditorStore.getState().revision).toBe(useEditorStore.getState().savedRevision);
    expect(api.callsTo('PUT', `/loops/${loop.id}/draft`)).toHaveLength(0);
    expect(api.callsTo('POST', `/loops/${loop.id}/publish`)).toHaveLength(0);
    // The context, its link and the voice controls stay reachable and describe the applied draft.
    expect(screen.getByText(/^System chat loop for Chat on this gateway\./)).toHaveTextContent(
      'Published v1 answers until you publish again.',
    );
    expect(chat).toHaveAttribute('href', '/chat');
    expect(chat.closest('[inert]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Turn off voice messages' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Edit normalizer' })).toBeEnabled();
    expect(screen.getByText('Not in published v1.')).toBeInTheDocument();
  });
  it('keeps a failed Apply as an error until its ×, beside the review and an Apply that stays available', async () => {
    const api = new FakeApi();
    const loop = api.addLoop(source, { published: true });
    const stage = vi
      .spyOn(voiceSetup, 'stage')
      .mockRejectedValue(new Error('The gateway refused this stage.'));
    open(api, loop.id, { voicePreview: previewFor(loop.id) });
    const shown = await screen.findByRole('group', { name: 'Review the voice draft' });
    const first = within(shown).getByRole('button', { name: 'Apply reviewed voice draft' });
    await waitFor(() => expect(first).toBeEnabled());
    fireEvent.click(first);
    await waitFor(() => expect(document.querySelectorAll('[data-notice="error"]')).toHaveLength(1));
    const error = document.querySelector<HTMLElement>('[data-notice="error"]')!;
    // Apply keeps the same review mounted outside the editor's freeze while it runs; once Apply
    // has failed, read that current retained review and its Apply, enabled again.
    const review = await screen.findByRole('group', { name: 'Review the voice draft' });
    const apply = within(review).getByRole('button', { name: 'Apply reviewed voice draft' });
    await waitFor(() => expect(apply).toBeEnabled());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    advance(10 * REPORT_NOTICE_MS);
    // The error is never timed away; the review and its Apply stay, as nothing was staged.
    expect(error).toBeInTheDocument();
    expect(review).toBeInTheDocument();
    expect(apply).toBeEnabled();
    expect(screen.getByTestId('preview-route-state')).toHaveAttribute('data-preview', 'true');
    expect(useEditorStore.getState().definition).toEqual(source);
    // Its × removes the error only: nothing takes its place and Apply is not tried again.
    fireEvent.click(within(error).getByRole('button', { name: 'Dismiss notice' }));
    expect(error).not.toBeInTheDocument();
    expect(document.querySelector('[data-notice="error"]')).toBeNull();
    expect(screen.queryByText(/dismissed/i)).not.toBeInTheDocument();
    expect(review).toBeInTheDocument();
    expect(apply).toBeEnabled();
    expect(stage).toHaveBeenCalledOnce();
    expect(useEditorStore.getState().definition).toEqual(source);
    expect(useEditorStore.getState().past).toHaveLength(0);
    expect(api.callsTo('PUT', `/loops/${loop.id}/draft`)).toHaveLength(0);
    expect(api.callsTo('POST', `/loops/${loop.id}/publish`)).toHaveLength(0);
  });
  it('keeps the review and storage warnings until their ×, with Apply truthfully paused and the system chat controls reachable', async () => {
    const api = new FakeApi();
    const loop = addSystemLoop(api);
    const read = vi
      .spyOn(deviceDrafts, 'loadLocalDraft')
      .mockRejectedValue(new Error('Device storage refused this read.'));
    const stage = vi.spyOn(voiceSetup, 'stage');
    open(api, loop.id, { voicePreview: previewFor(loop.id) });
    const review = await screen.findByRole('group', { name: 'Review the voice draft' });
    const apply = within(review).getByRole('button', { name: 'Apply reviewed voice draft' });
    const paused = /This device’s draft storage is unavailable, so Apply is paused/;
    await waitFor(() => expect(apply).toHaveAccessibleDescription(paused));
    // The storage warning is the notice named for the failed read; its retry sits beside it.
    const storage = await screen.findByRole('group', { name: 'Device drafts could not be read' });
    expect(review).toHaveAttribute('data-notice', 'warning');
    expect(storage).toHaveAttribute('data-notice', 'warning');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    advance(10 * REPORT_NOTICE_MS);
    // Neither is timed away, and Apply stays paused for the reason it gives.
    expect(review).toBeInTheDocument();
    expect(storage).toBeInTheDocument();
    expect(apply).toBeDisabled();
    expect(apply).toHaveAccessibleDescription(paused);
    // Closing the storage warning removes it only: Apply stays paused, its retry still offered.
    fireEvent.click(within(storage).getByRole('button', { name: 'Dismiss notice' }));
    expect(storage).not.toBeInTheDocument();
    expect(apply).toBeDisabled();
    expect(apply).toHaveAccessibleDescription(paused);
    expect(
      within(review).getByRole('button', { name: 'Retry device draft storage' }),
    ).toBeEnabled();
    // The device read's own retry, beside the closed warning, is still offered too.
    expect(screen.getByRole('button', { name: 'Retry device read' })).toBeEnabled();
    // Closing the review removes the preview's choices only: nothing is staged or saved.
    fireEvent.click(within(review).getByRole('button', { name: 'Dismiss notice' }));
    expect(review).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Apply reviewed voice draft' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/dismissed/i)).not.toBeInTheDocument();
    expect(stage).not.toHaveBeenCalled();
    expect(useEditorStore.getState().definition).toEqual(source);
    expect(api.callsTo('PUT', `/loops/${loop.id}/draft`)).toHaveLength(0);
    // The system chat context, its link and the voice controls have no × and stay.
    const chat = systemChatLink();
    expect(chat).toHaveAttribute('href', '/chat');
    expect(chat.closest('[inert]')).toBeNull();
    expect(screen.getByText('Voice messages: off.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set up voice messages' })).toBeEnabled();
    read.mockRestore();
  });
  it('keeps the review and Apply’s progress exposed while a held stage freezes the editor, then reports the applied draft once', async () => {
    const api = new FakeApi();
    const loop = addSystemLoop(api);
    const held = holdStage(api, loop.id);
    open(api, loop.id, { voicePreview: previewFor(loop.id), marker: 'kept' }, true);
    const progress = () => screen.queryByRole('button', { name: 'Applying voice draft…' });
    const reviewWords = () => channelWords('polite', 'Review the voice draft');
    const appliedWords = () => channelWords('polite', 'Voice draft applied');
    const review = await screen.findByRole('group', { name: 'Review the voice draft' });
    const apply = within(review).getByRole('button', { name: 'Apply reviewed voice draft' });
    await waitFor(() => expect(apply).toBeEnabled());
    await waitFor(() => expect(reviewWords()).toHaveLength(1));
    const generation = useEditorStore.getState().generation;
    // As from the keyboard: Apply holds focus as it is pressed.
    act(() => apply.focus());
    fireEvent.click(apply);
    await waitFor(() => expect(held.stage).toHaveBeenCalledOnce());
    // While the gateway holds the stage, the same review stays presented, outside the editor's
    // freeze, with Apply as the operation's progress: shown, named, busy and unavailable.
    expect(progress()).toBe(apply);
    expect(screen.getByRole('group', { name: 'Review the voice draft' })).toBe(review);
    expect(apply).toBeVisible();
    expect(apply).toBeDisabled();
    expect(apply).toHaveAttribute('aria-busy', 'true');
    expect(review.closest('[inert]')).toBeNull();
    expect(review.closest('[aria-busy="true"]')).toBeNull();
    // Its words were said once, as it appeared: they are neither withdrawn nor said again.
    expect(reviewWords()).toHaveLength(1);
    // Keyboard focus is not left in the frozen editor, and the review's × stays reachable.
    expect(document.activeElement?.closest('[inert]') ?? null).toBeNull();
    const close = within(review).getByRole('button', { name: 'Dismiss notice' });
    expect(close.closest('[inert]')).toBeNull();
    // The editor around it stays frozen and busy: nothing there can edit, save or publish.
    const publish = screen.getByRole('button', { name: 'Publish' });
    expect(publish.closest('[inert]')).toHaveAttribute('aria-busy', 'true');
    expect(systemChatLink().closest('[inert]')).toBeInTheDocument();
    expect(screen.getByText('Voice messages: off.').closest('[inert]')).toBeInTheDocument();
    // Nothing has succeeded yet: no report, the draft and its route state as they were.
    expect(screen.queryByRole('group', { name: 'Voice draft applied' })).not.toBeInTheDocument();
    expect(appliedWords()).toHaveLength(0);
    expect(screen.getByTestId('preview-route-state')).toHaveAttribute('data-preview', 'true');
    expect(useEditorStore.getState().definition).toEqual(source);
    expect(useEditorStore.getState().generation).toBe(generation);
    expect(useEditorStore.getState().past).toHaveLength(0);
    expect(api.callsTo('PUT', `/loops/${loop.id}/draft`)).toHaveLength(0);
    expect(api.callsTo('POST', `/loops/${loop.id}/publish`)).toHaveLength(0);
    await act(async () => {
      held.succeed();
      await Promise.resolve();
    });
    const reports = await screen.findAllByRole('group', { name: 'Voice draft applied' });
    expect(reports).toHaveLength(1);
    await waitFor(() =>
      expect(screen.getByTestId('preview-route-state')).toHaveAttribute('data-preview', 'false'),
    );
    expect(screen.getByTestId('preview-route-state')).toHaveAttribute('data-marker', 'kept');
    // The progress and the review go with the settled operation, and the editor is free again.
    expect(progress()).toBeNull();
    expect(screen.queryByRole('group', { name: 'Review the voice draft' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish' }).closest('[inert]')).toBeNull();
    expect(systemChatLink().closest('[inert]')).toBeNull();
    await waitFor(() => expect(appliedWords()).toHaveLength(1));
    expect(reviewWords()).toHaveLength(0);
    // One stage of the reviewed hashes, and no save or publish of its own.
    expect(held.stage).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      loopId: loop.id,
      expectedDraftHash: stableHash(source),
      expectedConfigRevision: 1,
      expectedPreviewHash: stableHash(next),
    });
    await waitFor(() => expect(api.callsTo('GET', `/loops/${loop.id}`).length).toBeGreaterThan(1));
    expect(useEditorStore.getState().definition).toEqual(next);
    expect(useEditorStore.getState().generation).toBe(generation);
    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(useEditorStore.getState().revision).toBe(useEditorStore.getState().savedRevision);
    expect(api.callsTo('PUT', `/loops/${loop.id}/draft`)).toHaveLength(0);
    expect(api.callsTo('POST', `/loops/${loop.id}/publish`)).toHaveLength(0);
  });
  it('keeps the same review through a held stage that fails, clearing its progress for one error and an Apply that stays available', async () => {
    const api = new FakeApi();
    const loop = api.addLoop(source, { published: true });
    const held = holdStage(api, loop.id);
    open(api, loop.id, { voicePreview: previewFor(loop.id) }, true);
    const progress = () => screen.queryByRole('button', { name: 'Applying voice draft…' });
    const reviewWords = () => channelWords('polite', 'Review the voice draft');
    const review = await screen.findByRole('group', { name: 'Review the voice draft' });
    const apply = within(review).getByRole('button', { name: 'Apply reviewed voice draft' });
    await waitFor(() => expect(apply).toBeEnabled());
    await waitFor(() => expect(reviewWords()).toHaveLength(1));
    act(() => apply.focus());
    fireEvent.click(apply);
    await waitFor(() => expect(held.stage).toHaveBeenCalledOnce());
    // The review and Apply's progress stay presented while the editor around them is frozen.
    expect(progress()).toBe(apply);
    expect(screen.getByRole('group', { name: 'Review the voice draft' })).toBe(review);
    expect(review.closest('[inert]')).toBeNull();
    expect(reviewWords()).toHaveLength(1);
    const publish = screen.getByRole('button', { name: 'Publish' });
    expect(publish.closest('[inert]')).toHaveAttribute('aria-busy', 'true');
    // From the keyboard, the review's × can hold focus while Apply runs, outside the freeze.
    const close = within(review).getByRole('button', { name: 'Dismiss notice' });
    act(() => close.focus());
    expect(close).toHaveFocus();
    expect(close.closest('[inert]')).toBeNull();
    expect(document.querySelector('[data-notice="error"]')).toBeNull();
    const refusal = new Error('The gateway refused this stage.');
    await act(async () => {
      held.fail(refusal);
      await Promise.resolve();
    });
    await waitFor(() => expect(document.querySelectorAll('[data-notice="error"]')).toHaveLength(1));
    const error = document.querySelector<HTMLElement>('[data-notice="error"]')!;
    expect(error).toHaveTextContent(voiceErrorMessage(refusal));
    // Its words are said once, assertively; the review's are not said again.
    await waitFor(() => expect(channelWords('assertive')).toHaveLength(1));
    expect(channelWords('assertive')[0]).toHaveTextContent(voiceErrorMessage(refusal));
    expect(reviewWords()).toHaveLength(1);
    // The same review stays, its progress cleared and Apply available for another deliberate
    // try, with focus where the keyboard left it and the editor free again.
    expect(screen.getByRole('group', { name: 'Review the voice draft' })).toBe(review);
    expect(progress()).toBeNull();
    expect(apply).toBeEnabled();
    expect(apply).toHaveAccessibleName('Apply reviewed voice draft');
    expect(apply).toHaveAttribute('aria-busy', 'false');
    expect(close).toHaveFocus();
    expect(publish.closest('[inert]')).toBeNull();
    // Nothing was staged, saved or published, and the preview stays for that try.
    expect(held.stage).toHaveBeenCalledOnce();
    expect(screen.getByTestId('preview-route-state')).toHaveAttribute('data-preview', 'true');
    expect(useEditorStore.getState().definition).toEqual(source);
    expect(useEditorStore.getState().past).toHaveLength(0);
    expect(api.callsTo('PUT', `/loops/${loop.id}/draft`)).toHaveLength(0);
    expect(api.callsTo('POST', `/loops/${loop.id}/publish`)).toHaveLength(0);
  });
});
