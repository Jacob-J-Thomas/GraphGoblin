import { describe, expect, it } from 'vitest';
import { SpeechActivity } from './speech-activity.js';

/** Mean square of a frame at a level in dBFS. */
const at = (db: number) => 10 ** (db / 10);
/** Feed frames and return how many were reported as speech. */
function feed(activity: SpeechActivity, frames: number, db: number, voice = true): number {
  let active = 0;
  for (let i = 0; i < frames; i++) if (activity.observe(voice, at(db))) active++;
  return active;
}

describe('SpeechActivity', () => {
  it('reports sustained speech and keeps a short tail after it', () => {
    const activity = new SpeechActivity();
    expect(feed(activity, 11, -20)).toBe(0);
    expect(feed(activity, 100, -20)).toBe(100);
    // The 25-frame window still holds 12 voiced frames for 13 more, then ten of hangover.
    expect(feed(activity, 100, -90, false)).toBe(23);
  });

  it('lets a request end while the voice detector keeps firing on quieter room noise', () => {
    const activity = new SpeechActivity();
    feed(activity, 200, -15);
    expect(feed(activity, 300, -45)).toBeLessThan(30);
  });

  it('ignores clicks that are as loud as the talker', () => {
    const activity = new SpeechActivity();
    feed(activity, 200, -20);
    feed(activity, 50, -60, false);
    let active = 0;
    for (let i = 0; i < 20; i++) active += feed(activity, 8, -10) + feed(activity, 40, -60, false);
    expect(active).toBe(0);
  });

  it('treats steady loud sound as the room, but still hears speech above it', () => {
    const activity = new SpeechActivity();
    feed(activity, 400, -30);
    expect(feed(activity, 200, -30)).toBe(0);
    expect(feed(activity, 200, -18)).toBeGreaterThan(180);
    expect(feed(activity, 250, -30)).toBeLessThan(30);
  });

  it('keeps hearing a talker whose voice trails off', () => {
    const activity = new SpeechActivity();
    feed(activity, 200, -60, false);
    feed(activity, 100, -20);
    for (let i = 0; i < 12; i++) expect(feed(activity, 10, -20 - i)).toBe(10);
  });

  it('hears a quieter talker again some seconds after a loud one', () => {
    const activity = new SpeechActivity();
    feed(activity, 100, -10);
    feed(activity, 1200, -70, false);
    expect(feed(activity, 100, -32)).toBeGreaterThan(80);
  });

  it('follows the wake phrase, so a crash cannot hide the talker', () => {
    const activity = new SpeechActivity();
    feed(activity, 200, -70, false);
    activity.follow(-30);
    feed(activity, 40, -5);
    expect(feed(activity, 200, -34)).toBe(200);
    activity.follow(undefined);
    expect(feed(activity, 100, -34)).toBeLessThan(40);
  });

  it('never lets a quieter television become speech while a request is open', () => {
    const activity = new SpeechActivity();
    feed(activity, 200, -70, false);
    activity.follow(-20);
    feed(activity, 100, -20);
    // The level alternates as speech does, so it is never taken for the room's steady sound.
    let active = 0;
    for (let i = 0; i < 50; i++) active += feed(activity, 30, -36) + feed(activity, 30, -60, false);
    expect(active).toBeLessThan(30);
  });

  it('handles digital silence and forgets everything on reset', () => {
    const activity = new SpeechActivity();
    for (let i = 0; i < 30; i++) expect(activity.observe(true, 0)).toBe(false);
    feed(activity, 200, -5);
    activity.reset();
    expect(feed(activity, 50, -45)).toBe(39);
  });
});
