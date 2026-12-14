// Photoreal portrait stage. It has the same surface as AvatarStage, so app.js can
// use either one. The mouth opens from the audio level that app.js already passes in
// through setLip(); js/audio.js and js/api.js are not touched.

const IMG_URL = 'assets/portrait/noor-full.webp?v=2026-12-14p4';
const IMG_W = 1080;
const IMG_H = 1920;
// mouth in image pixels, measured on the source portrait
const MOUTH_X = 576;
const MOUTH_Y = 352;
const LIP_X = 546;
const LIP_Y = 350;
const LIP_W = 60;
const LIP_H = 18;
// face centre used to place the picture in the viewport
const ANCHOR_X = 540;
// wall clock on the empty back wall, in image pixels (shows the device's real time)
const CLOCK_X = 812;
const CLOCK_Y = 230;
const CLOCK_R = 62;

export class PortraitStage {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.img = new Image();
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
    const region = iy < 520 ? 'head' : iy < 900 ? 'chest' : 'body';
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

  // cover the viewport by height and centre the face horizontally
  #layout() {
    const s = this.ch / IMG_H;
    const dx = this.cw / 2 - ANCHOR_X * s;
    return { s, dx, dy: 0 };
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

    ctx.save();
    ctx.translate(this.cw / 2, this.ch / 2);
    ctx.rotate(sway);
    ctx.scale(1 + breathe, 1 + breathe);
    ctx.translate(-this.cw / 2, -this.ch / 2);
    ctx.translate(dx, dy);
    ctx.scale(s, s);
    ctx.drawImage(this.img, 0, 0, IMG_W, IMG_H);

    const lip = this.lip;
    if (lip > 0.03) {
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
    ctx.fillStyle = 'rgb(20,18,26)';
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgb(212,176,108)';
    ctx.stroke();
    for (let i = 0; i < 12; i++) {
      const a = (i * 30) * Math.PI / 180 - Math.PI / 2;
      const r1 = R * 0.8, r2 = R * 0.92;
      ctx.beginPath();
      ctx.moveTo(CLOCK_X + Math.cos(a) * r1, CLOCK_Y + Math.sin(a) * r1);
      ctx.lineTo(CLOCK_X + Math.cos(a) * r2, CLOCK_Y + Math.sin(a) * r2);
      ctx.lineWidth = i % 3 === 0 ? 4 : 2;
      ctx.strokeStyle = 'rgb(232,226,240)';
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
    hand(hr * 30, R * 0.5, 6, 'rgb(240,240,244)');
    hand(min * 6, R * 0.76, 4, 'rgb(240,240,244)');
    hand(sec * 6, R * 0.84, 1.8, 'rgb(168,128,255)');
    ctx.beginPath();
    ctx.arc(CLOCK_X, CLOCK_Y, 5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgb(212,176,108)';
    ctx.fill();
    ctx.restore();
  }
}
