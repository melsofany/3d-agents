// Photoreal portrait stage. It has the same surface as AvatarStage, so app.js can
// use either one. The mouth opens from the audio level that app.js already passes in
// through setLip(); js/audio.js and js/api.js are not touched.

const IMG_URL = 'assets/portrait/scene-office.webp?v=2026-12-14p7';
const LOGO_URL = 'assets/brand/al-khedivi-logo.jpg?v=2026-12-14p6';
// The mouth-open effect smears the lower lip on a still photo, so it is off for now.
// The mouth stays as the photo shows it until a proper talking-head method is in place.
const LIP_SYNC = false;
const IMG_W = 1920;
const IMG_H = 1280;
// mouth in image pixels, measured on the source portrait
const MOUTH_X = 576;
const MOUTH_Y = 352;
const LIP_X = 546;
const LIP_Y = 350;
const LIP_W = 60;
const LIP_H = 18;
// the character's centre in image pixels: the picture is placed around this point
const ANCHOR_X = 1010;
// The whole frame is shown: nothing of the scene is cropped, and the space the
// tall phone screen leaves over is the app's own night gradient, never a second
// copy of the picture.
const SHOW_WHOLE = true;
// wall clock on the empty back wall, in image pixels (shows the device's real time)
// the wall clock in the scene: its white face is repainted and the live hands drawn on it
const CLOCK_X = 910;
const CLOCK_Y = 225;
const CLOCK_R = 54;
// desk flag with the company logo, in image pixels
const FLAG_X = 866;
const FLAG_Y = 700;
const FLAG_W = 88;
const FLAG_H = 80;

export class PortraitStage {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.img = new Image();
    this.logo = new Image();
    this.logo.src = LOGO_URL;
    this.ready = false;
    this.scene = null;               // no 3D scene: office.js is skipped
    this.lip = 0;
    this.lipTarget = 0;
    this.viseme = null;
    this.visemeConfidence = 0;
    this.visemeState = 'silence';
    this.visible = true;
    this.screenFocus = false;
    this.frameId = null;
    this.t0 = performance.now();
    this.gender = 'female';
    this.#resize();
    window.addEventListener('resize', () => this.#resize());
  }

  load(_url, onProgress) {
    return new Promise((resolve, reject) => {
      this.img.onload = () => {
        this.#buildLipPatch();
        this.ready = true;
        if (onProgress) onProgress(1);
        this.#start();
        resolve();
      };
      this.img.onerror = () => reject(new Error('portrait image failed to load'));
      this.img.src = IMG_URL;
    });
  }

  // The lower lip, cut out with a soft oval edge so it can slide down without a hard seam.
  #buildLipPatch() {
    const c = document.createElement('canvas');
    c.width = LIP_W;
    c.height = LIP_H;
    const g = c.getContext('2d');
    g.drawImage(this.img, LIP_X, LIP_Y, LIP_W, LIP_H, 0, 0, LIP_W, LIP_H);
    g.globalCompositeOperation = 'destination-in';
    g.setTransform(1, 0, 0, 0.5, 0, LIP_H / 2);   // squash the gradient into an oval
    const r = LIP_W / 2 - 6;
    const grad = g.createRadialGradient(LIP_W / 2, LIP_H, r * 0.55, LIP_W / 2, LIP_H, r);
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, -LIP_H * 2, LIP_W, LIP_H * 4);
    this.lipPatch = c;
  }

  // ---- the mouth -------------------------------------------------------------
  setLip(level) { this.lipTarget = Math.max(0, Math.min(1, level)); }
  setViseme(viseme, confidence = 1, state = 'vowel') {
    this.viseme = viseme;
    this.visemeConfidence = Math.max(0, Math.min(1, confidence));
    this.visemeState = state;
  }

  // ---- expressions and motion: the photo has one pose, so these are no-ops ---
  setExpression() {}
  playOnce() {}
  gestureTo() {}
  walkAround() {}
  sitOnChair() {}
  standUp() {}
  stepTo() {}
  setPointer() {}
  setScreen() {}
  setActivity() {}
  focusScreen(on) { this.screenFocus = !!on; }
  pickScreen() { return false; }
  setShot() {}
  startShotLoop() {}
  stopShotLoop() {}
  showingShot = false;

  /** Tap on the picture: map the tap to a body region for app.js reactions. */
  pickRegion(clientX, clientY) {
    if (!this.ready) return null;
    const rect = this.canvas.getBoundingClientRect();
    const { s, dx, dy } = this.#layout();
    const ix = (clientX - rect.left - dx) / s;
    const iy = (clientY - rect.top - dy) / s;
    if (ix < 0 || ix > IMG_W || iy < 0 || iy > IMG_H) return null;
    const region = iy < 480 ? 'head' : iy < 800 ? 'chest' : 'body';
    return { region };
  }

  setVisible(visible) {
    this.visible = !!visible;
    this.canvas.style.visibility = this.visible ? 'visible' : 'hidden';
    if (this.visible) this.#start();
  }

  // ---- drawing ---------------------------------------------------------------
  #resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.cw = w;
    this.ch = h;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.dpr = dpr;
    if (this.ready) this.#draw(performance.now());
  }

  #layout() {
    if (SHOW_WHOLE) {
      // fit the whole frame inside the screen: no cropping on any side
      const s = Math.min(this.cw / IMG_W, this.ch / IMG_H);
      return { s, dx: (this.cw - IMG_W * s) / 2, dy: (this.ch - IMG_H * s) / 2 };
    }
    const s = Math.max(this.cw / IMG_W, this.ch / IMG_H);
    // never show past an edge of the picture: clamp the offset to the crop window
    const dx = Math.min(0, Math.max(this.cw - IMG_W * s, this.cw / 2 - ANCHOR_X * s));
    return { s, dx, dy: (this.ch - IMG_H * s) / 2 };
  }

  #start() {
    if (this.frameId !== null || !this.ready || !this.visible) return;
    const loop = (now) => {
      this.frameId = null;
      if (!this.visible) return;
      this.#draw(now);
      this.frameId = requestAnimationFrame(loop);
    };
    this.frameId = requestAnimationFrame(loop);
  }

  #draw(now) {
    if (!this.ready) return;
    const ctx = this.ctx;
    const { s, dx, dy } = this.#layout();
    this.lip += (this.lipTarget - this.lip) * 0.35;
    const t = (now - this.t0) / 1000;
    const breathe = Math.sin(t * 1.5) * 0.004;     // slow breathing
    const sway = Math.sin(t * 0.45) * 0.004;       // head sway, a few tenths of a degree

    const dpr = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (SHOW_WHOLE) {
      // The space above and below the frame is the app's own night gradient, so
      // there is one picture on screen and nothing that looks like a second one.
      const g = ctx.createLinearGradient(0, 0, 0, this.ch);
      g.addColorStop(0, '#0b1020');
      g.addColorStop(0.55, '#141029');
      g.addColorStop(1, '#1b1136');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, this.cw, this.ch);
      const glow = ctx.createRadialGradient(
        this.cw / 2, this.ch * 0.46, 0,
        this.cw / 2, this.ch * 0.46, Math.max(this.cw, this.ch) * 0.75
      );
      glow.addColorStop(0, 'rgba(122, 92, 220, 0.18)');
      glow.addColorStop(1, 'rgba(122, 92, 220, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, this.cw, this.ch);
    }
    ctx.save();
    ctx.translate(this.cw / 2, this.ch / 2);
    ctx.rotate(sway);
    ctx.scale(1 + breathe, 1 + breathe);
    ctx.translate(-this.cw / 2, -this.ch / 2);
    ctx.translate(dx, dy);
    ctx.scale(s, s);
    ctx.drawImage(this.img, 0, 0, IMG_W, IMG_H);

    const lip = this.lip;
    if (LIP_SYNC && lip > 0.03) {
      // drop the jaw: dark mouth interior, then slide the lower lip down over it
      const d = 5 * lip;                       // jaw drop in image pixels
      ctx.save();
      ctx.filter = 'blur(2px)';
      ctx.fillStyle = 'rgb(54,16,22)';
      ctx.beginPath();
      ctx.ellipse(MOUTH_X, MOUTH_Y + d * 0.4, 26, 1.5 + d * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      if (this.lipPatch) ctx.drawImage(this.lipPatch, LIP_X, LIP_Y + d);
    }
    this.#drawClock();
    ctx.restore();
  }

  // A desk flag with the company logo, standing on the desk at the right.
  #drawFlag() {
    const ctx = this.ctx;
    const cx = FLAG_X + FLAG_W / 2;
    const baseY = FLAG_Y + FLAG_H + 62;
    ctx.save();
    // base
    ctx.beginPath();
    ctx.ellipse(cx, baseY, 36, 6, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(20,20,24,0.9)';
    ctx.fill();
    // pole
    ctx.beginPath();
    ctx.moveTo(cx, baseY);
    ctx.lineTo(cx, FLAG_Y + FLAG_H);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgb(200,200,208)';
    ctx.stroke();
    // card with the logo
    ctx.beginPath();
    ctx.rect(FLAG_X, FLAG_Y, FLAG_W, FLAG_H);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    if (this.logo.complete && this.logo.naturalWidth) {
      ctx.drawImage(this.logo, FLAG_X + 4, FLAG_Y + 4, FLAG_W - 8, FLAG_H - 8);
    }
    ctx.restore();
  }

  // A wall clock on the empty back wall, showing the device's real time.
  #drawClock() {
    const ctx = this.ctx;
    const now = new Date();
    const sec = now.getSeconds() + now.getMilliseconds() / 1000;
    const min = now.getMinutes() + sec / 60;
    const hr = (now.getHours() % 12) + min / 60;
    const R = CLOCK_R;
    ctx.save();
    ctx.beginPath();
    ctx.arc(CLOCK_X, CLOCK_Y, R, 0, Math.PI * 2);
    ctx.fillStyle = 'rgb(246,244,238)';
    ctx.fill();
    for (let i = 0; i < 12; i++) {
      const a = (i * 30) * Math.PI / 180 - Math.PI / 2;
      const r1 = R * 0.8, r2 = R * 0.92;
      ctx.beginPath();
      ctx.moveTo(CLOCK_X + Math.cos(a) * r1, CLOCK_Y + Math.sin(a) * r1);
      ctx.lineTo(CLOCK_X + Math.cos(a) * r2, CLOCK_Y + Math.sin(a) * r2);
      ctx.lineWidth = i % 3 === 0 ? 4 : 2;
      ctx.strokeStyle = 'rgb(30,28,36)';
      ctx.stroke();
    }
    const hand = (angle, len, width, color) => {
      const a = angle * Math.PI / 180 - Math.PI / 2;
      ctx.beginPath();
      ctx.moveTo(CLOCK_X, CLOCK_Y);
      ctx.lineTo(CLOCK_X + Math.cos(a) * len, CLOCK_Y + Math.sin(a) * len);
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    hand(hr * 30, R * 0.5, 5, 'rgb(30,28,36)');
    hand(min * 6, R * 0.76, 3.2, 'rgb(30,28,36)');
    hand(sec * 6, R * 0.84, 1.4, 'rgb(150,110,230)');
    ctx.beginPath();
    ctx.arc(CLOCK_X, CLOCK_Y, 5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgb(30,28,36)';
    ctx.fill();
    ctx.restore();
  }
}
