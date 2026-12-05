import type { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { StorageStatus } from '@graphgoblin/contracts';
import { FakeApi, problem } from '../__fixtures__/fake-api.js';
import { renderWith } from '../__fixtures__/render.js';
import { Button, NoticeAnnouncer } from '../components/ui/index.js';
import { StorageNotice } from './StorageNotice.js';

const status = (state: StorageStatus['state']): StorageStatus => ({
  state,
  checkedAt: null,
  volumes: [],
  cleaning: false,
  deletedRuns: 0,
  removedFileBytes: 0,
  reusableDatabaseBytes: 0,
  pendingResources: 0,
  preservedResources: 0,
});
const PRESSURE = /only history you marked delete-ready/;
const NO_ELIGIBLE = /No approved eligible history/;
const UNAVAILABLE = /could not finish/;
const KEPT = 'Shared, linked, unproven or deferred resources are kept.';
const KEY = ['system', 'storage'];
/** The name the warning has kept for assistive technology; it is not shown or announced. */
const NAME = 'Storage pressure';

/** A time in one minute of polling, as `checkedAt` reports it. */
const at = (second: number) => `2026-11-30T12:00:${String(second).padStart(2, '0')}.000Z`;

/** The notice where the shell shows it, a control after it, and the shared announcer. */
function inPage() {
  return (
    <>
      <StorageNotice />
      <Button>Next on the page</Button>
      <NoticeAnnouncer />
    </>
  );
}

/** The storage warning on screen, if any: the only notice these tests render. */
function storageWarning(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-notice]');
}

function findWarning(): Promise<HTMLElement> {
  return waitFor(() => {
    const notice = storageWarning();
    if (!notice) throw new Error('No storage warning is shown.');
    return notice;
  });
}

function closeButton(notice: HTMLElement): HTMLElement {
  return within(notice).getByRole('button', { name: 'Dismiss notice' });
}

/** The shared announcer's live region of one politeness. */
function spoken(politeness: 'polite' | 'assertive'): HTMLElement {
  const region = document.querySelector<HTMLElement>(
    `[data-notice-announcer] [aria-live="${politeness}"]`,
  );
  if (!region) throw new Error('No notice announcer is mounted.');
  return region;
}

/** Answer every storage read with the latest observation; the result sets the next one. */
function observing(api: FakeApi, first: StorageStatus): (next: StorageStatus) => void {
  let current = first;
  api.override('GET /system/storage', () => Response.json(current));
  return (next) => {
    current = next;
  };
}

/** What the query holds as observed. Closing a notice must never change it. */
function observed(queryClient: QueryClient): StorageStatus | undefined {
  return queryClient.getQueryData<StorageStatus>(KEY);
}

/**
 * Observe storage once more, as the next 15 s poll would, and let the notice render the result.
 * Query may hand a result to its observers on a later task, so this waits for one inside act.
 */
async function poll(queryClient: QueryClient): Promise<void> {
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: KEY, exact: true });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

it('is absent while storage is adequate and never sends a deletion command', async () => {
  const api = new FakeApi();
  const { queryClient } = renderWith(inPage(), '/', api);
  await waitFor(() => expect(observed(queryClient)?.state).toBe('adequate'));
  expect(api.callsTo('GET', '/system/storage')).toHaveLength(1);
  expect(storageWarning()).toBeNull();
  expect(screen.queryByRole('group', { name: NAME })).toBeNull();
  expect(spoken('polite')).toBeEmptyDOMElement();
  expect(api.calls.some((call) => call.method !== 'GET')).toBe(false);
});

it.each([
  ['pressure', PRESSURE],
  ['no-eligible', NO_ELIGIBLE],
  ['unavailable', UNAVAILABLE],
] as const)('shows a subtle accessible %s warning with a review link', async (state, message) => {
  const api = new FakeApi();
  api.override('GET /system/storage', () =>
    Response.json({ ...status(state), preservedResources: 1 }),
  );
  renderWith(inPage(), '/', api);
  // It keeps the name it had before, without showing it.
  const notice = await screen.findByRole('group', { name: NAME });
  expect(notice).toBe(storageWarning());
  expect(screen.queryByText(NAME)).toBeNull();
  expect(notice).toHaveAttribute('data-notice', 'warning');
  expect(notice).toHaveClass('bg-status-warn-bg');
  expect(notice).not.toHaveAttribute('aria-live');
  expect(notice).toHaveTextContent(message);
  expect(notice).toHaveTextContent(KEPT);
  const link = within(notice).getByRole('link', { name: 'Review run history' });
  expect(link).toHaveAttribute('href', '/runs');
  expect(closeButton(notice)).toBeInTheDocument();
  await waitFor(() => expect(spoken('polite')).toHaveTextContent(message));
  expect(spoken('polite')).toHaveTextContent(KEPT);
  expect(spoken('polite')).not.toHaveTextContent(NAME);
  expect(spoken('assertive')).toBeEmptyDOMElement();
});

it('does not imply adequate storage or consent when observation is forbidden', async () => {
  const api = new FakeApi();
  api.override('GET /system/storage', () => problem(403, 'FORBIDDEN', 'No access'));
  const { queryClient } = renderWith(inPage(), '/', api);
  await waitFor(() => expect(queryClient.getQueryState(KEY)?.status).toBe('error'));
  expect(api.callsTo('GET', '/system/storage')).toHaveLength(1);
  expect(observed(queryClient)).toBeUndefined();
  expect(storageWarning()).toBeNull();
  expect(screen.queryByRole('group', { name: NAME })).toBeNull();
  expect(spoken('polite')).toBeEmptyDOMElement();
  expect(api.calls.some((call) => call.method !== 'GET')).toBe(false);
});

it('closes by its × alone: no request, the observation unchanged, focus moves on', async () => {
  const user = userEvent.setup();
  const api = new FakeApi();
  api.override('GET /system/storage', () =>
    Response.json({ ...status('pressure'), preservedResources: 1 }),
  );
  const { queryClient } = renderWith(inPage(), '/', api);
  const notice = await findWarning();
  await waitFor(() => expect(spoken('polite')).toHaveTextContent(PRESSURE));
  const before = observed(queryClient);
  expect(before?.state).toBe('pressure');
  const requests = api.calls.length;

  closeButton(notice).focus();
  await user.keyboard('{Enter}');
  expect(storageWarning()).toBeNull();
  expect(screen.queryByText(PRESSURE)).toBeNull();
  expect(screen.queryByText(/dismissed/i)).toBeNull();
  expect(screen.getByRole('button', { name: 'Next on the page' })).toHaveFocus();
  expect(spoken('polite')).toBeEmptyDOMElement();
  expect(spoken('assertive')).toBeEmptyDOMElement();
  expect(api.calls).toHaveLength(requests);
  expect(api.calls.every((call) => call.method === 'GET')).toBe(true);
  expect(observed(queryClient)).toBe(before);
});

it('keeps one occurrence while polls find the same state', async () => {
  const user = userEvent.setup();
  const api = new FakeApi();
  const first: StorageStatus = {
    ...status('pressure'),
    checkedAt: at(0),
    pendingResources: 3,
    preservedResources: 1,
  };
  const observe = observing(api, first);
  const { queryClient } = renderWith(inPage(), '/', api);
  const notice = await findWarning();
  await waitFor(() => expect(spoken('polite')).toHaveTextContent(PRESSURE));
  const said = spoken('polite').firstElementChild;

  // A new time, volumes and counts in the same state leave the open warning and its words alone.
  observe({
    ...first,
    checkedAt: at(15),
    volumes: [{ name: 'data', totalBytes: 1_000_000, availableBytes: 1_000 }],
    cleaning: true,
    deletedRuns: 2,
    removedFileBytes: 4_096,
    reusableDatabaseBytes: 1_024,
    pendingResources: 1,
    preservedResources: 4,
  });
  await poll(queryClient);
  expect(observed(queryClient)?.checkedAt).toBe(at(15));
  expect(storageWarning()).toBe(notice);
  expect(notice).toHaveTextContent(KEPT);
  expect(spoken('polite').children).toHaveLength(1);
  expect(spoken('polite').firstElementChild).toBe(said);

  // Closed, it stays closed and silent in the same state, even as the kept line comes and goes.
  await user.click(closeButton(notice));
  expect(storageWarning()).toBeNull();
  observe({ ...first, checkedAt: at(30), deletedRuns: 3, preservedResources: 0 });
  await poll(queryClient);
  observe({ ...first, checkedAt: at(45), preservedResources: 2 });
  await poll(queryClient);
  expect(observed(queryClient)?.checkedAt).toBe(at(45));
  expect(api.callsTo('GET', '/system/storage')).toHaveLength(4);
  expect(storageWarning()).toBeNull();
  expect(spoken('polite')).toBeEmptyDOMElement();
  expect(api.calls.every((call) => call.method === 'GET')).toBe(true);
});

it('updates the kept-resources line in place, saying the new words once', async () => {
  const api = new FakeApi();
  const first: StorageStatus = { ...status('pressure'), checkedAt: at(0) };
  const observe = observing(api, first);
  const { queryClient } = renderWith(inPage(), '/', api);
  const notice = await findWarning();
  await waitFor(() => expect(spoken('polite')).toHaveTextContent(PRESSURE));
  expect(notice).not.toHaveTextContent(KEPT);

  observe({ ...first, checkedAt: at(15), preservedResources: 1 });
  await poll(queryClient);
  expect(storageWarning()).toBe(notice);
  expect(notice).toHaveTextContent(KEPT);
  expect(spoken('polite').children).toHaveLength(1);
  expect(spoken('polite')).toHaveTextContent(KEPT);
  const said = spoken('polite').firstElementChild;

  observe({ ...first, checkedAt: at(30), preservedResources: 3 });
  await poll(queryClient);
  expect(storageWarning()).toBe(notice);
  expect(spoken('polite').firstElementChild).toBe(said);
});

it('shows the warning anew once storage recovers and then runs low again', async () => {
  const user = userEvent.setup();
  const api = new FakeApi();
  const observe = observing(api, status('pressure'));
  const { queryClient } = renderWith(inPage(), '/', api);
  await user.click(closeButton(await findWarning()));
  expect(storageWarning()).toBeNull();

  observe(status('adequate'));
  await poll(queryClient);
  expect(observed(queryClient)?.state).toBe('adequate');
  expect(storageWarning()).toBeNull();

  observe(status('pressure'));
  await poll(queryClient);
  expect(await findWarning()).toHaveTextContent(PRESSURE);
  expect(spoken('polite').children).toHaveLength(1);
  expect(spoken('polite')).toHaveTextContent(PRESSURE);
  expect(api.calls.every((call) => call.method === 'GET')).toBe(true);
});

it('shows a changed warning anew, in place of the one before', async () => {
  const user = userEvent.setup();
  const api = new FakeApi();
  const observe = observing(api, status('pressure'));
  const { queryClient } = renderWith(inPage(), '/', api);
  await user.click(closeButton(await findWarning()));
  expect(storageWarning()).toBeNull();

  // A closed warning does not hide a different one.
  observe(status('no-eligible'));
  await poll(queryClient);
  const noEligible = await findWarning();
  expect(noEligible).toHaveTextContent(NO_ELIGIBLE);
  expect(spoken('polite')).toHaveTextContent(NO_ELIGIBLE);

  // An open warning gives way to the next: one notice on screen, and only its words said.
  observe(status('unavailable'));
  await poll(queryClient);
  const notices = document.querySelectorAll('[data-notice]');
  expect(notices).toHaveLength(1);
  expect(notices[0]).not.toBe(noEligible);
  expect(notices[0]).toHaveTextContent(UNAVAILABLE);
  expect(spoken('polite').children).toHaveLength(1);
  expect(spoken('polite')).toHaveTextContent(UNAVAILABLE);
  expect(spoken('polite')).not.toHaveTextContent(NO_ELIGIBLE);
  expect(api.calls.every((call) => call.method === 'GET')).toBe(true);
});
