// The 3D stage: loads the avatar, drives idle life (breathing, blinking, gaze),
// plays one-shot reactions, and answers "which body part did he touch?".

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ExpressionController, EXPRESSION_NAMES } from './expressions.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { installSwap, retargetToBip, MIXAMO_IDLE_URL } from './avatar-swap.js?v=9';

const MODEL_URL = 'assets/models/agent-layla.glb';
// The HumanForge bodies, one per role. Each ships a Mixamo rig and ARKit shape
// names, so avatar-swap.js renames them to the Bip01_* / AK_* names the rest of
// this file reads. A roster entry the map does not name keeps the Rocketbox
// body, which needs no adapter.
const MODEL_URLS = {
  layla: 'assets/models/agents/secretary-f-01.glb',
  hala: 'assets/models/agents/analyst-f-01.glb',
  karim: 'assets/models/agents/procurement-m-01.glb',
  accountant: 'assets/models/agents/accountant-m-01.glb',
  supervisor: 'assets/models/agents/site-supervisor-m-01.glb',
  security: 'assets/models/agents/security-m-01.glb'
};
const SWAPPED_BODIES = new Set(Object.values(MODEL_URLS));
export const modelUrlFor = (id) => MODEL_URLS[id] || MODEL_URL;
const CLIPS_URL = 'assets/animations/female-clips.glb';
const CLIPS_URL_MALE = 'assets/animations/male-clips.glb';
// The clip set follows the character's gender: the same 25 clip names, so the
// code that plays them never changes. A missing set falls back to the other one,
// and if neither loads the built-in idle still plays.
const clipsUrlFor = (gender) => (gender === 'male' ? CLIPS_URL_MALE : CLIPS_URL);

// The male and female Rocketbox rigs do not share a pelvis height (0.8952m vs
// 0.9233m), so a seat height measured for one sits the other too low. The index
// that ships with the clip sets carries the real numbers.
const CLIPS_INDEX_URL = 'assets/animations/clips-index.json';
const PELVIS_REFERENCE = 0.9233;
let clipsIndexPromise = null;
function clipsIndex() {
  if (!clipsIndexPromise) {
    clipsIndexPromise = fetch(CLIPS_INDEX_URL)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return clipsIndexPromise;
}

const BLINK_L = 'AK_09_EyeBlinkLeft';
const BLINK_R = 'AK_10_EyeBlinkRight';
const SMILE = ['AK_44_MouthSmileLeft', 'AK_45_MouthSmileRight'];
const BROW_UP = ['AK_04_BrowOuterUpLeft', 'AK_05_BrowOuterUpRight'];
const BROW_DOWN = ['AK_01_BrowDownLeft', 'AK_02_BrowDownRight'];
const BROW_INNER = 'AK_03_BrowInnerUp';
const MOUTH_FROWN = ['AK_30_MouthFrownLeft', 'AK_31_MouthFrownRight'];
const MOUTH_PRESS = ['AK_36_MouthPressLeft', 'AK_37_MouthPressRight'];
const JAW = 'AK_25_JawOpen';
// The rig carries the 15 Oculus viseme shapes, AA_VI_00_Sil .. AA_VI_14_U, in
// that exact order. The classifier names map onto them one for one.
const VISEME_SHAPES = {
  viseme_sil: 'AA_VI_00_Sil',
  viseme_PP: 'AA_VI_01_PP',
  viseme_FF: 'AA_VI_02_FF',
  viseme_TH: 'AA_VI_03_TH',
  viseme_DD: 'AA_VI_04_DD',
  viseme_kk: 'AA_VI_05_KK',
  viseme_CH: 'AA_VI_06_CH',
  viseme_SS: 'AA_VI_07_SS',
  viseme_nn: 'AA_VI_08_nn',
  viseme_RR: 'AA_VI_09_RR',
  viseme_aa: 'AA_VI_10_aa',
  viseme_E: 'AA_VI_11_E',
  viseme_I: 'AA_VI_12_I',
  viseme_O: 'AA_VI_13_O',
  viseme_U: 'AA_VI_14_U'
};
// the shapes that open the jaw; the jaw follows the louder of the two sources
const OPEN_JAW = new Set(['viseme_aa', 'viseme_E', 'viseme_O']);

// The app asks for these names; the six-expression set is what the face speaks.
const EXPRESSION_ALIAS = {
  soft: 'neutral',
  neutral: 'neutral',
  happy: 'happy',
  curious: 'focus',
  focus: 'focus',
  surprised: 'surprise',
  surprise: 'surprise',
  angry: 'angry',
  agreement: 'agreement',
  apologetic: 'neutral',
  sad: 'neutral'
};
const LOOK_MORPHS = [
  ['AK_13_EyeLookInLeft', 'AK_15_EyeLookOutLeft', 'AK_17_EyeLookUpLeft', 'AK_11_EyeLookDownLeft'],
  ['AK_14_EyeLookInRight', 'AK_16_EyeLookOutRight', 'AK_18_EyeLookUpRight', 'AK_12_EyeLookDownRight']
];

// bone -> touch region
// GLTFLoader sanitises node names, so "Bip01 L Hand" arrives as "Bip01_L_Hand".
const BONE_REGIONS = [
  ['Bip01_L_Hand', 'hand'], ['Bip01_R_Hand', 'hand'],
  ['Bip01_L_UpperArm', 'arm'], ['Bip01_R_UpperArm', 'arm'],
  ['Bip01_L_Clavicle', 'shoulder'], ['Bip01_R_Clavicle', 'shoulder'],
  ['Bip01_Head', 'head'],
  ['Bip01_Spine2', 'chest'],
  ['Bip01_Spine1', 'waist'],
  ['Bip01_Spine', 'waist'],
  ['Bip01_Pelvis', 'hips'],
  ['Bip01_L_Thigh', 'leg'], ['Bip01_R_Thigh', 'leg']
];

// the sole sits a hair above the floor so it never clips into it
const GROUND_Y = 0.005;

// Build a physical skin material from the model's standard one, keeping its textures,
// skinning and morph-target flags so the animation and lip sync still work.
function skinMaterialFrom(src) {
  const m = new THREE.MeshPhysicalMaterial({
    name: src.name,
    color: src.color,
    map: src.map,
    normalMap: src.normalMap,
    normalScale: src.normalScale,
    roughnessMap: src.roughnessMap,
    aoMap: src.aoMap,
    aoMapIntensity: src.aoMapIntensity,
    emissive: src.emissive,
    emissiveMap: src.emissiveMap,
    alphaMap: src.alphaMap,
    alphaTest: src.alphaTest,
    transparent: src.transparent,
    opacity: src.opacity,
    side: src.side,
    roughness: Math.max(src.roughness ?? 0.6, 0.5),
    metalness: 0,
    specularIntensity: 0.4,
    clearcoat: 0.08,
    clearcoatRoughness: 0.45,
    envMapIntensity: 0.45,
  });
  m.skinning = src.skinning;
  m.morphTargets = src.morphTargets;
  m.morphNormals = src.morphNormals;
  m.vertexColors = src.vertexColors;
  return m;
}

const normBone = (name) => String(name || '').replace(/\s+/g, '_');

// The procedural life layer drives a few bones by role rather than by name, so it
// survives a rig swap: Rocketbox names first, then the Mixamo-style names most new
// models ship with. A rig missing a role simply gets no motion for that role.
const LIFE_BONES = {
  pelvis: ['Bip01_Pelvis', 'Hips', 'mixamorigHips', 'Pelvis', 'pelvis'],
  spine: ['Bip01_Spine1', 'Spine1', 'mixamorigSpine1', 'spine_01', 'Spine'],
  chest: ['Bip01_Spine2', 'Spine2', 'mixamorigSpine2', 'spine_02', 'Chest'],
  neck: ['Bip01_Neck', 'Neck', 'mixamorigNeck', 'neck'],
  head: ['Bip01_Head', 'Head', 'mixamorigHead', 'head'],
  armL: ['Bip01_L_UpperArm', 'LeftArm', 'mixamorigLeftArm', 'upperarm_l', 'Left_UpperArm'],
  armR: ['Bip01_R_UpperArm', 'RightArm', 'mixamorigRightArm', 'upperarm_r', 'Right_UpperArm']
};

const EXPRESSIONS = {
  neutral: {},
  smile: { [SMILE[0]]: 0.55, [SMILE[1]]: 0.55, [BROW_UP[0]]: 0.1, [BROW_UP[1]]: 0.1 },
  happy: { [SMILE[0]]: 0.8, [SMILE[1]]: 0.8, [BROW_UP[0]]: 0.2, [BROW_UP[1]]: 0.2, [BROW_INNER]: 0.15 },
  soft: { [SMILE[0]]: 0.3, [SMILE[1]]: 0.3, [BROW_INNER]: 0.1 },
  curious: { [BROW_UP[0]]: 0.35, [BROW_UP[1]]: 0.35, [BROW_INNER]: 0.2 },
  serious: { [BROW_DOWN[0]]: 0.3, [BROW_DOWN[1]]: 0.3, [MOUTH_PRESS[0]]: 0.25, [MOUTH_PRESS[1]]: 0.25 },
  apologetic: { [BROW_INNER]: 0.45, [MOUTH_FROWN[0]]: 0.2, [MOUTH_FROWN[1]]: 0.2 }
};

// scratch objects reused every frame so the render loop does not allocate
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _look = new THREE.Vector3();

function damp(current, target, lambda, dt) {
  return THREE.MathUtils.damp(current, target, lambda, dt);
}

export class AvatarStage {
  constructor(canvas) {
    this.canvas = canvas;
    this.ready = false;
    this.pointer = new THREE.Vector2(0, 0);
    this.pointerTarget = new THREE.Vector2(0, 0);
    this.clock = new THREE.Clock();
    this.morphMap = new Map();
    this.morphState = new Map();
    this.morphTargets = new Map();
    this.blink = { next: 1.5, phase: 0, t: 0 };
    // eyes need a life of their own: a gaze that only follows a finger freezes
    // into a doll stare the moment nobody touches the screen
    this.gaze = { x: 0, y: 0, tx: 0, ty: 0, next: 0, movedAt: -1e9 };
    this.lipLevel = 0;
    this.lipTarget = 0;
    this.gesture = { tilt: 0, yaw: 0, lean: 0, shake: 0, target: { tilt: 0, yaw: 0, lean: 0, shake: 0 }, until: 0 };
    this.baseName = 'idle_breathe';
    this.oneShot = null;
    this.rootOffset = new THREE.Vector3();
    this.rootTarget = new THREE.Vector3();
    // Where she belongs when nothing else is happening: the room sets this to the
    // spot behind her desk, so she never idles in the middle of the floor.
    this.home = { x: 0, z: 0 };
    this.rootYaw = 0;
    this.rootYawTarget = 0;
    this.regions = new Map();
    this.feetBones = [];
    this.pickMeshes = [];
    this.microSmile = 0;
    this.microSmileTarget = 0;
    this.nextMicroSmileAt = 0;
    this.inView = true;
    this.frameId = null;
    this.#initRenderer();
  }

  #initRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance'
    });
    // Keep the sharper cap on normal devices and lower fill cost on constrained phones.
    const lowPower = (navigator.deviceMemory && navigator.deviceMemory <= 4) || navigator.connection?.saveData;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowPower ? 1.2 : 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    // soft shadows from the key light: the figure now casts a real shadow on the floor and walls
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(34, 1, 0.05, 30);

    // Ground-truth ambient occlusion. Without it the room has no contact shading at
    // all and every prop looks pasted on the floor. OutputPass does the tone map and
    // the colour conversion that renderer.render used to do.
    this.gtaoAllowed = !lowPower;
    try {
      if (!this.gtaoAllowed) throw new Error('constrained device: skipping ambient occlusion');
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.gtao = new GTAOPass(this.scene, this.camera, 1, 1);
      this.gtao.output = GTAOPass.OUTPUT.Default;
      this.gtao.blendIntensity = 0.85;
      this.gtao.updateGtaoMaterial({
        radius: 0.30, distanceExponent: 1.0, thickness: 0.6, scale: 1.0,
        samples: 12, distanceFallOff: 1.0, screenSpaceRadius: false
      });
      this.gtao.updatePdMaterial({
        lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4,
        radiusExponent: 1, rings: 2, samples: 12
      });
      this.composer.addPass(this.gtao);
      this.composer.addPass(new OutputPass());
    } catch (e) {
      console.warn('[gtao] falling back to the plain renderer', e);
      this.composer = null;
      this.gtao = null;
    }

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const hemi = new THREE.HemisphereLight(0xe8efff, 0x25202a, 0.88);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffe8d2, 2.4);
    key.position.set(1.2, 3.3, 2.7);
    key.castShadow = true;
    const shadowSize = lowPower ? 512 : 1024;
    key.shadow.mapSize.set(shadowSize, shadowSize);
    key.shadow.camera.left = -1.2;
    key.shadow.camera.right = 1.2;
    key.shadow.camera.top = 2.2;
    key.shadow.camera.bottom = -0.2;
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 10;
    key.shadow.bias = -0.0008;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 4;
    key.target.position.set(0, 0.9, 0);
    this.scene.add(key.target);
    this.scene.add(key);
    this.keyLight = key;

    // no separate fill light: the hemisphere + environment already lift the shadow side,
    // and one fewer directional light is a cheaper fragment shader on every phone

    const rim = new THREE.DirectionalLight(0xc9dcff, 2.2);
    rim.position.set(-0.6, 2.6, -2.6);
    this.scene.add(rim);

    this.#addContactShadow();
    this.#buildOffice();
    this.#resize();
    window.addEventListener('resize', () => this.#resize());
    if (window.visualViewport) window.visualViewport.addEventListener('resize', () => this.#resize());
    document.addEventListener('visibilitychange', () => this.#syncLoop());
  }


  // A painted dusk skyline for the window, so the room reads as a real place.
  #windowTexture() {
    if (this._winTex) return this._winTex;
    const c = document.createElement('canvas');
    c.width = 512; c.height = 340;
    const ctx = c.getContext('2d');
    const sky = ctx.createLinearGradient(0, 0, 0, 340);
    sky.addColorStop(0, '#243a5e');
    sky.addColorStop(0.45, '#3f5f8f');
    sky.addColorStop(0.75, '#8fa7c4');
    sky.addColorStop(1, '#c9b79a');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 512, 340);

    // sun glow low on the horizon
    const glow = ctx.createRadialGradient(370, 250, 10, 370, 250, 190);
    glow.addColorStop(0, 'rgba(255, 214, 160, .55)');
    glow.addColorStop(1, 'rgba(255, 214, 160, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 512, 340);

    // distant buildings
    let x = 0;
    let seed = 7;
    const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    while (x < 512) {
      const w = 26 + rnd() * 44;
      const h = 40 + rnd() * 120;
      ctx.fillStyle = 'rgba(22, 32, 48, .82)';
      ctx.fillRect(x, 340 - h, w, h);
      ctx.fillStyle = 'rgba(255, 226, 170, .35)';
      for (let wy = 340 - h + 10; wy < 330; wy += 16) {
        for (let wx = x + 6; wx < x + w - 6; wx += 12) {
          if (rnd() > 0.55) ctx.fillRect(wx, wy, 4, 6);
        }
      }
      x += w + 6 + rnd() * 14;
    }
    this._winTex = new THREE.CanvasTexture(c);
    this._winTex.colorSpace = THREE.SRGBColorSpace;
    return this._winTex;
  }

  // A simple office so the agent stands somewhere real: floor, wall, window,
  // desk, chair, lamp and a plant. All built from primitives, no downloads.

  // Procedural surface textures, drawn once on a canvas: wood planks, plaster and woven fabric.
  // They give the room the fine variation real surfaces have, which flat colour never does.
  #surfaceTexture(kind, w = 512, h = 512) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    let seed = kind.length * 9301 + 49297;
    const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
    if (kind === 'wood') {
      g.fillStyle = '#6b5240'; g.fillRect(0, 0, w, h);
      const plank = h / 4;
      for (let p = 0; p < 4; p++) {
        const base = 92 + rnd() * 26;
        g.fillStyle = `rgb(${base + 10},${base - 14},${base - 34})`;
        g.fillRect(0, p * plank, w, plank);
        for (let i = 0; i < 90; i++) {
          const y = p * plank + rnd() * plank;
          g.strokeStyle = `rgba(40,25,15,${0.05 + rnd() * 0.12})`;
          g.lineWidth = 0.6 + rnd() * 1.6;
          g.beginPath();
          g.moveTo(0, y);
          for (let x = 0; x <= w; x += 32) g.lineTo(x, y + Math.sin(x * 0.02 + i) * (1 + rnd() * 2.5));
          g.stroke();
        }
        g.fillStyle = 'rgba(20,12,8,0.7)';
        g.fillRect(0, p * plank, w, 2);
      }
    } else if (kind === 'plaster') {
      g.fillStyle = '#8a8f9b'; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 9000; i++) {
        const v = 110 + rnd() * 40;
        g.fillStyle = `rgba(${v},${v},${v + 6},${0.12 + rnd() * 0.12})`;
        g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2, 1 + rnd() * 2);
      }
    } else { // fabric weave
      g.fillStyle = '#4a5160'; g.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += 3) for (let x = 0; x < w; x += 3) {
        const v = 30 + rnd() * 26;
        g.fillStyle = `rgba(${v},${v + 4},${v + 12},0.5)`;
        g.fillRect(x, y, 3, 1.4 + rnd());
        g.fillStyle = `rgba(${v + 14},${v + 18},${v + 26},0.25)`;
        g.fillRect(x, y + 1, 1.4 + rnd(), 3);
      }
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    return t;
  }

  #buildOffice() {
    const room = new THREE.Group();

    const floorTex = this.#surfaceTexture('wood', 1024, 1024);
    floorTex.repeat.set(3, 3);
    const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, color: 0x6c5846, roughness: 0.6, metalness: 0 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0;
    room.add(floor);

    const wallTex = this.#surfaceTexture('plaster', 512, 512);
    wallTex.repeat.set(3, 2);
    const wallMat = new THREE.MeshStandardMaterial({ map: wallTex, color: 0x4a5160, roughness: 0.95, metalness: 0 });
    const back = new THREE.Mesh(new THREE.PlaneGeometry(9, 4.2), wallMat);
    back.position.set(0, 2.1, -2.1);
    room.add(back);

    // window with a soft sky glow
    const winMat = new THREE.MeshStandardMaterial({
      map: this.#windowTexture(),
      emissive: 0xffffff,
      emissiveMap: this.#windowTexture(),
      emissiveIntensity: 0.55,
      roughness: 1,
      metalness: 0
    });
    const win = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 1.25), winMat);
    win.position.set(-1.55, 1.85, -2.06);
    room.add(win);

    const frameMat = new THREE.MeshStandardMaterial({ color: 0x2b3240, roughness: 0.7, metalness: 0.2 });
    const frameTop = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.07, 0.09), frameMat);
    frameTop.position.set(-1.55, 2.51, -2.04);
    const frameBottom = frameTop.clone(); frameBottom.position.y = 1.19;
    const frameSideL = new THREE.Mesh(new THREE.BoxGeometry(0.07, 1.36, 0.09), frameMat);
    frameSideL.position.set(-2.57, 1.85, -2.04);
    const frameSideR = frameSideL.clone(); frameSideR.position.x = -0.53;
    const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.3, 0.07), frameMat);
    mullion.position.set(-1.55, 1.85, -2.03);
    room.add(frameTop, frameBottom, frameSideL, frameSideR, mullion);

    // desk
    const woodTex = this.#surfaceTexture('wood', 512, 512);
    const woodMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.45, metalness: 0.02 });
    const deskTop = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.06, 0.66), woodMat);
    deskTop.position.set(-0.80, 0.74, -0.95);
    room.add(deskTop);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x20242c, roughness: 0.6, metalness: 0.3 });
    [[-1.50, -1.24], [-0.12, -1.24], [-1.50, -0.68], [-0.12, -0.68]].forEach(([x, z]) => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.72, 0.05), legMat);
      leg.position.set(x, 0.36, z);
      room.add(leg);
    });

    // monitor on the desk: a real screen that shows what the agent is doing
    const monW = 0.92, monH = 0.55;
    const monGroup = new THREE.Group();
    monGroup.position.set(-0.52, 0.77, -0.80);
    monGroup.rotation.y = 0.40;
    const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.13, 0.02, 18), new THREE.MeshStandardMaterial({ color: 0x1b2029, roughness: 0.6, metalness: 0.4 }));
    stand.position.y = 0.01;
    const pole = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.14, 0.03), new THREE.MeshStandardMaterial({ color: 0x232a35, roughness: 0.6, metalness: 0.4 }));
    pole.position.set(0, 0.08, -0.03);
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(monW + 0.05, monH + 0.05, 0.025), new THREE.MeshStandardMaterial({ color: 0x0b0e13, roughness: 0.55, metalness: 0.35 }));
    bezel.position.set(0, 0.15 + monH / 2, 0);

    this.screenCanvas = document.createElement('canvas');
    this.screenCanvas.width = 1024;
    this.screenCanvas.height = 640;
    this.screenCtx = this.screenCanvas.getContext('2d');
    this.screenTexture = new THREE.CanvasTexture(this.screenCanvas);
    this.screenTexture.colorSpace = THREE.SRGBColorSpace;
    this.screenTexture.anisotropy = 8;
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(monW, monH),
      new THREE.MeshBasicMaterial({ map: this.screenTexture, toneMapped: false })
    );
    screen.position.set(0, 0.15 + monH / 2, 0.014);
    this.screenMesh = screen;
    monGroup.add(stand, pole, bezel, screen);
    room.add(monGroup);
    this.monitor = monGroup;
    this.#drawScreen({ status: 'ready', title: '', detail: '', progress: 0 });
    this.#redrawWhenFontsReady();

    // chair: a rounded upholstered seat and back on a five-star base, not stacked boxes
    const chairMat = new THREE.MeshStandardMaterial({ map: this.#surfaceTexture('fabric', 256, 256), roughness: 0.88, metalness: 0.02 });
    const chair = new THREE.Group();
    chair.position.set(-1.7, 0, -0.85);
    chair.rotation.y = 0.12;
    const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.23, 0.07, 28), chairMat);
    seat.position.y = 0.47;
    const chairBack = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.34, 6, 16), chairMat);
    chairBack.scale.set(1, 1, 0.22);
    chairBack.position.set(0, 0.84, -0.23);
    chairBack.rotation.x = -0.12;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.36, 12), legMat);
    post.position.y = 0.26;
    chair.add(seat, chairBack, post);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.26, 8), legMat);
      arm.rotation.z = Math.PI / 2;
      arm.rotation.y = -a;
      arm.position.set(Math.cos(a) * 0.13, 0.05, Math.sin(a) * 0.13);
      const wheel = new THREE.Mesh(new THREE.SphereGeometry(0.03, 10, 8), new THREE.MeshStandardMaterial({ color: 0x111418, roughness: 0.5 }));
      wheel.position.set(Math.cos(a) * 0.26, 0.03, Math.sin(a) * 0.26);
      chair.add(arm, wheel);
    }
    room.add(chair);

    // desk lamp with warm glow
    const lampArm = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.42, 8), legMat);
    lampArm.position.set(-1.42, 0.96, -1.12);
    lampArm.rotation.z = 0.25;
    const shade = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.13, 14, 1, true), new THREE.MeshStandardMaterial({ color: 0x2b2f38, roughness: 0.6, metalness: 0.3, side: THREE.DoubleSide }));
    shade.position.set(-1.34, 1.14, -1.12);
    shade.rotation.z = -0.35;
    room.add(lampArm, shade);

    const lampLight = new THREE.PointLight(0xffd9a8, 6.5, 3.2, 2);
    lampLight.position.set(-1.34, 1.08, -1.10);
    room.add(lampLight);

    // plant
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.1, 0.22, 12), new THREE.MeshStandardMaterial({ color: 0x3a2f28, roughness: 0.9 }));
    pot.position.set(1.35, 0.11, -1.55);
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x376b4c, roughness: 0.82 });
    const plant = new THREE.Group();
    plant.position.set(1.35, 0.2, -1.55);
    room.add(pot, plant);
    const foliage = new THREE.InstancedMesh(new THREE.SphereGeometry(0.13, 12, 10), leafMat, 8);
    const leafPose = new THREE.Object3D();
    for (let i = 0; i < 7; i++) {
      const angle = i * (Math.PI * 2 / 7);
      leafPose.position.set(Math.cos(angle) * 0.14, 0.28 + (i % 3) * 0.08, Math.sin(angle) * 0.12);
      leafPose.rotation.set(Math.sin(angle) * 0.32, 0, -Math.cos(angle) * 0.42);
      leafPose.scale.set(0.55, 1.7, 0.42);
      leafPose.updateMatrix();
      foliage.setMatrixAt(i, leafPose.matrix);
    }
    leafPose.position.set(0, 0.42, 0);
    leafPose.rotation.set(0, 0, 0);
    leafPose.scale.set(0.75, 1.55, 0.65);
    leafPose.updateMatrix();
    foliage.setMatrixAt(7, leafPose.matrix);
    foliage.instanceMatrix.needsUpdate = true;
    plant.add(foliage);

    // rug to ground the composition
    const rug = new THREE.Mesh(new THREE.CircleGeometry(1.1, 40), new THREE.MeshStandardMaterial({ map: this.#surfaceTexture('fabric', 512, 512), color: 0x6a4f48, roughness: 0.98 }));
    rug.rotation.x = -Math.PI / 2;
    rug.position.set(0, 0.002, -0.3);
    room.add(rug);

    // a floating shelf with a few objects
    const decorPose = new THREE.Object3D();
    const shelfMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.5, metalness: 0.02 });
    const shelves = new THREE.InstancedMesh(new THREE.BoxGeometry(1.45, 0.045, 0.24), shelfMat, 2);
    [1.16, 1.78].forEach((y, i) => {
      decorPose.position.set(2.05, y, -1.93);
      decorPose.rotation.set(0, 0, 0);
      decorPose.scale.set(1, 1, 1);
      decorPose.updateMatrix();
      shelves.setMatrixAt(i, decorPose.matrix);
    });
    shelves.instanceMatrix.needsUpdate = true;
    room.add(shelves);
    const brackets = new THREE.InstancedMesh(new THREE.BoxGeometry(0.035, 0.18, 0.035), legMat, 4);
    let bracketIndex = 0;
    for (const y of [1.16, 1.78]) {
      for (const x of [1.42, 2.67]) {
        decorPose.position.set(x, y - 0.1, -1.92);
        decorPose.updateMatrix();
        brackets.setMatrixAt(bracketIndex++, decorPose.matrix);
      }
    }
    brackets.instanceMatrix.needsUpdate = true;
    room.add(brackets);
    const bookColors = [0x415366, 0x71584a, 0x334b48, 0x786844, 0x4b4962, 0x81615a];
    const books = new THREE.InstancedMesh(new THREE.BoxGeometry(0.09, 0.42, 0.16), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86 }), bookColors.length);
    bookColors.forEach((color, i) => {
      decorPose.position.set(1.55 + i * 0.12, 1.35 + (i % 3) * 0.02, -1.96);
      decorPose.scale.set(1, (0.34 + (i % 3) * 0.045) / 0.42, 1);
      decorPose.updateMatrix();
      books.setMatrixAt(i, decorPose.matrix);
      books.setColorAt(i, new THREE.Color(color));
    });
    books.instanceMatrix.needsUpdate = true;
    if (books.instanceColor) books.instanceColor.needsUpdate = true;
    room.add(books);
    const shelfPlantPot = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.075, 0.16, 12), new THREE.MeshStandardMaterial({ color: 0xa56f52, roughness: 0.82 }));
    shelfPlantPot.position.set(2.48, 1.28, -1.96);
    const shelfPlant = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), leafMat);
    shelfPlant.position.set(2.48, 1.44, -1.96);
    shelfPlant.scale.set(1, 1.25, 0.8);
    room.add(shelfPlantPot, shelfPlant);

    // Keyboard, notebook and cup complement the live task monitor already in the scene.
    const keyboard = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.018, 0.12), new THREE.MeshStandardMaterial({ color: 0x252c35, roughness: 0.62, metalness: 0.12 }));
    keyboard.position.set(-0.67, 0.79, -0.70);
    const notebook = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.025, 0.19), new THREE.MeshStandardMaterial({ color: 0x9a765a, roughness: 0.8 }));
    notebook.position.set(-0.35, 0.79, -1.08);
    notebook.rotation.y = -0.16;
    const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.055, 0.12, 16), new THREE.MeshStandardMaterial({ color: 0xd0c3ad, roughness: 0.3, metalness: 0.02 }));
    mug.position.set(-0.38, 0.84, -0.60);
    const mugCoffee = new THREE.Mesh(new THREE.CircleGeometry(0.052, 16), new THREE.MeshStandardMaterial({ color: 0x302018, roughness: 0.2 }));
    mugCoffee.rotation.x = -Math.PI / 2;
    mugCoffee.position.set(-0.38, 0.902, -0.60);
    room.add(keyboard, notebook, mug, mugCoffee);

    this.office = room;
    this.scene.add(room);
  }

  #addContactShadow() {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(0,0,0,0.55)');
    g.addColorStop(0.45, 'rgba(0,0,0,0.28)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(c);
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.9 });
    this.shadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    this.shadowMesh.rotation.x = -Math.PI / 2;
    this.scene.add(this.shadowMesh);
  }

  #resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    if (this.composer) this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.#frame();
  }

  /** Re-frame after the room moves the figure to its standing spot. */
  reframe() { if (this.ready) this.#frame(); }

  #frame() {
    if (!this.height) return;
    const h = this.height;
    const vFov = (this.camera.fov * Math.PI) / 180;
    const dV = (h * 0.98) / Math.tan(vFov / 2);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect);
    const dH = (h * 0.20) / Math.tan(hFov / 2);
    // The pack body stands 30cm closer to the desk than the old one, so it projects
    // ~11% larger; the camera sits back that much so it fills the same part of the
    // frame it used to (measured head-to-toe 171px against the old body's 175px).
    const dist = Math.max(dV, dH) * (this.swappedBody ? 1.134 : 1);
    // Back to main's framing: the pack body is normalised to the old body's real 1.72m,
    // so it needs no camera compensation of its own.
    this.camera.position.set(0, h * 0.50, dist);
    this.camera.lookAt(this.#lookX(), h * 0.47, 0);
    this.baseDist = dist;
  }

  #loader() {
    const l = new GLTFLoader();
    l.setMeshoptDecoder(MeshoptDecoder);
    return l;
  }

  #resetAvatar() {
    if (this.avatar) {
      this.scene.remove(this.avatar);
      this.avatar.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) {
            // dispose every texture slot, not only .map: normal/roughness/opacity leaked per agent switch
            for (const key of Object.keys(m)) {
              if (m[key] && m[key].isTexture) m[key].dispose();
            }
            m.dispose();
          }
        }
      });
      this.avatar = null;
    }
    if (this.mixer) { this.mixer.stopAllAction(); this.mixer = null; }
    this.baseAction = null;
    this.oneShot = null;
    this.morphMap.clear();
    this.morphState.clear();
    this.morphTargets.clear();
    this.regions.clear();
    this.pickMeshes = [];
    this.feetBones = [];
    this.restQ = new Map();
    this.ready = false;
  }

  async load(url = MODEL_URL, onProgress) {
    this.modelUrl = url;   // so a wrong body in a room is one line away from being seen
    this.swappedBody = SWAPPED_BODIES.has(url);
    const loader = this.#loader();
    this.#resetAvatar();

    const gltf = await loader.loadAsync(url, (e) => {
      if (onProgress && e.total) onProgress(Math.min(0.99, e.loaded / e.total));
    });

    // Before anything reads a bone or a shape name: the pack bodies arrive with
    // Mixamo bone names and ARKit morph names. The Rocketbox body is already
    // spelled the way this file expects and is left untouched.
    if (SWAPPED_BODIES.has(url)) {
      installSwap(gltf.scene);
      // The pack body's shoes atlas is brown leather on pale socks, which reads as
      // sports socks under office clothes. One tint on that single mesh darkens the
      // socks and the shoe together, the way the old body's dark shoes and socks read.
      gltf.scene.traverse((o) => {
        if (!o.isSkinnedMesh || !/^clothes-shoes/i.test(o.name || '')) return;
        o.material = o.material.clone();
        o.material.color.setHex(0x3a3a42);
        o.material.needsUpdate = true;
      });
    }
    // The bones' rest rotations, taken before anything poses the rig: the retargeted
    // idle is expressed relative to its own rest pose and needs this frame to land in.
    this.restQ = new Map();
    if (SWAPPED_BODIES.has(url)) gltf.scene.traverse((o) => { if (o.isBone) this.restQ.set(o.name, o.quaternion.clone()); });

    this.avatar = gltf.scene;
    this.avatar.traverse((o) => {
      if (o.isMesh || o.isSkinnedMesh) {
        o.frustumCulled = false;
        if (o.material) {
          o.material.envMapIntensity = 0.72;
          if (o.material.map) o.material.map.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
          // skin: a physical material gives a faint oily sheen (clearcoat) and a softer
          // specular, which reads as skin rather than plastic
          if (/skin|body|head|face|arm|leg|hand|foot/i.test(o.material.name || '') && o.material.isMeshStandardMaterial && !o.material.isMeshPhysicalMaterial) {
            o.material = skinMaterialFrom(o.material);
          }
          o.castShadow = true;
          o.receiveShadow = true;
        }
        if (o.morphTargetDictionary) {
          for (const [name, index] of Object.entries(o.morphTargetDictionary)) {
            if (!this.morphMap.has(name)) this.morphMap.set(name, []);
            this.morphMap.get(name).push({ mesh: o, index });
            this.morphState.set(name, 0);
          }
        }
        if (o.isSkinnedMesh && o.material && /body|head/i.test(o.material.name || '')) {
          this.pickMeshes.push(o);
        }
      }
      if (o.isBone) this.regions.set(normBone(o.name), o);
    });
    if (!this.pickMeshes.length) {
      this.avatar.traverse(o => { if (o.isSkinnedMesh) this.pickMeshes.push(o); });
    }

    this.scene.add(this.avatar);
    this.scene.traverse((o) => { if (o.isMesh && !o.userData.isShadowDisc && o.material && !o.material.transparent) o.receiveShadow = true; });

    // settle the idle pose first so the feet, not the bind pose, sit on the floor
    if (this.clips && this.clips[this.baseName]) {
      const settle = new THREE.AnimationMixer(this.avatar);
      const a = settle.clipAction(this.clips[this.baseName]);
      a.play();
      settle.update(0.7);
      a.stop();
    }

    // Normalise the unit space first: a rigged model exported in centimetres would
    // otherwise measure 172 units tall and swamp the camera. This brings any model
    // to a 1.72m figure, so the framing below holds for every character.
    const pre = new THREE.Box3().setFromObject(this.avatar);
    const preY = pre.getSize(new THREE.Vector3()).y;
    if (preY > 0) {
      const k = 1.72 / preY;
      if (Math.abs(k - 1) > 0.02) this.avatar.scale.multiplyScalar(k);
    }

    // measure the figure for framing; the feet are planted every frame in #update
    const box = new THREE.Box3().setFromObject(this.avatar);
    const size = box.getSize(new THREE.Vector3());
    this.height = size.y;
    this.avatar.position.y -= box.min.y;
    this.feetBones = ['Bip01_L_Toe0', 'Bip01_R_Toe0', 'Bip01_L_Foot', 'Bip01_R_Foot']
      .map(n => this.regions.get(n)).filter(Boolean);
    this.shadowMesh.scale.setScalar(this.height * 0.5);
    this.shadowMesh.position.y = 0.016;
    this.#frame();

    // bones
    this.bones = {};
    for (const key of ['Bip01_Head', 'Bip01_Neck', 'Bip01_Spine2', 'Bip01_Spine1', 'Bip01_Spine', 'Bip01_Pelvis', 'Bip01_L_Clavicle', 'Bip01_R_Clavicle']) {
      this.bones[key] = this.avatar.getObjectByName(key) || null;
    }
    for (const b of Object.values(this.bones)) {
      if (b) b.userData.rest = b.quaternion.clone();
    }

    // Expressions ride on the same morph weights the visemes use, but the jaw is
    // left to the lip-sync layer, so 'surprise' cannot fight it.
    this.face = new ExpressionController({
      setMorph: (n, v) => this.morphTargets.set(n, v),
      skip: ['AK_25_JawOpen'],
      fade: 0.22
    });

    // animation set (loaded once, reused across avatars)
    this.mixer = new THREE.AnimationMixer(this.avatar);
    // The clip sets are authored for the Rocketbox rig. Measured in the browser on
    // the real GLB, binding them to a swapped body folds the character into a ball,
    // both idle and idle_breathe. A swapped body therefore plays no clip and lives
    // on the procedural layer alone, which drives bones by role.
    // A swapped body plays a Mixamo idle retargeted onto its bones. It is the only
    // thing that stands the figure up: the pack ships posed, not in a bind pose.
    const wantClips = SWAPPED_BODIES.has(url) ? MIXAMO_IDLE_URL : clipsUrlFor(this.gender);
    if (!wantClips) {
      this.clips = {};
      this.clipsKey = null;
      this.baseAction = null;
    }
    this.clipsAreRetargeted = wantClips === MIXAMO_IDLE_URL;
    if (wantClips && (!this.clips || this.clipsKey !== wantClips)) {
      try {
        let clipGltf = null;
        try {
          clipGltf = await loader.loadAsync(wantClips);
        } catch (e) {
          if (wantClips !== CLIPS_URL) {
            console.warn('no clip set for this gender, using the default one', e);
            clipGltf = await loader.loadAsync(CLIPS_URL);
          } else {
            throw e;
          }
        }
        this.clipsKey = wantClips;
        try {
          const idx = await clipsIndex();
          const sk = idx && idx.skeletons && idx.skeletons[this.gender === 'male' ? 'male' : 'female'];
          this.restPelvisHeight = (sk && sk.restPelvisHeight) || null;
        } catch (e) {
          this.restPelvisHeight = null;
        }
        this.clips = {};
        const available = new Set();
        this.avatar.traverse(o => available.add(o.name));
        for (const raw of clipGltf.animations) {
          const clip = this.clipsAreRetargeted ? retargetToBip(raw, (n) => (this.restQ || new Map()).get(n)) : raw;
          if (!clip) continue;
          // keep only clips whose tracks actually bind to this skeleton
          const usable = clip.tracks.filter(t => available.has(t.name.split('.')[0]));
          if (usable.length < clip.tracks.length * 0.5) continue;
          this.clips[clip.name] = clip;
        }
      } catch (e) {
        console.warn('clips failed to load', e);
        this.clips = {};
      }
    }

    if (this.clips[this.baseName]) {
      this.baseAction = this.mixer.clipAction(this.clips[this.baseName]);
      this.baseAction.play();
    } else if (this.clips.idle) {
      this.baseAction = this.mixer.clipAction(this.clips.idle);
      this.baseAction.play();
    }

    // A retargeted idle changes the figure's shape: the pack loads bent over, and the
    // idle stands it up. Measure on the bones, not on the box (a skinned mesh keeps
    // its rest-pose bounds), and put the soles on the floor from the posed feet.
    if (this.clipsAreRetargeted && this.baseAction) {
      this.mixer.update(0);
      this.avatar.updateMatrixWorld(true);
      const boneY = (b) => (b ? b.matrixWorld.elements[13] : NaN);
      const feet = ['Bip01_L_Toe0', 'Bip01_R_Toe0', 'Bip01_L_Foot', 'Bip01_R_Foot']
        .map(n => this.regions.get(n)).filter(Boolean);
      let lowest = Infinity;
      for (const b of feet) lowest = Math.min(lowest, boneY(b));
      const headY = boneY(this.regions.get('Bip01_Head'));
      if (Number.isFinite(lowest)) this.avatar.position.y -= (lowest - GROUND_Y);
      if (Number.isFinite(headY) && Number.isFinite(lowest) && headY > lowest) {
        // the head bone sits just under the crown; 1.08 puts the top of the head back
        this.height = (headY - lowest) * 1.08;
        // the first normalisation was measured on the pack's bent pose, which is
        // shorter than a standing figure, so the standing height sets the scale
        // 1.72 is the height the old Rocketbox body really is, and the framing maths is
        // built on it. The pack body is normalised to that real height rather than to a
        // number picked to match an old screenshot: at 1.72 her legs clear the desk.
        const k = 1.72 / this.height;
        if (Math.abs(k - 1) > 0.05) {
          this.avatar.scale.multiplyScalar(k);
          this.avatar.updateMatrixWorld(true);
          let l2 = Infinity;
          for (const b of feet) l2 = Math.min(l2, boneY(b));
          if (Number.isFinite(l2)) this.avatar.position.y -= (l2 - GROUND_Y);
          this.height = 1.72;
        }
      }
      this.feetBones = feet;
      this.shadowMesh.scale.setScalar((this.height || 1.72) * 0.5);
      this.#frame();
    }

    this.mixer.addEventListener('finished', () => this.#endOneShot());

    this.ready = true;
    if (onProgress) onProgress(1);
    this.#syncLoop();
    return this;
  }

  get clipNames() { return Object.keys(this.clips || {}); }

  /** One-shot animation with a soft return to the idle loop. */
  playOnce(name, { fade = 0.45 } = {}) {
    if (!this.mixer || !this.clips || !this.clips[name]) return false;
    if (this.oneShot) {
      this.oneShot.fadeOut(0.3);
    }
    const action = this.mixer.clipAction(this.clips[name]);
    action.reset();
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.fadeIn(fade).play();
    if (this.baseAction) this.baseAction.fadeOut(fade);
    this.oneShot = action;
    this.oneShotUntil = performance.now() + this.clips[name].duration * 1000 + 120;
    return true;
  }

  #endOneShot() {
    if (!this.oneShot) return;
    const done = this.oneShot;
    done.fadeOut(0.5);
    // release the clamped last frame, otherwise its pose keeps bleeding in
    setTimeout(() => { try { done.stop(); } catch (e) { /* already stopped */ } }, 600);
    this.oneShot = null;
    if (this.baseAction) {
      this.baseAction.reset().fadeIn(0.55).play();
    }
    this.nextAmbient = performance.now() + 7000 + Math.random() * 6000;
  }

  /** Crossfade the looping base animation. */
  #crossBase(name) {
    if (!this.mixer || !this.clips || !this.clips[name]) return;
    const next = this.mixer.clipAction(this.clips[name]);
    if (next === this.baseAction) return;
    next.reset().setLoop(THREE.LoopRepeat, Infinity).fadeIn(0.35).play();
    if (this.baseAction) this.baseAction.fadeOut(0.35);
    this.baseAction = next;
  }

  setExpression(name) {
    const mapped = EXPRESSION_ALIAS[name] || (EXPRESSION_NAMES.includes(name) ? name : 'neutral');
    this.expressionName = mapped;
    if (this.face && this.face.set(mapped)) return;
    const target = EXPRESSIONS[mapped] || EXPRESSIONS.neutral;
    for (const key of this.morphState.keys()) {
      if (key.startsWith('AK_') || key.startsWith('AA_')) this.morphTargets.set(key, 0);
    }
    for (const [k, v] of Object.entries(target)) this.morphTargets.set(k, v);
  }

  setMorph(name, value) { this.morphTargets.set(name, value); }

  gestureTo({ tilt = 0, yaw = 0, lean = 0, shake = 0, hold = 900 } = {}) {
    this.gesture.target = { tilt, yaw, lean, shake };
    this.gesture.until = performance.now() + hold;
  }

  /** Swap the looping base clip (idle <-> walk) without popping. */
  #setBase(name) {
    if (!this.mixer || !this.clips || !this.clips[name]) return false;
    if (this.baseAction) this.baseAction.fadeOut(0.35);
    this.baseName = name;
    this.baseAction = this.mixer.clipAction(this.clips[name]);
    this.baseAction.reset().fadeIn(0.35).play();
    return true;
  }

  /**
   * Take a real walk around the room: the walk cycle plays while she moves, the
   * camera follows when she leaves the frame, and she walks back on her own.
   */
  walkAround({ x = 0.55, z = 0.12, pauseMs = 1600 } = {}) {
    // A swapped body has no walk cycle: moving it would slide a figure with its
    // arms in the bind pose across the room, which is worse than standing still.
    if (!this.ready || !this.clips || this.swappedBody) return false;
    if (this.oneShot) return false;
    // Offsets are from her home spot, so a walk keeps her in the same part of the room.
    this.walk = { phase: 'out', t0: performance.now(), x: this.home.x + x, z: this.home.z + z, pauseMs };
    this.#setBase('walk');
    return true;
  }

  get walking() { return !!this.walk; }

  /**
   * Sit on the office chair for real: move to it, play the sit clip, then hold the
   * seated idle. Saying "I am sitting" is only allowed when this actually ran.
   */
  sitOnChair({ x = null, z = null, yaw = null } = {}) {
    // the chair is wherever the room put it
    const spot = this.chairSpot || { x: -1.16, z: -1.46, yaw: 0.14 };
    x = x == null ? spot.x : x;
    z = z == null ? spot.z : z;
    yaw = yaw == null ? spot.yaw : yaw;
    if (!this.ready || !this.clips) return false;
    const down = this.clips.sit_down_chair ? 'sit_down_chair' : (this.clips.sit_down_table ? 'sit_down_table' : null);
    const idle = this.clips.sit_chair_idle ? 'sit_chair_idle' : (this.clips.sit_table_idle ? 'sit_table_idle' : null);
    if (!down || !idle) return false;
    this.walk = null;
    this.seated = { x, z, yaw, idle };
    this.rootTarget.set(x, 0, z);
    this.rootYawTarget = yaw;
    this.rootUntil = performance.now() + 600000;   // keep the seat position
    this.#setBase(idle);
    this.playOnce(down, { fade: 0.25 });
    return true;
  }

  standUp() {
    if (!this.seated) return false;
    const up = this.clips.stand_up_chair ? 'stand_up_chair' : (this.clips.stand_up_table ? 'stand_up_table' : null);
    this.seated = null;
    if (up) this.playOnce(up, { fade: 0.25 });
    this.#setBase('idle_breathe');
    this.rootUntil = performance.now() + 900;
    this.rootTarget.set(this.home.x, 0, this.home.z);
    this.rootYawTarget = 0;
    return true;
  }

  get sitting() { return !!this.seated; }

  stepTo({ x = 0, z = 0, yaw = 0, hold = 1400 } = {}) {
    this.rootTarget.set(x, 0, z);
    this.rootYawTarget = yaw;
    this.rootUntil = performance.now() + hold;
  }

  setPointer(nx, ny) {
    this.pointerTarget.set(nx, ny);
    this.gaze.movedAt = performance.now();
  }

  setVisible(visible) {
    this.inView = Boolean(visible);
    this.#syncLoop();
  }

  #syncLoop() {
    const active = this.inView && !document.hidden && this.ready;
    if (!active) {
      if (this.frameId !== null) cancelAnimationFrame(this.frameId);
      this.frameId = null;
      return;
    }
    if (this.frameId === null) this.frameId = requestAnimationFrame(this.#loop);
  }

  setLip(level) { this.lipTarget = Math.max(0, Math.min(1, level)); }

  /** Mouth shape from the audio spectrum: 'a' | 'e' | 'i'. */
  /**
   * One classifier step from js/audio.js: the shape, how sure it is, and whether
   * it is a vowel, a consonant or silence. Weights are blended in #updateLips.
   */
  setViseme(viseme, confidence = 1, state = 'vowel') {
    this.viseme = viseme;
    this.visemeConfidence = Math.max(0, Math.min(1, confidence));
    this.visemeState = state;
    this.visemeAt = performance.now();
  }

  /** Tap the monitor: ease the camera into a readable close-up of the screen. */
  focusScreen(on) {
    this.screenFocus = !!on;
    if (this.screenFocus && this.screenMesh) {
      const p = new THREE.Vector3();
      this.screenMesh.getWorldPosition(p);
      this.screenFocusTarget = p;
    }
  }

  pickScreen(clientX, clientY) {
    if (!this.ready || !this.screenMesh) return false;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster = this.raycaster || new THREE.Raycaster();
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.intersectObject(this.screenMesh, false).length > 0;
  }

  /** Draw the agent's live work on the monitor. Cheap: redraws only on change. */
  setScreen(task) {
    if (!this.screenCtx) return;
    const t = task || {};
    this.lastScreenTask = t;
    const w = t.web || null;
    const sig = [
      t.status, t.title, t.detail, t.progress,
      w ? [w.state, w.query, (w.results || []).length, (w.results && w.results[0] && w.results[0].title) || '', w.line || ''].join('~') : ''
    ].join('|');
    if (sig === this.screenSig) return;
    this.screenSig = sig;
    if (w) this.#drawWeb(w);
    else this.#drawScreen(t);
    if (this.screenTexture) this.screenTexture.needsUpdate = true;
  }

  /**
   * Draw what the agent is actually doing: an email being written, a platform being
   * filled in, or code being edited. This is the scene's whole point, so each kind
   * gets its own layout instead of one generic text block.
   */
  setActivity(a) {
    if (!this.screenCtx) return;
    const act = a || null;
    if (!act) {
      this.lastActivity = null;
      this.activitySig = '';
      return;
    }
    const sig = [act.at, act.kind, act.title, act.subtitle, act.detail, (act.lines || []).join('~')].join('|');
    if (sig === this.activitySig) return;
    // a live browser frame owns the screen while it is up
    if (this.shotUrl) { this.activitySig = sig; this.lastActivity = act; return; }
    this.activitySig = sig;
    this.lastActivity = act;
    this.#drawActivity(act);
    if (this.screenTexture) this.screenTexture.needsUpdate = true;
  }

  #drawActivity(act) {
    const c = this.screenCtx;
    if (!c) return;
    const W = this.screenCanvas.width, H = this.screenCanvas.height;
    const FONT = '"SF Arabic", "Geeza Pro", "Noto Sans Arabic", "Noto Naskh Arabic", "Segoe UI", Arial, system-ui, sans-serif';
    const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    const kind = act.kind || 'task';
    const lines = act.lines || [];
    const meta = act.meta || {};

    const bg = c.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0a1526');
    bg.addColorStop(1, '#101f38');
    c.fillStyle = bg;
    c.fillRect(0, 0, W, H);

    // window chrome
    c.fillStyle = 'rgba(255,255,255,0.07)';
    c.fillRect(0, 0, W, 92);
    c.fillStyle = { email: '#5aa0e0', platform: '#43d18f', code: '#c58cf0', task: '#7aa2ff' }[kind] || '#7aa2ff';
    c.fillRect(0, 0, W, 7);

    const labels = { email: 'إيميل', platform: 'منصة', code: 'كود', task: 'شغل' };
    c.direction = 'rtl';
    c.textBaseline = 'middle';
    c.textAlign = 'right';
    c.font = `bold 34px ${FONT}`;
    c.fillStyle = '#dfe8fb';
    c.fillText(labels[kind] || 'شغل', W - 330, 48);

    c.font = `bold 24px ${FONT}`;
    const pill = 'بيشتغل';
    const pw = c.measureText(pill).width + 40;
    c.fillStyle = '#43d18f';
    this.#roundRect(c, 44, 26, pw, 44, 22);
    c.fill();
    c.fillStyle = '#08111f';
    c.textAlign = 'center';
    c.fillText(pill, 44 + pw / 2, 49);
    c.textAlign = 'right';

    // title
    c.fillStyle = '#ffffff';
    c.font = `bold 40px ${FONT}`;
    const tLines = this.#wrap(c, act.title || 'شغال', W - 330 - 44, 1);
    c.fillText(tLines[0] || '', W - 330, 140);
    if (act.subtitle) {
      c.fillStyle = '#9fb3d1';
      c.font = `26px ${FONT}`;
      const sLines = this.#wrap(c, act.subtitle, W - 330 - 44, 1);
      c.fillText(sLines[0] || '', W - 330, 184);
    }

    const boxX = 44, boxW = W - 88, boxY = 214, boxH = H - boxY - 56;
    c.fillStyle = 'rgba(255,255,255,0.05)';
    this.#roundRect(c, boxX, boxY, boxW, boxH, 20);
    c.fill();

    let y = boxY + 44;
    const right = W - 330;

    if (kind === 'email') {
      c.font = `24px ${FONT}`;
      const rows = [
        ['من', meta.from || 'أنا'],
        ['إلى', meta.to || '—'],
        ['الموضوع', meta.subject || act.subtitle || '—']
      ];
      for (const [k, v] of rows) {
        c.fillStyle = '#7f93b4';
        c.fillText(k, right, y);
        c.fillStyle = '#dfe8fb';
        const vw = this.#wrap(c, v, boxW - 190, 1);
        c.fillText(vw[0] || '', right - 120, y);
        y += 42;
      }
      c.fillStyle = 'rgba(255,255,255,0.12)';
      c.fillRect(boxX + 24, y - 16, boxW - 48, 2);
      y += 24;
      c.fillStyle = '#cfe0fb';
      c.font = `26px ${FONT}`;
      const body = lines.length ? lines : [act.detail || ''];
      for (const l of body.slice(0, 5)) {
        const wl = this.#wrap(c, l, boxW - 60, 1);
        c.fillText(wl[0] || '', right, y);
        y += 38;
      }
      if (meta.status) {
        c.fillStyle = '#43d18f';
        c.font = `24px ${FONT}`;
        c.fillText(meta.status, right, H - 78);
      }
    } else if (kind === 'code') {
      // editor: line numbers on the left, code left-to-right, commit underneath
      c.direction = 'ltr';
      c.font = `24px ${MONO}`;
      let n = 1;
      for (const l of lines.slice(0, 8)) {
        c.fillStyle = '#4d5f7d';
        c.textAlign = 'left';
        c.fillText(String(n), boxX + 20, y);
        const isAdd = /^\+/.test(l);
        const isDel = /^-/.test(l);
        c.fillStyle = isAdd ? '#7ee0a5' : (isDel ? '#f0a0a0' : '#cfe0fb');
        c.fillText(l.slice(0, 56), boxX + 56, y);
        y += 38;
        n++;
      }
      if (meta.commit) {
        c.fillStyle = '#9a86c9';
        c.font = `24px ${MONO}`;
        c.fillText(('commit ' + meta.commit).slice(0, 40), boxX + 20, H - 78);
      }
      c.direction = 'rtl';
      c.textAlign = 'right';
    } else {
      // platform: address bar plus the fields being filled in
      c.fillStyle = 'rgba(255,255,255,0.09)';
      this.#roundRect(c, boxX + 24, boxY + 18, boxW - 48, 44, 12);
      c.fill();
      c.fillStyle = '#8fb6ff';
      c.font = `22px ${MONO}`;
      c.direction = 'ltr';
      c.textAlign = 'left';
      c.fillText((meta.url || meta.site || 'portal').slice(0, 54), boxX + 40, boxY + 41);
      c.direction = 'rtl';
      c.textAlign = 'right';
      y = boxY + 100;
      c.font = `26px ${FONT}`;
      const body = lines.length ? lines : [act.detail || ''];
      for (const l of body.slice(0, 6)) {
        const wl = this.#wrap(c, l, boxW - 60, 1);
        c.fillStyle = '#dfe8fb';
        c.fillText(wl[0] || '', right, y);
        y += 40;
      }
      if (meta.status) {
        c.fillStyle = '#43d18f';
        c.font = `24px ${FONT}`;
        c.fillText(meta.status, right, H - 78);
      }
    }

    c.fillStyle = '#6b7f9e';
    c.font = `22px ${FONT}`;
    c.textAlign = 'left';
    c.fillText('اضغط على الشاشة للتكبير', 44, H - 28);
    c.textAlign = 'right';
  }

  /**
   * Put a real browser frame on the monitor: the server screenshots the page the
   * agent is working on and this shows it, refreshed while the page is live.
   */
  setShot(url, { label = '' } = {}) {
    if (!this.screenCtx || !url) return false;
    this.shotUrl = url;
    this.shotLabel = label;
    this.shotState = 'loading';
    this.#drawShotFrame();
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => { this.shotImage = img; this.shotState = 'ok'; this.#drawShotFrame(); };
    img.onerror = () => { this.shotState = 'error'; this.#drawShotFrame(); };
    img.src = url;
    return true;
  }

  /** Keep the monitor following the real page. */
  startShotLoop(url, everyMs = 1500, label = '') {
    this.stopShotLoop();
    if (!url) return;
    this.shotUrl = url;
    if (label) this.shotLabel = label;
    const grab = () => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        this.shotImage = img;
        this.shotState = 'ok';
        this.#drawShotFrame();
      };
      img.onerror = () => {
        if (!this.shotImage) { this.shotState = 'error'; this.#drawShotFrame(); }
      };
      img.src = url + (url.indexOf('?') >= 0 ? '&' : '?') + 't=' + Date.now();
    };
    grab();
    this.shotTimer = setInterval(grab, Math.max(700, everyMs));
  }

  stopShotLoop() {
    if (this.shotTimer) clearInterval(this.shotTimer);
    this.shotTimer = null;
  }

  get showingShot() { return !!this.shotUrl; }

  #drawShotFrame() {
    const c = this.screenCtx;
    if (!c) return;
    const W = this.screenCanvas.width, H = this.screenCanvas.height;
    const FONT = '"SF Arabic", "Geeza Pro", "Noto Sans Arabic", "Segoe UI", Arial, system-ui, sans-serif';

    c.fillStyle = '#0a1322';
    c.fillRect(0, 0, W, H);

    if (this.shotImage && this.shotState === 'ok') {
      const img = this.shotImage;
      const barH = 54;
      const availH = H - barH;
      const scale = Math.max(W / img.width, availH / img.height);
      const dw = img.width * scale, dh = img.height * scale;
      c.drawImage(img, (W - dw) / 2, barH + (availH - dh) / 2, dw, dh);
    }

    c.fillStyle = 'rgba(8,17,31,0.92)';
    c.fillRect(0, 0, W, 54);
    const live = this.shotState === 'ok';
    c.beginPath();
    c.arc(34, 27, 9, 0, Math.PI * 2);
    c.fillStyle = live ? '#43d18f' : (this.shotState === 'error' ? '#e0876a' : '#e0c86a');
    c.fill();
    c.direction = 'rtl';
    c.textBaseline = 'middle';
    c.textAlign = 'right';
    c.fillStyle = '#dfe8fb';
    c.font = `bold 24px ${FONT}`;
    c.fillText(this.shotLabel || 'متصفح حقيقي', W - 24, 28);

    if (this.shotState === 'loading' && !this.shotImage) {
      c.textAlign = 'center';
      c.fillStyle = '#9fb3d1';
      c.font = `bold 34px ${FONT}`;
      c.fillText('بفتح الصفحة…', W / 2, H / 2);
    } else if (this.shotState === 'error') {
      c.textAlign = 'center';
      c.fillStyle = '#ffd9cc';
      c.font = `bold 32px ${FONT}`;
      c.fillText('مش قادر أجيب صورة الصفحة', W / 2, H / 2);
    }
    c.textAlign = 'right';
    // without this the canvas changes but the GPU keeps the old texture
    if (this.screenTexture) this.screenTexture.needsUpdate = true;
  }

  /** The monitor as a real screen: live search results, drawn to be read on a phone. */
  #drawWeb(web) {
    const c = this.screenCtx;
    if (!c) return;
    const W = this.screenCanvas.width, H = this.screenCanvas.height;
    const FONT = '"SF Arabic", "Geeza Pro", "Noto Sans Arabic", "Noto Naskh Arabic", "Segoe UI", Arial, system-ui, sans-serif';
    const state = web.state || 'loading';
    const results = web.results || [];

    const bg = c.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0b1526');
    bg.addColorStop(1, '#12233c');
    c.fillStyle = bg;
    c.fillRect(0, 0, W, H);

    // browser-ish bar
    c.fillStyle = 'rgba(255,255,255,0.08)';
    c.fillRect(0, 0, W, 96);
    c.fillStyle = '#7aa2ff';
    c.fillRect(0, 0, W, 7);

    const pill = { loading: ['بيدور', '#43d18f'], ok: ['نتائج', '#5aa0e0'], error: ['خطأ', '#e0876a'] }[state] || ['بيدور', '#43d18f'];
    c.direction = 'rtl';
    c.textBaseline = 'middle';
    c.textAlign = 'right';
    c.font = `bold 40px ${FONT}`;
    c.fillStyle = '#dfe8fb';
    c.fillText('جوجل', W - 330, 50);

    c.font = `bold 28px ${FONT}`;
    const tw = c.measureText(pill[0]).width;
    const pillW = tw + 44, pillH = 50;
    c.fillStyle = pill[1];
    this.#roundRect(c, 44, 24, pillW, pillH, 25);
    c.fill();
    c.fillStyle = '#08111f';
    c.textAlign = 'center';
    c.fillText(pill[0], 44 + pillW / 2, 24 + pillH / 2 + 1);
    c.textAlign = 'right';

    // the question
    const qText = web.query || '';
    if (qText) {
      c.fillStyle = '#8fa3c4';
      c.font = `24px ${FONT}`;
      c.fillText('بتدوّر على', W - 330, 128);
      c.fillStyle = '#ffffff';
      c.font = `bold 42px ${FONT}`;
      const qLines = this.#wrap(c, qText, W - 330 - 44, 1);
      c.fillText(qLines[0] || qText, W - 330, 178);
    }

    if (state === 'loading') {
      c.fillStyle = '#cfe0fb';
      c.font = `bold 44px ${FONT}`;
      c.fillText(web.line || 'بجيب النتائج…', W - 330, 330);
      c.fillStyle = '#7f93b4';
      c.font = `26px ${FONT}`;
      c.fillText('استنى ثانية واحدة', W - 330, 396);
      return;
    }

    if (state === 'error' || !results.length) {
      c.fillStyle = '#ffd9cc';
      c.font = `bold 38px ${FONT}`;
      const lines = this.#wrap(c, web.line || 'مش قادر أوصل', W - 330 - 44, 2);
      let y = 300;
      for (const l of lines) { c.fillText(l, W - 330, y); y += 54; }
      return;
    }

    // results, four rows that fit the screen
    let y = 232;
    const maxRows = 4;
    for (let i = 0; i < Math.min(results.length, maxRows); i++) {
      const r = results[i];
      c.fillStyle = 'rgba(255,255,255,0.05)';
      this.#roundRect(c, 44, y - 34, W - 88, 104, 18);
      c.fill();

      c.fillStyle = i === 0 ? '#a8c6ff' : '#dfe8fb';
      c.font = `bold 30px ${FONT}`;
      const tLines = this.#wrap(c, r.title || r.url || '', W - 330 - 24, 1);
      c.fillText(tLines[0] || '', W - 330, y);

      c.fillStyle = '#7f93b4';
      c.font = `22px ${FONT}`;
      const meta = (r.domain || '') + (r.snippet ? ' · ' + r.snippet : '');
      const mLines = this.#wrap(c, meta, W - 330 - 24, 1);
      c.fillText(mLines[0] || '', W - 330, y + 40);
      y += 108;
    }

    c.fillStyle = '#6b7f9e';
    c.font = `22px ${FONT}`;
    c.textAlign = 'left';
    c.fillText('اضغط على الشاشة للتكبير', 44, H - 34);
    c.textAlign = 'right';
  }

  /**
   * The first paint happens before any font is loaded, and Arabic text drawn
   * with no glyphs leaves an empty screen. Redraw once the fonts are ready.
   */
  #redrawWhenFontsReady() {
    if (typeof document === 'undefined' || !document.fonts || !document.fonts.ready) return;
    document.fonts.ready.then(() => {
      if (!this.screenCtx) return;
      if (this.shotUrl) this.#drawShotFrame();
      else if (this.lastActivity) this.#drawActivity(this.lastActivity);
      else {
        const last = this.lastScreenTask || { status: 'ready', title: '', detail: '', progress: 0 };
        if (last.web) this.#drawWeb(last.web);
        else this.#drawScreen(last);
      }
      if (this.screenTexture) this.screenTexture.needsUpdate = true;
    }).catch(() => {});
  }

  #drawScreen(task) {
    const c = this.screenCtx;
    if (!c) return;
    const W = this.screenCanvas.width, H = this.screenCanvas.height;
    const status = task.status || 'ready';
    const FONT = '"SF Arabic", "Geeza Pro", "Noto Sans Arabic", "Noto Naskh Arabic", "Segoe UI", Arial, system-ui, sans-serif';

    const bg = c.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0a1322');
    bg.addColorStop(1, '#0f1d33');
    c.fillStyle = bg;
    c.fillRect(0, 0, W, H);

    // title bar
    c.fillStyle = 'rgba(255,255,255,0.07)';
    c.fillRect(0, 0, W, 96);
    c.fillStyle = '#7aa2ff';
    c.fillRect(0, 0, W, 7);
    c.direction = 'rtl';
    c.textBaseline = 'middle';
    c.textAlign = 'right';
    c.font = `bold 42px ${FONT}`;
    c.fillStyle = '#dfe8fb';
    c.fillText('شاشة العمل', W - 330, 50);

    const label = { ready: 'جاهز', working: 'بيشتغل', done: 'خلص', blocked: 'متوقف' }[status] || 'جاهز';
    const color = { ready: '#6b7f9e', working: '#43d18f', done: '#5aa0e0', blocked: '#e0876a' }[status] || '#6b7f9e';
    c.font = `bold 30px ${FONT}`;
    const tw = c.measureText(label).width;
    const pillW = tw + 48, pillH = 52, pillX = 44, pillY = 22;
    c.fillStyle = color;
    this.#roundRect(c, pillX, pillY, pillW, pillH, 26);
    c.fill();
    c.fillStyle = '#08111f';
    c.textAlign = 'center';
    c.fillText(label, pillX + pillW / 2, pillY + pillH / 2 + 1);
    c.textAlign = 'right';

    if (status === 'ready' && !task.title) {
      c.fillStyle = '#e8eefc';
      c.font = `bold 96px ${FONT}`;
      c.fillText('جاهز', W - 330, H / 2 - 30);
      c.fillStyle = '#8fa3c4';
      c.font = `34px ${FONT}`;
      c.fillText('مفيش مهمة شغالة دلوقتي', W - 330, H / 2 + 70);
      return;
    }

    // task title, up to two lines
    c.fillStyle = '#ffffff';
    c.font = `bold 52px ${FONT}`;
    const lines = this.#wrap(c, task.title || 'شغال', W - 88, 2);
    let y = 190;
    for (const line of lines) {
      c.fillText(line, W - 330, y);
      y += 64;
    }

    // detail, up to three lines
    if (task.detail) {
      c.fillStyle = '#a9bcd9';
      c.font = `34px ${FONT}`;
      const dl = this.#wrap(c, task.detail, W - 88, 3);
      y += 16;
      for (const line of dl) {
        c.fillText(line, W - 330, y);
        y += 46;
      }
    }

    // progress bar
    const pct = Math.max(0, Math.min(100, Number(task.progress) || 0));
    const barX = 44, barW = W - 88, barY = H - 92, barH = 22;
    c.fillStyle = 'rgba(255,255,255,0.12)';
    this.#roundRect(c, barX, barY, barW, barH, 11);
    c.fill();
    c.fillStyle = color;
    this.#roundRect(c, barX, barY, Math.max(barH, barW * (pct / 100)), barH, 11);
    c.fill();
    c.fillStyle = '#8fa3c4';
    c.font = `26px ${FONT}`;
    c.textAlign = 'left';
    c.fillText(`${pct}%`, barX, barY - 34);
  }

  #roundRect(c, x, y, w, h, r) {
    const rr = Math.min(r, h / 2, w / 2);
    c.beginPath();
    c.moveTo(x + rr, y);
    c.arcTo(x + w, y, x + w, y + h, rr);
    c.arcTo(x + w, y + h, x, y + h, rr);
    c.arcTo(x, y + h, x, y, rr);
    c.arcTo(x, y, x + w, y, rr);
    c.closePath();
  }

  /** Break Arabic text to at most maxLines lines inside maxWidth. */
  #wrap(c, text, maxWidth, maxLines) {
    const words = String(text).split(/\s+/);
    const lines = [];
    let cur = '';
    for (const w of words) {
      const test = cur ? cur + ' ' + w : w;
      if (c.measureText(test).width <= maxWidth || !cur) cur = test;
      else { lines.push(cur); cur = w; if (lines.length === maxLines) break; }
    }
    if (lines.length < maxLines && cur) lines.push(cur);
    if (lines.length === maxLines && cur && !lines.includes(cur)) {
      lines[maxLines - 1] = lines[maxLines - 1] + '…';
    }
    return lines;
  }

  /** Raycast a screen point and name the body region under it. */
  pickRegion(clientX, clientY) {
    if (!this.ready) return null;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster = this.raycaster || new THREE.Raycaster();
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.pickMeshes, false);
    if (!hits.length) return null;
    const point = hits[0].point;
    return { region: this.#classify(point), point };
  }

  // One bone per role, resolved once per loaded model.
  #lifeBone(role) {
    if (this._lifeFor !== this.avatar) { this._lifeFor = this.avatar; this._lifeMap = {}; this._lifeOff = {}; }
    const map = this._lifeMap;
    if (role in map) return map[role];
    let bone = null;
    for (const name of LIFE_BONES[role] || []) {
      bone = this.regions.get(name) || this.regions.get(normBone(name)) || null;
      if (bone) break;
    }
    map[role] = bone;
    return bone;
  }

  // Rotation only, on purpose. This helper cannot write a bone's position or scale,
  // so the layer can never move the figure, sink it, or stretch it: a clip that does
  // not animate a bone would otherwise let a per-frame add compound forever. Last
  // frame's rotation is taken back before this frame's is added, so a bone nothing
  // else writes returns to its own value instead of creeping.
  #lifeTurn(key, bone, o) {
    const off = this._lifeOff || (this._lifeOff = {});
    const prev = off[key] || { rx: 0, ry: 0, rz: 0 };
    bone.rotation.x += (o.rx || 0) - prev.rx;
    bone.rotation.y += (o.ry || 0) - prev.ry;
    bone.rotation.z += (o.rz || 0) - prev.rz;
    off[key] = { rx: o.rx || 0, ry: o.ry || 0, rz: o.rz || 0 };
  }

  #classify(point) {
    const h = this.height || 1.7;
    const tmp = new THREE.Vector3();
    let best = null;
    for (const [boneName, region] of BONE_REGIONS) {
      const bone = this.regions.get(boneName);
      if (!bone) continue;
      bone.getWorldPosition(tmp);
      const d = tmp.distanceTo(point);
      if (!best || d < best.d) best = { d, region, bonePos: tmp.clone(), bone };
    }
    if (!best) return 'body';

    const rel = best.d / h;
    let region = best.region;

    if (region === 'head') {
      const dy = point.y - best.bonePos.y;
      const dz = point.z - best.bonePos.z;
      if (dy > 0.055 * h) region = 'hair';
      else if (dz > 0.018 * h && Math.abs(point.x - best.bonePos.x) < 0.055 * h) region = 'face';
      else region = 'head';
    }
    if (rel > 0.16) return 'body';
    return region;
  }

  /**
   * Where the camera aims. On a phone the horizontal field of view is narrow, so
   * a fixed aim point puts the character off to one side. Aiming at the spot the
   * room gave her keeps the figure centred at any aspect.
   */
  #lookX() {
    const home = this.home && Number.isFinite(this.home.x) ? this.home.x : 0;
    return home === 0 ? -0.16 : home;
  }

  #loop = () => {
    this.frameId = null;
    if (!this.inView || document.hidden || !this.ready) return;
    this.frameId = requestAnimationFrame(this.#loop);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.#update(dt);
    // when the agent is still, render every other frame to halve idle GPU load on phones
    this.frameIndex = (this.frameIndex || 0) + 1;
    const busy = !!this.oneShot || this.lipLevel > 0.01 || this.lipTarget > 0 ||
      this.focusAmount > 0.002 || this.gesture.until > performance.now() ||
      this.pointer.distanceToSquared(this.pointerTarget) > 1e-5;
    if (!busy && this.frameIndex % 2 === 1) return;
    if (this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
    this.#watchFrameRate();
  };

  /**
   * A phone that cannot hold 30fps with ambient occlusion should not keep paying for
   * it. Two slow windows in a row and the composer is dropped for the plain renderer,
   * which is what the app used before and what every device can draw.
   */
  #watchFrameRate() {
    if (!this.composer) return;
    const now = performance.now();
    this.fpsCount = (this.fpsCount || 0) + 1;
    if (!this.fpsWindowAt) { this.fpsWindowAt = now; return; }
    const elapsed = now - this.fpsWindowAt;
    if (elapsed < 2000) return;
    const fps = (this.fpsCount * 1000) / elapsed;
    this.fpsCount = 0;
    this.fpsWindowAt = now;
    this.lastFps = Math.round(fps);
    if (fps < 30) {
      this.slowWindows = (this.slowWindows || 0) + 1;
      if (this.slowWindows >= 2) {
        console.warn('[gtao] off: this device holds ' + this.lastFps + 'fps with it');
        this.composer = null;
      }
    } else {
      this.slowWindows = 0;
    }
  }

  #update(dt) {
    if (!this.ready) return;
    const now = performance.now();

    // pointer easing + camera parallax
    this.pointer.lerp(this.pointerTarget, 1 - Math.pow(0.001, dt));
    // follow the figure when it walks, so it never leaves the frame
    this.camFollowX = damp(this.camFollowX || 0, (this.avatar ? this.avatar.position.x : 0) * 0.6, 3.2, dt);
    this.camera.position.x = this.pointer.x * this.height * 0.035 + this.camFollowX;
    this.camera.position.y = this.height * 0.50 + this.pointer.y * this.height * 0.012;
    this.camera.lookAt(this.#lookX() + (this.camFollowX || 0) * 0.85, this.height * 0.47, 0);

    // optional close-up on the monitor so its text is readable on a phone
    this.focusAmount = damp(this.focusAmount || 0, this.screenFocus ? 1 : 0, 3.4, dt);
    if (this.focusAmount > 0.002 && this.screenFocusTarget) {
      const t = this.screenFocusTarget;
      _v.set(t.x + 0.03, t.y + 0.03, t.z + 1.25);
      this.camera.position.lerp(_v, this.focusAmount);
      _look.set(0, this.height * 0.47, 0).lerp(t, this.focusAmount);
      this.camera.lookAt(_look);
    }

    // idle life
    if (this.mixer) this.mixer.update(dt);

    // Life on top of the clip. A baked idle moves the head and hands a few
    // millimetres, which reads as a statue at phone size. A slow weight shift from
    // one leg to the other, a breath and a drifting gaze cost three sines and no
    // animation, and the figure reads alive while it stands there. Rotations only:
    // no position, no scale, so it cannot move the body or fight the floor plant.
    const clipLoaded = this.mixer && this.clips && this.clips[this.baseName];
    // A swapped body has no Rocketbox clip, but it does have an idle, and the life layer
    // is what puts its hands at its sides: the pack's idle holds them together in front.
    if ((clipLoaded || this.swappedBody) && this.avatar && !this.seated) {
      // wall-clock, not accumulated dt: a slow phone must not slow the body down
      const t = performance.now() / 1000;
      // two sines that never line up, so the shift drifts instead of repeating
      const sway = Math.sin(t * 0.47) * 0.62 + Math.sin(t * 0.29 + 1.7) * 0.38;
      const br = Math.sin(t * 1.27);
      const breath = br > 0 ? br : br * 0.72;      // in a touch faster than out
      const pel = this.#lifeBone('pelvis');
      const sp1 = this.#lifeBone('spine');
      const ch = this.#lifeBone('chest');
      const neck = this.#lifeBone('neck');
      const head = this.#lifeBone('head');
      // weight on one leg, the spine counter-rolls, the head stays level
      if (pel) this.#lifeTurn('pel', pel, { rz: sway * 0.034, ry: sway * 0.006 });
      if (sp1) this.#lifeTurn('sp1', sp1, { rz: -sway * 0.042, rx: breath * 0.008 });
      if (ch) this.#lifeTurn('ch', ch, { rz: -sway * 0.018, rx: breath * 0.012 });
      if (neck) this.#lifeTurn('neck', neck, { rz: sway * 0.010 });
      if (head) this.#lifeTurn('head', head, { rz: sway * 0.018, ry: Math.sin(t * 0.19 + 0.6) * 0.040, rx: -breath * 0.006 });

      // Desk stance: the idle clip holds the arms out about half a metre from the
      // spine, which reads as a mannequin behind a desk. Bring them in to the sides
      // and a little forward: shoulder adduction plus a small forward swing, no
      // elbow IK (a solved elbow bends backwards and looks broken). Standing still.
      const stance = !this.walk && !this.oneShot;
      // Measured on the pack rig, one side at a time: from the idle's clasped hands, the
      // left arm needs ry -0.60 / rz +0.20 to bring its hand to 0.97m beside the hip, and
      // the right arm the mirrored ry +0.60 / rz -0.20 to 0.94m. Read off the hand's
      // world height and distance from the body, not guessed from the sign.
      if (this.swappedBody) {
        // The arms are solved here, in the frame, and only here: the clip poses the spine
        // every frame, so a shoulder read before that is a shoulder in the wrong place.
        // Each arm is aimed by turning the bone until the shoulder-to-hand line points
        // down and a little out, then the forearm until it hangs. The first two seconds
        // are solved; after that the stored local rotations ride the spine's breathing.
        if ((this._armSolve = (this._armSolve || 0) + 1) < 120) {
          this.avatar.updateMatrixWorld(true);
          const pelvis = this.regions.get('Bip01_Pelvis');
          const hips = pelvis ? pelvis.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(0, 0.95, 0);
          const aimAt = (bone, tip, target) => {
            const from = bone.getWorldPosition(new THREE.Vector3());
            const to = tip.getWorldPosition(new THREE.Vector3());
            const dirNow = to.sub(from).normalize();
            const want = target.clone().sub(from).normalize();
            const qDelta = new THREE.Quaternion().setFromUnitVectors(dirNow, want);
            const parentQ = new THREE.Quaternion(), worldQ = new THREE.Quaternion();
            bone.parent.getWorldQuaternion(parentQ);
            bone.getWorldQuaternion(worldQ);
            bone.quaternion.copy(parentQ.invert().multiply(qDelta.multiply(worldQ)));
            this.avatar.updateMatrixWorld(true);
          };
          // The pack rig's right clavicle rests higher than its left, which leaves the
          // right shoulder ~8cm up and its hand out of reach of the left hand's height.
          // Dropping the clavicle once at load levels the shoulders the way the old body
          // was; the clip has no clavicle track, so it stays put.
          if (this._clavFix !== true) {
            const clavR = this.regions.get('Bip01_R_Clavicle');
            if (clavR) clavR.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.35));
            this._clavFix = true;
          }
          // This rig's right shoulder sits ~20cm higher than its left, so the right arm
          // runs out of length ~15cm above the left hand. Solve each side to the lowest
          // point it can actually reach, then aim both at the higher of the two: the
          // hands end up level instead of one hanging at the end of a straight arm.
          const reached = {};
          for (const side of ['L', 'R']) {
            const ua = this.regions.get('Bip01_' + side + '_UpperArm');
            const fa = this.regions.get('Bip01_' + side + '_ForeArm');
            const hand = this.regions.get('Bip01_' + side + '_Hand');
            if (!ua || !fa || !hand) continue;
            const sgn = side === 'L' ? 1 : -1;
            // Both hands are aimed at one height below the hips, not at one direction:
            // this rig's right shoulder sits 12cm higher than its left, so a shared
            // direction leaves the right hand that much higher. Aiming a point is not
            // enough either (an unreachable point leaves the hand at arm's length along
            // the aim), so the aim is re-solved inside the frame until the hand itself
            // sits on the wanted height. Six passes converge; the result does not depend
            // on the pose the clip left behind, so nothing carries between frames.
            const wantY = hips.y - 0.06;
            const target = new THREE.Vector3(hips.x + sgn * 0.19, wantY, hips.z + 0.02);
            for (let pass = 0; pass < 10; pass++) {
              aimAt(ua, hand, target);
              aimAt(fa, hand, target.clone().setZ(target.z + 0.06));
              const handY = hand.getWorldPosition(new THREE.Vector3()).y;
              const err = wantY - handY;
              if (!Number.isFinite(err) || Math.abs(err) < 0.004) break;
              target.y = Math.max(hips.y - 0.75, Math.min(hips.y + 0.10, target.y + err * 0.6));
            }
            reached[side] = hand.getWorldPosition(new THREE.Vector3()).y;
          }
          if (Number.isFinite(reached.L) && Number.isFinite(reached.R)) {
            const commonY = Math.max(reached.L, reached.R);
            for (const side of ['L', 'R']) {
              const ua = this.regions.get('Bip01_' + side + '_UpperArm');
              const fa = this.regions.get('Bip01_' + side + '_ForeArm');
              const hand = this.regions.get('Bip01_' + side + '_Hand');
              if (!ua || !fa || !hand) continue;
              const sgn = side === 'L' ? 1 : -1;
              const target = new THREE.Vector3(hips.x + sgn * 0.19, commonY, hips.z + 0.02);
              for (let pass = 0; pass < 8; pass++) {
                aimAt(ua, hand, target);
                aimAt(fa, hand, target.clone().setZ(target.z + 0.06));
                const handY = hand.getWorldPosition(new THREE.Vector3()).y;
                const err = commonY - handY;
                if (!Number.isFinite(err) || Math.abs(err) < 0.004) break;
                target.y = Math.max(hips.y - 0.75, Math.min(hips.y + 0.10, target.y + err * 0.6));
              }
            }
          }
        }
        // The clip animates the thighs, so the narrower stance is multiplied onto the
        // posed bone every frame; the clip puts it back before this runs, so it cannot
        // creep. Measured the same way as the arms: each thigh turned until its foot
        // sits at 0.19m from the body's centre line, still on the floor.
        const legs = { L: [['z', 0.20], ['x', 0.20]], R: [['z', 0.40], ['x', 0.20]] };
        for (const side of ['L', 'R']) {
          const th = this.regions.get('Bip01_' + side + '_Thigh');
          if (!th) continue;
          for (const [ax, ang] of legs[side]) {
            _v.set(ax === 'x' ? 1 : 0, ax === 'y' ? 1 : 0, ax === 'z' ? 1 : 0);
            th.quaternion.multiply(_q3.setFromAxisAngle(_v, ang));
          }
        }
      } else {
        for (const side of ['L', 'R']) {
          const ua = this.#lifeBone(side === 'L' ? 'armL' : 'armR');
          if (!ua) continue;
          this.#lifeTurn('arm' + side, ua, {
            rz: stance ? (side === 'L' ? -0.10 : 0.10) : 0,
            ry: stance ? (side === 'L' ? 0.22 : -0.22) : 0,
            rx: breath * 0.007
          });
        }
      }
    }

    // keep the soles on the floor using the posed feet, every frame. The bind-pose box
    // used before measured the mesh, not the animated feet, so the figure hovered ~17 cm up.
    if (this.mixer && this.avatar && this.feetBones.length) {
      this.avatar.updateMatrixWorld(true);
      if (this.seated) {
        // Seated: the soles are not on the floor, so planting them would push the
        // whole body up and she would read as standing. Anchor the pelvis on the
        // seat instead, which is what makes a sit look like a sit.
        const pelvis = this.bones['Bip01_Pelvis'];
        if (pelvis) {
          const py = pelvis.matrixWorld.elements[13];
          // the seat is measured for the female rig; scale it by this rig's pelvis
          const seat = (this.seatY || 0.44) * ((this.restPelvisHeight || PELVIS_REFERENCE) / PELVIS_REFERENCE);
          if (Number.isFinite(py)) this.avatar.position.y += (seat - py);
        }
      } else {
        let lowest = Infinity;
        for (const b of this.feetBones) lowest = Math.min(lowest, b.matrixWorld.elements[13]);
        if (Number.isFinite(lowest)) {
          const delta = lowest - GROUND_Y;
          // One correction per frame, and at most 2cm of it: a plant with no limit is
          // how a figure walks itself into the floor on a rig whose feet never move.
          // Below a millimetre it is already standing on the floor and nothing moves.
          if (Math.abs(delta) > 0.0008) {
            this.avatar.position.y -= Math.max(-0.02, Math.min(0.02, delta));
          }
        }
      }
    }

    // Seated, the camera swings to a three-quarter view: from straight on, the desk
    // hides the chair and the pose cannot be read.
    this.camSwing = damp(this.camSwing || 0, this.seated ? 1 : 0, 3, dt);
    if (this.camSwing > 0.01 && !this.walk && this.baseDist) {
      const a = 0.52 * this.camSwing;
      const d = this.baseDist;
      const h = this.height || 1.72;
      this.camera.position.x = Math.sin(a) * d;
      this.camera.position.z = Math.cos(a) * d;
      this.camera.position.y = h * 0.44;
      const look = this.chairSpot || { x: 0, z: 0 };
      this.camera.lookAt(look.x * this.camSwing, h * 0.33, look.z * this.camSwing);
    }

    // speaking: loop the talk clip under the voice, with a short hold so the body
    // doesn't flicker between phrases; the idle returns once the voice stops
    if (this.lipTarget > 0.02) this.talkUntil = now + 600;
    const talking = now < (this.talkUntil || 0);
    if (talking !== !!this.wasTalking) {
      this.wasTalking = talking;
      if (!this.oneShot) this.#crossBase(talking && this.clips && this.clips.talk ? 'talk' : this.baseName);
    }

    // every few seconds, let the idle breathe into a small look-around so she
    // never sits frozen; only when no reaction is playing
    if (!this.nextAmbient) this.nextAmbient = now + 6000 + Math.random() * 5000;
    // safety: a one-shot that never reported finished must not hold the pose
    if (this.oneShot && this.oneShotUntil && now > this.oneShotUntil + 800) this.#endOneShot();
    if (!this.oneShot && now > this.nextAmbient) {
      // a weighted pool of real ambient clips from the pack, so she doesn't repeat one motion
      // Only clips that keep the standing idle pose. Prop and phone clips bend
      // the spine and twist an arm across the chest, which reads as broken.
      const pool = ['idle_look_around'].filter(n => this.clips && this.clips[n]);
      if (pool.length) this.playOnce(pool[Math.floor(Math.random() * pool.length)], { fade: 0.9 });
      this.nextAmbient = now + 9000 + Math.random() * 7000;
    }

    // A restrained, irregular resting smile softens stillness.
    const canSmile = ['neutral', 'soft', 'smile', 'happy'].includes(this.expressionName);
    if (now > this.nextMicroSmileAt) {
      this.microSmileTarget = canSmile && !this.oneShot && this.lipLevel < 0.05
        ? 0.012 + Math.random() * 0.025 : 0;
      this.nextMicroSmileAt = now + 5200 + Math.random() * 6200;
    }
    if (!canSmile) this.microSmileTarget = 0;
    this.microSmile = damp(this.microSmile, this.microSmileTarget, 1.7, dt);

    // gesture easing
    const g = this.gesture;
    const expired = now > g.until;
    const t = expired ? { tilt: 0, yaw: 0, lean: 0, shake: 0 } : g.target;
    g.tilt = damp(g.tilt, t.tilt, 6, dt);
    g.yaw = damp(g.yaw, t.yaw, 6, dt);
    g.lean = damp(g.lean, t.lean, 6, dt);
    g.shake = damp(g.shake, t.shake, 8, dt);

    // walking: pick the target by phase, stop when it arrives, then come back
    if (this.walk) {
      const w = this.walk;
      const px = this.avatar.position.x, pz = this.avatar.position.z;
      const target = w.phase === 'back' ? { x: this.home.x, z: this.home.z } : { x: w.x, z: w.z };
      this.rootTarget.set(target.x, 0, target.z);
      this.rootYawTarget = Math.max(-0.4, Math.min(0.4, (target.x - px) * 1.6));
      const dist = Math.hypot(target.x - px, target.z - pz);
      if (w.phase === 'pause') {
        if (now - w.t0 > w.pauseMs) { w.phase = 'back'; w.t0 = now; this.#setBase('walk'); }
      } else if (dist < 0.05) {
        if (w.phase === 'out') { w.phase = 'pause'; w.t0 = now; this.#setBase('idle_breathe'); }
        else { this.#setBase('idle_breathe'); this.walk = null; }
      }
    } else if (!this.seated && now > (this.rootUntil || 0)) {
      this.rootTarget.set(this.home.x, 0, this.home.z);
      this.rootYawTarget = 0;
    }
    this.rootOffset.lerp(this.rootTarget, 1 - Math.pow(0.002, dt));
    this.rootYaw = damp(this.rootYaw, this.rootYawTarget, 4, dt);
    this.avatar.position.x = this.rootOffset.x;
    this.avatar.position.z = this.rootOffset.z;
    this.avatar.rotation.y = this.rootYaw;

    // gaze: when the user is not moving a finger the eyes run their own small
    // saccades, and while she talks they keep coming back to the person
    const gaze = this.gaze;
    const speaking = this.lipLevel > 0.06;
    if (now - gaze.movedAt < 2200) {
      gaze.tx = this.pointer.x;
      gaze.ty = -this.pointer.y;
    } else if (now > gaze.next) {
      // most of the time the eyes rest near the person in front of her; the rest
      // are small glances, so she reads as attentive rather than shifty
      const glance = Math.random() < (speaking ? 0.18 : 0.38);
      const spreadX = glance ? (speaking ? 0.26 : 0.40) : 0.13;
      const spreadY = glance ? (speaking ? 0.11 : 0.20) : 0.07;
      gaze.tx = (Math.random() * 2 - 1) * spreadX + (speaking ? 0 : -0.06);
      gaze.ty = (Math.random() * 2 - 1) * spreadY;
      // a glance holds for a beat or two, and about a quarter are quick darts
      gaze.next = now + (glance && Math.random() < 0.3 ? 520 + Math.random() * 420 : 1500 + Math.random() * 2600);
    }
    // real saccades land in ~80ms, so the eyes get there much faster than the head
    gaze.x = damp(gaze.x, gaze.tx, 17, dt);
    gaze.y = damp(gaze.y, gaze.ty, 17, dt);

    // head tracking + gesture, applied on top of the animated pose
    const head = this.bones['Bip01_Head'];
    const neck = this.bones['Bip01_Neck'];
    const sway = Math.sin(now * 0.00035) * 0.022;
    // breathing that drifts instead of ticking like a metronome
    this.breathT = (this.breathT || 0) + dt * (0.20 + 0.05 * Math.sin(now * 0.00007));
    const breath = Math.sin(this.breathT * Math.PI * 2) * 0.0068;
    const yaw = this.pointer.x * 0.42 + gaze.x * 0.10 + g.yaw + sway;
    // while she speaks the head makes the small nods that carry emphasis
    const nod = speaking ? (Math.sin(now * 0.0042) * 0.013 + Math.sin(now * 0.0011) * 0.007) * Math.min(1, this.lipLevel * 1.6) : 0;
    const pitch = -this.pointer.y * 0.22 + gaze.y * 0.05 + nod;
    const roll = g.tilt + this.gesture.shake * Math.sin(now * 0.03) * 0.08;
    _e.set(pitch * 0.45, yaw * 0.45, roll * 0.45, 'YXZ');
    const q = _q.setFromEuler(_e);
    if (neck) neck.quaternion.multiply(q);
    _e.set(pitch * 0.55, yaw * 0.55, roll * 0.55, 'YXZ');
    const q2 = _q2.setFromEuler(_e);
    if (head) head.quaternion.multiply(q2);

    const spine = this.bones['Bip01_Spine1'];
    if (spine) {
      _e.set(breath, g.lean * 0.5 + sway * 0.4, sway * 0.5, 'YXZ');
      spine.quaternion.multiply(_q3.setFromEuler(_e));
    }
    const chest = this.bones['Bip01_Spine2'];
    if (chest) {
      _e.set(-breath * 0.5, sway * 0.3, 0, 'YXZ');
      chest.quaternion.multiply(_q3.setFromEuler(_e));
    }

    // weight shift: hips drift one way and the shoulders follow a beat later,
    // which is what stops a standing idle from reading as a frozen pose
    const pelvis = this.bones['Bip01_Pelvis'];
    const weight = Math.sin(now * 0.00021);
    if (pelvis) {
      _e.set(0, weight * 0.016, -weight * 0.019, 'YXZ');
      pelvis.quaternion.multiply(_q3.setFromEuler(_e));
    }
    const weightLag = Math.sin(now * 0.00021 - 0.9);
    const clavL = this.bones['Bip01_L_Clavicle'];
    const clavR = this.bones['Bip01_R_Clavicle'];
    if (clavL) {
      _e.set(0, 0, breath * 0.35 + weightLag * 0.014, 'YXZ');
      clavL.quaternion.multiply(_q3.setFromEuler(_e));
    }
    if (clavR) {
      _e.set(0, 0, -breath * 0.35 + weightLag * 0.014, 'YXZ');
      clavR.quaternion.multiply(_q3.setFromEuler(_e));
    }

    // blinking
    this.#updateBlink(dt);

    // lip sync
    this.lipLevel = damp(this.lipLevel, this.lipTarget, 12, dt);
    this.#updateLips(now);

    // eye look: the gaze value above, not the raw finger position
    const lookX = gaze.x;
    const lookY = -gaze.y;
    const lookW = 0.26;
    this.morphTargets.set(LOOK_MORPHS[0][0], Math.max(0, -lookX) * lookW);
    this.morphTargets.set(LOOK_MORPHS[0][1], Math.max(0, lookX) * lookW);
    this.morphTargets.set(LOOK_MORPHS[0][2], Math.max(0, lookY) * lookW * 0.7);
    this.morphTargets.set(LOOK_MORPHS[0][3], Math.max(0, -lookY) * lookW * 0.7);
    this.morphTargets.set(LOOK_MORPHS[1][0], Math.max(0, -lookX) * lookW);
    this.morphTargets.set(LOOK_MORPHS[1][1], Math.max(0, lookX) * lookW);
    this.morphTargets.set(LOOK_MORPHS[1][2], Math.max(0, lookY) * lookW * 0.7);
    this.morphTargets.set(LOOK_MORPHS[1][3], Math.max(0, -lookY) * lookW * 0.7);

    // expressions ease toward their target every frame; the mouth layers below
    if (this.face) this.face.update(dt);

    // apply morphs
    for (const [name, bindings] of this.morphMap) {
      let target = this.morphTargets.get(name) ?? 0;
      if (SMILE.includes(name)) target = Math.min(1, target + this.microSmile);
      const cur = this.morphState.get(name) ?? 0;
      const next = damp(cur, target, 14, dt);
      if (Math.abs(next - cur) < 0.0008 && next !== cur) {
        this.morphState.set(name, target);
      } else {
        this.morphState.set(name, next);
      }
      const value = this.morphState.get(name);
      for (const b of bindings) {
        if (b.mesh.morphTargetInfluences) b.mesh.morphTargetInfluences[b.index] = value;
      }
    }
  }

  #updateBlink(dt) {
    const b = this.blink;
    if (b.phase === 0) {
      b.t += dt;
      if (b.t >= b.next) {
        b.phase = 1; b.t = 0;
        // blinks vary: sometimes slow and heavy, sometimes quick
        b.close = 0.055 + Math.random() * 0.05;
        b.open = 0.07 + Math.random() * 0.06;
      }
      this.morphTargets.set(BLINK_L, 0);
      this.morphTargets.set(BLINK_R, 0);
    } else if (b.phase === 1) {
      b.t += dt;
      const k = Math.min(1, b.t / (b.close || 0.075));
      this.morphTargets.set(BLINK_L, k);
      this.morphTargets.set(BLINK_R, k);
      if (k >= 1) { b.phase = 2; b.t = 0; }
    } else {
      b.t += dt;
      const k = Math.max(0, 1 - b.t / (b.open || 0.09));
      this.morphTargets.set(BLINK_L, k);
      this.morphTargets.set(BLINK_R, k);
      if (k <= 0) {
        b.phase = 0; b.t = 0;
        // people double-blink fairly often; a single fixed rhythm reads as a robot
        if (b.second) {
          b.second = false;
          b.next = 0.14 + Math.random() * 0.1;
        } else {
          b.next = 2.0 + Math.random() * 4.0;
          b.second = Math.random() < 0.22;
        }
      }
    }
  }

  #updateLips(now) {
    const dt = Math.min(0.1, Math.max(0.008, (now - (this._lipPrev || now)) / 1000));
    this._lipPrev = now;

    const lvl = this.lipLevel;
    const talking = lvl >= 0.02;
    const name = this.viseme || 'viseme_sil';
    const state = this.visemeState || 'silence';
    const conf = this.visemeConfidence == null ? 1 : this.visemeConfidence;

    // one shape at a time, with a fast attack and a slower release so the mouth
    // does not chatter between neighbouring shapes
    const attack = 0.05;
    const release = state === 'vowel' ? 0.14 : 0.10;
    for (const [key, shape] of Object.entries(VISEME_SHAPES)) {
      const want = (talking && key === name && key !== 'viseme_sil')
        ? Math.min(1, 0.35 + conf * 0.65)
        : 0;
      const cur = this.morphTargets.get(shape) || 0;
      const tau = want > cur ? attack : release;
      this.morphTargets.set(shape, cur + (want - cur) * (1 - Math.exp(-dt / tau)));
    }

    // the jaw follows whichever is wider, the loudness or the open-mouth shape;
    // adding them would open the jaw past the model's limit on loud vowels
    const visemeJaw = (talking && OPEN_JAW.has(name)) ? 0.45 * Math.max(conf, 0.5) : 0;
    this.morphTargets.set(JAW, Math.max(lvl * 0.5, visemeJaw));
  }
}
