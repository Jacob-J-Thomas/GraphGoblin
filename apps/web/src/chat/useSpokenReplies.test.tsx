import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockChatClient } from './__fixtures__/chat.js';
import { ChatApiError } from './client.js';
import { spokenRepliesKey, useSpokenReplies } from './useSpokenReplies.js';

const deviceId = 'paired/kitchen';
const key = spokenRepliesKey(deviceId);
let play: ReturnType<typeof vi.fn<() => Promise<void>>>;
const element = () => document.querySelector('audio');

beforeEach(() => {
  localStorage.clear();
  play = vi.fn(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:x'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
});
afterEach(() => vi.restoreAllMocks());

function setup(device: string | undefined = deviceId) {
  const client = mockChatClient();
  const onProblem = vi.fn();
  const view = renderHook(
    (props: { client: typeof client }) =>
      useSpokenReplies({ client: props.client, deviceId: device, onProblem }),
    { initialProps: { client } },
  );
  return { ...view, client, onProblem };
}
/** Starts speech and waits until the element plays. */
async function speaking(f: ReturnType<typeof setup>) {
  let heard!: Promise<void>;
  const done = vi.fn();
  act(() => {
    heard = f.result.current.speak('turn').then(done);
  });
  await waitFor(() => expect(play).toHaveBeenCalled());
  return { heard, done };
}

describe('spoken replies', () => {
  it('plays one reply from an element in the page and keeps nothing afterwards', async () => {
    const f = setup();
    const { heard, done } = await speaking(f);
    expect(f.client.speech).toHaveBeenCalledWith('turn', expect.any(AbortSignal));
    expect(f.result.current.speaking).toBe(true);
    // Hands-free looks for playing media in the document to stop listening.
    expect(element()!.isConnected).toBe(true);
    expect(done).not.toHaveBeenCalled();
    await act(async () => {
      element()!.dispatchEvent(new Event('ended'));
      await heard;
    });
    expect(f.result.current.speaking).toBe(false);
    expect(element()).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x');
    expect(f.onProblem).not.toHaveBeenCalled();
  });

  it.each(['stop', 'turn off', 'pause', 'another client', 'unmount'])(
    'ends speech on %s',
    async (how) => {
      const f = setup();
      const { heard } = await speaking(f);
      act(() => {
        if (how === 'stop') f.result.current.stop();
        else if (how === 'turn off') f.result.current.setEnabled(false);
        else if (how === 'pause') element()!.dispatchEvent(new Event('pause'));
        else if (how === 'another client') f.rerender({ client: mockChatClient() });
        else f.unmount();
      });
      await act(() => heard);
      expect(element()).toBeNull();
      expect(f.onProblem).not.toHaveBeenCalled();
    },
  );

  it('does not play speech that arrives after it was stopped', async () => {
    const f = setup();
    let arrive!: (audio: Blob) => void;
    f.client.speech.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    await act(async () => {
      const heard = f.result.current.speak('turn');
      f.result.current.stop();
      expect(f.client.speech.mock.calls[0]![1]!.aborted).toBe(true);
      arrive(new Blob(['RIFF']));
      await heard;
    });
    expect(play).not.toHaveBeenCalled();
  });

  it('speaks only the latest reply', async () => {
    const f = setup();
    const first = await speaking(f);
    play.mockClear();
    const second = await speaking(f);
    await act(() => first.heard);
    expect(f.result.current.speaking).toBe(true);
    expect(document.querySelectorAll('audio')).toHaveLength(1);
    await act(async () => {
      element()!.dispatchEvent(new Event('ended'));
      await second.heard;
    });
    expect(f.result.current.speaking).toBe(false);
  });

  it('reports speech that fails, is blocked or cannot be played, and never rejects', async () => {
    const f = setup();
    f.client.speech.mockRejectedValueOnce(new ChatApiError(502, 'SPEECH_FAILED', 'Synthetic'));
    await act(() => f.result.current.speak('turn'));
    play.mockRejectedValueOnce(new DOMException('blocked', 'NotAllowedError'));
    await act(() => f.result.current.speak('turn'));
    play.mockClear();
    const { heard } = await speaking(f);
    await act(async () => {
      element()!.dispatchEvent(new Event('error'));
      await heard;
    });
    expect(f.onProblem.mock.calls.map(([message]) => String(message))).toEqual([
      expect.stringContaining('couldn’t be spoken'),
      expect.stringContaining('browser blocked'),
      expect.stringContaining('couldn’t be spoken'),
    ]);
    expect(element()).toBeNull();
  });

  it('gives up on a lost connection and on playback that stalls', async () => {
    vi.useFakeTimers();
    try {
      const f = setup();
      f.client.speech.mockImplementationOnce(
        (_id, signal) =>
          new Promise((_resolve, reject) =>
            signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError'))),
          ),
      );
      let heard!: Promise<void>;
      act(() => void (heard = f.result.current.speak('turn')));
      await act(() => vi.advanceTimersByTimeAsync(74_000));
      expect(f.onProblem).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      await heard;
      expect(f.onProblem).toHaveBeenCalledTimes(1);
      act(() => void (heard = f.result.current.speak('turn')));
      await act(() => vi.advanceTimersByTimeAsync(14_000));
      expect(f.result.current.speaking).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      await heard;
      expect(f.onProblem).toHaveBeenCalledTimes(2);
      expect(f.result.current.speaking).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('explains a gateway without speech beside the choice, not as a problem', async () => {
    const f = setup();
    f.client.speech.mockRejectedValueOnce(
      new ChatApiError(409, 'SPEECH_UNAVAILABLE', 'No speech engine.'),
    );
    await act(() => f.result.current.speak('turn'));
    expect(f.result.current.unavailable).toBe('No speech engine.');
    f.client.speech.mockRejectedValueOnce(new ChatApiError(409, 'SPEECH_EMPTY', 'Nothing.'));
    await act(() => f.result.current.speak('turn'));
    expect(f.onProblem).not.toHaveBeenCalled();
    const { heard } = await speaking(f);
    await act(async () => {
      element()!.dispatchEvent(new Event('ended'));
      await heard;
    });
    expect(f.result.current.unavailable).toBeUndefined();
  });

  it('remembers the choice for this device and applies it at once', async () => {
    const f = setup();
    expect(f.result.current.enabled).toBe(true);
    act(() => f.result.current.setEnabled(false));
    expect(localStorage.getItem(key)).toBe('off');
    await act(() => f.result.current.speak('turn'));
    expect(f.client.speech).not.toHaveBeenCalled();
    expect(setup().result.current.enabled).toBe(false);
    act(() => f.result.current.setEnabled(true));
    expect(localStorage.getItem(key)).toBeNull();
    expect(setup().result.current.enabled).toBe(true);
  });

  it('stays quiet in owner Chat and while the stored choice cannot be read', async () => {
    const owner = renderHook(() =>
      useSpokenReplies({ client: mockChatClient(), deviceId: undefined, onProblem: vi.fn() }),
    );
    expect(owner.result.current.enabled).toBe(false);
    act(() => owner.result.current.setEnabled(true));
    expect(owner.result.current.enabled).toBe(false);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const removal = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const f = setup();
    expect(f.result.current.enabled).toBe(false);
    act(() => f.result.current.setEnabled(true));
    expect(removal).toHaveBeenCalled();
    expect(f.result.current.enabled).toBe(true);
    await act(async () => Promise.resolve());
  });
});
