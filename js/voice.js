// Voice: speech synthesis (out) and speech recognition (in), tuned for iOS Safari.
//
// iOS notes baked in here:
//  * speechSynthesis needs one speak() inside a user gesture before it will talk later.
//    unlock() is called from the first tap; after that queued speech works.
//  * The voice list is empty on first call and fills asynchronously.
//  * SpeechRecognition exists on iOS 14.5+ but can be refused by the OS. Every failure
//    path reports back so the UI can fall back to typing.

export class Voice {
  constructor() {
    this.tts = typeof window !== 'undefined' && 'speechSynthesis' in window;
    this.voices = [];
    this.unlocked = false;
    this.speaking = false;
    this.recognition = null;
    this.listening = false;
    this._onVoices = null;
    this.recognitionSupported = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
    this.#loadVoices();
  }

  #loadVoices() {
    if (!this.tts) return;
    const grab = () => {
      this.voices = window.speechSynthesis.getVoices() || [];
      if (this._onVoices) this._onVoices(this.voices);
    };
    grab();
    window.speechSynthesis.onvoiceschanged = grab;
    // iOS sometimes only fills the list after a tick
    setTimeout(grab, 400);
    setTimeout(grab, 1500);
  }

  onVoices(cb) { this._onVoices = cb; if (this.voices.length) cb(this.voices); }

  /** Every voice the device offers for a language, for the settings picker. */
  listVoices(lang = 'ar') {
    const base = String(lang).toLowerCase().split('-')[0];
    return this.voices.filter(v => (v.lang || '').toLowerCase().startsWith(base));
  }

  /**
   * Pick the best voice for a language and a gender.
   * Apple ships one female and one male Arabic voice per locale (ar-EG: Salma /
   * Shakir on recent iOS), but names and availability differ by OS version, so
   * this scores by name first and falls back to any Arabic voice.
   */
  pickVoice(lang = 'ar-EG', gender = 'female', preferredName = '') {
    if (!this.voices.length) return null;
    const wanted = String(lang).toLowerCase();
    const base = wanted.split('-')[0];

    if (preferredName) {
      const exact = this.voices.find(v => v.name === preferredName);
      if (exact) return exact;
    }

    const same = this.voices.filter(v => (v.lang || '').toLowerCase().startsWith(base));
    if (!same.length) return null;

    const FEMALE = /salma|sana|hala|layla|laila|leila|zariyah|fatima|mouna|amany|amani|hoda|nour|nora|maryam|maryem|sara|sarah|zahra|aisha|yasmin|dalia|rana|shaimaa|zeina/i;
    const MALE = /shakir|shakeer|maged|majed|hamed|hamdan|jamal|zayd|naayf|naif|tarik|tariq|omar|ali|ahmed|hassan|khalid|bassel/i;
    const wantFemale = gender !== 'male';
    const scored = same.map(v => {
      const n = v.name || '';
      let score = 0;
      if (FEMALE.test(n)) score += wantFemale ? 3 : -3;
      if (MALE.test(n)) score += wantFemale ? -3 : 3;
      if ((v.lang || '').toLowerCase() === wanted) score += 2; // exact locale wins
      if (/egypt|\beg\b/i.test(n + ' ' + v.lang)) score += 1;
      if (v.localService) score += 0.5; // on-device voices start instantly
      return { v, score };
    }).sort((a, b) => b.score - a.score);
    return scored[0].v;
  }

  hasArabicVoice() { return this.listVoices('ar').length > 0; }

  unlock() {
    if (!this.tts || this.unlocked) return;
    this.unlocked = true;
    try {
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      window.speechSynthesis.speak(u);
    } catch (e) { /* ignore */ }
  }

  cancel() {
    if (!this.tts) return;
    try { window.speechSynthesis.cancel(); } catch (e) {}
    this.speaking = false;
  }

  /**
   * Speak text. Returns a promise that resolves when speech ends (or immediately
   * when speech is unavailable, so callers never hang).
   * onLevel(0..1) is called while speaking so the avatar can move its mouth.
   */
  speak(text, { lang = 'ar-EG', rate = 0.95, pitch = 1.0, gender = 'female', voiceName = '', onLevel, onEnd } = {}) {
    const done = () => { this.speaking = false; if (onLevel) onLevel(0); if (onEnd) onEnd(); };
    if (!this.tts || !text) { done(); return Promise.resolve(false); }
    this.cancel();
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      const v = this.pickVoice(lang, gender, voiceName);
      if (v) u.voice = v;
      u.lang = v ? v.lang : lang;
      u.rate = rate;
      u.pitch = pitch;
      u.volume = 1;

      let lvlTimer = null;
      u.onstart = () => {
        this.speaking = true;
        if (onLevel) {
          let t = 0;
          lvlTimer = setInterval(() => {
            t += 1;
            // rough mouth motion: a couple of overlapping sines + jitter
            const l = 0.35 + 0.35 * Math.sin(t * 0.55) + 0.2 * Math.sin(t * 1.7) + Math.random() * 0.12;
            onLevel(Math.max(0, Math.min(1, l)));
          }, 85);
        }
      };
      u.onend = () => { clearInterval(lvlTimer); done(); resolve(true); };
      u.onerror = () => { clearInterval(lvlTimer); done(); resolve(false); };
      try {
        window.speechSynthesis.speak(u);
      } catch (e) {
        clearInterval(lvlTimer);
        done();
        resolve(false);
      }
    });
  }

  /**
   * Start listening. Handlers: onStart, onPartial(text), onFinal(text), onError(code), onEnd.
   * Returns false when recognition is not available in this browser.
   */
  listen({ lang = 'ar-EG', onStart, onPartial, onFinal, onError, onEnd } = {}) {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) {
      if (onError) onError('unsupported');
      return false;
    }
    this.stopListening();
    const rec = new Ctor();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;

    let finalText = '';
    rec.onstart = () => { this.listening = true; if (onStart) onStart(); };
    rec.onresult = (ev) => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      if (onPartial) onPartial((finalText + ' ' + interim).trim());
    };
    rec.onerror = (ev) => {
      this.listening = false;
      if (onError) onError(ev.error || 'error');
    };
    rec.onend = () => {
      this.listening = false;
      if (finalText.trim() && onFinal) onFinal(finalText.trim());
      if (onEnd) onEnd(finalText.trim());
    };

    try {
      rec.start();
      this.recognition = rec;
      return true;
    } catch (e) {
      if (onError) onError('start-failed');
      return false;
    }
  }

  stopListening() {
    if (this.recognition) {
      try { this.recognition.stop(); } catch (e) {}
      this.recognition = null;
    }
    this.listening = false;
  }
}
