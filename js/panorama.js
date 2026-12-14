// 360 office panorama. It has the same surface as AvatarStage and PortraitStage,
// so app.js can use either one. three.js is already vendored for the 3D models,
// so nothing new is added.
//
// The picture is an equirectangular 2:1 photo of the office. It goes on the
// inside of a sphere, the camera sits in the middle, and a finger drags the view
// around: a full turn left or right, a small tilt up and down.

import * as THREE from 'three';

export const PANORAMA_URL = 'assets/panorama/office-360.jpg?v=2026-12-16r1';
// The old portrait, shown only if the panorama picture cannot be loaded.
const FALLBACK_URL = 'assets/portrait/scene-office.webp?v=2026-12-14p7';

const HFOV = 84;
const MIN_PITCH = -0.61;        // about -35 degrees
const MAX_PITCH = 0.17;         // about +10 degrees: the curved ceiling stays out of frame
const DRAG_TO_TURN = Math.PI * 2;   // one screen width of dragging = one full turn
const INERTIA = 0.94;           // how quickly a throw slows down
const IDLE_BEFORE_SPIN_MS = 6000;
const AUTO_SPIN = 0.035;        // radians per second, barely moving
// where the room starts: the wall logo on the left, the agent sitting to its right
const START_YAW = 1.42;
const START_PITCH = -0.14;

export class PanoramaStage {
  constructor(canvas) {
    this.canvas = canvas;
    this.scene = null;            // no 3D scene to mount: office.js is skipped
    this.kind = 'panorama';
    window.__stage = this;   // debug hook, removed after tuning
    this.ready = false;
    this.visible = true;
    this.gender = 'female';
    this.showingShot = false;
    this.screenFocus = false;

    this.yaw = START_YAW;
    this.pitch = START_PITCH;
    this.velYaw = 0;
    this.velPitch = 0;
    this.dragging = false;
    this.lastInputAt = 0;
    this.frameId = null;

    // the page must not scroll while a finger drags the room around
    canvas.style.touchAction = 'none';

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.camera = new THREE.PerspectiveCamera(72, 1, 0.1, 200);
    this.camera.rotation.order = 'YXZ';
    this.scene3 = new THREE.Scene();

    this.#bindInput();
    this.#resize();
    window.addEventListener('resize', () => this.#resize());
    if (window.visualViewport) window.visualViewport.addEventListener('resize', () => this.#resize());
  }

  load(url = PANORAMA_URL, onProgress) {
    const texture = (src) => new Promise((resolve, reject) => {
      new THREE.TextureLoader().load(
        src,
        (tex) => resolve(tex),
        (e) => {
          if (onProgress && e && e.total) onProgress(Math.min(1, e.loaded / e.total));
        },
        () => reject(new Error('picture failed to load: ' + src))
      );
    });

    return texture(url)
      .catch(() => texture(FALLBACK_URL).then((tex) => { this.fallback = true; return tex; }))
      .then((tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        if (this.fallback) {
          // the old portrait, flat in front of the camera, rather than a blank screen
          this.flat = new THREE.Mesh(
            new THREE.PlaneGeometry(1, 1),
            new THREE.MeshBasicMaterial({ map: tex, depthTest: false })
          );
          this.flat.position.set(0, 0, -10);
          this.flatAspect = (tex.image && tex.image.width && tex.image.height)
            ? tex.image.width / tex.image.height
            : 1.5;
          this.scene3.add(this.flat);
          this.#fitFlat();
        } else {
          // The camera sits inside the sphere. The geometry is turned inside out
          // instead of using side: BackSide, because a back face shows the picture
          // mirrored and the office logo would read backwards.
          const geometry = new THREE.SphereGeometry(50, 64, 40);
          geometry.scale(-1, 1, 1);
          const material = new THREE.MeshBasicMaterial({ map: tex });
          this.sphere = new THREE.Mesh(geometry, material);
          this.scene3.add(this.sphere);
        }
        this.ready = true;
        if (onProgress) onProgress(1);
        // the idle countdown starts when the room appears, not when the page loads
        this.lastInputAt = performance.now();
        this.#start();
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
    this.canvas.style.visibility = this.visible ? 'visible' : 'hidden';
    if (this.visible) this.#start();
    else this.#stop();
  }

  // ---- looking around --------------------------------------------------------
  #bindInput() {
    const canvas = this.canvas;
    let lastX = 0;
    let lastY = 0;
    let lastT = 0;

    const down = (e) => {
      this.dragging = true;
      this.lastInputAt = performance.now();
      lastX = e.clientX;
      lastY = e.clientY;
      lastT = performance.now();
      this.velYaw = 0;
      this.velPitch = 0;
      if (canvas.setPointerCapture && e.pointerId !== undefined) {
        try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
      }
    };

    const move = (e) => {
      if (!this.dragging || this.fallback) return;
      const now = performance.now();
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      const dt = Math.max(16, now - lastT) / 1000;
      lastX = e.clientX;
      lastY = e.clientY;
      lastT = now;
      this.lastInputAt = now;

      // a full screen width of dragging turns the room once, in either direction
      const perPixel = DRAG_TO_TURN / Math.max(1, canvas.clientWidth);
      this.yaw -= dx * perPixel;
      this.pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, this.pitch + dy * perPixel * 0.6));

      // remember the throw so it keeps gliding after the finger lifts
      this.velYaw = (-dx * perPixel) / dt;
      this.velPitch = 0;
    };

    const up = () => {
      this.dragging = false;
      this.lastInputAt = performance.now();
    };

    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('pointerleave', up);
  }

  #resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    // a phone held upright is tall and narrow: the lens is set by how much of the
    // room should be visible across the screen, not by the vertical angle
    const hfov = (HFOV * Math.PI) / 180;
    this.camera.fov = (2 * Math.atan(Math.tan(hfov / 2) / this.camera.aspect) * 180) / Math.PI;
    this.camera.updateProjectionMatrix();
    this.#fitFlat();
  }

  // keep the flat portrait whole inside the view, with the app's background around it
  #fitFlat() {
    if (!this.flat) return;
    const d = 10;
    const visH = 2 * d * Math.tan((this.camera.fov * Math.PI) / 180 / 2);
    const visW = visH * this.camera.aspect;
    let h = visH;
    let w = h * this.flatAspect;
    if (w > visW) { w = visW; h = w / this.flatAspect; }
    this.flat.scale.set(w, h, 1);
  }

  #start() {
    if (this.frameId !== null || !this.ready || !this.visible) return;
    let prev = performance.now();
    const loop = (now) => {
      this.frameId = null;
      if (!this.visible) return;
      const dt = Math.min(0.05, (now - prev) / 1000);
      prev = now;

      if (!this.dragging) {
        // glide, then, after a while without a touch, drift slowly on its own
        this.yaw += this.velYaw * dt;
        this.velYaw *= Math.pow(INERTIA, dt * 60);
        if (Math.abs(this.velYaw) < 0.0005) this.velYaw = 0;
        if (now - this.lastInputAt > IDLE_BEFORE_SPIN_MS) this.yaw += AUTO_SPIN * dt;
      }

      this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
      this.renderer.render(this.scene3, this.camera);
      this.frameId = requestAnimationFrame(loop);
    };
    this.frameId = requestAnimationFrame(loop);
  }

  #stop() {
    if (this.frameId !== null) cancelAnimationFrame(this.frameId);
    this.frameId = null;
  }
}
