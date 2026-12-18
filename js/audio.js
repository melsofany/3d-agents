// Server-side speech: plays the agent's audio with real lip sync.
//
// iOS notes baked in here:
//  * An AudioContext starts suspended until it is created or resumed inside a
//    user gesture, so unlock() runs on the first tap.
//  * WebAudio gives us the real amplitude and spectrum of the voice, which is
//    what drives the mouth. A timer-driven sine wave never matched the audio.


/**
 * Rough vowel from the spectrum: find where the two strongest formant-like peaks sit.
 *  F1 (about 300-800 Hz) tracks mouth openness, F2 (about 800-2500 Hz) tracks tongue position.
 * This is an estimate for mouth shapes, not a phoneme recogniser.
 */
export function vowelFromSpectrum(freq, sampleRate, fftSize) {
  const binHz = sampleRate / fftSize;
  const peakHz = (lo, hi) => {
    let best = -1, at = 0;
    for (let i = Math.max(1, Math.round(lo / binHz)); i <= Math.min(freq.length - 1, Math.round(hi / binHz)); i++) {
      if (freq[i] > best) { best = freq[i]; at = i * binHz; }
    }
    return best < 40 ? 0 : at;
  };
  const f1 = peakHz(300, 800);
  const f2 = peakHz(800, 2500);
  if (!f1 || !f2) return 'a';           // silence or noise: neutral open mouth
  if (f2 >= 1700) return f1 < 450 ? 'i' : 'e';
  if (f1 >= 600) return 'a';
  if (f1 >= 450) return f2 < 1000 ? 'o' : 'e';
  return f2 < 1000 ? 'u' : 'o';
}

import { VisemeClassifier } from './lipsync.js';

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
    // The mouth shapes come from the voice itself: a 2048-point analyser on the
    // same signal scores 15 visemes, which the face blends.
    this.visemes = null;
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
        try {
          this.visemes = new VisemeClassifier(this.ctx);
          this.visemes.attach(this.gain);
        } catch (e) {
          this.visemes = null;
        }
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
          if (this.visemes) {
            const v = this.visemes.process();
            onViseme(v.viseme, v.confidence, v.state);
          } else {
            this.analyser.getByteFrequencyData(this._freq);
            onViseme(vowelFromSpectrum(this._freq, this.ctx.sampleRate, this.analyser.fftSize));
          }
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

  /**
   * Play raw PCM as it arrives. Each chunk is scheduled on the same gain node the
   * analyser listens to, so the mouth keeps moving off the real waveform.
   */
  async playPcmStream(reader, { sampleRate = 22050, onLevel, onViseme, gain = 1 } = {}) {
    this.stop();
    if (!this.unlock()) return false;
    const ctx = this.ctx;
    if (ctx.state === 'suspended') ctx.resume();
    this.gain.gain.value = gain;
    this._onLevel = onLevel;
    this.#startTick(onLevel, onViseme);

    const FRAME = 2048;                       // ~93 ms at 22050 Hz: small enough to start fast
    const PREBUFFER = 0.25;                   // enough lead that one slow chunk does not break the line
    let nextTime = ctx.currentTime + PREBUFFER;
    let pending = new Uint8Array(0);          // the odd byte of a chunk, waiting for its partner
    let carry = new Int16Array(0);            // samples that did not fill a whole frame yet
    let played = false;

    const schedule = (samples) => {
      if (!samples.length) return;
      const buf = ctx.createBuffer(1, samples.length, sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < samples.length; i++) ch[i] = samples[i] / 32768;
      const now = ctx.currentTime;
      // If the stream fell behind the clock, carry on from now with a tiny gap
      // instead of starting a buffer on top of the one still playing.
      if (nextTime < now) nextTime = now + 0.02;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.gain);
      src.start(nextTime);
      nextTime += buf.duration;
      if (!this._nodes) this._nodes = [];
      this._nodes.push(src);
      if (this._nodes.length > 64) this._nodes = this._nodes.slice(-32);
      played = true;
    };

    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || !value.byteLength) continue;
        // 16-bit PCM arrives in network chunks of any length. A chunk with an odd
        // number of bytes leaves half a sample behind: keep that byte for the next
        // chunk instead of dropping it, or every later sample is byte-swapped and
        // the rest of the line is noise.
        const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
        const merged = new Uint8Array(pending.length + bytes.length);
        merged.set(pending);
        merged.set(bytes, pending.length);
        const even = merged.length - (merged.length % 2);
        // merged owns its buffer and starts at 0, so this never hits an odd offset.
        const samples = new Int16Array(merged.buffer, 0, even / 2);
        pending = merged.slice(even);
        const joined = new Int16Array(carry.length + samples.length);
        joined.set(carry);
        joined.set(samples, carry.length);
        let off = 0;
        while (joined.length - off >= FRAME) {
          schedule(joined.subarray(off, off + FRAME));
          off += FRAME;
        }
        carry = joined.slice(off);
      }
      if (carry.length) schedule(carry);
    } catch (e) {
      // the stream ended early: play what arrived instead of dropping the line
    }

    if (!played) { this.stop(); return false; }
    const waitMs = Math.max(0, (nextTime - ctx.currentTime) * 1000);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    this.stop();
    return true;
  }

  #startTick(onLevel, onViseme) {
    if (this.raf) cancelAnimationFrame(this.raf);
    const tick = () => {
      if (!this.analyser) return;
      this.analyser.getByteTimeDomainData(this._time);
      let sum = 0;
      for (let i = 0; i < this._time.length; i++) {
        const v = (this._time[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / this._time.length);
      const level = Math.min(1, Math.pow(rms * 6.2, 0.72));
      this.level = level;
      if (onLevel) onLevel(level);
      if (onViseme) {
        if (this.visemes) {
          const v = this.visemes.process();
          onViseme(v.viseme, v.confidence, v.state);
        } else {
          this.analyser.getByteFrequencyData(this._freq);
          onViseme(vowelFromSpectrum(this._freq, this.ctx.sampleRate, this.analyser.fftSize));
        }
      }
      this.raf = requestAnimationFrame(tick);
    };
    tick();
  }

  stop() {
    if (this._nodes && this._nodes.length) {
      for (const node of this._nodes) { try { node.stop(); } catch (e) { /* already finished */ } }
      this._nodes = [];
    }
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = null;
    if (this.source) {
      try { this.source.onended = null; this.source.stop(); } catch (e) { /* already stopped */ }
      this.source = null;
    }
    this.level = 0;
    if (this.visemes) this.visemes.reset();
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
