import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoticeAnnouncer, REPORT_NOTICE_MS } from '../components/ui/index.js';
import { DevicesPage } from './DevicesPage.js';
import { ChatApiError, type ChatClient } from './client.js';
import { conversation, device, mockChatClient } from './__fixtures__/chat.js';
function renderDevices(client = mockChatClient()) {
  render(
    <MemoryRouter>
      <DevicesPage client={client} />
      <NoticeAnnouncer />
    </MemoryRouter>,
  );
  return client;
}
/** Where the one shared notice announcer holds what it says, politely or assertively. */
const region = (kind: 'polite' | 'assertive') =>
  document.querySelector(`[data-notice-announcer] [aria-live="${kind}"]`)!;
const announced = (kind: 'polite' | 'assertive') => region(kind).textContent;
const announcements = (kind: 'polite' | 'assertive') => Array.from(region(kind).children);
/** The shared Notice that says `text`; the announcer's copy of its words is not one. */
function noticeWith(text: string | RegExp, scope: HTMLElement = document.body): HTMLElement {
  const notice = within(scope)
    .getAllByText(text)
    .map((element) => element.closest<HTMLElement>('[data-notice]'))
    .find((found): found is HTMLElement => found !== null);
  if (!notice) throw new Error(`No notice says ${String(text)}`);
  return notice;
}
const findNotice = (text: string | RegExp, scope?: HTMLElement) =>
  waitFor(() => noticeWith(text, scope));
const closeButton = (notice: HTMLElement) =>
  within(notice).getByRole('button', { name: 'Dismiss notice' });
const flush = () =>
  act(async () => {
    await Promise.resolve();
  });
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
describe('owner chat devices', () => {
  it('checks prerequisites before creating a code and labels the local link for this computer', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.pairingReadiness.mockResolvedValue({
      ready: true,
      mode: 'same-machine',
      url: 'http://127.0.0.1:4747/goblin/',
      message: 'This computer only.',
    });
    client.createPairing.mockResolvedValue({
      id: device.id,
      code: 'A'.repeat(43),
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      url: `http://127.0.0.1:4747/goblin/#pair=${'A'.repeat(43)}`,
    });
    renderDevices(client);
    await user.click(await screen.findByRole('button', { name: 'Pair a device' }));
    expect(await screen.findByRole('heading', { name: 'This computer only' })).toBeVisible();
    expect(client.pairingReadiness).toHaveBeenCalledOnce();
    expect(client.createPairing).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Generate pairing link' }));
    expect(
      await screen.findByRole('link', { name: 'Open Goblin on this computer' }),
    ).toHaveAttribute('href', expect.stringContaining('127.0.0.1:4747/goblin/#pair='));
    expect(screen.queryByRole('img', { name: /Scan this pairing link/ })).not.toBeInTheDocument();
    expect(noticeWith('This computer only')).toHaveAttribute('data-notice', 'warning');
  });
  it('keeps code generation unavailable until setup is ready and supports a read-only recheck', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.pairingReadiness.mockResolvedValueOnce({
      ready: false,
      mode: 'unavailable',
      code: 'CHAT_PAIRING_AUTH_REQUIRED',
      message: 'Enable required owner authentication.',
    });
    renderDevices(client);
    await user.click(await screen.findByRole('button', { name: 'Pair a device' }));
    expect(await screen.findByText('Enable required owner authentication.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Generate pairing link' })).not.toBeInTheDocument();
    expect(client.createPairing).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Check setup again' }));
    expect(await screen.findByRole('button', { name: 'Generate pairing link' })).toBeVisible();
    expect(client.createPairing).not.toHaveBeenCalled();
  });

  it('reports a readiness check failure truthfully and retries the check without creating a code', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.pairingReadiness.mockRejectedValueOnce(new TypeError('offline'));
    renderDevices(client);
    await user.click(await screen.findByRole('button', { name: 'Pair a device' }));
    expect(await screen.findByText('Couldn’t check pairing setup.')).toBeVisible();
    const failure = noticeWith('Couldn’t check pairing setup.');
    expect(failure).toHaveAttribute('data-notice', 'error');
    expect(announced('assertive')).toBe(
      'Couldn’t check pairing setup. The gateway could not be reached. Check the connection and try again.',
    );
    await user.click(closeButton(failure));
    expect(failure).not.toBeInTheDocument();
    expect(announced('assertive')).toBe('');
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
    expect(client.pairingReadiness).toHaveBeenCalledOnce();
    expect(client.createPairing).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Generate pairing link' })).toBeVisible();
    expect(client.pairingReadiness).toHaveBeenCalledTimes(2);
    expect(client.createPairing).not.toHaveBeenCalled();
  });
  it('rechecks prerequisites after generation reports that setup changed', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.createPairing.mockRejectedValueOnce(
      new ChatApiError(409, 'CHAT_PAIRING_UNAVAILABLE', 'Setup changed.'),
    );
    renderDevices(client);
    await user.click(await screen.findByRole('button', { name: 'Pair a device' }));
    await user.click(await screen.findByRole('button', { name: 'Generate pairing link' }));
    expect(await screen.findByText('Setup changed.')).toBeVisible();
    await user.click(closeButton(noticeWith('Setup changed.')));
    expect(screen.queryByText('Setup changed.')).not.toBeInTheDocument();
    expect(client.pairingReadiness).toHaveBeenCalledOnce();
    expect(client.createPairing).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Generate pairing link' })).toBeVisible();
    expect(client.pairingReadiness).toHaveBeenCalledTimes(2);
    expect(client.createPairing).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Generate pairing link' }));
    expect(await screen.findByLabelText('Pairing code')).toBeVisible();
  });
  it('shows no-device state and creates an exact-case short-lived pairing link only on request', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.devices.mockResolvedValue([]);
    renderDevices(client);
    expect(await screen.findByRole('heading', { name: 'No devices yet' })).toBeVisible();
    expect(client.createPairing).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Pair a device' }));
    await user.click(await screen.findByRole('button', { name: 'Generate pairing link' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('textbox', { name: 'Device name' })).not.toBeInTheDocument();
    await within(dialog).findByLabelText('Pairing code');
    expect(within(dialog).getByRole('img', { name: /Scan this pairing link/ })).toHaveAttribute(
      'src',
      expect.stringContaining('data:image/gif;base64,'),
    );
    expect(client.createPairing).toHaveBeenCalledOnce();
    expect(within(dialog).getByLabelText('Pairing code')).toHaveTextContent('A'.repeat(43));
    expect(within(dialog).getByText(/Closing doesn’t cancel the link/)).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Copy code' }));
    expect(await navigator.clipboard.readText()).toBe('A'.repeat(43));
    expect(await findNotice('Code copied.', dialog)).toHaveAttribute('data-notice', 'report');
    await user.click(within(dialog).getByRole('button', { name: 'Copy pairing link' }));
    expect(await navigator.clipboard.readText()).toContain('#pair=');
    const linkCopied = await findNotice('Pairing link copied.', dialog);
    expect(linkCopied).toHaveAttribute('data-notice', 'report');
    expect(within(dialog).queryByText('Code copied.')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(client.devices).toHaveBeenCalledTimes(2);
    expect(client.createPairing).toHaveBeenCalledOnce();
  });
  it('sorts active before revoked, retains revoked loops, and revokes using explicit confirmation', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.devices.mockResolvedValue([
      { ...device, id: 'revoked-device', label: 'Old phone', revokedAt: conversation.createdAt },
      device,
    ]);
    renderDevices(client);
    const row = (await screen.findByText('Kitchen tablet')).closest('tr')!;
    expect(within(row).getByText('Active')).toBeVisible();
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('Kitchen tablet');
    const revoked = screen.getByText('Old phone').closest('tr')!;
    expect(within(revoked).getByText('Revoked')).toBeVisible();
    expect(within(revoked).queryByRole('button')).not.toBeInTheDocument();
    expect(within(revoked).getByRole('link', { name: 'Open chat loop' })).toBeVisible();
    await user.click(within(row).getByRole('button', { name: 'Revoke Kitchen tablet' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText(/Requests it already sent may keep running/)).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Confirm revoke Kitchen tablet' }));
    await waitFor(() => expect(client.revokeDevice).toHaveBeenCalledWith(device.id));
  });
  it('validates rename input, preserves exact loop name, and saves only label', async () => {
    const user = userEvent.setup();
    const client = renderDevices();
    await user.click(await screen.findByRole('button', { name: 'Rename Kitchen tablet' }));
    const dialog = screen.getByRole('dialog');
    const input = within(dialog).getByRole('textbox', { name: 'Device name' });
    await user.clear(input);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    const empty = noticeWith('Enter a name.', dialog);
    expect(empty).toHaveAttribute('data-notice', 'error');
    expect(announced('assertive')).toBe('Couldn’t rename the device. Enter a name.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Enter a name.');
    await user.click(closeButton(empty));
    expect(empty).not.toBeInTheDocument();
    expect(announced('assertive')).toBe('');
    expect(input).toHaveFocus();
    expect(input).toHaveValue('');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Enter a name.');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(noticeWith('Enter a name.', dialog)).not.toBe(empty);
    expect(announced('assertive')).toBe('Couldn’t rename the device. Enter a name.');
    fireEvent.change(input, { target: { value: 'a'.repeat(81) } });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(input).toHaveAccessibleDescription('Use 80 characters or fewer.');
    expect(announced('assertive')).toBe('Couldn’t rename the device. Use 80 characters or fewer.');
    expect(client.renameDevice).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '  Hall tablet  ' } });
    expect(input).toHaveValue('  Hall tablet  ');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(client.renameDevice).toHaveBeenCalledWith(device.id, 'Hall tablet');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('shows rename failure in the field, closes it silently, and allows cancellation', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.renameDevice.mockRejectedValue(new ChatApiError(409, 'DENIED', 'Rename failed.'));
    renderDevices(client);
    await user.click(await screen.findByRole('button', { name: 'Rename Kitchen tablet' }));
    const input = screen.getByRole('textbox', { name: 'Device name' });
    await user.clear(input);
    await user.type(input, 'Hall tablet');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const failure = await findNotice('Rename failed.');
    expect(failure).toHaveAttribute('data-notice', 'error');
    expect(announced('assertive')).toBe('Couldn’t rename the device. Rename failed.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Rename failed.');
    await user.click(closeButton(failure));
    expect(failure).not.toBeInTheDocument();
    expect(announced('assertive')).toBe('');
    expect(input).toHaveValue('Hall tablet');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Rename failed.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(client.renameDevice).toHaveBeenCalledOnce();
    expect(client.devices).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await findNotice('Rename failed.')).not.toBe(failure);
    expect(client.renameDevice).toHaveBeenCalledTimes(2);
    expect(client.renameDevice).toHaveBeenLastCalledWith(device.id, 'Hall tablet');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(client.devices).toHaveBeenCalledOnce();
  });
  it('reports read and pairing prerequisite errors, with explicit retry', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.devices.mockRejectedValueOnce(new TypeError('offline'));
    renderDevices(client);
    const loadError = await findNotice(/gateway could not be reached/);
    expect(loadError).toHaveAttribute('data-notice', 'error');
    expect(announced('assertive')).toContain('Devices could not be loaded.');
    await user.click(screen.getByRole('button', { name: 'Retry now' }));
    await screen.findByText('Kitchen tablet');
    expect(loadError).not.toBeInTheDocument();
    expect(announced('assertive')).toBe('');
    client.createPairing.mockRejectedValueOnce(
      new ChatApiError(
        409,
        'CHAT_PAIRING_UNAVAILABLE',
        'Set GG_PUBLIC_URL and require owner authorization.',
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Pair a device' }));
    await user.click(await screen.findByRole('button', { name: 'Generate pairing link' }));
    expect(await findNotice(/GG_PUBLIC_URL/)).toHaveAttribute('data-notice', 'error');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await user.click(await screen.findByRole('button', { name: 'Generate pairing link' }));
    expect(await screen.findByLabelText('Pairing code')).toBeVisible();
  });
  it('keeps Retry now after the load error closes and shows each failed retry again', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.devices.mockRejectedValue(new TypeError('offline'));
    renderDevices(client);
    const first = await findNotice(/gateway could not be reached/);
    await user.click(closeButton(first));
    expect(first).not.toBeInTheDocument();
    expect(announced('assertive')).toBe('');
    expect(screen.getByRole('button', { name: 'Retry now' })).toHaveFocus();
    expect(screen.queryByText('Loading devices…')).not.toBeInTheDocument();
    expect(client.devices).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Retry now' }));
    const again = await findNotice(/gateway could not be reached/);
    expect(again).not.toBe(first);
    expect(announced('assertive')).toBe(
      'Devices could not be loaded. The gateway could not be reached. Check the connection and try again.',
    );
    expect(client.devices).toHaveBeenCalledTimes(2);
  });
  it('shows expiry and new-code action without inventing a cancellation endpoint', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.createPairing.mockResolvedValue({
      id: device.id,
      code: 'Mixed_CASE_Exact',
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    renderDevices(client);
    await user.click(await screen.findByRole('button', { name: 'Pair a device' }));
    await user.click(await screen.findByRole('button', { name: 'Generate pairing link' }));
    const expiry = await findNotice(/This pairing link expired at/);
    expect(expiry).toBeVisible();
    expect(expiry).toHaveAttribute('data-notice', 'warning');
    expect(screen.queryByRole('button', { name: 'Cancel pairing' })).not.toBeInTheDocument();
    await user.click(closeButton(expiry));
    expect(expiry).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create new link' })).toHaveFocus();
    expect(client.createPairing).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Create new link' }));
    expect(client.createPairing).toHaveBeenCalledTimes(2);
    expect(await findNotice(/This pairing link expired at/)).not.toBe(expiry);
  });
  it('manual-code fallback works without a URL, and failed clipboard remains selectable', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.createPairing.mockResolvedValue({
      id: device.id,
      code: 'Exact_code',
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    });
    renderDevices(client);
    await user.click(await screen.findByRole('button', { name: 'Pair a device' }));
    await user.click(await screen.findByRole('button', { name: 'Generate pairing link' }));
    expect(await screen.findByText('Open this gateway’s Goblin app on the device.')).toBeVisible();
    const writeText = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockRejectedValue(new Error('blocked'));
    await user.click(screen.getByRole('button', { name: 'Copy code' }));
    const failure = await findNotice('Couldn’t copy. Select the code and copy it yourself.');
    expect(failure).toHaveAttribute('data-notice', 'error');
    expect(announced('assertive')).toBe('Couldn’t copy. Select the code and copy it yourself.');
    await user.click(closeButton(failure));
    expect(failure).not.toBeInTheDocument();
    expect(announced('assertive')).toBe('');
    expect(screen.getByLabelText('Pairing code')).toHaveTextContent('Exact_code');
    await user.click(screen.getByRole('button', { name: 'Copy code' }));
    const again = await findNotice('Couldn’t copy. Select the code and copy it yourself.');
    expect(again).not.toBe(failure);
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-notice-announcer]')).not.toHaveTextContent('Exact_code');
  });
  it('shows actual last-seen date and countdown updates', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.devices.mockResolvedValue([{ ...device, lastSeenAt: conversation.createdAt }]);
    renderDevices(client);
    await screen.findByText('Kitchen tablet');
    expect(document.querySelector('time')).toHaveAttribute('datetime', conversation.createdAt);
    await user.click(screen.getByRole('button', { name: 'Pair a device' }));
    await user.click(await screen.findByRole('button', { name: 'Generate pairing link' }));
    vi.useFakeTimers();
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(screen.getByText(/Closing doesn’t cancel the link/)).toBeVisible();
  });
});

type DeviceList = Awaited<ReturnType<ChatClient['devices']>>;
/** Five devices: Bravo is revoked, so it sorts last, and Echo is the last active row. */
const fleet: DeviceList = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'].map((label, index) => ({
  ...device,
  id: `d${index + 1}`,
  label,
  ...(label === 'Bravo' ? { revokedAt: conversation.createdAt } : {}),
}));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}
/** Where the router is now: what the address bar would show. */
function Where() {
  const { pathname, hash } = useLocation();
  return <output aria-label="Location">{pathname + hash}</output>;
}
/** The owner page at `entry`, with same-page fragment links elsewhere on the screen. */
function renderAt(entry: string, client = mockChatClient()) {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <nav aria-label="Elsewhere">
        <Link to="#device-d2">Bravo on this page</Link>
        <Link to="#devices-heading">Page heading</Link>
      </nav>
      <DevicesPage client={client} />
      <NoticeAnnouncer />
      <Where />
    </MemoryRouter>,
  );
  return client;
}
/** A device row's existing loop link, once that row is in the list. */
const loopLink = async (label: string) =>
  within((await screen.findByText(label)).closest('tr')!).getByRole('link', {
    name: 'Open chat loop',
  });
describe('arriving at a device from its #device-{id} link (#680)', () => {
  /** jsdom has no layout: record what each scroll brought into view, and how. */
  const scrolls: { element: Element; options: unknown }[] = [];
  const revealed = () =>
    scrolls.map(
      ({ element }) => `${element.closest('tr')?.id ?? 'no row'} ${element.textContent ?? ''}`,
    );
  const ownScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  beforeEach(() => {
    scrolls.length = 0;
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value(this: Element, options?: unknown) {
        scrolls.push({ element: this, options });
      },
    });
  });
  afterEach(() => {
    if (ownScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', ownScroll);
    else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
  it('focuses and reveals that device’s loop link when its row arrives after loading', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    const list = deferred<DeviceList>();
    client.devices.mockReturnValueOnce(list.promise);
    renderAt('/chat/devices#device-d5', client);
    expect(screen.getByText('Loading devices…')).toBeVisible();
    expect(screen.getByLabelText('Location')).toHaveTextContent('/chat/devices#device-d5');
    expect(document.body).toHaveFocus();
    expect(scrolls).toEqual([]);
    await act(async () => {
      list.resolve(fleet);
      await list.promise;
    });
    const echo = await loopLink('Echo');
    await waitFor(() => expect(echo).toHaveFocus());
    expect(revealed()).toEqual(['device-d5 Open chat loop']);
    expect(scrolls).toMatchObject([{ options: { block: 'center', inline: 'nearest' } }]);
    await user.keyboard('{Enter}');
    expect(screen.getByLabelText('Location')).toHaveTextContent(`/loops/${device.loopId}/edit`);
  });
  it.each([
    { name: 'the plain route', entry: '/chat/devices' },
    { name: 'an unrelated fragment', entry: '/chat/devices#devices-heading' },
    { name: 'an unknown device', entry: '/chat/devices#device-gone' },
    { name: 'an empty device fragment', entry: '/chat/devices#device-' },
  ])('leaves focus, scroll and the list as they are for $name', async ({ entry }) => {
    const client = mockChatClient();
    client.devices.mockResolvedValue(fleet);
    renderAt(entry, client);
    await screen.findByText('Echo');
    await flush();
    expect(document.body).toHaveFocus();
    expect(scrolls).toEqual([]);
    expect(screen.getAllByRole('row')).toHaveLength(6);
    const revoked = screen.getByText('Bravo').closest('tr')!;
    expect(revoked).toBe(screen.getAllByRole('row').at(-1));
    expect(within(revoked).queryByRole('button')).not.toBeInTheDocument();
  });
  it('arrives once: refreshing the list after a dialog does not return focus to the row', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.devices.mockImplementation(() => Promise.resolve([...fleet]));
    renderAt('/chat/devices#device-d5', client);
    const echo = await loopLink('Echo');
    await waitFor(() => expect(echo).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Pair a device' }));
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    await waitFor(() => expect(client.devices).toHaveBeenCalledTimes(2));
    await flush();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Location')).toHaveTextContent('/chat/devices#device-d5');
    expect(echo).not.toHaveFocus();
    expect(revealed()).toEqual(['device-d5 Open chat loop']);
  });
  it('follows a same-page fragment to another row, revoked included, and not an unrelated one', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.devices.mockResolvedValue(fleet);
    renderAt('/chat/devices#device-d5', client);
    const echo = await loopLink('Echo');
    await waitFor(() => expect(echo).toHaveFocus());
    await user.click(screen.getByRole('link', { name: 'Bravo on this page' }));
    expect(screen.getByLabelText('Location')).toHaveTextContent('/chat/devices#device-d2');
    const revoked = screen.getByText('Bravo').closest('tr')!;
    expect(within(revoked).getByRole('link', { name: 'Open chat loop' })).toHaveFocus();
    expect(within(revoked).getByText('Access revoked · loop and history retained')).toBeVisible();
    expect(within(revoked).queryByRole('button')).not.toBeInTheDocument();
    expect(revealed()).toEqual(['device-d5 Open chat loop', 'device-d2 Open chat loop']);
    const heading = screen.getByRole('link', { name: 'Page heading' });
    await user.click(heading);
    expect(screen.getByLabelText('Location')).toHaveTextContent('/chat/devices#devices-heading');
    expect(heading).toHaveFocus();
    expect(revealed()).toHaveLength(2);
    expect(client.devices).toHaveBeenCalledOnce();
  });
  it('keeps focus the user moved while the list was loading', async () => {
    const client = mockChatClient();
    const list = deferred<DeviceList>();
    client.devices.mockReturnValueOnce(list.promise);
    renderAt('/chat/devices#device-d5', client);
    const chat = screen.getByRole('link', { name: 'Chat' });
    act(() => chat.focus());
    await act(async () => {
      list.resolve(fleet);
      await list.promise;
    });
    const echo = await loopLink('Echo');
    await flush();
    expect(chat).toHaveFocus();
    expect(echo).not.toHaveFocus();
    expect(scrolls).toEqual([]);
  });
  it('does not move focus out of an open dialog when a fragment navigation lands behind it', async () => {
    const user = userEvent.setup();
    const client = mockChatClient();
    client.devices.mockResolvedValue(fleet);
    renderAt('/chat/devices', client);
    await user.click(await screen.findByRole('button', { name: 'Rename Alpha' }));
    const input = screen.getByRole('textbox', { name: 'Device name' });
    act(() => input.focus());
    fireEvent.click(screen.getByText('Bravo on this page'));
    expect(screen.getByLabelText('Location')).toHaveTextContent('/chat/devices#device-d2');
    await flush();
    expect(input).toHaveFocus();
    expect(scrolls).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await flush();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await loopLink('Bravo')).not.toHaveFocus();
    expect(scrolls).toEqual([]);
  });
});

describe('pairing expiry and clipboard lifecycle', () => {
  it('announces only the minute and expiry and restores focus from a removed copy button', async () => {
    vi.useFakeTimers();
    const client = mockChatClient();
    client.createPairing.mockResolvedValue({
      id: device.id,
      code: 'A'.repeat(43),
      url: 'https://example.com/goblin/#pair=secret',
      expiresAt: new Date(Date.now() + 62_000).toISOString(),
    });
    renderDevices(client);
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Pair a device' }));
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Generate pairing link' }));
    await act(async () => {
      await Promise.resolve();
    });
    await act(() => vi.advanceTimersByTimeAsync(3000));
    const minute = announcements('polite');
    expect(minute.map((said) => said.textContent)).toEqual(['Pairing link expires in 1 minute.']);
    const warning = noticeWith('Pairing link expires in 1 minute.');
    expect(warning).toHaveAttribute('data-notice', 'warning');
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(announcements('polite')).toHaveLength(1);
    expect(announcements('polite')[0]).toBe(minute[0]);
    screen.getByRole('button', { name: 'Copy code' }).focus();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(screen.getByRole('button', { name: 'Create new link' })).toHaveFocus();
    expect(announcements('polite').map((said) => said.textContent)).toEqual([
      expect.stringMatching(/^This pairing link expired at /),
    ]);
    expect(announced('assertive')).toBe('');
  });
  it('offers the full pairing link only as a selectable clipboard failure fallback', async () => {
    const user = userEvent.setup();
    const client = renderDevices();
    await user.click(await screen.findByRole('button', { name: 'Pair a device' }));
    await user.click(await screen.findByRole('button', { name: 'Generate pairing link' }));
    await screen.findByLabelText('Pairing code');
    expect(screen.queryByLabelText('Pairing link')).not.toBeInTheDocument();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Copy pairing link' }));
    expect(await screen.findByLabelText('Pairing link')).toHaveTextContent('#pair=');
    const failure = noticeWith(/Select the link below/);
    expect(failure).toHaveAttribute('data-notice', 'error');
    expect(announced('assertive')).toBe(
      'Couldn’t copy. Select the link below and copy it yourself.',
    );
    await user.click(closeButton(failure));
    expect(failure).not.toBeInTheDocument();
    expect(screen.getByLabelText('Pairing link')).toHaveTextContent('#pair=');
    expect(document.querySelector('[data-notice-announcer]')).not.toHaveTextContent('#pair=');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(client.devices).toHaveBeenCalledTimes(2);
    expect(client.createPairing).toHaveBeenCalledOnce();
  });
  it('orders revoked devices by most recent revocation and accepts duplicate names', async () => {
    const client = mockChatClient();
    client.devices.mockResolvedValue([
      { ...device, id: 'older', revokedAt: '2026-01-01T00:00:00.000Z' },
      { ...device, id: 'newer', revokedAt: '2026-11-01T00:00:00.000Z' },
    ]);
    renderDevices(client);
    await screen.findAllByText(device.label);
    expect(screen.getAllByRole('row')[1]).toHaveAttribute('id', 'device-newer');
  });
  it('clears a copy report after six active seconds, held while hovered or focused', async () => {
    vi.useFakeTimers();
    userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const client = renderDevices();
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Pair a device' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Generate pairing link' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    await flush();
    const report = noticeWith('Code copied.');
    expect(report).toHaveAttribute('data-notice', 'report');
    expect(announced('polite')).toBe('Code copied.');
    fireEvent.mouseEnter(report);
    await act(() => vi.advanceTimersByTimeAsync(REPORT_NOTICE_MS * 2));
    expect(report).toBeInTheDocument();
    fireEvent.mouseLeave(report);
    act(() => closeButton(report).focus());
    await act(() => vi.advanceTimersByTimeAsync(REPORT_NOTICE_MS * 2));
    expect(report).toBeInTheDocument();
    const copyCode = screen.getByRole('button', { name: 'Copy code' });
    act(() => copyCode.focus());
    await act(() => vi.advanceTimersByTimeAsync(REPORT_NOTICE_MS - 100));
    expect(report).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(report).not.toBeInTheDocument();
    expect(announced('polite')).toBe('');
    expect(copyCode).toHaveFocus();
    fireEvent.click(copyCode);
    await flush();
    const again = noticeWith('Code copied.');
    expect(again).not.toBe(report);
    expect(announced('polite')).toBe('Code copied.');
    act(() => closeButton(again).focus());
    fireEvent.click(closeButton(again));
    expect(again).not.toBeInTheDocument();
    expect(announced('polite')).toBe('');
    expect(screen.getByRole('button', { name: 'Done' })).toHaveFocus();
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(client.createPairing).toHaveBeenCalledOnce();
    expect(screen.getByLabelText('Pairing code')).toHaveTextContent('A'.repeat(43));
  });
  it('keeps a closed minute warning closed through countdown ticks and leaves focus at expiry', async () => {
    vi.useFakeTimers();
    const client = mockChatClient();
    client.createPairing.mockResolvedValue({
      id: device.id,
      code: 'A'.repeat(43),
      url: 'https://example.com/goblin/#pair=secret',
      expiresAt: new Date(Date.now() + 45_000).toISOString(),
    });
    renderDevices(client);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Pair a device' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Generate pairing link' }));
    await flush();
    const warning = noticeWith('Pairing link expires in 1 minute.');
    expect(warning).toHaveAttribute('data-notice', 'warning');
    expect(announced('polite')).toBe('Pairing link expires in 1 minute.');
    act(() => closeButton(warning).focus());
    fireEvent.click(closeButton(warning));
    expect(warning).not.toBeInTheDocument();
    expect(announced('polite')).toBe('');
    const done = screen.getByRole('button', { name: 'Done' });
    expect(done).toHaveFocus();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.queryByText('Pairing link expires in 1 minute.')).not.toBeInTheDocument();
    expect(announced('polite')).toBe('');
    expect(screen.getByLabelText('Pairing code')).toHaveTextContent('A'.repeat(43));
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(noticeWith(/This pairing link expired at/)).toHaveAttribute('data-notice', 'warning');
    expect(done).toHaveFocus();
    expect(client.createPairing).toHaveBeenCalledOnce();
  });
});
