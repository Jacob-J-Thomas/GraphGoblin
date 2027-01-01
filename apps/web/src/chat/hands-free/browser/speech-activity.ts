/** Frames in the decision window; each frame is 10 ms. */
const WINDOW_FRAMES = 25;
/** Voiced frames the window needs, so a click or clink is not speech. */
const ACTIVE_FRAMES = 12;
/** Kept active after the last voiced window, so a fading last sound stays in the clip. */
const HANGOVER_FRAMES = 10;
/**
 * Sound within the first margin of the talker is always speech and sound beyond the second never
 * is. Between them, the sound heard before the talker started decides: a question asked quietly
 * in a quiet room is speech, and a television that was already playing is not.
 */
const NEAR_DB = 13;
const FAR_DB = 22;
/** Near sound this far above the usual level was the talker's own remark, not the background. */
const REMARK_DB = 6;
/** Earlier sound reaching this close to the talker's level was the talker, or cannot be told apart. */
const SAME_VOICE_DB = 12;
/** Background varies, so speech must exceed its usual peaks by this much. */
const ABOVE_BACKGROUND_DB = 6;
/** Steady noise hardly varies, so it can be told from speech even close to the talker's level. */
const ABOVE_STEADY_DB = 3;
const STEADY_DB = 6;
/** Background is learned from up to ten seconds of sound, and at least half a second. */
const BACKGROUND_FRAMES = 1000;
const MIN_BACKGROUND_FRAMES = 50;
/** Levels kept, so a wake phrase recognized late is still compared with what preceded it. */
const HISTORY_FRAMES = 3000;
/** The talker's level rising after this long is somebody starting to speak. */
const ONSET_FRAMES = 100;
/** The talker's level fades, so a loud sound cannot mask quieter speech for long. */
const DECAY_DB_PER_FRAME = 0.01;
/** Steady sound is background once the room has been heard for this long. */
const ROOM_BLOCK_FRAMES = 50;
const ROOM_BLOCKS = 6;
const MIN_ROOM_BLOCKS = 3;
/** Speech rises at least this far above the steady sound of the room. */
const ABOVE_ROOM_DB = 5;
export const SILENCE_DB = -100;

/** The level that ACTIVE_FRAMES frames reach: sustained sound counts, a short peak does not. */
const sustainedLevel = (levels: readonly number[]): number =>
  [...levels].sort((a, b) => b - a)[ACTIVE_FRAMES - 1] ?? Number.NEGATIVE_INFINITY;

interface Background {
  /** Usual peaks of the sound, which a television's speech stays close to. */
  peak: number;
  /** Its ordinary level. */
  middle: number;
  /** The level it hardly falls below. */
  floor: number;
}

/**
 * Decides when someone is speaking near the microphone. A voice detector alone reports frames in
 * ordinary room noise every second, which would keep restarting the silence that ends a request.
 */
export class SpeechActivity {
  private readonly levels: number[] = [];
  private readonly voiced: number[] = [];
  /** Quietest sustained level of each recent half second, newest last. */
  private readonly room: number[] = [];
  private blockFrames = 0;
  private blockLevel = Number.POSITIVE_INFINITY;
  private talker = SILENCE_DB;
  private phrase: number | undefined;
  /** Sustained levels heard so far, newest last. */
  private readonly history: number[] = [];
  private background: Background | undefined;
  private sinceRise = ONSET_FRAMES;
  private hangover = 0;

  /** Add one 10 ms frame with the voice detector's verdict and the frame's mean square. */
  observe(voice: boolean, power: number): boolean {
    const level = power > 0 ? Math.max(SILENCE_DB, 10 * Math.log10(power)) : SILENCE_DB;
    this.levels.push(level);
    this.voiced.push(voice ? level : Number.NEGATIVE_INFINITY);
    if (this.levels.length > WINDOW_FRAMES) {
      this.levels.shift();
      this.voiced.shift();
    }
    this.observeRoom();
    this.history.push(Math.max(SILENCE_DB, sustainedLevel(this.levels)));
    // Trimmed in blocks: shifting a long array on every frame is needless work.
    if (this.history.length >= 2 * HISTORY_FRAMES) this.history.splice(0, HISTORY_FRAMES);
    this.talker = Math.max(SILENCE_DB, this.talker - DECAY_DB_PER_FRAME);
    this.sinceRise++;
    const sustained = sustainedLevel(this.voiced);
    if (sustained > SILENCE_DB && this.isSpeech(sustained)) {
      this.hangover = HANGOVER_FRAMES;
      return true;
    }
    if (this.hangover === 0) return false;
    this.hangover--;
    return true;
  }

  /**
   * Compare with the wake phrase, which started this many frames ago, while a request is open. The
   * reference stays fixed: a crash cannot hide the talker, a television cannot become speech, and
   * a long request cannot become its own background. Returns the level below which sound is
   * background.
   */
  follow(phraseLevel: number, framesAgo: number): number {
    this.phrase = phraseLevel;
    this.background = this.learnBackground(framesAgo);
    return this.limit(phraseLevel);
  }

  /** Return to standby, where the recent talker is the reference. */
  unfollow(): void {
    this.phrase = undefined;
  }

  private isSpeech(sustained: number): boolean {
    if (this.phrase !== undefined) {
      const steady = this.background
        ? Math.min(this.background.floor + ABOVE_STEADY_DB, this.phrase - STEADY_DB)
        : SILENCE_DB;
      return sustained >= Math.max(steady, this.limit(this.phrase));
    }
    if (this.room.length >= MIN_ROOM_BLOCKS && sustained < Math.min(...this.room) + ABOVE_ROOM_DB)
      return false;
    if (sustained > this.talker) {
      if (this.sinceRise > ONSET_FRAMES) this.background = this.learnBackground(0);
      this.sinceRise = 0;
      this.talker = sustained;
    }
    return sustained >= this.limit(this.talker);
  }

  private limit(talker: number): number {
    // Keeping a request open is recoverable with Send; cutting it short is not.
    if (!this.background) return talker - FAR_DB;
    const { peak, middle, floor } = this.background;
    const near = talker - NEAR_DB;
    let above = peak + ABOVE_BACKGROUND_DB;
    if (above > near) {
      // Between the talker's own words, what is left is the room.
      const usual = peak > talker - SAME_VOICE_DB ? floor : middle;
      above = Math.min(near, usual + REMARK_DB + ABOVE_BACKGROUND_DB);
    }
    return Math.max(talker - FAR_DB, above);
  }

  /** Describe the sound up to this many frames ago, less the window that overlaps what followed. */
  private learnBackground(framesAgo: number): Background | undefined {
    const end = this.history.length - framesAgo - WINDOW_FRAMES;
    if (end < MIN_BACKGROUND_FRAMES) return undefined;
    let start = Math.max(0, end - BACKGROUND_FRAMES);
    // A microphone that is starting delivers digital silence, which says nothing about the room.
    const signal = this.history.findIndex((level, i) => i >= start && level > SILENCE_DB);
    if (signal >= 0 && signal <= end - MIN_BACKGROUND_FRAMES) start = signal;
    const levels = this.history.slice(start, end);
    levels.sort((a, b) => a - b);
    const at = (share: number) => levels[Math.floor(share * levels.length)]!;
    return { peak: at(0.9), middle: at(0.5), floor: at(0.05) };
  }

  private observeRoom(): void {
    if (this.levels.length < WINDOW_FRAMES) return;
    this.blockLevel = Math.min(this.blockLevel, sustainedLevel(this.levels));
    if (++this.blockFrames < ROOM_BLOCK_FRAMES) return;
    this.room.push(this.blockLevel);
    if (this.room.length > ROOM_BLOCKS) this.room.shift();
    this.blockFrames = 0;
    this.blockLevel = Number.POSITIVE_INFINITY;
  }

  /** Forget the audio. Standby maintenance keeps the levels that describe the same room. */
  reset(sameRoom = false): void {
    if (!sameRoom) this.history.length = 0;
    this.phrase = undefined;
    this.background = undefined;
    this.sinceRise = ONSET_FRAMES;
    this.levels.length = 0;
    this.room.length = 0;
    this.blockFrames = 0;
    this.blockLevel = Number.POSITIVE_INFINITY;
    this.voiced.length = 0;
    this.talker = SILENCE_DB;
    this.hangover = 0;
  }
}
