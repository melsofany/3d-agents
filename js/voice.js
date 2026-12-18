// Voice in: speech recognition, tuned for iOS Safari.
//
// Voice out is deliberately not here. The only voice a character has is
// Instinct's, rendered as a WAV and played through audio.js, so there is no
// browser speech synthesis anywhere in this app: a device voice reading the
// character's words is a different person talking.
//
// iOS notes baked in:
//  * The voice list is irrelevant now, but SpeechRecognition still needs a
//    gesture before it will start, and it can be refused by the OS.
//  * Every failure path reports back so the UI can fall back to typing.

export class Voice {
  constructor() {
    this.recognition = null;
    this.listening = false;
    this.recognitionSupported = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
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
      try { this.recognition.stop(); } catch (e) { /* already stopped */ }
      this.recognition = null;
    }
    this.listening = false;
  }
}
