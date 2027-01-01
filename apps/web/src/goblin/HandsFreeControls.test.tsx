import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HandsFreeControls } from './HandsFreeControls.js';
import type { useSpokenReplies } from '../chat/useSpokenReplies.js';
import type { useHandsFree } from './useHandsFree.js';

type Controls = ReturnType<typeof useHandsFree>;
const preferences = { enabled: true, muted: false, silenceMs: 2500, storageAvailable: true };
function controls(patch: Partial<Controls> = {}): Controls {
  return {
    preferences: { ...preferences, enabled: false, muted: true },
    snapshot: {
      status: 'muted',
      identity: undefined,
      error: undefined,
      active: false,
      dirty: false,
    },
    paused: true,
    playbackActive: false,
    activate: vi.fn(),
    mute: vi.fn(),
    disable: vi.fn(),
    setSilenceMs: vi.fn(),
    pause: vi.fn(),
    manualSend: vi.fn(),
    cancel: vi.fn(),
    ...patch,
  };
}
type Spoken = ReturnType<typeof useSpokenReplies>;
const spokenReplies = (patch: Partial<Spoken> = {}): Spoken => ({
  enabled: true,
  setEnabled: vi.fn(),
  speaking: false,
  unavailable: undefined,
  speak: vi.fn(),
  stop: vi.fn(),
  ...patch,
});
function show(model: Controls, reason?: string, spoken = spokenReplies()) {
  const onStatus = vi.fn();
  const view = render(
    <HandsFreeControls
      controls={model}
      reason={reason}
      waitingForReply={false}
      spokenReplies={spoken}
      onStatus={onStatus}
    />,
  );
  return { ...view, onStatus };
}

describe('compact persistent hands-free controls', () => {
  it('keeps blocked details and full privacy prose in a modal instead of the pinned reading area', () => {
    const reason = 'Voice messages are off for this device. The gateway owner can set them up.';
    show(controls(), reason);
    expect(screen.getByText('Hands-free:').parentElement).toHaveTextContent('Off');
    expect(screen.getByText(reason)).not.toBeVisible();
    expect(screen.getByText(/Wake detection stays on this device/)).not.toBeVisible();
    expect(screen.queryByRole('button', { name: 'Enable hands-free' })).not.toBeInTheDocument();
    const options = screen.getByRole('button', { name: 'Hands-free options' });
    expect(options).toBeVisible();
    expect(options).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(options);
    const dialog = screen.getByRole('dialog', { name: 'Hands-free options' });
    expect(within(dialog).getByText(reason)).toBeVisible();
    expect(within(dialog).getByText(/Wake detection stays on this device/)).toBeVisible();
    expect(within(dialog).getByLabelText('Silence before Send')).toHaveValue('2500');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(dialog).not.toBeVisible();
    expect(options).toHaveFocus();
  });

  it('says a reply is being spoken and lets the user stop it or turn it off', () => {
    const spoken = spokenReplies({ speaking: true });
    const { onStatus } = show(
      controls({ preferences, paused: false, playbackActive: true }),
      undefined,
      spoken,
    );
    expect(onStatus).toHaveBeenCalledWith('Hands-free: Speaking the reply…');
    fireEvent.click(screen.getByRole('button', { name: 'Stop speaking' }));
    expect(spoken.stop).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Hands-free options' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Speak replies to voice requests' }));
    expect(spoken.setEnabled).toHaveBeenCalledWith(false);
  });

  it('explains beside the choice why this gateway cannot speak', () => {
    const unavailable = 'This gateway has no speech engine.';
    show(controls(), undefined, spokenReplies({ unavailable }));
    expect(screen.queryByRole('button', { name: 'Stop speaking' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hands-free options' }));
    expect(
      screen.getByRole('switch', { name: 'Speak replies to voice requests' }),
    ).toHaveAccessibleDescription(unavailable);
  });

  it('keeps direct Enable beside a short visible consent explanation', () => {
    const model = controls();
    show(model);
    expect(screen.getByText('Wake detection is local. Only your request is sent.')).toBeVisible();
    const enable = screen.getByRole('button', { name: 'Enable hands-free' });
    expect(enable).toHaveAccessibleDescription(/Wake detection is local/);
    fireEvent.click(enable);
    expect(model.activate).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps standby state and Mute visible while configuration stays in the closed dialog', () => {
    const model = controls({
      preferences,
      paused: false,
      snapshot: {
        status: 'standby',
        identity: 'fixed',
        error: undefined,
        active: true,
        dirty: false,
      },
    });
    const { onStatus } = show(model);
    expect(screen.getByText('Waiting for “Hey Goblin”', { exact: false })).toBeVisible();
    expect(onStatus).toHaveBeenCalledWith('Hands-free: Waiting for “Hey Goblin”');
    expect(screen.getByText(/Wake detection stays on this device/)).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Mute hands-free' }));
    expect(model.mute).toHaveBeenCalledTimes(1);
  });

  it('keeps paused Resume guidance short and exposes the complete startup explanation in options', () => {
    const model = controls({ preferences });
    show(model);
    expect(screen.getByText('Resume starts listening in this tab.')).toBeVisible();
    expect(screen.getByText(/Opening or reloading Goblin/)).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Resume hands-free' }));
    expect(model.activate).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Hands-free options' }));
    expect(screen.getByText(/Opening or reloading Goblin/)).toBeVisible();
  });

  it('keeps request Send and Cancel alongside Mute without opening options', () => {
    const model = controls({
      preferences,
      paused: false,
      snapshot: {
        status: 'pending-send',
        identity: 'fixed',
        error: undefined,
        active: true,
        dirty: true,
      },
    });
    show(model);
    expect(screen.getByRole('button', { name: 'Mute hands-free' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Send request now' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel request recording' }));
    expect(model.manualSend).toHaveBeenCalledTimes(1);
    expect(model.cancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps an unavailable indicator and a visible route to microphone recovery details', () => {
    const model = controls({
      preferences,
      paused: false,
      snapshot: {
        status: 'unavailable',
        identity: undefined,
        error: 'microphone',
        active: false,
        dirty: false,
      },
    });
    show(model);
    expect(screen.getByText('Unavailable', { exact: false })).toBeVisible();
    expect(screen.getByText('Open Hands-free options for recovery.')).toBeVisible();
    const help = screen.getByText(/Check this site’s microphone permission/);
    expect(help).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Hands-free options' }));
    expect(help).toBeVisible();
  });
});
