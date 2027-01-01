/** The request a wake phrase introduced, as far as it has been heard. */
export interface HeardRequest {
  startSample: number;
  /** Where the talker stopped, or was last heard while they may still continue. */
  endSample: number;
  ended: boolean;
}

const FRAME_SAMPLES = 160;
/** Ninety seconds: far more than is judged at once, even when a wake is recognized late. */
const HISTORY_FRAMES = 9_000;
/** The phrase level is the one these many 10 ms frames reach, so a click cannot set it. */
const LEVEL_FRAMES = 18;
const PHRASE_FRAMES = 60;
/** Sound this far below the phrase is the room, unless the room was silent before the phrase. */
const TALKER_MARGIN_DB = 8;
const QUIET_ROOM_MARGIN_DB = 16;
/** Background is known after this much sound, and quiet when its peaks are this far below. */
const MIN_BACKGROUND_FRAMES = 300;
const QUIET_ROOM_DB = 24;
/** A request begins when half of this span is as loud as the talker. */
const ONSET_FRAMES = 30;
/**
 * It ends when less than this share of the silence interval is. Other voices and a television
 * reach the talker's level in short bursts, so any single burst must not restart the interval.
 */
const ENDED_SHARE = 0.2;
/**
 * The clip still keeps the last word said before that: this many loud frames without a long gap
 * between them. A shorter sound is a burst. When the two look alike, the sound is kept.
 */
const WORD_FRAMES = 10;
const WORD_GAP_FRAMES = 25;
/** Kept after the last loud frame, for a fading last sound. */
const TAIL_FRAMES = 20;

/** Decides from sound levels alone when a request after the wake phrase starts and ends. */
export class RequestEndpoint {
  private levels = new Float32Array(HISTORY_FRAMES);
  private voiced = new Uint8Array(HISTORY_FRAMES);
  private first = 0;
  private next = 0;
  private threshold: number | undefined;
  private phraseEnd = 0;
  private cursor = 0;
  private start: number | undefined;
  private end: number | undefined;
  private heard = 0;
  private wordEnd = 0;
  private wordLoud = 0;

  /** One 10 ms frame, its voice-detector verdict and mean power. */
  observe(voice: boolean, power: number): void {
    const at = this.next++ % HISTORY_FRAMES;
    this.levels[at] = 10 * Math.log10(Math.max(power, 1e-10));
    this.voiced[at] = voice ? 1 : 0;
    this.first = Math.max(this.first, this.next - HISTORY_FRAMES);
  }

  /** The phrase that ended here was accepted; audio since then is judged now. */
  follow(phraseEndSample: number): void {
    this.phraseEnd = Math.min(this.next, Math.round(phraseEndSample / FRAME_SAMPLES));
    const from = Math.max(this.first, this.phraseEnd - PHRASE_FRAMES);
    const phrase = this.sorted(from, this.phraseEnd);
    const level = phrase[phrase.length - LEVEL_FRAMES] ?? phrase[0] ?? 0;
    const background = this.sorted(Math.max(this.first, from - 1_000), from);
    const quiet =
      background.length >= MIN_BACKGROUND_FRAMES &&
      background[Math.floor(background.length * 0.9)]! < level - QUIET_ROOM_DB;
    this.threshold = level - (quiet ? QUIET_ROOM_MARGIN_DB : TALKER_MARGIN_DB);
    this.cursor = this.phraseEnd;
    this.start = this.end = undefined;
    this.heard = this.wordEnd = this.phraseEnd;
    this.wordLoud = 0;
  }

  /** The request so far. It ends once most of this many frames pass without the talker. */
  request(silenceFrames: number): HeardRequest | undefined {
    if (this.threshold === undefined) return undefined;
    for (; this.end === undefined && this.cursor <= this.next; this.cursor++) {
      if (this.cursor > this.phraseEnd && this.isLoud(this.cursor - 1)) {
        if (this.cursor - this.heard > WORD_GAP_FRAMES) this.wordLoud = 0;
        this.heard = this.cursor;
        if (++this.wordLoud >= WORD_FRAMES) this.wordEnd = this.cursor;
      }
      if (this.start === undefined) {
        const from = this.cursor - ONSET_FRAMES;
        if (from >= this.phraseEnd && this.loud(from, this.cursor) >= ONSET_FRAMES / 2)
          this.start = from;
      } else {
        const from = this.cursor - silenceFrames;
        if (
          from >= this.start &&
          // Never in the middle of a word that began in time.
          this.cursor - this.heard >= WORD_GAP_FRAMES &&
          this.loud(from, this.cursor) < ENDED_SHARE * silenceFrames
        )
          this.end = Math.min(this.wordEnd + TAIL_FRAMES, this.cursor);
      }
    }
    if (this.start === undefined) return undefined;
    return {
      startSample: this.start * FRAME_SAMPLES,
      endSample: (this.end ?? Math.min(this.heard + TAIL_FRAMES, this.next)) * FRAME_SAMPLES,
      ended: this.end !== undefined,
    };
  }

  /** Stop judging; what is heard from now on is the room before the next phrase. */
  unfollow(): void {
    this.threshold = undefined;
    this.start = this.end = undefined;
  }

  /** Forget the room too; positions continue from here. */
  reset(startSample: number): void {
    this.unfollow();
    this.first = this.next = Math.round(startSample / FRAME_SAMPLES);
  }

  private sorted(from: number, to: number): number[] {
    const levels: number[] = [];
    for (let i = from; i < to; i++) levels.push(this.levels[i % HISTORY_FRAMES]!);
    return levels.sort((a, b) => a - b);
  }

  private isLoud(frame: number): boolean {
    const at = frame % HISTORY_FRAMES;
    return this.voiced[at] === 1 && this.levels[at]! > this.threshold!;
  }

  private loud(from: number, to: number): number {
    let count = 0;
    for (let i = Math.max(from, this.first); i < to; i++) if (this.isLoud(i)) count++;
    return count;
  }
}
