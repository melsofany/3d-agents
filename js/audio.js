// Server-side speech: plays the agent's audio with real lip sync.
//
// iOS notes baked in here:
//  * An AudioContext starts suspended until it is created or resumed inside a
//    user gesture, so unlock() runs on the first tap.
//  * WebAudio gives us the real amplitude and spectrum of the voice, which is
//    what drives the mouth. A timer-driven sine wave never matched the audio.

export class Player {
  constructor() {
    this.ctx = null;
    this.analyser = null;
    this.source = null;
    this.gain = null;
    this.unlocked = false;
    this.buffer = null;
    this.level = 0;
    this.raf = null;
    this._onLevel = null;
    this._resumeTimer = null;
  }

  /** Must be called from a user gesture at least once. */
  unlock() {
    try {
      if (!this.ctx) {
        const Ctor = window.AudioContext || window.webkitAudioContext;
        if (!Ctor) return false;
        this.ctx = new Ctor();
        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 512;
        this.analyser.smoothingTimeConstant = 0.55;
        this.gain = this.ctx.createGain();
        this.gain.gain.value = 1;
        this.gain.connect(this.analyser);
        this.analyser.connect(this.ctx.destination);
        this._freq = new Uint8Array(this.analyser.frequencyBinCount);
        this._time = new Uint8Array(this.analyser.fftSize);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this.unlocked = true;
      return true;
    } catch (e) {
      return false;
    }
  }

  get ready() { return !!this.ctx && this.ctx.state === 'running'; }

  async #decode(arrayBuffer) {
    if (!this.ctx) return null;
    // decodeAudioData detaches the buffer, so hand it a copy.
    return await this.ctx.decodeAudioData(arrayBuffer.slice(0));
  }

  /**
   * Play an audio URL. onLevel(0..1) fires ~60x a second from the real waveform,
   * plus onViseme(bucket) so the face can pick a mouth shape from the spectrum.
   */
  async play(url, { onLevel, onViseme, gain = 1 } = {}) {
    this.stop();
    if (!this.unlock()) return false;
    let buf = null;
    try {
      const res = await fetch(url);
      buf = await this.#decode(await res.arrayBuffer());
    } catch (e) {
      return false;
    }
    if (!buf) return false;
    this.buffer = buf;
    return await this.#playBuffer(buf, { onLevel, onViseme, gain });
  }

  /** Play already-decoded audio. */
  async playBuffer(buf, opts) { return this.#playBuffer(buf, opts); }

  /** Decode an ArrayBuffer from the server and play it. */
  async playArrayBuffer(arrayBuffer, opts) {
    this.stop();
    if (!this.unlock()) return false;
    const buf = await this.#decode(arrayBuffer);
    if (!buf) return false;
    this.buffer = buf;
    return await this.#playBuffer(buf, opts);
  }

  #playBuffer(buf, { onLevel, onViseme, gain = 1 } = {}) {
    return new Promise((resolve) => {
      if (!this.ctx) return resolve(false);
      if (this.ctx.state === 'suspended') this.ctx.resume();
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      this.gain.gain.value = gain;
      src.connect(this.gain);
      this.source = src;
      this._onLevel = onLevel;
      const tick = () => {
        if (!this.analyser) return;
        this.analyser.getByteTimeDomainData(this._time);
        let sum = 0;
        for (let i = 0; i < this._time.length; i++) {
          const v = (this._time[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / this._time.length);
        // map RMS to a mouth opening that reads on a phone screen
        const level = Math.min(1, Math.pow(rms * 6.2, 0.72));
        this.level = level;
        if (onLevel) onLevel(level);
        if (onViseme) {
          this.analyser.getByteFrequencyData(this._freq);
          let low = 0, mid = 0, high = 0;
          const n = this._freq.length;
          for (let i = 0; i < n; i++) {
            const v = this._freq[i];
            if (i < n * 0.18) low += v;
            else if (i < n * 0.5) mid += v;
            else high += v;
          }
          onViseme(low >= mid && low >= high ? 'a' : (mid >= high ? 'e' : 'i'));
        }
        this.raf = requestAnimationFrame(tick);
      };
      src.onended = () => {
        this.stop();
        resolve(true);
      };
      try {
        src.start();
        tick();
      } catch (e) {
        this.stop();
        resolve(false);
      }
    });
  }

  stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = null;
    if (this.source) {
      try { this.source.onended = null; this.source.stop(); } catch (e) { /* already stopped */ }
      this.source = null;
    }
    this.level = 0;
    if (this._onLevel) this._onLevel(0);
  }

  /** Decode a remote clip once and keep it in memory for instant replay. */
  async preload(url) {
    if (!this.unlock()) return null;
    try {
      const res = await fetch(url);
      return await this.#decode(await res.arrayBuffer());
    } catch (e) {
      return null;
    }
  }
}
