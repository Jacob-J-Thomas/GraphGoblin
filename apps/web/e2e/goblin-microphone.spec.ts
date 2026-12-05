import { resolve } from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import type { ChatPairingCreated, ChatSession } from '@graphgoblin/contracts';
import { control, expect, test } from './fixtures.js';

interface MicrophoneFixture {
  calls: MediaStreamConstraints[];
  stopped: number;
  closed: number;
  amplitude: number;
  outcome: 'success' | 'blocked' | 'missing' | 'pending';
  permission(state: PermissionState): void;
  inputs(available: boolean): void;
  end(): void;
  resolvePending(): void;
}
declare global {
  interface Window {
    __ggMicrophoneFixture: MicrophoneFixture;
  }
}

/** Controlled browser media boundary only: never asks for ambient hardware or OS permission. */
async function syntheticMicrophone(page: Page) {
  await page.addInitScript(() => {
    const permission = Object.assign(new EventTarget(), { state: 'prompt' });
    const devices = new EventTarget();
    let available = true;
    let active: EventTarget | undefined;
    let pending: (() => void) | undefined;
    const fixture: MicrophoneFixture = {
      calls: [],
      stopped: 0,
      closed: 0,
      amplitude: 0.25,
      outcome: 'success',
      permission(state) {
        permission.state = state;
        permission.dispatchEvent(new Event('change'));
      },
      inputs(value) {
        available = value;
        devices.dispatchEvent(new Event('devicechange'));
      },
      end() {
        active?.dispatchEvent(new Event('ended'));
      },
      resolvePending() {
        pending?.();
        pending = undefined;
      },
    };
    window.__ggMicrophoneFixture = fixture;
    const makeStream = () => {
      const track = Object.assign(new EventTarget(), {
        readyState: 'live',
        enabled: true,
        muted: false,
        stop() {
          this.readyState = 'ended';
          fixture.stopped++;
        },
      });
      active = track;
      return {
        getTracks: () => [track],
        getAudioTracks: () => [track],
      } as unknown as MediaStream;
    };
    Object.assign(devices, {
      enumerateDevices: () =>
        Promise.resolve(
          available
            ? [
                { kind: 'audioinput', deviceId: 'default', label: 'System input', groupId: '' },
                {
                  kind: 'audioinput',
                  deviceId: 'desk',
                  label: 'Synthetic desk microphone',
                  groupId: '',
                },
              ]
            : [],
        ),
      getUserMedia: (constraints: MediaStreamConstraints): Promise<MediaStream> => {
        fixture.calls.push(constraints);
        if (fixture.outcome === 'blocked')
          return Promise.reject(new DOMException('Synthetic blocked access', 'NotAllowedError'));
        if (fixture.outcome === 'missing')
          return Promise.reject(new DOMException('Synthetic device loss', 'NotFoundError'));
        if (fixture.outcome === 'pending')
          return new Promise((done) => {
            pending = () => done(makeStream());
          });
        return Promise.resolve(makeStream());
      },
    });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: devices });
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: () => Promise.resolve(permission) },
    });
    class SyntheticContext extends EventTarget {
      state = 'running';
      resume() {
        return Promise.resolve();
      }
      close() {
        this.state = 'closed';
        fixture.closed++;
        return Promise.resolve();
      }
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createAnalyser() {
        return {
          fftSize: 256,
          getFloatTimeDomainData(target: Float32Array) {
            target.fill(fixture.amplitude);
          },
          disconnect() {},
        };
      }
    }
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: SyntheticContext,
    });
  });
}

async function freshPair(page: Page, request: APIRequestContext) {
  await syntheticMicrophone(page);
  const instance = await control(request, '/apps', {
    requireApiKey: true,
    env: { GG_GOBLIN_DIST: resolve('dist-goblin') },
  });
  const url = String(instance['url']);
  const created = await request.post(`${url}/chat/pairings`, {
    headers: { authorization: `Bearer ${String(instance['token'])}` },
    data: {},
  });
  expect(created.status()).toBe(201);
  const pairing = (await created.json()) as ChatPairingCreated;
  await page.goto(pairing.url!);
  await page.getByRole('button', { name: 'Pair this browser instead', exact: true }).click();
  await page.getByLabel('Device name', { exact: true }).fill('Synthetic microphone client');
  await page.getByRole('button', { name: 'Pair this browser', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Set up your microphone' })).toBeVisible();
  return url;
}

test('fresh offer, Not now, later Settings and paired reload preserve text and require explicit capture', async ({
  page,
  request,
}, testInfo) => {
  const mutations: string[] = [];
  page.on('request', (sent) => {
    if (sent.method() === 'POST') mutations.push(new URL(sent.url()).pathname);
  });
  const url = await freshPair(page, request);
  const offer = page.getByRole('dialog', { name: 'Set up your microphone' });
  await expect(offer.getByRole('heading', { name: 'Set up your microphone' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(offer.getByRole('button', { name: 'Done', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(offer.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.calls)).toEqual([]);
  await offer.getByRole('button', { name: 'Not now', exact: true }).click();
  const settingsButton = page.getByRole('button', { name: 'Settings', exact: true });
  await expect(settingsButton).toBeFocused();
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('Keep this unsent text');
  const credential = await page.evaluate(() =>
    localStorage.getItem('graphgoblin.goblin.device.v1'),
  );
  const token = (JSON.parse(credential!) as { deviceToken: string }).deviceToken;
  const sessionResponse = await request.get(`${url}/chat/session`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(sessionResponse.ok()).toBe(true);
  const session = (await sessionResponse.json()) as ChatSession;
  expect(session.readiness.audio.ready).toBe(false);
  await settingsButton.click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(settings.getByRole('heading', { name: 'Gateway', exact: true })).toBeVisible();
  // Real dialog keyboard containment and small viewport layout; media itself is synthetic.
  await expect(settings.getByRole('heading', { name: 'Settings', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(settings.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 740 });
    const box = await settings.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    expect(await settings.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1)).toBe(
      true,
    );
  }
  await page.setViewportSize({ width: 360, height: 740 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  expect(await settings.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1)).toBe(
    true,
  );
  await expect(
    settings.getByRole('button', { name: 'Check microphone', exact: true }),
  ).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
  await settings.getByRole('button', { name: 'Check microphone', exact: true }).click();
  await expect(settings.getByTestId('microphone-capture')).toContainText('Local check is active');
  await expect(settings.getByRole('meter', { name: 'Local input level' })).toHaveAttribute(
    'value',
    '0.25',
  );
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.calls)).toEqual([
    { audio: {}, video: false },
  ]);
  await settings.getByRole('combobox', { name: 'Microphone', exact: true }).selectOption('desk');
  await expect(settings.getByTestId('microphone-capture')).toContainText('Selection changed');
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.calls.length)).toBe(1);
  await settings.getByRole('button', { name: 'Check microphone', exact: true }).click();
  await expect(settings.getByTestId('microphone-capture')).toContainText('Local check is active');
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.calls[1])).toEqual({
    audio: { deviceId: { exact: 'desk' } },
    video: false,
  });
  await page.keyboard.press('Escape');
  await expect(settings).not.toBeVisible();
  await expect(settingsButton).toBeFocused();
  await expect(message).toHaveValue('Keep this unsent text');
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.stopped)).toBe(2);
  expect(await page.evaluate(() => localStorage.getItem('graphgoblin.goblin.device.v1'))).toBe(
    credential,
  );
  expect(mutations).toEqual(['/chat/pairings/claim']);
  await page.reload();
  await expect(message).toHaveValue('Keep this unsent text');
  await expect(page.getByRole('dialog', { name: 'Set up your microphone' })).toHaveCount(0);
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.calls)).toEqual([]);
  await settingsButton.click();
  await expect(settings.getByRole('combobox')).toHaveValue('desk');
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.calls)).toEqual([]);
  await testInfo.attach('microphone-evidence-scope', {
    contentType: 'text/plain',
    body: 'Controlled MediaDevices, Permissions and AudioContext in an isolated browser context; real app pairing, dialog, keyboard, draft and gateway API. No native microphone, OS privacy or installed PWA acceptance.',
  });
});

test('paired Settings wraps around its closed confirmation and preserves nested Escape, draft and zero capture', async ({
  page,
  request,
}, testInfo) => {
  const mutations: string[] = [];
  page.on('request', (sent) => {
    if (sent.method() === 'POST') mutations.push(new URL(sent.url()).pathname);
  });
  await freshPair(page, request);
  await page
    .getByRole('dialog', { name: 'Set up your microphone' })
    .getByRole('button', { name: 'Not now', exact: true })
    .click();
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('Keep this unsent keyboard draft');
  const credential = await page.evaluate(() =>
    localStorage.getItem('graphgoblin.goblin.device.v1'),
  );
  const opener = page.getByRole('button', { name: 'Settings', exact: true });
  await opener.click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const close = settings.getByRole('button', { name: 'Close', exact: true });
  const signOut = settings.getByRole('button', { name: 'Sign out on this device', exact: true });
  await expect(settings.getByRole('heading', { name: 'Settings', exact: true })).toBeFocused();
  // This is the originally failing real-browser boundary. The closed confirmation's Keep
  // control must not intercept the parent's last visible control.
  await page.keyboard.press('Shift+Tab');
  await expect(signOut).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(signOut).toBeFocused();

  await page.keyboard.press('Enter');
  const confirmation = page.getByRole('alertdialog', {
    name: 'Sign out on this device?',
    exact: true,
  });
  const keep = confirmation.getByRole('button', { name: 'Keep', exact: true });
  await expect(keep).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(confirmation.getByRole('button', { name: 'Sign out', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(keep).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(confirmation).not.toBeVisible();
  await expect(settings).toBeVisible();
  await expect(signOut).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(signOut).toBeFocused();

  // Keep is a second real dismissal path. Neither it nor Escape signs the device out.
  await page.keyboard.press('Enter');
  await expect(keep).toBeFocused();
  await keep.click();
  await expect(confirmation).not.toBeVisible();
  await expect(settings).toBeVisible();
  await expect(signOut).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(settings).not.toBeVisible();
  await expect(opener).toBeFocused();
  await expect(message).toHaveValue('Keep this unsent keyboard draft');
  expect(await page.evaluate(() => localStorage.getItem('graphgoblin.goblin.device.v1'))).toBe(
    credential,
  );
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.calls)).toEqual([]);
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.closed)).toBe(0);
  expect(mutations).toEqual(['/chat/pairings/claim']);
  await testInfo.attach('settings-keyboard-evidence-scope', {
    contentType: 'text/plain',
    body: 'Real paired Goblin and browser dialog keyboard behavior in an isolated context. Controlled media boundary recorded zero capture requests. No physical microphone, OS privacy or installed-platform qualification.',
  });
});

test('blocked access and device interruption retain recovery after dismissal and never auto-resume', async ({
  page,
  request,
}) => {
  await freshPair(page, request);
  const dialog = page.getByRole('dialog', { name: 'Set up your microphone' });
  await page.evaluate(() => {
    window.__ggMicrophoneFixture.outcome = 'blocked';
  });
  await dialog.getByRole('button', { name: 'Check microphone', exact: true }).click();
  await expect(dialog.getByTestId('microphone-capture')).toContainText('access was blocked');
  await expect(dialog.getByText(/Review microphone permission for/)).toContainText(
    new URL(page.url()).origin,
  );
  await dialog
    .getByRole('group', { name: 'Microphone notice' })
    .getByRole('button', { name: 'Dismiss notice' })
    .click();
  await expect(dialog.getByTestId('microphone-capture')).toContainText('access was blocked');
  await expect(dialog.getByRole('heading', { name: 'Microphone on this device' })).toBeFocused();
  await page.evaluate(() => {
    window.__ggMicrophoneFixture.outcome = 'success';
    window.__ggMicrophoneFixture.permission('granted');
  });
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.calls.length)).toBe(1);
  await dialog.getByRole('combobox').selectOption('desk');
  await dialog.getByRole('button', { name: 'Check microphone', exact: true }).click();
  await expect(dialog.getByTestId('microphone-capture')).toContainText('Local check is active');
  await page.evaluate(() => window.__ggMicrophoneFixture.inputs(false));
  await expect(dialog.getByTestId('microphone-capture')).toContainText('Audio devices changed');
  await expect(dialog.getByRole('combobox')).toHaveValue('desk');
  await expect(
    dialog.getByRole('option', { name: 'Saved microphone (unavailable)' }),
  ).toBeAttached();
  await expect(dialog.getByRole('meter')).toHaveAttribute('value', '0');
  await page.evaluate(() => window.__ggMicrophoneFixture.inputs(true));
  await expect(dialog.getByRole('option', { name: 'Synthetic desk microphone' })).toBeAttached();
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.calls.length)).toBe(2);
  await dialog.getByRole('button', { name: 'Retry microphone', exact: true }).click();
  await expect(dialog.getByTestId('microphone-capture')).toContainText('Local check is active');
  await page.evaluate(() => window.__ggMicrophoneFixture.permission('denied'));
  await expect(dialog.getByTestId('microphone-capture')).toContainText('permission changed');
  await page.evaluate(() => window.__ggMicrophoneFixture.permission('granted'));
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.calls.length)).toBe(3);
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeEditable();
});

test('closing a pending request stops its late stream and reopening does not duplicate permission requests', async ({
  page,
  request,
}) => {
  await freshPair(page, request);
  const offer = page.getByRole('dialog', { name: 'Set up your microphone' });
  await page.evaluate(() => {
    window.__ggMicrophoneFixture.outcome = 'pending';
  });
  await offer.getByRole('button', { name: 'Check microphone', exact: true }).click();
  await expect(offer.getByTestId('microphone-capture')).toContainText('Opening the microphone');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('button', { name: 'Check microphone', exact: true }).click();
  await expect(settings.getByTestId('microphone-capture')).toContainText(
    'request may still be pending',
  );
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.calls.length)).toBe(1);
  await page.evaluate(() => {
    window.__ggMicrophoneFixture.resolvePending();
    window.__ggMicrophoneFixture.outcome = 'success';
  });
  await expect.poll(() => page.evaluate(() => window.__ggMicrophoneFixture.stopped)).toBe(1);
  await expect(settings.getByRole('meter')).toHaveAttribute('value', '0');
  await settings.getByRole('button', { name: 'Retry microphone', exact: true }).click();
  await expect(settings.getByTestId('microphone-capture')).toContainText('Local check is active');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  expect(await page.evaluate(() => window.__ggMicrophoneFixture.stopped)).toBe(2);
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeEditable();
});
