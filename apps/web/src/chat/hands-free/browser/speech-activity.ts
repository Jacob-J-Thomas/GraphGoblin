/** Frames in the decision window; each frame is 10 ms. */
const WINDOW_FRAMES = 25;
/** Voiced frames the window needs, so a click or clink is not speech. */
const ACTIVE_FRAMES = 12;
/** Kept active after the last voiced window, so a fading last sound stays in the clip. */
const HANGOVER_FRAMES = 10;
/** Sound this far below the recent talker is background. */
export const BACKGROUND_DB = 13;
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
    this.talker = Math.max(SILENCE_DB, this.talker - DECAY_DB_PER_FRAME);
    const sustained = sustainedLevel(this.voiced);
    const aboveRoom =
      this.room.length < MIN_ROOM_BLOCKS || sustained >= Math.min(...this.room) + ABOVE_ROOM_DB;
    if (sustained > SILENCE_DB && aboveRoom) {
      this.talker = Math.max(this.talker, sustained);
      if (sustained >= (this.phrase ?? this.talker) - BACKGROUND_DB) {
        this.hangover = HANGOVER_FRAMES;
        return true;
      }
    }
    if (this.hangover === 0) return false;
    this.hangover--;
    return true;
  }

  /**
   * Compare with the wake phrase while a request is open. A fixed level keeps a crash from hiding
   * the talker and keeps a television from counting as speech while the silence interval runs.
   */
  follow(phraseLevel: number | undefined): void {
    this.phrase = phraseLevel;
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

  reset(): void {
    this.phrase = undefined;
    this.levels.length = 0;
    this.room.length = 0;
    this.blockFrames = 0;
    this.blockLevel = Number.POSITIVE_INFINITY;
    this.voiced.length = 0;
    this.talker = SILENCE_DB;
    this.hangover = 0;
  }
}
