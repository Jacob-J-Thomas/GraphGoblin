/** 100-ms canonical chunks; bounded transferable queue, independent of source device rate. */
export const HANDS_FREE_WORKLET_SOURCE = `
class GoblinHandsFreePcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.rate = sampleRate;
    this.ratio = this.rate / 16000;
    this.history = [];
    this.base = 0;
    this.inputFrames = 0;
    this.position = 0;
    this.buffer = new Float32Array(1600);
    this.used = 0;
    this.frames = 0;
    this.sequence = 0;
    this.acked = 0;
    this.stopped = false;
    if (!Number.isFinite(this.rate) || this.rate < 8000 || this.rate > 96000) this.fail();
    this.port.onmessage = ({ data }) => {
      if (this.stopped) return;
      if (data.type === 'ack' && data.sequence === this.acked + 1) this.acked = data.sequence;
      if (data.type === 'stop') { this.stopped = true; this.history = []; this.buffer = new Float32Array(0); }
      if (data.type === 'flush' && Number.isSafeInteger(data.marker)) {
        if (this.rate !== 16000) this.render(true);
        if (this.flush()) this.port.postMessage({ type: 'flushed', sequence: this.sequence, frames: this.frames, marker: data.marker });
      }
    };
  }
  fail() {
    if (this.stopped) return;
    this.stopped = true;
    this.history = [];
    this.buffer = new Float32Array(0);
    this.port.postMessage({ type: 'error' });
  }
  flush() {
    if (this.stopped) return false;
    if (!this.used) return true;
    if (this.sequence - this.acked >= 32) { this.fail(); return false; }
    const samples = this.used === this.buffer.length ? this.buffer : this.buffer.slice(0, this.used);
    this.port.postMessage({ type: 'chunk', sequence: ++this.sequence, samples: samples.buffer }, [samples.buffer]);
    this.buffer = new Float32Array(1600);
    this.used = 0;
    return true;
  }
  output(value) {
    this.buffer[this.used++] = value;
    this.frames++;
    if (this.used === this.buffer.length) this.flush();
  }
  render(final) {
    // Symmetric 48-tap windowed-sinc low-pass conversion. A continuing flush pads only
    // the short filter lookahead with the latest source value; capture never restarts.
    const half = 24;
    const cutoff = 0.45 * Math.min(1, 16000 / this.rate);
    while (!this.stopped && this.position < this.inputFrames && (final || this.position + half < this.inputFrames)) {
      let sum = 0;
      let weight = 0;
      const center = Math.floor(this.position);
      for (let index = center - half + 1; index <= center + half; index++) {
        const distance = index - this.position;
        const scaled = 2 * cutoff * distance;
        const sinc = Math.abs(scaled) < 1e-12 ? 1 : Math.sin(Math.PI * scaled) / (Math.PI * scaled);
        const window = 0.5 + 0.5 * Math.cos(Math.PI * distance / half);
        const coefficient = 2 * cutoff * sinc * window;
        const available = Math.min(this.inputFrames - 1, Math.max(0, index));
        sum += (this.history[available - this.base] || 0) * coefficient;
        weight += coefficient;
      }
      this.output(sum / weight);
      this.position = this.frames * this.ratio;
    }
    const discard = Math.max(0, Math.floor(this.position) - half - this.base);
    if (discard) { this.history.splice(0, discard); this.base += discard; }
  }
  process(inputs) {
    if (this.stopped) return false;
    const channels = inputs[0];
    if (!channels || !channels.length) return true;
    const count = channels[0].length;
    for (let i = 0; i < count; i++) {
      let mono = 0;
      for (const channel of channels) {
        if (!Number.isFinite(channel[i])) { this.fail(); return false; }
        mono += channel[i];
      }
      mono /= channels.length;
      if (this.rate === 16000) this.output(mono);
      else this.history.push(mono);
      this.inputFrames++;
      if (this.stopped) return false;
    }
    if (this.rate !== 16000) this.render(false);
    return !this.stopped;
  }
}
registerProcessor('goblin-hands-free-pcm', GoblinHandsFreePcm);
`;
