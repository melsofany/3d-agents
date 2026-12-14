import * as d from "three";
import { GLTFLoader as N } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder as B } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { RoomEnvironment as V } from "three/examples/jsm/environments/RoomEnvironment.js";
import { RectAreaLightUniformsLib as W } from "three/examples/jsm/lights/RectAreaLightUniformsLib.js";
const $ = [
  "sil",
  "aa",
  "aa",
  "O",
  "E",
  "E",
  "I",
  "U",
  "O",
  "aa",
  "O",
  "aa",
  "kk",
  "RR",
  "nn",
  "SS",
  "CH",
  "TH",
  "FF",
  "DD",
  "kk",
  "PP"
], j = /* @__PURE__ */ new Set([12, 14, 19, 20]), z = /* @__PURE__ */ new Set([7, 8, 10, 16]), C = /* @__PURE__ */ new Set(["PP", "FF"]), G = 80, U = 95, K = 0.7, T = 250, Y = 0.25, J = 0.78, X = 0.9;
function Z(h) {
  const e = h.map(({ id: n, ms: o }) => ({
    viseme: $[n] ?? "sil",
    ms: o,
    tongue: j.has(n),
    lipHeavy: z.has(n),
    level: 1
  })), t = (n) => e[n].viseme === "sil" || C.has(e[n].viseme);
  e.forEach((n, o) => {
    if (!n.tongue) return;
    let r = null;
    for (let i = o + 1; i < e.length && e[i].ms - n.ms <= T && !t(i); i += 1)
      if (!e[i].tongue) {
        r = i;
        break;
      }
    for (let i = o - 1; r === null && i >= 0 && n.ms - e[i].ms <= T && !t(i); i -= 1)
      e[i].tongue || (r = i);
    r !== null && (n.viseme = e[r].viseme, n.lipHeavy = e[r].lipHeavy, n.level = Y);
  });
  const s = [];
  return e.forEach((n, o) => {
    const r = e[o + 1]?.ms ?? Number.POSITIVE_INFINITY, i = s[s.length - 1];
    i && i.viseme === n.viseme && i.level === n.level ? (i.end = r, i.lipHeavy ||= n.lipHeavy) : s.push({ viseme: n.viseme, start: n.ms, end: r, lipHeavy: n.lipHeavy, level: n.level });
  }), s;
}
const P = (h) => h <= 0 ? 0 : h >= 1 ? 1 : h * h * (3 - 2 * h);
function q(h, e) {
  const t = h.lipHeavy ? U : G, s = h.start + K * (h.end - h.start);
  return e < h.start ? P((e - (h.start - t)) / t) : e <= s ? 1 : P(1 - (e - s) / t);
}
function Q(h, e) {
  const t = {};
  let s = 0, n = 0;
  const o = [];
  for (const i of h) {
    if (i.start - U > e) break;
    const a = q(i, e);
    a <= 0 || (C.has(i.viseme) ? (t[i.viseme] = Math.max(t[i.viseme] ?? 0, a * X), n = Math.max(n, a)) : (o.push([i, a]), s += a));
  }
  const r = (1 - n) / Math.max(1, s);
  for (const [i, a] of o)
    i.viseme !== "sil" && (t[i.viseme] = (t[i.viseme] ?? 0) + a * i.level * J * r);
  return t;
}
const ee = 400;
function te(h, e) {
  for (let t = h.length - 1; t >= 0; t -= 1)
    if (!(h[t].ms > e))
      return h[t].id !== 0 ? !0 : t > 0 && e - h[t].ms < ee;
  return !1;
}
const g = (...h) => h.map((e) => `h_expressions.${e}_h`), se = {
  viseme_sil: [],
  viseme_PP: g("MPB_Up", "MPB_Down"),
  viseme_FF: g("FV"),
  viseme_TH: g("TD_I"),
  viseme_DD: g("TD_I"),
  viseme_kk: g("KG"),
  viseme_CH: g("SH_CH"),
  viseme_SS: g("S"),
  viseme_nn: g("TD_I"),
  viseme_RR: g("UH_OO"),
  viseme_aa: g("AE_AA"),
  viseme_E: g("Ax_E"),
  viseme_I: g("TD_I"),
  viseme_O: g("AO_a"),
  viseme_U: g("UW_U"),
  eyeBlinkLeft: g("LeyeClose"),
  eyeBlinkRight: g("ReyeClose"),
  browInnerUp: g("LbrowUp", "RbrowUp"),
  jawOpen: g("MouthOpen"),
  mouthPucker: g("Kiss"),
  mouthFunnel: [],
  mouthRollLower: [],
  mouthClose: [],
  mouthPressLeft: [],
  mouthPressRight: []
}, ne = {
  aa: 0.52,
  E: 0.95,
  I: 0.95,
  O: 0.72,
  U: 1,
  PP: 1.1,
  FF: 1.1,
  TH: 0.75,
  DD: 0.7,
  kk: 0.7,
  nn: 0.7
}, ie = {
  mouthPucker: { U: 1.2, O: 0.77, RR: 0.83, CH: 0.58 },
  mouthFunnel: { U: 0.9, O: 1.15, RR: 0.64, CH: 1.09 },
  mouthRollLower: { U: 0.26 },
  mouthClose: { U: 0.26 }
}, oe = { mouthPressLeft: 0.35, mouthPressRight: 0.35 }, re = 0.1, ae = 160, he = 80, ce = /* @__PURE__ */ new Set(["viseme_PP", "viseme_FF", "mouthPressLeft", "mouthPressRight"]), le = ["aa", "E", "I", "O", "U", "PP", "SS", "TH", "DD", "FF", "kk", "nn", "RR", "CH", "sil"], me = { speaking: [1.8, 4.5], listening: [2.5, 6], thinking: [1.5, 4] }, x = 0.2, L = { speaking: 0, listening: 0.05, thinking: 0.15 }, fe = 700, de = 45, pe = (h, e) => h + Math.random() * (e - h), D = 0.42, ue = 0.3, ge = 0.52;
function Me(h, e, t) {
  const s = new d.Box3(), n = new d.Vector3();
  for (const a of e)
    for (const m of ["eyeBlinkLeft", "eyeBlinkRight", "jawOpen"].flatMap(t)) {
      const c = a.geometry.morphAttributes.position?.[a.morphTargetDictionary?.[m] ?? -1];
      if (c)
        for (let l = 0; l < c.count; l += 1)
          Math.abs(c.getX(l)) + Math.abs(c.getY(l)) + Math.abs(c.getZ(l)) < 1e-4 || s.expandByPoint(a.localToWorld(a.getVertexPosition(l, n)));
    }
  if (!s.isEmpty()) return s.getCenter(new d.Vector3());
  const o = h.getObjectByName("Head");
  if (o) return o.getWorldPosition(new d.Vector3()).add(new d.Vector3(0, 0.05, 0));
  const r = new d.Box3().setFromObject(h), i = r.getCenter(new d.Vector3());
  return new d.Vector3(i.x, r.max.y - D * 0.4, i.z);
}
function ye(h, e) {
  if (!(e instanceof d.MeshStandardMaterial) || e.roughnessMap || !/^[fm]\d+_(head|body)$/.test(e.name)) return e;
  const t = new d.MeshPhysicalMaterial();
  if (e instanceof d.MeshPhysicalMaterial ? t.copy(e) : d.MeshStandardMaterial.prototype.copy.call(t, e), t.metalness = 0, t.roughness = 0.82, t.specularIntensity = 0.45, e.name.endsWith("_head")) {
    const s = h, n = h.geometry.getAttribute("skinIndex"), o = h.geometry.getAttribute("skinWeight"), r = new Set(s.skeleton?.bones.flatMap((l, p) => /eye$/i.test(l.name) ? [p] : []) ?? []);
    let i = 0;
    if (n && o) {
      for (let l = 0; l < n.count; l += 1)
        for (let p = 0; p < 4; p += 1)
          if (r.has(n.getComponent(l, p)) && o.getComponent(l, p) > 0.5) {
            i += 1;
            break;
          }
    }
    const a = !!n && i > n.count / 2, m = h.geometry.morphAttributes.position?.[h.morphTargetDictionary?.eyeBlinkLeft ?? -1];
    let c = !1;
    if (m)
      for (let l = 0; l < m.count && !c; l += 1)
        c = Math.abs(m.getX(l)) + Math.abs(m.getY(l)) + Math.abs(m.getZ(l)) > 1e-4;
    t.roughness = a ? 0.22 : c ? 0.62 : 0.72, t.specularIntensity = a ? 0.6 : 0.35, t.clearcoat = a ? 0.25 : 0, t.clearcoatRoughness = 0.12, a && t.normalScale.multiplyScalar(0.2);
  }
  return t;
}
function _(h) {
  const e = /* @__PURE__ */ new Set();
  h.traverse((t) => {
    const s = t;
    if (s.isMesh) {
      e.add(s.geometry);
      for (const n of Array.isArray(s.material) ? s.material : [s.material]) {
        e.add(n);
        for (const o of Object.values(n)) o instanceof d.Texture && e.add(o);
      }
    }
  });
  for (const t of e) t.dispose();
}
class we {
  constructor(e, t) {
    this.container = e, this.getFrame = t, this.renderer = new d.WebGLRenderer({ antialias: !0, alpha: !0 }), this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)), this.renderer.toneMapping = d.ACESFilmicToneMapping, this.renderer.toneMappingExposure = 0.95, this.renderer.outputColorSpace = d.SRGBColorSpace, Object.assign(this.renderer.domElement.style, { display: "block", width: "100%", height: "100%" }), e.appendChild(this.renderer.domElement), this.pmrem = new d.PMREMGenerator(this.renderer), this.scene.environment = this.pmrem.fromScene(new V(), 0.04).texture, this.scene.environmentIntensity = 0.35, W.init(), this.scene.add(this.keyLight, this.fillLight), this.resizeObserver = new ResizeObserver(() => this.resize()), this.resizeObserver.observe(e), this.resize(), this.frame = requestAnimationFrame(this.tick);
  }
  renderer;
  scene = new d.Scene();
  camera = new d.PerspectiveCamera(22, 1, 0.1, 10);
  pmrem;
  keyLight = new d.RectAreaLight(16774120, 4, 0.8, 1.1);
  fillLight = new d.RectAreaLight(15069183, 1, 1.2, 1.5);
  resizeObserver;
  clock = new d.Clock();
  model = null;
  faceMeshes = [];
  face = null;
  morphMap = {};
  frame = 0;
  loadId = 0;
  disposed = !1;
  blinkAt = -1;
  nextBlinkAt = 2;
  brow = L.listening;
  /** Load (or replace) the avatar from a .glb URL. Resolves when it is on screen. */
  load(e, t = {}) {
    const s = ++this.loadId;
    return new Promise((n, o) => {
      new N().setMeshoptDecoder(B).load(e, (r) => {
        this.disposed || s !== this.loadId ? _(r.scene) : this.show(r.scene, e, t), n();
      }, void 0, (r) => {
        const i = r instanceof Error ? r.message : String(r);
        o(new Error(`talking-avatar: couldn't load avatar ${e} (${i}). If the browser console shows a CORS error, the avatar's server must send Access-Control-Allow-Origin for this page's origin.`));
      });
    });
  }
  show(e, t, s) {
    this.model && (this.scene.remove(this.model), _(this.model)), this.model = e, this.scene.add(e), this.faceMeshes = [];
    const n = /* @__PURE__ */ new Set(), o = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    e.traverse((i) => {
      const a = i;
      if (!a.isMesh) return;
      a.morphTargetDictionary && this.faceMeshes.push(a);
      const m = (c) => {
        const l = ye(a, c);
        return l !== c && n.add(c), l;
      };
      a.material = Array.isArray(a.material) ? a.material.map(m) : m(a.material);
      for (const c of Array.isArray(a.material) ? a.material : [a.material]) {
        c instanceof d.MeshBasicMaterial && (c.toneMapped = !1);
        const l = c instanceof d.MeshStandardMaterial ? [c.map, c.normalMap, c.roughnessMap] : c instanceof d.MeshBasicMaterial ? [c.map] : [];
        for (const p of l) p && (p.anisotropy = o);
      }
    });
    for (const i of n) i.dispose();
    const r = (i) => this.faceMeshes.some((a) => a.morphTargetDictionary?.[i] !== void 0);
    this.morphMap = { ...r("h_expressions.AE_AA_h") ? se : {}, ...s }, this.targets("viseme_aa").some(r) || console.warn(`talking-avatar: ${t} has no Oculus viseme morph targets (viseme_aa, viseme_PP, …); the mouth won't move`), e.updateMatrixWorld(!0), this.face = Me(e, this.faceMeshes, (i) => this.targets(i)), this.keyLight.position.copy(this.face).add(new d.Vector3(-0.8, 0.5, 1.2)), this.keyLight.lookAt(this.face), this.fillLight.position.copy(this.face).add(new d.Vector3(0.9, 0.15, 1)), this.fillLight.lookAt(this.face), this.frameFace();
  }
  dispose() {
    this.disposed = !0, cancelAnimationFrame(this.frame), this.resizeObserver.disconnect(), this.model && _(this.model), this.scene.environment?.dispose(), this.pmrem.dispose(), this.renderer.dispose(), this.renderer.domElement.remove();
  }
  tick = () => {
    const e = Math.min(this.clock.getDelta(), 0.05) * 1e3, { visemes: t, mode: s } = this.getFrame();
    this.applyMouth(t, e), this.applyBlinkAndBrows(s, e), this.renderer.render(this.scene, this.camera), this.frame = requestAnimationFrame(this.tick);
  };
  /** The avatar's morph target name(s) for a standard name. */
  targets(e) {
    const t = this.morphMap[e];
    return t === void 0 ? [e] : Array.isArray(t) ? t : [t];
  }
  applyMouth(e, t) {
    const s = (o, r) => {
      const i = t / (ce.has(o) ? he : ae);
      for (const a of this.targets(o))
        for (const m of this.faceMeshes) {
          const c = m.morphTargetDictionary?.[a], l = m.morphTargetInfluences;
          c === void 0 || !l || (l[c] += d.MathUtils.clamp(r - l[c], -i, i));
        }
    };
    for (const o of le) s(`viseme_${o}`, (e[o] ?? 0) * (ne[o] ?? 1));
    for (const [o, r] of Object.entries(ie))
      s(o, Math.min(1, Object.entries(r).reduce((i, [a, m]) => i + m * (e[a] ?? 0), 0)));
    for (const [o, r] of Object.entries(oe)) s(o, Math.min(1, r * (e.PP ?? 0)));
    const n = Math.max(e.aa ?? 0, e.E ?? 0, e.I ?? 0, e.O ?? 0, e.U ?? 0);
    s("jawOpen", re * n * (1 - (e.PP ?? 0)));
  }
  applyBlinkAndBrows(e, t) {
    const s = this.clock.elapsedTime;
    s >= this.nextBlinkAt && (this.blinkAt = s, this.nextBlinkAt = s + x + pe(...me[e]));
    const n = (s - this.blinkAt) / x, o = n >= 1 ? 0 : n < 0.35 ? n / 0.35 : 1 - (n - 0.35) / 0.65;
    this.setMorph("eyeBlinkLeft", o, 1), this.setMorph("eyeBlinkRight", o, 1), this.brow += (L[e] - this.brow) * (1 - Math.exp(-t / fe)), this.setMorph("browInnerUp", this.brow, 1 - Math.exp(-t / de));
  }
  setMorph(e, t, s) {
    for (const n of this.targets(e))
      for (const o of this.faceMeshes) {
        const r = o.morphTargetDictionary?.[n], i = o.morphTargetInfluences;
        r === void 0 || !i || (i[r] = d.MathUtils.lerp(i[r], t, s));
      }
  }
  frameFace() {
    if (!this.face) return;
    const { camera: e, face: t } = this, s = Math.max(D, ue / e.aspect), n = s / 2 / Math.tan(d.MathUtils.degToRad(e.fov / 2));
    e.position.set(t.x, t.y + 0.03, t.z + n), e.lookAt(t.x, t.y - (0.5 - ge) * s, t.z);
  }
  resize() {
    const { clientWidth: e, clientHeight: t } = this.container;
    !e || !t || (this.renderer.setSize(e, t, !1), this.camera.aspect = e / t, this.camera.updateProjectionMatrix(), this.frameFace());
  }
}
const ve = 12, S = 128;
class ke {
  step;
  // input samples per output sample
  half;
  // taps per side, in input samples
  kernels;
  input;
  pos;
  // next output position, in `input` samples
  constructor(e, t) {
    this.step = e / t;
    const s = 0.9 * Math.min(e, t) / 2 / e;
    this.half = Math.ceil(ve / (2 * s)), this.kernels = Array.from({ length: S }, (n, o) => {
      const r = o / S;
      return Float32Array.from({ length: 2 * this.half }, (i, a) => {
        const m = a - this.half + 1 - r, c = 2 * s * m, l = c === 0 ? 1 : Math.sin(Math.PI * c) / (Math.PI * c), p = 0.42 + 0.5 * Math.cos(Math.PI * m / this.half) + 0.08 * Math.cos(2 * Math.PI * m / this.half);
        return 2 * s * l * p;
      });
    }), this.input = new Float32Array(this.half - 1), this.pos = this.half - 1;
  }
  push(e) {
    const t = new Float32Array(this.input.length + e.length);
    t.set(this.input), t.set(e, this.input.length);
    const s = [], { half: n } = this;
    for (; ; ) {
      let r = Math.floor(this.pos), i = Math.round((this.pos - r) * S);
      if (i === S && (r += 1, i = 0), r + n >= t.length) break;
      const a = this.kernels[i];
      let m = 0;
      for (let c = 0; c < a.length; c += 1) m += a[c] * t[r - n + 1 + c];
      s.push(m), this.pos += this.step;
    }
    const o = Math.max(0, Math.floor(this.pos) - n + 1);
    return this.input = t.slice(o), this.pos -= o, Float32Array.from(s);
  }
}
function Ae(h) {
  const e = new DataView(h).getUint32(0, !0), t = JSON.parse(new TextDecoder().decode(new Uint8Array(h, 4, e))), s = {};
  for (const { name: n, shape: o, offset: r } of t.tensors)
    s[n] = new Float32Array(h, 4 + e + r * 4, o.reduce((i, a) => i * a, 1));
  return { ...t, tensors: s };
}
function Se({ SR: h, NFFT: e, N_MELS: t, FMIN: s, FMAX: n }) {
  const o = (l) => 2595 * Math.log10(1 + l / 700), r = (l) => 700 * (10 ** (l / 2595) - 1), i = (o(n) - o(s)) / (t + 1), a = Array.from({ length: t + 2 }, (l, p) => r(o(s) + i * p)), m = e / 2 + 1, c = new Float32Array(t * m);
  for (let l = 0; l < t; l += 1) {
    const [p, y, f] = [a[l], a[l + 1], a[l + 2]];
    for (let w = 0; w < m; w += 1) {
      const u = w * h / e;
      c[l * m + w] = Math.max(0, Math.min((u - p) / (y - p), (f - u) / (f - y)));
    }
  }
  return c;
}
function _e(h, e) {
  const t = h.length;
  for (let s = 1, n = 0; s < t; s += 1) {
    let o = t >> 1;
    for (; n & o; o >>= 1) n ^= o;
    n ^= o, s < n && ([h[s], h[n]] = [h[n], h[s]], [e[s], e[n]] = [e[n], e[s]]);
  }
  for (let s = 2; s <= t; s <<= 1) {
    const n = -2 * Math.PI / s, o = s / 2;
    for (let r = 0; r < t; r += s)
      for (let i = 0; i < o; i += 1) {
        const a = Math.cos(n * i), m = Math.sin(n * i), c = h[r + i + o] * a - e[r + i + o] * m, l = h[r + i + o] * m + e[r + i + o] * a;
        h[r + i + o] = h[r + i] - c, e[r + i + o] = e[r + i] - l, h[r + i] += c, e[r + i] += l;
      }
  }
}
function E(h, e, t, s, n, o, r) {
  for (let i = 0; i < s; i += 1) {
    let a = 0;
    const m = i * n * o + r;
    for (let c = 0; c < n; c += 1) a += e[m + c * o] * t[c];
    h[i] += a;
  }
}
class Ee {
  constructor(e) {
    this.m = e;
    const { WIN: t, NFFT: s, N_MELS: n, channels: o, kernel: r, dilations: i, classes: a } = e;
    this.window = Float32Array.from({ length: t }, (m, c) => 0.5 - 0.5 * Math.cos(2 * Math.PI * c / t)), this.filters = Se(e), this.frame = new Float32Array(t), this.re = new Float64Array(s), this.im = new Float64Array(s), this.mel = new Float32Array(n), this.history = i.map((m) => Array.from({ length: (r - 1) * m + 1 }, () => new Float32Array(o))), this.x = new Float32Array(o), this.y = new Float32Array(o), this.logits = new Float32Array(a);
  }
  window;
  filters;
  frame;
  // ring of the last WIN samples
  filled = 0;
  sinceHop = 0;
  re;
  im;
  mel;
  history;
  // per block: last (kernel-1)*dilation+1 inputs, zero-initialised
  x;
  y;
  logits;
  /** Feed 16 kHz samples; calls onFrame(visemeId) once per completed 10 ms frame. */
  push(e, t) {
    const { WIN: s, HOP: n } = this.m;
    for (const o of e)
      this.frame.copyWithin(0, 1), this.frame[s - 1] = o, this.filled = Math.min(s, this.filled + 1), this.sinceHop += 1, this.filled === s && this.sinceHop >= n && (this.sinceHop = 0, t(this.step()));
  }
  step() {
    const { NFFT: e, N_MELS: t, LOG_FLOOR: s, channels: n, kernel: o, dilations: r, classes: i, tensors: a } = this.m, { re: m, im: c, mel: l } = this;
    m.fill(0), c.fill(0);
    for (let u = 0; u < this.frame.length; u += 1) m[u] = this.frame[u] * this.window[u];
    _e(m, c);
    const p = e / 2 + 1;
    for (let u = 0; u < t; u += 1) {
      let A = 0;
      for (let M = 0; M < p; M += 1) A += this.filters[u * p + M] * (m[M] * m[M] + c[M] * c[M]);
      l[u] = (Math.log(A + s) - a.mean[u]) / a.std[u];
    }
    let { x: y, y: f } = this;
    y.set(a["inp.bias"]), E(y, a["inp.weight"], l, n, t, 1, 0), r.forEach((u, A) => {
      const M = this.history[A];
      M.push(M.shift()), M[M.length - 1].set(y), f.set(a[`blocks.${A}.bias`]);
      for (let v = 0; v < o; v += 1)
        E(f, a[`blocks.${A}.weight`], M[M.length - 1 - (o - 1 - v) * u], n, n, o, v);
      for (let v = 0; v < n; v += 1) f[v] = y[v] + Math.max(0, f[v]);
      [y, f] = [f, y];
    }), [this.x, this.y] = [y, f], this.logits.set(a["out.bias"]), E(this.logits, a["out.weight"], y, i, n, 1, 0);
    let w = 0;
    for (let u = 1; u < i; u += 1) this.logits[u] > this.logits[w] && (w = u);
    return w;
  }
}
const I = 2, be = 0, Re = 21;
class F {
  constructor(e, t, s, n) {
    this.model = e, this.inRate = t, this.startMs = s, this.onViseme = n, this.resampler = new ke(t, e.SR), this.stream = new Ee(e);
  }
  resampler;
  stream;
  frames = 0;
  last = -1;
  candidate = -1;
  candidateRun = 0;
  push(e) {
    this.stream.push(this.resampler.push(e), (t) => this.onFrame(t));
  }
  /** Push silence through so the last sounds (held back by the model's lookahead) are reported. */
  flush() {
    const { lookahead: e, HOP: t, WIN: s, SR: n } = this.model;
    this.push(new Float32Array(Math.ceil(((e + I) * t + s) * this.inRate / n) + 64));
  }
  onFrame(e) {
    if (this.frames += 1, this.frames <= this.model.lookahead || (this.candidateRun = e === this.candidate ? this.candidateRun + 1 : 1, this.candidate = e, e === this.last) || this.candidateRun < I && !(e === Re && this.last === be)) return;
    this.last = e;
    const { lookahead: t, HOP: s, WIN: n, SR: o } = this.model, r = this.frames - this.candidateRun;
    this.onViseme({ id: e, ms: this.startMs + ((r - t) * s + n / 2) / o * 1e3 });
  }
}
const O = "https://cdn.jsdelivr.net/npm/@interviewflowai/talking-avatar@0.3.1/dist", Oe = `${O}/viseme-model.bin`, k = "https://avatars.talking-avatar.dev", Te = {
  female: `${O}/avatars/female.glb`,
  male: `${O}/avatars/male.glb`,
  freya: `${k}/freya.glb`,
  maya: `${k}/maya.glb`,
  arjun: `${k}/arjun.glb`,
  zuri: `${k}/zuri.glb`,
  kenji: `${k}/kenji.glb`,
  sofia: `${k}/sofia.glb`,
  eleanor: `${k}/eleanor.glb`,
  omar: `${k}/omar.glb`
}, Pe = 150, xe = 50, Le = 5e3, Ie = 0.02, Fe = 1, H = "talking-avatar-capture", Ce = `
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.block = new Float32Array(1024); this.filled = 0; this.time = 0; }
  send() {
    this.port.postMessage({ time: this.time, samples: this.block.slice(0, this.filled) });
    this.filled = 0;
  }
  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input) return true;
    if (this.filled + input.length > this.block.length) this.send();
    if (this.filled === 0) this.time = currentTime;
    this.block.set(input, this.filled);
    this.filled += input.length;
    if (this.filled === this.block.length) this.send();
    return true;
  }
}
registerProcessor("${H}", Capture);
`, b = /* @__PURE__ */ new Map();
function R(h) {
  let e = b.get(h);
  return e || (e = fetch(h).then((t) => {
    if (!t.ok) throw new Error(`talking-avatar: viseme model ${h}: HTTP ${t.status}`);
    return t.arrayBuffer();
  }).then(Ae), e.catch(() => b.delete(h)), b.set(h, e)), e;
}
class Be {
  /** Resolves when the first avatar is on screen; rejects if it fails to load. */
  ready;
  renderer;
  modelUrl;
  streamDelayS;
  onError;
  context = null;
  contextReady = null;
  events = [];
  // in "heard" audio-context time, ms
  segments = null;
  stream = null;
  speech = null;
  streamToken = 0;
  speechToken = 0;
  status = "listening";
  disposed = !1;
  constructor(e) {
    this.modelUrl = e.modelUrl ?? Oe, this.streamDelayS = (e.streamDelayMs ?? Pe) / 1e3, this.onError = e.onError ?? ((t) => console.error(t)), this.renderer = new we(e.container, () => this.frameNow()), this.ready = this.setAvatar(e.avatarUrl ?? Te.female, e.morphTargets), this.ready.catch(() => {
    }), R(this.modelUrl).catch((t) => this.onError(t));
  }
  /**
   * How the avatar behaves while it isn't speaking: "listening" (default) or "thinking" (e.g. while your agent is
   * generating a reply). Speaking is detected automatically from its audio and takes priority.
   */
  setStatus(e) {
    this.status = e;
  }
  /** Swap the avatar (with its own `morphTargets`, if it needs them). Resolves when the new one is on screen. */
  setAvatar(e, t) {
    return this.renderer.load(e, t).catch((s) => {
      throw this.onError(s), s;
    });
  }
  /**
   * Lip sync a live audio stream (WebRTC, getUserMedia, captureStream…). The avatar plays it, `streamDelayMs`
   * late. Replaces any previously attached stream.
   */
  async attachStream(e) {
    if (this.detachStream(), !e.getAudioTracks().length) throw new Error("talking-avatar: the stream has no audio track");
    const t = ++this.streamToken, [s, n] = await Promise.all([this.audioContext(), R(this.modelUrl)]);
    if (t !== this.streamToken || this.disposed) return;
    const o = new Audio();
    o.muted = !0, o.srcObject = e, o.play().catch(() => {
    });
    const r = s.createMediaStreamSource(e), i = s.createDelay(Math.max(1, this.streamDelayS * 2));
    i.delayTime.value = this.streamDelayS, r.connect(i).connect(s.destination);
    const a = new AudioWorkletNode(s, H, {
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: "explicit",
      channelInterpretation: "speakers"
    });
    r.connect(a);
    const m = { source: r, delay: i, capture: a, element: o, detector: null, expectedTime: 0 };
    a.port.onmessage = ({ data: c }) => {
      if (this.stream === m)
        try {
          if (!m.detector || Math.abs(c.time - m.expectedTime) > Ie) {
            m.detector?.flush();
            const l = (c.time + this.streamDelayS) * 1e3;
            m.detector = new F(n, s.sampleRate, l, (p) => this.addEvent(p));
          }
          m.detector.push(c.samples), m.expectedTime = c.time + c.samples.length / s.sampleRate;
        } catch (l) {
          this.onError(l);
        }
    }, this.stream = m;
  }
  /** Stop playing and lip syncing the attached stream. */
  detachStream() {
    this.streamToken += 1;
    const e = this.stream;
    e && (this.stream = null, e.capture.port.onmessage = null, e.source.disconnect(), e.delay.disconnect(), e.capture.disconnect(), e.element.srcObject = null, this.events = [], this.segments = null);
  }
  /**
   * Play a clip (URL, encoded bytes or Blob, in any format the browser decodes) with lip sync. The whole clip is
   * analysed before it starts, so the mouth anticipates every sound. Resolves when it ends or is stopped.
   */
  async speak(e) {
    this.stopSpeaking();
    const t = ++this.speechToken;
    let s;
    if (typeof e == "string") {
      const f = await fetch(e);
      if (!f.ok) throw new Error(`talking-avatar: ${e}: HTTP ${f.status}`);
      s = await f.arrayBuffer();
    } else
      s = e instanceof Blob ? await e.arrayBuffer() : e.slice(0);
    const [n, o] = await Promise.all([this.audioContext(), R(this.modelUrl)]), r = await n.decodeAudioData(s), i = new Float32Array(r.length);
    for (let f = 0; f < r.numberOfChannels; f += 1) {
      const w = r.getChannelData(f);
      for (let u = 0; u < i.length; u += 1) i[u] += w[u] / r.numberOfChannels;
    }
    const a = [], m = new F(o, r.sampleRate, 0, (f) => a.push(f)), c = Math.round(r.sampleRate * Fe);
    for (let f = 0; f < i.length; f += c)
      if (m.push(i.subarray(f, f + c)), await new Promise((w) => setTimeout(w)), t !== this.speechToken || this.disposed) return;
    m.flush();
    const l = n.currentTime + xe / 1e3;
    for (const f of a) this.addEvent({ id: f.id, ms: l * 1e3 + f.ms });
    const p = n.createBufferSource();
    p.buffer = r, p.connect(n.destination);
    const y = new Promise((f) => {
      p.onended = () => f();
    });
    p.start(l), this.speech = p, await y, this.speech === p && (this.speech = null);
  }
  /** Stop any clip started with speak(). */
  stopSpeaking() {
    this.speechToken += 1;
    const e = this.speech;
    e && (this.speech = null, e.stop(), e.disconnect(), this.events = [], this.segments = null);
  }
  /** Release the renderer, audio and model references. The instance can't be used afterwards. */
  dispose() {
    this.disposed || (this.disposed = !0, this.stopSpeaking(), this.detachStream(), this.renderer.dispose(), this.context?.close());
  }
  async audioContext() {
    this.contextReady ??= (async () => {
      const t = new AudioContext({ latencyHint: "interactive" }), s = URL.createObjectURL(new Blob([Ce], { type: "text/javascript" }));
      try {
        await t.audioWorklet.addModule(s);
      } catch (n) {
        throw t.close(), n;
      } finally {
        URL.revokeObjectURL(s);
      }
      return this.context = t, t;
    })().catch((t) => {
      throw this.contextReady = null, t;
    });
    const e = await this.contextReady;
    return e.state === "suspended" && await e.resume(), e;
  }
  addEvent(e) {
    const { events: t } = this;
    let s = t.length;
    for (; s > 0 && t[s - 1].ms > e.ms; ) s -= 1;
    t.splice(s, 0, e);
    const n = this.heardMs() - Le;
    let o = 0;
    for (; o + 1 < t.length && t[o + 1].ms < n; ) o += 1;
    o && t.splice(0, o), this.segments = null;
  }
  /** The audio-context time (ms) currently coming out of the speakers. */
  heardMs() {
    const { context: e } = this;
    if (!e) return 0;
    const t = e.state === "running" ? e.getOutputTimestamp?.() : void 0;
    return t?.contextTime && t.performanceTime ? t.contextTime * 1e3 + (performance.now() - t.performanceTime) : (e.currentTime - (e.outputLatency || 0)) * 1e3;
  }
  frameNow() {
    if (!this.events.length) return { visemes: {}, mode: this.status };
    const e = this.heardMs();
    return this.segments ??= Z(this.events), { visemes: Q(this.segments, e), mode: te(this.events, e) ? "speaking" : this.status };
  }
}
export {
  Te as A,
  Oe as D,
  Be as T
};
//# sourceMappingURL=TalkingAvatar-B0KYT59e.js.map
