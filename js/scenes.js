// Three fixed camera angles of the office. One of them fills the stage and a
// horizontal drag turns to the next one, the way you would turn your head.
// They are separate photos, not one panorama, so they are swapped with a short
// crossfade instead of being stitched together.

export const SCENE_URLS = [
  'assets/scenes/office-1.jpg',
  'assets/scenes/office-2.jpg',
  'assets/scenes/office-3.jpg',
];

// A phone screen is taller than the 3:4 photos, so each one is cropped at the
// sides (20% off each edge at 390x844). These are picked per frame so the logo
// stays readable in the first one and the agent stays in shot.
const POSITIONS = ['70% 42%', '0% 42%', '50% 42%'];

const SWIPE_PX = 60;          // how far a finger has to travel to count as a turn
const FLICK_PX = 24;          // a shorter, quicker flick also turns
const FLICK_SPEED = 0.5;      // in pixels per millisecond
const FADE_MS = 180;

const CSS = `
.scene-stage {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: #0a0714;
  touch-action: none;
  z-index: 0;
}
.scene-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: 50% 42%;
  opacity: 0;
  transition: opacity ${FADE_MS}ms ease;
  pointer-events: none;
  -webkit-user-select: none;
  user-select: none;
}
.scene-frame.on { opacity: 1; }
.scene-dots {
  position: absolute;
  left: 50%;
  bottom: 150px;
  transform: translateX(-50%);
  display: flex;
  gap: 7px;
  z-index: 5;
  pointer-events: none;
}
.scene-dots span {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: rgba(255, 255, 255, .3);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, .22);
  transition: background 160ms ease, transform 160ms ease;
}
.scene-dots span.on {
  background: rgba(255, 255, 255, .92);
  transform: scale(1.15);
}
`;

function injectStyle() {
  if (document.getElementById('scene-stage-css')) return;
  const style = document.createElement('style');
  style.id = 'scene-stage-css';
  style.textContent = CSS;
  document.head.appendChild(style);
}

export class SceneStage {
  constructor(canvas) {
    this.canvas = canvas;
    this.kind = 'scenes';
    this.scene = null;            // no 3D scene to mount: office.js is skipped
    this.ready = false;
    this.visible = true;
    this.gender = 'female';
    this.showingShot = false;
    this.screenFocus = false;

    this.index = 0;
    this.frames = [];
    this.dragging = false;

    injectStyle();

    const host = canvas.parentElement;
    const wrap = document.createElement('div');
    wrap.className = 'scene-stage';
    host.insertBefore(wrap, canvas.nextSibling);
    this.wrap = wrap;
    // the WebGL canvas keeps its place but the photos sit on top of it
    canvas.style.visibility = 'hidden';

    SCENE_URLS.forEach((src, i) => {
      const img = document.createElement('img');
      img.className = 'scene-frame';
      img.alt = '';
      img.decoding = 'async';
      img.draggable = false;
      img.style.objectPosition = POSITIONS[i] || '50% 42%';
      img.src = src;
      wrap.appendChild(img);
      this.frames.push(img);
    });

    const dots = document.createElement('div');
    dots.className = 'scene-dots';
    SCENE_URLS.forEach(() => dots.appendChild(document.createElement('span')));
    host.appendChild(dots);
    this.dotsBox = dots;
    this.dots = [...dots.children];
    this.#placeDots();
    window.addEventListener('resize', () => this.#placeDots());

    this.#bindInput();
  }

  load(_url, onProgress) {
    const decoded = this.frames.map((img) => {
      if (img.complete && img.naturalWidth) return Promise.resolve();
      return img.decode ? img.decode().catch(() => {}) : Promise.resolve();
    });
    return Promise.all(decoded).then(() => {
      this.ready = true;
      this.#show(this.index);
      if (onProgress) onProgress(1);
      return this;
    });
  }

  // ---- the room does not move, so the character calls are no-ops -------------
  setLip() {}
  setViseme() {}
  setExpression() {}
  playOnce() {}
  gestureTo() {}
  walkAround() {}
  sitOnChair() { return true; }
  standUp() { return true; }
  stepTo() {}
  setPointer() {}
  setScreen() {}
  setActivity() {}
  focusScreen(on) { this.screenFocus = !!on; }
  pickScreen() { return false; }
  pickRegion() { return null; }
  setShot() {}
  startShotLoop() {}
  stopShotLoop() {}

  setVisible(visible) {
    this.visible = !!visible;
    this.wrap.style.visibility = this.visible ? 'visible' : 'hidden';
    this.dotsBox.style.visibility = this.visible ? 'visible' : 'hidden';
  }

  // ---- turning to the next angle ---------------------------------------------
  #show(index) {
    const n = this.frames.length;
    this.index = ((index % n) + n) % n;
    this.frames.forEach((img, i) => img.classList.toggle('on', i === this.index));
    this.dots.forEach((d, i) => d.classList.toggle('on', i === this.index));
  }

  #placeDots() {
    const dock = document.querySelector('.dock');
    const h = dock ? dock.offsetHeight : 150;
    this.dotsBox.style.bottom = (h + 14) + 'px';
  }

  #bindInput() {
    const wrap = this.wrap;
    let x0 = 0;
    let y0 = 0;
    let t0 = 0;
    let lastX = 0;

    const down = (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this.dragging = true;
      x0 = e.clientX;
      y0 = e.clientY;
      lastX = e.clientX;
      t0 = performance.now();
      if (wrap.setPointerCapture && e.pointerId !== undefined) {
        try { wrap.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
      }
    };

    const move = (e) => {
      if (!this.dragging) return;
      lastX = e.clientX;
    };

    const up = (e) => {
      if (!this.dragging) return;
      this.dragging = false;
      const dx = (e.clientX === undefined ? lastX : e.clientX) - x0;
      const dy = (e.clientY === undefined ? y0 : e.clientY) - y0;
      const ms = Math.max(1, performance.now() - t0);
      // a mostly-vertical gesture is a scroll attempt, not a turn
      if (Math.abs(dy) > Math.abs(dx)) return;
      const speed = Math.abs(dx) / ms;
      if (Math.abs(dx) >= SWIPE_PX || (Math.abs(dx) >= FLICK_PX && speed >= FLICK_SPEED)) {
        this.#show(this.index + (dx < 0 ? 1 : -1));
      }
    };

    wrap.addEventListener('pointerdown', down);
    wrap.addEventListener('pointermove', move);
    wrap.addEventListener('pointerup', up);
    wrap.addEventListener('pointercancel', up);
  }
}
