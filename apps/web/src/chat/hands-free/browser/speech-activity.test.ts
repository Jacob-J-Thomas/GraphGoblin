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
    activity.follow(-30, 0);
    feed(activity, 40, -5);
    expect(feed(activity, 200, -34)).toBe(200);
    activity.unfollow();
    // Standby compares with what it hears next, not with the crash or the finished request.
    expect(feed(activity, 80, -34)).toBe(80);
  });

  it('never lets a quieter television become speech while a request is open', () => {
    const activity = new SpeechActivity();
    for (let i = 0; i < 10; i++) {
      feed(activity, 30, -36);
      feed(activity, 30, -60, false);
    }
    activity.follow(-20, 0);
    feed(activity, 100, -20);
    // The level alternates as speech does, so it is never taken for the room's steady sound.
    let active = 0;
    for (let i = 0; i < 50; i++) active += feed(activity, 30, -36) + feed(activity, 30, -60, false);
    expect(active).toBeLessThan(30);
  });

  /** Uneven sound, as speech is: 300 ms at a level, then 200 ms well below it. */
  const talk = (activity: SpeechActivity, rounds: number, db: number) => {
    let active = 0;
    for (let i = 0; i < rounds; i++) active += feed(activity, 30, db) + feed(activity, 20, db - 30);
    return active;
  };

  it('hears a question asked far more quietly than the wake phrase in a quiet room', () => {
    for (const lead of [80, 1000]) {
      const activity = new SpeechActivity();
      feed(activity, lead, -70, false);
      feed(activity, 60, -15);
      expect(activity.follow(-15, 60)).toBe(-37);
      expect(feed(activity, 300, -35)).toBe(300);
    }
  });

  it('separates a quiet question from a television that was already playing', () => {
    const activity = new SpeechActivity();
    talk(activity, 20, -40);
    feed(activity, 60, -15);
    expect(activity.follow(-15, 60)).toBe(-34);
    expect(feed(activity, 300, -33)).toBeGreaterThan(280);
    expect(talk(activity, 20, -40)).toBeLessThan(30);
  });

  it('does not take an earlier remark by the talker for the background', () => {
    const activity = new SpeechActivity();
    feed(activity, 500, -70, false);
    feed(activity, 200, -16);
    feed(activity, 200, -70, false);
    feed(activity, 60, -15);
    activity.follow(-15, 60);
    expect(feed(activity, 300, -34)).toBe(300);
  });

  it('does not learn a quiet room from a microphone that is still starting', () => {
    const activity = new SpeechActivity();
    for (let i = 0; i < 300; i++) activity.observe(false, 0);
    talk(activity, 4, -30);
    feed(activity, 60, -15);
    expect(activity.follow(-15, 60)).toBe(-28);
  });

  it('hears a quiet question straight after the same person was talking', () => {
    const activity = new SpeechActivity();
    talk(activity, 10, -17);
    feed(activity, 70, -70, false);
    feed(activity, 60, -15);
    activity.follow(-15, 60);
    expect(feed(activity, 300, -30)).toBe(300);
  });

  it('uses the wider margin when it has heard nothing before the wake phrase', () => {
    const activity = new SpeechActivity();
    feed(activity, 60, -15);
    expect(activity.follow(-15, 60)).toBe(-37);
  });

  it('never takes a long even request for the steady sound of the room', () => {
    const activity = new SpeechActivity();
    feed(activity, 300, -70, false);
    feed(activity, 60, -20);
    activity.follow(-20, 60);
    expect(feed(activity, 1500, -20)).toBe(1500);
  });

  it('ends a request over steady noise ten decibels below the talker', () => {
    const activity = new SpeechActivity();
    feed(activity, 400, -30);
    feed(activity, 60, -20);
    activity.follow(-20, 60);
    expect(feed(activity, 200, -20)).toBe(200);
    expect(feed(activity, 300, -30)).toBeLessThan(30);
  });

  it('keeps knowing the room across standby maintenance', () => {
    const activity = new SpeechActivity();
    talk(activity, 20, -33);
    activity.reset(true);
    feed(activity, 60, -15);
    expect(activity.follow(-15, 60)).toBe(-28);
  });

  it('handles digital silence and forgets everything on reset', () => {
    const activity = new SpeechActivity();
    for (let i = 0; i < 30; i++) expect(activity.observe(true, 0)).toBe(false);
    feed(activity, 200, -5);
    activity.reset();
    expect(feed(activity, 50, -45)).toBe(39);
  });
});
