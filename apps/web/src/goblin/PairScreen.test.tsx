import { StrictMode, type ReactElement, type ReactNode } from 'react';
import {
  act,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNoticeOccurrence, NoticeAnnouncer } from '../components/ui/index.js';
import {
  beginPairing,
  CredentialStorageError,
  DEVICE_CREDENTIAL_KEY,
  readDeviceRecord,
} from './credentials.js';
import { PairScreen, type GoblinNoticeEvent } from './PairScreen.js';

function noticeEvent(text: string, kind: GoblinNoticeEvent['kind'] = 'report'): GoblinNoticeEvent {
  return {
    ...(kind === 'report' ? { kind, tone: 'info' as const } : { kind }),
    text,
    occurrence: createNoticeOccurrence(),
  };
}

const CODE = 'A'.repeat(42) + 'w';
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const pairedResponse = () => json({ deviceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', label: 'Phone' });
const gatewaySession = {
  audience: { kind: 'gateway' },
  label: 'Owner',
  readiness: { text: { ready: true }, audio: { ready: false } },
  limits: { maxTextCharacters: 16000, maxAudioBytes: 10485760 },
};
function NoticeTestShell({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <NoticeAnnouncer />
    </>
  );
}
function render(ui: ReactElement) {
  return renderView(ui, { wrapper: NoticeTestShell });
}
const pairingErrorName =
  /^(Pairing needs attention|Pairing was refused|Not sure pairing finished)$/;
function pairingError() {
  return screen.getByRole('group', { name: pairingErrorName });
}
function findPairingError() {
  return screen.findByRole('group', { name: pairingErrorName });
}
function errorContainer() {
  return pairingError().closest('#goblin-pairing-error');
}
function fakeNoticeClock() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
}
function advanceNoticeTime(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}
function closeNotice(notice: HTMLElement) {
  const close = within(notice).getByRole('button', { name: 'Dismiss notice' });
  close.focus();
  fireEvent.click(close);
}
function showBrowserForm() {
  const choice = screen.queryByRole('button', { name: 'Pair this browser instead' });
  if (choice) fireEvent.click(choice);
}
function fill(code = CODE, label = 'Phone') {
  showBrowserForm();
  fireEvent.change(screen.getByLabelText('Pairing code'), { target: { value: code } });
  showBrowserForm();
  fireEvent.change(screen.getByLabelText('Device name'), { target: { value: label } });
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'clipboard');
});

describe('peripheral pair screen', () => {
  it('requires code and device name and never posts on load', () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        onPaired={vi.fn()}
      />,
    );
    expect(screen.getByRole('heading')).toHaveFocus();
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    expect(pairingError()).toHaveTextContent('Enter a name');
    fill('', 'Phone');
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    expect(pairingError()).toHaveTextContent('Paste the pairing code');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('prefills a link without claiming, preserves exact case, and allows editing', () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode="Case_Sensitive-123"
        online
        onPaired={vi.fn()}
      />,
    );
    expect(screen.getByRole('heading')).toHaveTextContent('Install Goblin, then pair in the app');
    showBrowserForm();
    expect(screen.getByText('Pairing code: from the link')).toBeVisible();
    expect(screen.queryByLabelText('Pairing code')).not.toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Paste a different code' }));
    expect(screen.getByLabelText('Pairing code')).not.toHaveAttribute('readonly');
    expect(screen.getByLabelText('Pairing code')).toHaveFocus();
  });

  it('saves enrollment before the network request and completes on explicit pairing', async () => {
    const paired = vi.fn();
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      expect(readDeviceRecord()).toMatchObject({ kind: 'pending', code: CODE, label: 'Phone' });
      return Promise.resolve(
        new Response(JSON.stringify({ deviceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', label: 'Phone' })),
      );
    });
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode={CODE}
        online
        onPaired={paired}
      />,
    );
    showBrowserForm();
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Phone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    await waitFor(() =>
      expect(paired).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'device', deviceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' }),
      ),
    );
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('blocks offline pairing and keeps the code', () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode="CaseCode"
        online={false}
        onPaired={vi.fn()}
        notice={noticeEvent('Saved notice')}
      />,
    );
    expect(screen.getByRole('group', { name: 'Device notice' })).toHaveTextContent('Saved notice');
    showBrowserForm();
    expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeDisabled();
    fireEvent.submit(screen.getByLabelText('Device name').closest('form')!);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps an uncertain claim for explicit retry and does not duplicate a pending request', async () => {
    let reject!: (reason: unknown) => void;
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        onPaired={vi.fn()}
      />,
    );
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    expect(screen.getByRole('button', { name: 'Pairing…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Use a new code' })).toBeDisabled();
    fireEvent.submit(screen.getByLabelText('Device name').closest('form')!);
    fireEvent.keyDown(screen.getByLabelText('Pairing code'), { key: 'Enter' });
    expect(fetcher).toHaveBeenCalledOnce();
    reject(new Error('offline'));
    await findPairingError();
    expect(screen.getByRole('button', { name: 'Retry pairing' })).toBeVisible();
    expect(screen.getByLabelText('Pairing code')).toHaveAttribute('readonly');
    const pending = readDeviceRecord();
    fetcher.mockResolvedValue(
      new Response(JSON.stringify({ deviceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', label: 'Phone' })),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry pairing' }));
    await waitFor(() => expect(readDeviceRecord()?.kind).toBe('device'));
    expect(JSON.parse(fetcher.mock.calls[1]?.[1]?.body as string).claimId).toBe(
      pending?.kind === 'pending' ? pending.claimId : undefined,
    );
  });

  it('restores a pending claim without posting and permits explicitly replacing its code', () => {
    const pending = beginPairing('CaseCode', 'Phone');
    const fetcher = vi.spyOn(globalThis, 'fetch');
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        pending={pending}
        online
        onPaired={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Retry pairing' })).toBeVisible();
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Use a new code' }));
    expect(readDeviceRecord()).toBeUndefined();
    expect(screen.getByLabelText('Pairing code')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeVisible();
  });

  it('new links replace a different pending code only after an explicit tap', () => {
    const pending = beginPairing('OldCaseCode', 'Phone');
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode="NewCode"
        pending={pending}
        online
        onPaired={vi.fn()}
      />,
    );
    showBrowserForm();
    expect(screen.getByLabelText('Device name')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeVisible();
    expect(readDeviceRecord()).toEqual(pending);
  });

  it('reports unavailable credential storage before making a claim', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        onPaired={vi.fn()}
      />,
    );
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    expect(await findPairingError()).toHaveTextContent('Allow site storage');
    expect(fetcher).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Retry pairing' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Device name')).not.toHaveAttribute('readonly');
    expect(screen.getByLabelText('Pairing code')).not.toHaveAttribute('readonly');
    await waitFor(() => expect(errorContainer()).toHaveFocus());
  });

  it('reports failed pending-state removal', () => {
    const pending = beginPairing('code', 'Phone');
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        pending={pending}
        online
        onPaired={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use a new code' }));
    expect(pairingError()).toHaveTextContent('Allow site storage');
    remove.mockRestore();
  });

  it('navigates to another gateway shell without passing a credential', () => {
    const navigate = vi.fn();
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        onPaired={vi.fn()}
        navigate={navigate}
      />,
    );
    fireEvent.click(screen.getByText('Pairing with a different gateway?'));
    const address = screen.getByLabelText('Gateway address');
    fireEvent.change(address, { target: { value: 'http://remote.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByRole('group', { name: 'Gateway address error' })).toHaveTextContent(
      'Enter an https:// address',
    );
    fireEvent.change(address, { target: { value: 'https://remote.example/path#code' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(navigate).toHaveBeenCalledWith('https://remote.example/goblin/');
  });

  it('offers install-first instructions and copies an unused link code without claiming', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const install = vi.fn(() => Promise.resolve());
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode="CaseCode"
        online
        onPaired={vi.fn()}
        install={install}
      />,
    );
    expect(screen.getByText(/The installed app may keep its storage apart/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    expect(
      await screen.findByRole('group', { name: 'Copy or install feedback' }),
    ).toHaveTextContent('Code copied.');
    expect(writeText).toHaveBeenCalledWith('CaseCode');
    fireEvent.click(screen.getByRole('button', { name: 'Install Goblin' }));
    expect(install).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
    expect(readDeviceRecord()).toBeUndefined();
  });

  it('explains clipboard and install failures without submitting a pairing claim', async () => {
    const install = vi.fn(() => Promise.reject(new Error('no install')));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('no clipboard')) },
    });
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode="CaseCode"
        online
        onPaired={vi.fn()}
        install={install}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    expect(
      await screen.findByRole('group', { name: 'Copy or install feedback' }),
    ).toHaveTextContent('Couldn’t copy. Select the code and copy it yourself.');
    fireEvent.click(screen.getByRole('button', { name: 'Install Goblin' }));
    await waitFor(() =>
      expect(screen.getByRole('group', { name: 'Copy or install feedback' })).toHaveTextContent(
        'Use your browser’s install option if available',
      ),
    );
  });

  it('provides manual copy instructions when clipboard access is absent', async () => {
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode="CaseCode"
        online
        onPaired={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    expect(
      await screen.findByRole('group', { name: 'Copy or install feedback' }),
    ).toHaveTextContent('Couldn’t copy. Select the code and copy it yourself.');
  });

  it('an installed app accepts pasted code with explicit Pair and does not present browser pairing', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    const paired = vi.fn();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(
          JSON.stringify({ deviceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', label: 'Home Screen' }),
        ),
      );
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        onPaired={paired}
      />,
    );
    expect(screen.queryByText('Install, then pair in the app')).not.toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();
    fill(CODE, 'Home Screen');
    fireEvent.click(screen.getByRole('button', { name: 'Pair' }));
    await waitFor(() =>
      expect(paired).toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' }),
      ),
    );
  });

  it('validates the complete opaque code and device-name bound, focusing the first invalid field', () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        onPaired={vi.fn()}
      />,
    );
    fill(CODE, 'x'.repeat(81));
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    expect(pairingError()).toHaveTextContent('Use 80 characters or fewer.');
    expect(screen.getByLabelText('Device name')).toHaveFocus();
    fill('not-a-whole-code', 'Phone');
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    expect(pairingError()).toHaveTextContent('That isn’t a whole pairing code.');
    expect(screen.getByLabelText('Pairing code')).toHaveFocus();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'keeps rejected link=%s implicit submission inert and explicit keyboard actions available',
    async (link) => {
      const user = userEvent.setup();
      const fetcher = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(() => Promise.resolve(new Response('{}', { status: 401 })));
      render(
        <PairScreen
          offlineOccurrence={createNoticeOccurrence()}
          initialCode={link ? CODE : ''}
          online
          onPaired={vi.fn()}
        />,
      );
      if (link) {
        showBrowserForm();
        fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Phone' } });
      } else fill();
      fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
      expect(await findPairingError()).toHaveTextContent('Pairing was refused');
      expect(pairingError()).toHaveTextContent(
        'currently refuses this code and the saved credential',
      );
      expect(readDeviceRecord()?.kind).toBe('pending');
      const stored = localStorage.getItem(DEVICE_CREDENTIAL_KEY);
      await waitFor(() => expect(errorContainer()).toHaveFocus());
      expect(screen.getByRole('button', { name: 'Use a new code' })).toHaveAttribute(
        'type',
        'button',
      );
      expect(screen.getByRole('button', { name: 'Retry pairing' })).toHaveAttribute(
        'type',
        'button',
      );
      fireEvent.submit(screen.getByLabelText('Device name').closest('form')!);
      fireEvent.keyDown(screen.getByLabelText('Device name'), { key: 'Enter' });
      if (!link) fireEvent.keyDown(screen.getByLabelText('Pairing code'), { key: 'Enter' });
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(localStorage.getItem(DEVICE_CREDENTIAL_KEY)).toBe(stored);

      screen.getByRole('button', { name: 'Retry pairing' }).focus();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
      await waitFor(() => expect(errorContainer()).toHaveFocus());
      expect(fetcher.mock.calls[0]?.[1]?.body).toBe(fetcher.mock.calls[2]?.[1]?.body);
      expect(localStorage.getItem(DEVICE_CREDENTIAL_KEY)).toBe(stored);

      await user.tab();
      expect(within(pairingError()).getByRole('button', { name: 'Dismiss notice' })).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Use a new code' })).toHaveFocus();
      await user.keyboard(link ? ' ' : '{Enter}');
      expect(fetcher).toHaveBeenCalledTimes(4);
      expect(readDeviceRecord()).toBeUndefined();
      expect(screen.getByLabelText('Pairing code')).toHaveValue('');
      expect(screen.getByLabelText('Pairing code')).toHaveFocus();
      expect(screen.getByLabelText('Device name')).not.toHaveAttribute('readonly');
      expect(screen.getByRole('group', { name: 'Pairing attempt replaced' })).toHaveTextContent(
        'Saved attempt forgotten. Paste a new code.',
      );
    },
  );

  it.each([
    { name: 'claim network failure', claim: () => Promise.reject(new Error('offline')) },
    { name: 'claim 500', claim: () => Promise.resolve(json({}, 500)) },
    { name: 'claim bad JSON', claim: () => Promise.resolve(new Response('bad-json')) },
    { name: 'claim invalid schema', claim: () => Promise.resolve(json({ deviceId: '' })) },
    { name: 'recovery network failure', recovery: () => Promise.reject(new Error('offline')) },
    { name: 'recovery 500', recovery: () => Promise.resolve(json({}, 500)) },
    { name: 'recovery bad JSON', recovery: () => Promise.resolve(new Response('bad-json')) },
    {
      name: 'recovery invalid schema',
      recovery: () => Promise.resolve(json({ audience: { kind: 'device' } })),
    },
    { name: 'recovery gateway audience', recovery: () => Promise.resolve(json(gatewaySession)) },
  ])('keeps $name unconfirmed with exact-identity explicit retry', async (entry) => {
    const paired = vi.fn();
    const fetcher = vi.spyOn(globalThis, 'fetch');
    if ('claim' in entry) fetcher.mockImplementationOnce(entry.claim);
    else fetcher.mockResolvedValueOnce(json({}, 401)).mockImplementationOnce(entry.recovery);
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        onPaired={paired}
      />,
    );
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    expect(await findPairingError()).toHaveTextContent('Not sure pairing finished');
    expect(pairingError()).toHaveTextContent('reuses the saved request and device credential');
    expect(pairingError()).not.toHaveTextContent('Pairing was refused');
    await waitFor(() => expect(errorContainer()).toHaveFocus());
    expect(paired).not.toHaveBeenCalled();
    const stored = localStorage.getItem(DEVICE_CREDENTIAL_KEY);
    const calls = fetcher.mock.calls.length;
    expect(calls).toBe('claim' in entry ? 1 : 2);
    expect(screen.getByRole('button', { name: 'Retry pairing' })).toHaveAttribute('type', 'submit');
    fetcher.mockImplementationOnce(() => Promise.resolve(pairedResponse()));
    fireEvent.keyDown(screen.getByLabelText('Pairing code'), { key: 'Enter', isComposing: true });
    expect(fetcher).toHaveBeenCalledTimes(calls);
    expect(localStorage.getItem(DEVICE_CREDENTIAL_KEY)).toBe(stored);
    fireEvent.keyDown(screen.getByLabelText('Pairing code'), { key: 'Enter' });
    await waitFor(() => expect(paired).toHaveBeenCalledOnce());
    expect(fetcher.mock.calls[0]?.[1]?.body).toBe(fetcher.mock.calls[calls]?.[1]?.body);
  });

  it.each([false, true])(
    'keeps claim/recovery 429=%s advisory without automatic retry for 70 seconds',
    async (recovery) => {
      vi.useFakeTimers();
      try {
        const fetcher = vi.spyOn(globalThis, 'fetch');
        if (recovery) fetcher.mockResolvedValueOnce(json({}, 401));
        fetcher.mockResolvedValueOnce(json({}, 429));
        const view = render(
          <PairScreen
            offlineOccurrence={createNoticeOccurrence()}
            initialCode=""
            online
            onPaired={vi.fn()}
          />,
        );
        fill();
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
          await Promise.resolve();
        });
        expect(pairingError()).toHaveTextContent('Not sure pairing finished');
        expect(pairingError()).toHaveTextContent('Wait about a minute, then retry.');
        const pending = readDeviceRecord();
        if (pending?.kind !== 'pending') throw new Error('missing pending enrollment');
        const stored = localStorage.getItem(DEVICE_CREDENTIAL_KEY);
        const calls = recovery ? 2 : 1;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(70_000);
        });
        expect(fetcher).toHaveBeenCalledTimes(calls);
        view.rerender(
          <PairScreen
            offlineOccurrence={createNoticeOccurrence()}
            initialCode=""
            online={false}
            onPaired={vi.fn()}
          />,
        );
        expect(screen.getByRole('button', { name: 'Retry pairing' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Use a new code' })).toBeEnabled();
        view.rerender(
          <PairScreen
            offlineOccurrence={createNoticeOccurrence()}
            initialCode=""
            online
            onPaired={vi.fn()}
          />,
        );
        fireEvent(window, new Event('online'));
        fireEvent(document, new Event('visibilitychange'));
        view.unmount();
        render(
          <PairScreen
            offlineOccurrence={createNoticeOccurrence()}
            initialCode=""
            pending={pending}
            online
            onPaired={vi.fn()}
          />,
        );
        expect(screen.getByRole('button', { name: 'Retry pairing' })).toBeEnabled();
        expect(screen.getByText(/A pairing attempt is saved/)).toHaveTextContent(
          'reuses the saved request and device credential',
        );
        expect(localStorage.getItem(DEVICE_CREDENTIAL_KEY)).toBe(stored);
        expect(fetcher).toHaveBeenCalledTimes(calls);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([false, true])(
    'keeps rejected link=%s replacement enabled while offline',
    async (link) => {
      const fetcher = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(() => Promise.resolve(json({}, 401)));
      const view = render(
        <PairScreen
          offlineOccurrence={createNoticeOccurrence()}
          initialCode={link ? CODE : ''}
          online
          onPaired={vi.fn()}
        />,
      );
      if (link) {
        showBrowserForm();
        fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Phone' } });
      } else fill();
      expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
      await screen.findByRole('group', { name: 'Pairing was refused' });
      view.rerender(
        <PairScreen
          offlineOccurrence={createNoticeOccurrence()}
          initialCode={link ? CODE : ''}
          online={false}
          onPaired={vi.fn()}
        />,
      );
      expect(screen.getByRole('button', { name: 'Retry pairing' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Use a new code' })).toBeEnabled();
      if (link)
        expect(screen.getByRole('button', { name: 'Paste a different code' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Use a new code' }));
      expect(readDeviceRecord()).toBeUndefined();
      expect(screen.getByLabelText('Pairing code')).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeDisabled();
      expect(fetcher).toHaveBeenCalledTimes(2);
    },
  );

  it('retains the newly persisted enrollment when saving valid success fails', async () => {
    const paired = vi.fn();
    const original = Storage.prototype.setItem;
    let failSuccess = true;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (
        key === DEVICE_CREDENTIAL_KEY &&
        (JSON.parse(value) as { kind: string }).kind === 'device' &&
        failSuccess
      ) {
        failSuccess = false;
        throw new Error('quota');
      }
      original.call(this, key, value);
    });
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(pairedResponse()));
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        onPaired={paired}
      />,
    );
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    expect(await findPairingError()).toHaveTextContent('Allow site storage');
    expect(pairingError()).not.toHaveTextContent('Pairing was refused');
    await waitFor(() => expect(errorContainer()).toHaveFocus());
    expect(paired).not.toHaveBeenCalled();
    const pending = readDeviceRecord();
    expect(pending?.kind).toBe('pending');
    expect(screen.getByLabelText('Pairing code')).toHaveAttribute('readonly');
    fireEvent.click(screen.getByRole('button', { name: 'Retry pairing' }));
    await waitFor(() => expect(paired).toHaveBeenCalledOnce());
    expect(fetcher.mock.calls[0]?.[1]?.body).toBe(fetcher.mock.calls[1]?.[1]?.body);
    expect(readDeviceRecord()).toMatchObject({ kind: 'device', deviceToken: pending?.deviceToken });
  });

  it('keeps an existing enrollment recoverable when storage access fails before dispatch', async () => {
    const pending = beginPairing(CODE, 'Phone');
    const storage = localStorage,
      stored = storage.getItem(DEVICE_CREDENTIAL_KEY);
    const fetcher = vi.spyOn(globalThis, 'fetch');
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        pending={pending}
        online
        onPaired={vi.fn()}
      />,
    );
    const getter = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new Error('blocked');
    });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Retry pairing' }));
      expect(await findPairingError()).toHaveTextContent('Allow site storage');
      expect(screen.getByRole('button', { name: 'Retry pairing' })).toBeEnabled();
      expect(screen.getByLabelText('Device name')).toHaveAttribute('readonly');
      expect(storage.getItem(DEVICE_CREDENTIAL_KEY)).toBe(stored);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      getter.mockRestore();
    }
  });

  it('retains in-memory recovery after explicit forgetting fails partway without a false success notice', async () => {
    const pending = beginPairing(CODE, 'Phone');
    const drafts = sessionStorage,
      original = Storage.prototype.removeItem;
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (
      this: Storage,
      key,
    ) {
      if (this === drafts) throw new Error('draft removal blocked');
      original.call(this, key);
    });
    const paired = vi.fn(),
      fetcher = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(() => Promise.resolve(pairedResponse()));
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        pending={pending}
        online
        onPaired={paired}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use a new code' }));
    expect(pairingError()).toHaveTextContent('Allow site storage');
    expect(
      screen.queryByText('Saved attempt forgotten. Paste a new code.'),
    ).not.toBeInTheDocument();
    expect(readDeviceRecord()).toBeUndefined();
    expect(screen.getByLabelText('Pairing code')).toHaveValue(CODE);
    expect(screen.getByLabelText('Pairing code')).toHaveAttribute('readonly');
    expect(fetcher).not.toHaveBeenCalled();
    remove.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Retry pairing' }));
    await waitFor(() => expect(paired).toHaveBeenCalledOnce());
    expect(JSON.parse(fetcher.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      claimId: pending.claimId,
      deviceToken: pending.deviceToken,
    });
  });

  it('Enter submits an installed typed code while IME Enter stays in the field', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    const paired = vi.fn();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ deviceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', label: 'Phone' })),
      );
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        onPaired={paired}
      />,
    );
    fill();
    fireEvent.keyDown(screen.getByLabelText('Pairing code'), { key: 'Enter', isComposing: true });
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText('Pairing code'), { key: 'Enter' });
    await waitFor(() => expect(paired).toHaveBeenCalledOnce());
  });
});

describe('pairing notices', () => {
  it.each([
    { text: new CredentialStorageError().message, kind: 'error', live: 'assertive' },
    {
      text: 'Use your browser’s install option to install Goblin.',
      kind: 'warning',
      live: 'polite',
    },
    { text: 'Signed out on this device.', kind: 'report', live: 'polite' },
  ] as const)(
    'routes supplied $kind prose through one shared channel',
    async ({ text, kind, live }) => {
      const fetcher = vi.spyOn(globalThis, 'fetch');
      const paired = vi.fn();
      const event = noticeEvent(text, kind);
      const view = render(
        <PairScreen
          offlineOccurrence={createNoticeOccurrence()}
          initialCode=""
          online
          notice={event}
          onPaired={paired}
        />,
      );
      const notice = screen.getByRole('group', { name: 'Device notice' });
      expect(notice).toHaveAttribute('data-notice', kind);
      expect(notice).not.toHaveAttribute('aria-live');
      expect(notice.querySelector('[aria-live]')).toBeNull();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      await waitFor(() => {
        const channels = document.querySelectorAll('[aria-live="' + live + '"]');
        expect(channels).toHaveLength(1);
        expect(channels[0]).toHaveTextContent(text);
        expect(channels[0]?.childElementCount).toBe(1);
      });
      closeNotice(notice);
      expect(screen.queryByRole('group', { name: 'Device notice' })).not.toBeInTheDocument();
      expect(screen.getByRole('heading')).toHaveFocus();
      expect(document.querySelector('[aria-live="' + live + '"]')).toBeEmptyDOMElement();
      view.rerender(
        <PairScreen
          offlineOccurrence={createNoticeOccurrence()}
          initialCode=""
          online
          notice={event}
          onPaired={paired}
        />,
      );
      expect(screen.queryByRole('group', { name: 'Device notice' })).not.toBeInTheDocument();
      expect(fetcher).not.toHaveBeenCalled();
      expect(paired).not.toHaveBeenCalled();
      expect(readDeviceRecord()).toBeUndefined();
    },
  );

  it('expires a report after six active seconds, pausing hover and preserving focus elsewhere', () => {
    fakeNoticeClock();
    const paired = vi.fn();
    const event = noticeEvent('Signed out on this device.');
    const view = render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        notice={event}
        onPaired={paired}
      />,
    );
    const notice = screen.getByRole('group', { name: 'Device notice' });
    const name = screen.getByLabelText('Device name');
    name.focus();
    advanceNoticeTime(3_000);
    fireEvent.mouseEnter(notice);
    advanceNoticeTime(20_000);
    expect(notice).toBeVisible();
    fireEvent.mouseLeave(notice);
    advanceNoticeTime(2_999);
    expect(notice).toBeVisible();
    advanceNoticeTime(1);
    expect(screen.queryByRole('group', { name: 'Device notice' })).not.toBeInTheDocument();
    expect(name).toHaveFocus();
    view.rerender(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        notice={event}
        onPaired={paired}
      />,
    );
    expect(screen.queryByRole('group', { name: 'Device notice' })).not.toBeInTheDocument();
    view.rerender(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        onPaired={paired}
      />,
    );
    view.rerender(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        notice={noticeEvent(event.text)}
        onPaired={paired}
      />,
    );
    expect(screen.getByRole('group', { name: 'Device notice' })).toBeVisible();
    expect(paired).not.toHaveBeenCalled();
  });

  it('accepts caller-owned report and outage identities across keyed StrictMode remounts', () => {
    fakeNoticeClock();
    const report = createNoticeOccurrence();
    const outage = createNoticeOccurrence();
    const paired = vi.fn();
    const screenFor = (key: string) => (
      <StrictMode>
        <PairScreen
          key={key}
          initialCode=""
          online={false}
          notice={{
            kind: 'report',
            tone: 'info',
            text: 'Signed out on this device.',
            occurrence: report,
          }}
          offlineOccurrence={outage}
          onPaired={paired}
        />
      </StrictMode>
    );
    const view = render(screenFor('first'));
    advanceNoticeTime(3_000);
    closeNotice(screen.getByRole('group', { name: 'Pairing connection' }));
    view.rerender(screenFor('second'));
    expect(screen.queryByRole('group', { name: 'Pairing connection' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeDisabled();
    advanceNoticeTime(2_999);
    expect(screen.getByRole('group', { name: 'Device notice' })).toBeVisible();
    advanceNoticeTime(1);
    expect(screen.queryByRole('group', { name: 'Device notice' })).not.toBeInTheDocument();
    view.rerender(screenFor('third'));
    expect(screen.queryByRole('group', { name: 'Device notice' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Pairing connection' })).not.toBeInTheDocument();
    view.rerender(
      <PairScreen
        key="new-events"
        initialCode=""
        online={false}
        notice={noticeEvent('Signed out on this device.')}
        offlineOccurrence={createNoticeOccurrence()}
        onPaired={paired}
      />,
    );
    expect(screen.getByRole('group', { name: 'Device notice' })).toBeVisible();
    expect(screen.getByRole('group', { name: 'Pairing connection' })).toBeVisible();
    expect(paired).not.toHaveBeenCalled();
  });

  it('keeps invalid fields and non-live help after close, and shows a fresh identical validation failure', () => {
    fakeNoticeClock();
    const fetcher = vi.spyOn(globalThis, 'fetch');
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        onPaired={vi.fn()}
      />,
    );
    fill('not-a-whole-code');
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    const notice = pairingError();
    expect(notice).toHaveTextContent('That isn’t a whole pairing code.');
    expect(screen.getByLabelText('Pairing code')).toHaveFocus();
    advanceNoticeTime(70_000);
    expect(notice).toBeVisible();
    closeNotice(notice);
    expect(screen.queryByRole('group', { name: pairingErrorName })).not.toBeInTheDocument();
    expect(document.getElementById('goblin-pairing-error')).toHaveFocus();
    for (const field of [
      screen.getByLabelText('Device name'),
      screen.getByLabelText('Pairing code'),
    ]) {
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveAccessibleDescription(/That isn’t a whole pairing code/);
    }
    const help = document.getElementById('goblin-pairing-error-help');
    expect(help).toHaveTextContent('Copy it from the gateway again and paste it here.');
    expect(help?.closest('[aria-live]')).toBeNull();
    expect(screen.getByLabelText('Pairing code')).toHaveValue('not-a-whole-code');
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Tablet' } });
    expect(screen.queryByRole('group', { name: pairingErrorName })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    expect(pairingError()).toHaveTextContent('That isn’t a whole pairing code.');
    expect(screen.getByLabelText('Pairing code')).toHaveFocus();
    expect(fetcher).not.toHaveBeenCalled();
    expect(readDeviceRecord()).toBeUndefined();
  });

  it.each(['unconfirmed', 'rejected'] as const)(
    'dismisses a %s failure silently without changing recovery, then reports an explicit retry',
    async (outcome) => {
      const fetcher = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(() =>
          outcome === 'rejected'
            ? Promise.resolve(json({ secret: 'never display this response body' }, 401))
            : Promise.reject(new Error('never display this transport detail')),
        );
      const paired = vi.fn();
      const view = render(
        <PairScreen
          offlineOccurrence={createNoticeOccurrence()}
          initialCode=""
          online
          onPaired={paired}
        />,
      );
      fill();
      fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
      const notice = await findPairingError();
      await waitFor(() => expect(errorContainer()).toHaveFocus());
      const stored = localStorage.getItem(DEVICE_CREDENTIAL_KEY);
      const pending = readDeviceRecord();
      if (pending?.kind !== 'pending') throw new Error('missing pending enrollment');
      const calls = outcome === 'rejected' ? 2 : 1;
      expect(fetcher).toHaveBeenCalledTimes(calls);
      expect(document.body).not.toHaveTextContent('never display');
      expect(notice).not.toHaveTextContent(pending.deviceToken);
      expect(notice).not.toHaveTextContent(CODE);
      await waitFor(() => {
        const channels = document.querySelectorAll('[aria-live="assertive"]');
        expect(channels).toHaveLength(1);
        expect(channels[0]?.childElementCount).toBe(1);
        expect(channels[0]).toHaveTextContent(
          outcome === 'rejected' ? 'Pairing was refused' : 'Not sure pairing finished',
        );
      });
      const help = document.getElementById('goblin-pairing-error-help')?.textContent;
      closeNotice(notice);
      expect(screen.queryByRole('group', { name: pairingErrorName })).not.toBeInTheDocument();
      expect(document.querySelector('[aria-live="assertive"]')).toBeEmptyDOMElement();
      expect(document.getElementById('goblin-pairing-error')).toHaveFocus();
      expect(document.getElementById('goblin-pairing-error-help')?.textContent).toBe(help);
      expect(localStorage.getItem(DEVICE_CREDENTIAL_KEY)).toBe(stored);
      for (const field of [
        screen.getByLabelText('Device name'),
        screen.getByLabelText('Pairing code'),
      ]) {
        expect(field).toHaveAttribute('readonly');
        expect(field).toHaveAttribute('aria-invalid', 'true');
        expect(field).toHaveAccessibleDescription(
          outcome === 'rejected' ? /currently refuses/ : /reuses the saved request/,
        );
      }
      view.rerender(
        <PairScreen
          offlineOccurrence={createNoticeOccurrence()}
          initialCode=""
          online={false}
          onPaired={paired}
        />,
      );
      expect(screen.queryByRole('group', { name: pairingErrorName })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Retry pairing' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Use a new code' })).toBeEnabled();
      view.rerender(
        <PairScreen
          offlineOccurrence={createNoticeOccurrence()}
          initialCode=""
          online
          onPaired={paired}
        />,
      );
      expect(fetcher).toHaveBeenCalledTimes(calls);
      fireEvent.click(screen.getByRole('button', { name: 'Retry pairing' }));
      expect(await findPairingError()).toHaveTextContent(
        outcome === 'rejected' ? 'Pairing was refused' : 'Not sure pairing finished',
      );
      expect(fetcher).toHaveBeenCalledTimes(calls * 2);
      expect(fetcher.mock.calls[calls]?.[1]?.body).toBe(fetcher.mock.calls[0]?.[1]?.body);
      expect(localStorage.getItem(DEVICE_CREDENTIAL_KEY)).toBe(stored);
      expect(paired).not.toHaveBeenCalled();
    },
  );

  it('keeps offline guidance persistent and treats recovery followed by a new outage as a new event', () => {
    fakeNoticeClock();
    const fetcher = vi.spyOn(globalThis, 'fetch');
    const paired = vi.fn();
    const view = render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online={false}
        onPaired={paired}
      />,
    );
    const warning = screen.getByRole('group', { name: 'Pairing connection' });
    expect(warning).toHaveAttribute('data-notice', 'warning');
    advanceNoticeTime(70_000);
    expect(warning).toBeVisible();
    closeNotice(warning);
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Phone' } });
    expect(screen.queryByRole('group', { name: 'Pairing connection' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeDisabled();
    view.rerender(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        onPaired={paired}
      />,
    );
    expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeEnabled();
    view.rerender(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online={false}
        onPaired={paired}
      />,
    );
    expect(screen.getByRole('group', { name: 'Pairing connection' })).toHaveTextContent(
      'You’re offline.',
    );
    expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeDisabled();
    expect(screen.getByText('Reconnect to pair.')).toBeVisible();
    expect(fetcher).not.toHaveBeenCalled();
    expect(paired).not.toHaveBeenCalled();
  });

  it('leaves manual copy and installation choices available when clipboard guidance closes', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    const install = vi.fn(() => Promise.resolve());
    const writeText = vi.fn(() => Promise.reject(new Error('clipboard unavailable')));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode="CaseCode"
        online
        onPaired={vi.fn()}
        install={install}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    const warning = await screen.findByRole('group', { name: 'Copy or install feedback' });
    expect(warning).toHaveAttribute('data-notice', 'warning');
    closeNotice(warning);
    expect(
      screen.queryByRole('group', { name: 'Copy or install feedback' }),
    ).not.toBeInTheDocument();
    expect(document.getElementById('goblin-copy-heading')).toHaveFocus();
    expect(screen.getByText('CaseCode')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Install Goblin' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Pair this browser instead' })).toBeEnabled();
    expect(install).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(readDeviceRecord()).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    expect(
      await screen.findByRole('group', { name: 'Copy or install feedback' }),
    ).toHaveTextContent('Couldn’t copy. Select the code and copy it yourself.');
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenLastCalledWith('CaseCode');
  });

  it('pauses copied reports during focus and surfaces a fresh successful copy with identical text', async () => {
    fakeNoticeClock();
    const fetcher = vi.spyOn(globalThis, 'fetch');
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode="CaseCode"
        online
        onPaired={vi.fn()}
      />,
    );
    await act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
      return Promise.resolve();
    });
    const notice = screen.getByRole('group', { name: 'Copy or install feedback' });
    expect(notice).toHaveAttribute('data-notice', 'report');
    expect(notice).toHaveClass('bg-status-good-bg');
    advanceNoticeTime(2_000);
    within(notice).getByRole('button', { name: 'Dismiss notice' }).focus();
    advanceNoticeTime(20_000);
    expect(notice).toBeVisible();
    const copy = screen.getByRole('button', { name: 'Copy code' });
    copy.focus();
    advanceNoticeTime(3_999);
    expect(notice).toBeVisible();
    advanceNoticeTime(1);
    expect(
      screen.queryByRole('group', { name: 'Copy or install feedback' }),
    ).not.toBeInTheDocument();
    expect(copy).toHaveFocus();
    await act(() => {
      fireEvent.click(copy);
      return Promise.resolve();
    });
    expect(screen.getByRole('group', { name: 'Copy or install feedback' })).toHaveTextContent(
      'Code copied.',
    );
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(fetcher).not.toHaveBeenCalled();
    expect(readDeviceRecord()).toBeUndefined();
  });

  it('expires replacement feedback without changing the explicitly cleared attempt or input focus', () => {
    fakeNoticeClock();
    const pending = beginPairing(CODE, 'Phone');
    const fetcher = vi.spyOn(globalThis, 'fetch');
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        pending={pending}
        online
        onPaired={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use a new code' }));
    const report = screen.getByRole('group', { name: 'Pairing attempt replaced' });
    expect(report).toHaveAttribute('data-notice', 'report');
    const code = screen.getByLabelText('Pairing code');
    expect(code).toHaveFocus();
    expect(code).toHaveValue('');
    expect(readDeviceRecord()).toBeUndefined();
    fireEvent.change(code, { target: { value: 'NewCaseCode' } });
    advanceNoticeTime(6_000);
    expect(
      screen.queryByRole('group', { name: 'Pairing attempt replaced' }),
    ).not.toBeInTheDocument();
    expect(code).toHaveFocus();
    expect(code).toHaveValue('NewCaseCode');
    expect(code).not.toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeEnabled();
    expect(readDeviceRecord()).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps gateway invalidity and safe field help after close until an explicit navigation succeeds', () => {
    const navigate = vi.fn();
    const fetcher = vi.spyOn(globalThis, 'fetch');
    render(
      <PairScreen
        offlineOccurrence={createNoticeOccurrence()}
        initialCode=""
        online
        onPaired={vi.fn()}
        navigate={navigate}
      />,
    );
    fireEvent.click(screen.getByText('Pairing with a different gateway?'));
    const address = screen.getByLabelText('Gateway address');
    fireEvent.change(address, { target: { value: 'http://remote.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    closeNotice(screen.getByRole('group', { name: 'Gateway address error' }));
    expect(screen.queryByRole('group', { name: 'Gateway address error' })).not.toBeInTheDocument();
    expect(document.getElementById('goblin-gateway-error')).toHaveFocus();
    expect(address).toHaveAttribute('aria-invalid', 'true');
    expect(address).toHaveAccessibleDescription(/Enter an https:\/\/ address/);
    expect(address).toHaveValue('http://remote.example');
    expect(document.getElementById('goblin-gateway-error-help')?.closest('[aria-live]')).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByRole('group', { name: 'Gateway address error' })).toBeVisible();
    fireEvent.change(address, { target: { value: 'https://remote.example/path#code' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(navigate).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith('https://remote.example/goblin/');
    expect(address).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByRole('group', { name: 'Gateway address error' })).not.toBeInTheDocument();
    expect(document.getElementById('goblin-gateway-error-help')).not.toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
