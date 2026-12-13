// js/lipsync.js — real-time viseme classifier for the 67-shape Rocketbox rig.
//
// Ported from wawa-lipsync v0.0.2 (MIT License, Copyright (c) 2025 wass08,
// https://github.com/wass08/wawa-lipsync, packages/wawa-lipsync/src/lipsync.ts),
// rewritten to run on an AnalyserNode the app already owns instead of creating
// its own AudioContext and its own <audio> element.
// No dependencies. No build step. Plain ES module. ~340 lines.
//
// What it does: reads the spectrum of the voice that is already playing, scores
// 15 mouth shapes, and returns ONE viseme name per call (~60x/s). It does not
// touch the avatar: weight blending stays in avatar.js.
//
// Wiring (js/audio.js, inside Player):
//
//   import { VisemeClassifier } from './lipsync.js';
//   // in unlock(), after this.gain exists:
//   this.visemes = new VisemeClassifier(this.ctx);   // fftSize 2048 by default
//   this.visemes.attach(this.gain);                  // leaf node; need not reach destination
//   // in the rAF tick of #playBuffer():
//   const v = this.visemes.process();
//   if (onViseme) onViseme(v.viseme, v.confidence, v.state);
//   // on stop():
//   this.visemes.reset();
//
// The 512-point analyser that drives the jaw stays as it is; 512 is too coarse
// for the 50-200 Hz band (86 Hz per bin at 44.1 kHz), which is why this class
// makes its own 2048-point analyser on the same signal.
//
// The 15 names are the Oculus / OVR lip-sync set, which is what the Rocketbox
// avatars carry as AA_VI_00_Sil ... AA_VI_14_U, in this exact order.
//
// WHAT CHANGED VS UPSTREAM (each one is a decision, not a cleanup):
//  1. Takes an AnalyserNode instead of owning an AudioContext. Upstream's
//     connectAudio() needs an <audio> element; our Player plays decoded
//     AudioBuffers through createBufferSource, so that path does not exist here.
//  2. Vowels come from F1/F2 peak picking (vowelMode: 'formants', default)
//     instead of band-ratio rules. The band rules collapse to "E" on most
//     vowel spectra, because band energy falls with frequency and their
//     "b2 > b3 > b4" test is true for nearly every vowel. Set vowelMode: 'bands'
//     to A/B them.
//  3. A stable vowel wins outright; consonant scoring only runs when no stable
//     vowel was found. Otherwise a bright vowel scores as a plosive.
//  4. Formants must agree over 2 frames before they count as a vowel, so a
//     plosive burst or a click cannot pass as one.
//  5. Silence is judged against a slow-decaying peak of this voice, not a fixed
//     0.2 band average, so a quiet TTS and a loud one both work.
//  6. Silence scores 0.9 and is never consistency-boosted, so it cannot
//     out-score a real vowel.
//  7. Exposes state / confidence / margin, prefers the shape already on screen
//     on ties, and enforces a minimum hold. debug() returns the score table.
//
// TUNING: the thresholds are in DEFAULTS. VOWEL_CHART holds the adult F1/F2
// references; for a very low or very high voice, shift them together rather
// than editing the distance weights. Run debug() against three or four real
// TTS clips (Arabic and English) before trusting the vowels.

export const VISEMES = Object.freeze([
  'viseme_sil', 'viseme_PP', 'viseme_FF', 'viseme_TH', 'viseme_DD', 'viseme_kk',
  'viseme_CH', 'viseme_SS', 'viseme_nn', 'viseme_RR', 'viseme_aa', 'viseme_E',
  'viseme_I', 'viseme_O', 'viseme_U'
]);

// Which broad class each mouth shape belongs to. Drives the scoring rules.
const VISEME_STATE = Object.freeze({
  viseme_sil: 'silence',
  viseme_PP: 'plosive', viseme_DD: 'plosive', viseme_kk: 'plosive', viseme_nn: 'plosive',
  viseme_FF: 'fricative', viseme_TH: 'fricative', viseme_CH: 'fricative',
  viseme_SS: 'fricative', viseme_RR: 'fricative',
  viseme_aa: 'vowel', viseme_E: 'vowel', viseme_I: 'vowel', viseme_O: 'vowel', viseme_U: 'vowel'
});

// Formant-ish bands in Hz. F1 lives in 200–800 (jaw open), F2 in 800–2500
// (tongue front/back), the top two carry fricatives.
const BANDS = Object.freeze([
  [50, 200], [200, 400], [400, 800], [800, 1500], [1500, 2500], [2500, 4000], [4000, 8000]
]);
const BAND_COUNT = BANDS.length;

const DEFAULTS = {
  fftSize: 2048,
  historySize: 10,     // frames averaged for the "recent baseline"
  minHoldMs: 60,       // a viseme may not be replaced before this (unless very confident)
  minMargin: 0.15,     // top score must beat the runner-up by this much to switch
  minVolume: 0.015,    // below this the mouth rests
  // 'formants' picks the two strongest peaks of the spectrum and matches them
  // to a vowel chart. 'bands' is the upstream rule set. See classifyVowel().
  vowelMode: 'formants'
};

// Where each vowel sits, in Hz, for an adult voice. Rough on purpose: the
// distance match only needs the neighbourhood to be right.
const VOWEL_CHART = Object.freeze({
  viseme_aa: [750, 1200],
  viseme_E: [500, 1900],
  viseme_I: [300, 2400],
  viseme_O: [480, 900],
  viseme_U: [350, 700]
});

export class VisemeClassifier {
  /**
   * @param {AudioContext} ctx  the context the voice is already playing in
   * @param {object} [options]
   */
  constructor(ctx, options = {}) {
    const o = { ...DEFAULTS, ...options };
    this.ctx = ctx;
    this.historySize = o.historySize;
    this.minHoldMs = o.minHoldMs;
    this.minMargin = o.minMargin;
    this.minVolume = o.minVolume;
    this.vowelMode = o.vowelMode;
    this._f1 = 0;
    this._f2 = 0;
    this._f1Stable = false;
    this._stableCount = 0;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = o.fftSize;
    this.analyser.smoothingTimeConstant = 0.3;

    this.data = new Uint8Array(this.analyser.frequencyBinCount);
    this.binWidth = ctx.sampleRate / o.fftSize;
    // Precompute bin ranges once: the bands never move.
    this.bandBins = BANDS.map(([lo, hi]) => [
      Math.max(1, Math.round(lo / this.binWidth)),
      Math.min(this.analyser.frequencyBinCount - 1, Math.round(hi / this.binWidth))
    ]);

    this.viseme = 'viseme_sil';
    this.state = 'silence';   // 'silence' | 'vowel' | 'plosive' | 'fricative'
    this.confidence = 0;
    this.margin = 0;
    this.volume = 0;
    this.centroid = 0;
    this.scores = null;

    this._history = [];
    this._peak = 0;
    this._switchedAt = 0;
    this._silentSince = 0;
  }

  /** Connect the signal to analyse. A GainNode, a BufferSource, anything. */
  attach(node) {
    if (!node) return this;
    node.connect(this.analyser); // analyser is a leaf; it does not need to reach destination
    return this;
  }

  detach(node) {
    if (!node) return this;
    try { node.disconnect(this.analyser); } catch (e) { /* already gone */ }
    return this;
  }

  reset() {
    this._history.length = 0;
    this._peak = 0;
    this._f1 = 0;
    this._f2 = 0;
    this._f1Stable = false;
    this._stableCount = 0;
    this.viseme = 'viseme_sil';
    this.state = 'silence';
    this.confidence = 0;
    this.margin = 0;
    this.volume = 0;
    this.centroid = 0;
    this.scores = null;
    this._silentSince = 0;
  }

  /**
   * One analysis step. Call from the render loop while audio plays.
   * @returns {{viseme: string, confidence: number, margin: number, volume: number, centroid: number}}
   */
  process() {
    const features = this.extractFeatures();
    this.detectViseme(features);
    return {
      viseme: this.viseme,
      state: this.state,
      confidence: this.confidence,
      margin: this.margin,
      volume: this.volume,
      centroid: this.centroid
    };
  }

  /** Every band, volume and the score table — for tuning against real clips. */
  debug() {
    const f = this._history[this._history.length - 1];
    return {
      viseme: this.viseme,
      margin: this.margin,
      volume: this.volume,
      centroid: Math.round(this.centroid),
      f1: Math.round(this._f1),
      f2: Math.round(this._f2),
      bands: f ? f.bands.map((v) => +v.toFixed(3)) : null,
      scores: this.scores
    };
  }

  // ---- analysis -----------------------------------------------------------

  extractFeatures() {
    const data = this.data;
    this.analyser.getByteFrequencyData(data);

    const bands = new Array(BAND_COUNT);
    for (let b = 0; b < BAND_COUNT; b++) {
      const lo = this.bandBins[b][0];
      const hi = this.bandBins[b][1];
      let sum = 0;
      let n = 0;
      for (let i = lo; i <= hi; i++) { sum += data[i]; n++; }
      bands[b] = n > 0 ? sum / n / 255 : 0;
    }

    let sumAmp = 0;
    let weighted = 0;
    for (let i = 0; i < data.length; i++) {
      const amp = data[i] / 255;
      sumAmp += amp;
      weighted += i * this.binWidth * amp;
    }
    const centroid = sumAmp > 0 ? weighted / sumAmp : 0;
    let volume = 0;
    for (let b = 0; b < BAND_COUNT; b++) volume += bands[b];
    volume /= BAND_COUNT;
    // Slow-decaying peak: silence is judged against how loud this voice gets,
    // not against a fixed number. A quiet TTS and a loud one both work.
    this._peak = Math.max(volume, (this._peak || 0) * 0.995);

    const prev = this._history.length >= 2 ? this._history[this._history.length - 2].bands : null;
    const deltaBands = new Array(BAND_COUNT);
    for (let b = 0; b < BAND_COUNT; b++) deltaBands[b] = prev ? bands[b] - prev[b] : 0;

    if (this.vowelMode === 'formants') {
      const f = this.findFormants(data);
      // A vowel is a held sound. Keep the formants only when this frame agrees
      // with the last one, so a plosive burst or a click cannot pass as a vowel.
      const stable = this._f1 && f.f1 &&
        Math.abs(f.f1 - this._f1) / this._f1 < 0.15 &&
        Math.abs(f.f2 - this._f2) / Math.max(this._f2, 1) < 0.15;
      this._f1 = f.f1;
      this._f2 = f.f2;
      // Two agreeing frames, not one: a plosive burst lasts a frame or two and
      // would otherwise land on a vowel chart entry.
      this._stableCount = stable ? (this._stableCount || 0) + 1 : 0;
      this._f1Stable = this._stableCount >= 2;
    }

    const features = { bands, deltaBands, volume, centroid, sumAmp };
    if (sumAmp > 0) {
      this._history.push(features);
      if (this._history.length > this.historySize) this._history.shift();
    }
    return features;
  }

  /**
   * F1 and F2 from the raw spectrum: the highest peak under 1 kHz, then the
   * highest peak above it. Peak picking beats band ratios here because a band
   * is 200-800 Hz wide and two vowels can share one.
   */
  findFormants(data) {
    const binHz = this.binWidth;
    const peakIn = (lo, hi) => {
      const from = Math.max(2, Math.round(lo / binHz));
      const to = Math.min(data.length - 2, Math.round(hi / binHz));
      let best = 0;
      let at = 0;
      for (let i = from; i <= to; i++) {
        const v = (data[i - 1] + data[i] + data[i + 1]) / 3; // 3-bin smoothing
        if (v > best) { best = v; at = i; }
      }
      return best >= 30 ? at * binHz : 0;
    };
    const f1 = peakIn(200, 1000);
    const f2 = peakIn(f1 ? f1 + 200 : 800, 2800);
    return { f1, f2 };
  }

  /** Nearest vowel in log-F1 / log-F2 space. Returns null when no formants. */
  classifyVowel(f1, f2) {
    if (!f1 || !f2) return null;
    let best = null;
    let bestD = Infinity;
    for (const [name, [r1, r2]] of Object.entries(VOWEL_CHART)) {
      const d = Math.abs(Math.log(f1 / r1)) + 0.8 * Math.abs(Math.log(f2 / r2));
      if (d < bestD) { bestD = d; best = name; }
    }
    // 0.9 apart is already a different vowel; beyond that the frame is noise.
    return bestD < 0.9 ? best : null;
  }

  /** Mean of the recent frames — the "what has this voice been doing" baseline. */
  averagedFeatures() {
    const len = this._history.length;
    const bands = new Array(BAND_COUNT).fill(0);
    let volume = 0;
    let centroid = 0;
    for (const f of this._history) {
      volume += f.volume;
      centroid += f.centroid;
      for (let b = 0; b < BAND_COUNT; b++) bands[b] += f.bands[b];
    }
    for (let b = 0; b < BAND_COUNT; b++) bands[b] /= len;
    return { bands, volume: volume / len, centroid: centroid / len };
  }

  // ---- scoring ------------------------------------------------------------

  score(current, avg) {
    const scores = {};
    for (const v of VISEMES) scores[v] = 0;

    const dVolume = current.volume - avg.volume;
    const dCentroid = current.centroid - avg.centroid;

    // A held formant pattern is a vowel, and nothing else can be. Deciding it
    // first stops a bright vowel from being scored as a plosive burst.
    if (this.vowelMode === 'formants' && this._f1Stable && avg.volume > this.minVolume) {
      const vowel = this.classifyVowel(this._f1, this._f2);
      if (vowel) { scores[vowel] = 1.0; return scores; }
    }

    // 0.9, not 1.0: a real vowel can score 1.0, and a frame that is quiet but
    // still voiced should not snap the mouth shut. (Deviation from upstream.)
    const quietNow = current.volume < Math.max(0.02, this._peak * 0.25);
    const quietAvg = avg.volume < Math.max(0.03, this._peak * 0.4);
    if (quietNow && quietAvg) scores.viseme_sil = 0.9;

    // Plosives: a burst of energy. All of them start level, then the centroid
    // decides which one it was.
    for (const v of VISEMES) {
      if (VISEME_STATE[v] !== 'plosive') continue;
      if (dVolume < 0.01) scores[v] -= 0.5;      // fading out, probably not a burst
      if (avg.volume < this._peak * 0.5) scores[v] += 0.2;  // coming out of quiet
      if (dCentroid > 1000) scores[v] += 0.2;    // sudden brightness
    }

    if (current.centroid > 1000 && current.centroid < 8000) {
      if (current.centroid > 7000) scores.viseme_DD += 0.6;
      else if (current.centroid > 5000) scores.viseme_kk += 0.6;
      else if (current.centroid > 4000) {
        scores.viseme_PP += 1;
        if (current.bands[6] > 0.25 && current.centroid < 6000) scores.viseme_DD += 1.4;
      } else scores.viseme_nn += 0.6;
    }

    // Fricatives: high-frequency hiss. The onset is caught by the centroid
    // jump; a hiss that keeps going is caught by the second rule.
    const hissy = current.bands[6] > 0.2 && current.centroid > 4500;
    if (hissy && (dCentroid > 1000 || avg.centroid > 4500)) scores.viseme_FF = 0.7;

    // Vowels. Two ways to read them; see the vowelMode option.
    if (this.vowelMode === 'bands' && avg.volume > 0.1 && avg.centroid < 6000 && current.centroid < 6000) {
      // Upstream band rules. Kept for A/B testing: on synthetic spectra they
      // collapse to "E" for almost every vowel, because band energies fall with
      // frequency and "b2 > b3 > b4" is true for most of them.
      const [b1, b2, b3, b4, b5] = avg.bands;
      const gapB1B2 = Math.abs(b1 - b2);
      const maxGap234 = Math.max(Math.abs(b2 - b3), Math.abs(b2 - b4), Math.abs(b3 - b4));

      if (b3 > 0.1 || b4 > 0.1) {
        if (b4 > b3) {
          scores.viseme_aa = 0.8;
          if (b3 > b2) scores.viseme_aa += 0.2;
        }
        if (b3 > b2 && b3 > b4) scores.viseme_I = 0.7;
        if (gapB1B2 < 0.25) scores.viseme_U = 0.7;
        if (maxGap234 < 0.25) scores.viseme_O = 0.9;
        if (b2 > b3 && b3 > b4) scores.viseme_E = 1;
        if (b3 < 0.2 && b4 > 0.3) scores.viseme_I = 0.7;
        if (b3 > 0.25 && b5 > 0.25) scores.viseme_O = 0.7;
        if (b3 < 0.15 && b5 < 0.15) scores.viseme_U = 0.7;
      }
    }

    return scores;
  }

  /** Hold a shape for a moment so it reads, then let it decay. */
  applyConsistency(scores, heldMs) {
    const boost = heldMs <= 100 ? 1.25 : Math.max(0.5, 1 - (heldMs - 100) / 1000);
    // Silence is not a shape to hold: boosting it would out-score every vowel.
    if (this.viseme !== 'viseme_sil' && scores[this.viseme] > 0) scores[this.viseme] *= boost;
    return scores;
  }

  detectViseme(current) {
    const now = performance.now();

    if (this._history.length === 0 || current.volume < this.minVolume) {
      if (!this._silentSince) this._silentSince = now;
      if (now - this._silentSince > 150) {
        this.viseme = 'viseme_sil';
        this.state = 'silence';
        this.confidence = 1;
        this.margin = 1;
        this.scores = null;
      }
      this.volume = current.volume;
      this.centroid = current.centroid;
      return;
    }
    this._silentSince = 0;

    const avg = this.averagedFeatures();
    const scores = this.applyConsistency(this.score(current, avg), now - this._switchedAt);
    this.scores = scores;

    // Best and runner-up. The margin is what tells avatar.js whether to trust it.
    let best = 'viseme_sil';
    let bestScore = -Infinity;
    let second = -Infinity;
    for (const v of VISEMES) {
      const s = scores[v];
      if (s > bestScore) { second = bestScore; bestScore = s; best = v; }
      else if (s > second) second = s;
    }
    // Ties go to the shape already on screen: it is one less jump.
    if (scores[this.viseme] === bestScore) best = this.viseme;

    const margin = second === -Infinity ? 1 : bestScore - second;
    this.volume = current.volume;
    this.centroid = current.centroid;
    this.confidence = Math.max(0, Math.min(1, bestScore));
    this.margin = margin;

    if (best === this.viseme) return;
    if (bestScore <= 0) {
      this.viseme = 'viseme_sil';
      this.state = 'silence';
      this._switchedAt = now;
      return;
    }
    // Not confident enough: keep what is on screen.
    if (margin < this.minMargin) return;
    // Do not flap: a fresh shape holds unless the next one is clearly better.
    if (now - this._switchedAt < this.minHoldMs && margin < 0.4) return;

    this.viseme = best;
    this.state = VISEME_STATE[best] || 'silence';
    this._switchedAt = now;
  }
}

/** Convenience: build one and connect it in a single call. */
export function createVisemeClassifier(ctx, sourceNode, options) {
  return new VisemeClassifier(ctx, options).attach(sourceNode);
}

export default VisemeClassifier;
