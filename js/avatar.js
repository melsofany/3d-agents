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

const MODEL_URL = 'assets/models/agent-layla.glb';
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
// Local axis that swings a Rocketbox jaw open (Bip01_MJaw); checked on f015.
const JAW_BONE_AXIS = new THREE.Vector3(1, 0, 0);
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

// A rig can carry a full face skeleton instead of morph targets. Rocketbox does:
// jaw, three upper-lip bones, three lower-lip bones, both mouth corners, cheeks and
// tongue, all with real skin weights. These coefficients turn the same viseme
// weights the morphs use into small rotations of those bones, so a mouth shapes the
// vowels and consonants instead of only opening and closing.
// off: rotating this rig's lip bones tears the mouth shape
const FACE_BONE_VISEMES = false;
const FACE_BONE_GAIN = { jaw: 0.48, upperLip: 0.42, lowerLip: 0.34, spread: 0.40, pucker: 0.45, puckerIn: 0.55, tongue: 0.32 };
const VISEME_BONES = {
  viseme_sil: {},
  viseme_PP: { pucker: 0.25 },
  viseme_FF: { jaw: 0.10, lowerLip: 1.0 },
  viseme_TH: { jaw: 0.26, tongue: 0.85 },
  viseme_DD: { jaw: 0.20, tongue: 0.5 },
  viseme_kk: { jaw: 0.28 },
  viseme_CH: { jaw: 0.22, pucker: 0.55 },
  viseme_SS: { jaw: 0.10, spread: 0.35 },
  viseme_nn: { jaw: 0.16, tongue: 0.35 },
  viseme_RR: { jaw: 0.18, pucker: 0.45 },
  viseme_aa: { jaw: 0.55, lowerLip: 0.30 },
  viseme_E: { jaw: 0.30, upperLip: 0.50, spread: 0.60 },
  viseme_I: { jaw: 0.20, upperLip: 0.35, spread: 1.0 },
  viseme_O: { jaw: 0.50, upperLip: 0.15, lowerLip: 0.55, pucker: 0.85 },
  viseme_U: { jaw: 0.22, lowerLip: 0.30, pucker: 1.0 }
};
// local axes that move the mouth, measured on f015: X lifts the upper lip, X pushes
// the lower lip out, X stretches the corners wide, Z pulls them into a pucker
const FACE_BONE_AXIS = new THREE.Vector3(1, 0, 0);
const FACE_BONE_PUCKER_AXIS = new THREE.Vector3(0, 0, 1);
const FACE_BONE_PUCKER_IN_AXIS = new THREE.Vector3(0, 1, 0);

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

// The bones the standing pose owns. The idle clip keeps the spine, legs and head;
// these four per side are driven here so the arms read as a person standing.
const ARM_BONES = [
  'Bip01_L_Clavicle', 'Bip01_R_Clavicle',
  'Bip01_L_UpperArm', 'Bip01_R_UpperArm',
  'Bip01_L_Forearm', 'Bip01_R_Forearm',
  'Bip01_L_Hand', 'Bip01_R_Hand'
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

// Map the generated Mixamo biped onto the Rocketbox names used by the app's
// touch regions, idle motion and existing animation clips.
const MIXAMO_TO_APP_BONE = {
  root: 'Bip01', hips: 'Bip01_Pelvis', spine: 'Bip01_Spine',
  spine1: 'Bip01_Spine1', spine2: 'Bip01_Spine2', neck: 'Bip01_Neck', head: 'Bip01_Head',
  leftshoulder: 'Bip01_L_Clavicle', rightshoulder: 'Bip01_R_Clavicle',
  leftarm: 'Bip01_L_UpperArm', rightarm: 'Bip01_R_UpperArm',
  leftforearm: 'Bip01_L_Forearm', rightforearm: 'Bip01_R_Forearm',
  lefthand: 'Bip01_L_Hand', righthand: 'Bip01_R_Hand',
  leftupleg: 'Bip01_L_Thigh', rightupleg: 'Bip01_R_Thigh',
  leftleg: 'Bip01_L_Calf', rightleg: 'Bip01_R_Calf',
  leftfoot: 'Bip01_L_Foot', rightfoot: 'Bip01_R_Foot',
  lefttoebase: 'Bip01_L_Toe0', righttoebase: 'Bip01_R_Toe0'
};
function canonicalRigBone(name) {
  const raw = normBone(name);
  if (raw === 'Bip01' || raw.startsWith('Bip01_')) return raw;
  const token = raw.replace(/^mixamorig[:_]?/i, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
  return MIXAMO_TO_APP_BONE[token] || raw;
}

function retargetQuaternionTrack(track, sourceRest, targetRest) {
  const offset = targetRest.clone().multiply(sourceRest.clone().invert());
  const value = new THREE.Quaternion();
  for (let i = 0; i < track.values.length; i += 4) {
    value.fromArray(track.values, i).premultiply(offset).normalize().toArray(track.values, i);
  }
}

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
    this.rigTrackNames = new Map();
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
    // Safari on iPhone/iPad does not expose deviceMemory or NetworkInformation.
    // Treat touch Macs (iPadOS desktop mode) the same way so they do not fall
    // through to desktop-only GTAO, pixel ratio, and shadow settings.
    const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent || '')
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const lowPower = isIOS || (navigator.deviceMemory && navigator.deviceMemory <= 4)
      || navigator.connection?.saveData
      || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4);
    this.lowPower = !!lowPower;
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

    // A full PMREM pass is expensive on iOS GPUs and is not required to show
    // the character; the hemisphere and directional lights remain as fallback.
    if (!lowPower) {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      pmrem.dispose();
    }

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

    this.#initLiveScreen();
    this.#addContactShadow();
    this.#resize();
    window.addEventListener('resize', () => this.#resize());
    if (window.visualViewport) window.visualViewport.addEventListener('resize', () => this.#resize());
    document.addEventListener('visibilitychange', () => this.#syncLoop());
  }


  #initLiveScreen() {
    this.screenCanvas = document.createElement('canvas');
    this.screenCanvas.width = 1024;
    this.screenCanvas.height = 576;   // 16:9, so a captured frame fills the panel
    this.screenCtx = this.screenCanvas.getContext('2d');
    this.screenTexture = new THREE.CanvasTexture(this.screenCanvas);
    this.screenTexture.colorSpace = THREE.SRGBColorSpace;
    this.screenTexture.anisotropy = 8;
    // The monitor's content hook. Empty by default: whoever owns the screen plugs
    // content in with setScreenContent() and nothing changes until they do.
    this.screenContent = null;
    this.screenDraw = null;
    this.screenMesh = null;
    this.#drawScreen({ status: 'ready', title: '', detail: '', progress: 0 });
    this.#redrawWhenFontsReady();
  }

  #addContactShadow() {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(0,0,0,0.62)');
    g.addColorStop(0.32, 'rgba(0,0,0,0.34)');
    g.addColorStop(0.62, 'rgba(0,0,0,0.12)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(c);
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.78 });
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
    if (this.roomNav?.enabled) {
      const horizontal = THREE.MathUtils.degToRad(72);
      const vertical = 2 * Math.atan(Math.tan(horizontal / 2) / this.camera.aspect);
      // A tall phone screen turns that horizontal field into a 110 degree vertical
      // one, which shrank the room to a diorama and bent everything near the edges.
      // Cap it so the room reads like a photograph rather than a fisheye.
      this.camera.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(vertical), 55, 80);
    }
    this.camera.updateProjectionMatrix();
    if (this.roomNav?.enabled) this.#applyRoomCamera();
    else this.#frame();
  }

  #frame() {
    if (!this.height) return;
    const h = this.height;
    const vFov = (this.camera.fov * Math.PI) / 180;
    // visible height at distance d is 2·d·tan(vFov/2); fit the whole figure with a small margin
    const dV = (h * 1.12) / (2 * Math.tan(vFov / 2));
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect);
    const dH = 0.4 / Math.tan(hFov / 2);
    const dist = Math.max(dV, dH);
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
    this.rigTrackNames.clear();
    this.pickMeshes = [];
    this.feetBones = [];
    this.ready = false;
  }

  async load(url = MODEL_URL, onProgress) {
    this.modelUrl = url;   // so a wrong body in a room is one line away from being seen
    const isCustomLayla = this.modelUrl?.includes('agent-layla-custom');
    const loader = this.#loader();
    this.#resetAvatar();

    const gltf = await loader.loadAsync(url, (e) => {
      if (onProgress && e.total) onProgress(Math.min(0.99, e.loaded / e.total));
    });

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
          // Layla's generated GLB packs skin and fabric into one textured material.
          // Its ORM atlas already carries per-pixel roughness, so the scalar stays at 1
          // and lets the map drive it: one flat roughness over skin, blazer and hair is
          // the other half of the plastic look. The environment is bright enough now to
          // show in the specular, and the normal map is turned back up so fabric and
          // skin have surface instead of a painted sheen.
          if (isCustomLayla && o.material.isMeshStandardMaterial) {
            o.material.metalness = 0;
            o.material.roughness = 1.0;
            o.material.envMapIntensity = 1.0;
            if (o.material.normalScale) o.material.normalScale.setScalar(1.18);
            o.material.needsUpdate = true;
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
      if (o.isBone) {
        const rawName = normBone(o.name);
        const canonical = canonicalRigBone(o.name);
        this.regions.set(rawName, o);
        this.regions.set(canonical, o);
        this.rigTrackNames.set(canonical, o.name);
        // The arm chain's rest pose, captured before any clip touches it. The
        // standing pose is built from these instead of from the idle clip, whose
        // arms end up clasped behind her back on this rig.
        // keyed by the canonical name so a Mixamo-rigged body (the generated ones,
        // and the MetaPerson export when it lands) gets the same standing pose
        if (ARM_BONES.includes(canonical)) {
          if (!this.bindArm) this.bindArm = new Map();
          this.bindArm.set(canonical, o.quaternion.clone());
        }
      }
    });
    if (!this.pickMeshes.length) {
      this.avatar.traverse(o => { if (o.isSkinnedMesh) this.pickMeshes.push(o); });
    }

    const wantClips = clipsUrlFor(this.gender);
    const clipsKey = this.modelUrl?.includes('agent-layla-custom') ? `${wantClips}::layla-custom` : wantClips;
    this.scene.add(this.avatar);
    this.scene.traverse((o) => { if (o.isMesh && !o.userData.isShadowDisc && o.material && !o.material.transparent) o.receiveShadow = true; });

    // settle the idle pose first so the feet, not the bind pose, sit on the floor
    if (this.clipsKey === clipsKey && this.clips && this.clips[this.baseName]) {
      const settle = new THREE.AnimationMixer(this.avatar);
      const a = settle.clipAction(this.clips[this.baseName]);
      a.play();
      settle.update(0.7);
      a.stop();
    }

    // Normalise the unit space first: a rigged model exported in centimetres would
    // otherwise measure 172 units tall and swamp the camera. This brings any model
    // to a 1.72m figure, so the framing below holds for every character.
    // Precise bounds are required for SkinnedMesh: the static geometry bounds can
    // be much shorter than the posed body when the bind pose rotates the mesh.
    const preciseBounds = /agent-layla-custom|agent-f01\d/.test(this.modelUrl || '');
    if (preciseBounds) {
      this.avatar.updateMatrixWorld(true);
      this.avatar.traverse((o) => { if (o.isSkinnedMesh && o.skeleton) o.skeleton.update(); });
    }
    const pre = new THREE.Box3().setFromObject(this.avatar, preciseBounds);
    const preY = pre.getSize(new THREE.Vector3()).y;
    // Some exports (FBX unit scale) keep the skin geometry in a different unit space
    // than the skeleton, so the geometry box is a fraction of the posed figure. When
    // the skeleton is clearly the larger of the two, measure the bones instead.
    const boneSpanOf = () => {
      const bb = new THREE.Box3();
      const v = new THREE.Vector3();
      this.avatar.updateMatrixWorld(true);
      this.avatar.traverse((o) => { if (o.isBone) bb.expandByPoint(o.getWorldPosition(v)); });
      return bb;
    };
    let boneBox = boneSpanOf();
    let boneY = boneBox.getSize(new THREE.Vector3()).y;
    const boneRig = boneY > 0.3 && preY > 0 && boneY > preY * 1.4;
    const spanY = boneRig ? boneY * 1.12 : preY;
    if (spanY > 0) {
      const k = 1.72 / spanY;
      if (Math.abs(k - 1) > 0.02) this.avatar.scale.multiplyScalar(k);
    }
    if (boneRig) { boneBox = boneSpanOf(); boneY = boneBox.getSize(new THREE.Vector3()).y; }

    // measure the figure for framing; the feet are planted every frame in #update
    if (preciseBounds) {
      this.avatar.updateMatrixWorld(true);
      this.avatar.traverse((o) => { if (o.isSkinnedMesh && o.skeleton) o.skeleton.update(); });
    }
    const box = boneRig ? boneBox : new THREE.Box3().setFromObject(this.avatar, preciseBounds);
    const size = box.getSize(new THREE.Vector3());
    this.height = size.y;
    // a bone-measured box stops at the toe joint, which sits above the sole
    this.avatar.position.y -= boneRig ? box.min.y - 0.05 : box.min.y;
    if (isCustomLayla) {
      // A low-energy, shadowless front fill keeps her face and jacket readable in
      // both the HDRI desktop path and the lighter iOS lighting path. Parent it to
      // Layla so it follows her existing room movement without touching the rig.
      // Short range on purpose: a wide fill here lands on the parquet as a warm
      // pool around her feet. At 1.3m it lifts her face and jacket and dies before
      // it reaches the floor.
      const fill = new THREE.PointLight(0xffeadc, 0.75, 1.3, 2);
      fill.name = 'layla-soft-fill';
      fill.position.set(0, 1.62 / (this.avatar.scale.y || 1), 0.72 / (this.avatar.scale.z || 1));
      fill.castShadow = false;
      this.avatar.add(fill);
    }
    this.feetBones = ['Bip01_L_Toe0', 'Bip01_R_Toe0', 'Bip01_L_Foot', 'Bip01_R_Foot']
      .map(n => this.regions.get(n)).filter(Boolean);
    this.shadowMesh.scale.setScalar(this.height * 0.62);
    this.shadowMesh.position.y = 0.016;
    this.#frame();

    // bones
    this.bones = {};
    for (const key of ['Bip01_Head', 'Bip01_Neck', 'Bip01_Spine2', 'Bip01_Spine1', 'Bip01_Spine', 'Bip01_Pelvis', 'Bip01_L_Clavicle', 'Bip01_R_Clavicle']) {
      this.bones[key] = this.regions.get(key) || this.avatar.getObjectByName(key) || null;
    }
    for (const b of Object.values(this.bones)) {
      if (b) b.userData.rest = b.quaternion.clone();
    }
    // A rig can talk without viseme morphs: Rocketbox carries a jaw bone instead.
    // Drive that bone from the same open-mouth weight the morphs use, so lip sync
    // works on both kinds of model.
    this.jawBone = null;
    if (!this.morphMap.has(JAW)) {
      const jaw = this.avatar.getObjectByName('Bip01_MJaw')
        || this.avatar.getObjectByName('mixamorig:Jaw')
        || this.avatar.getObjectByName('Jaw');
      if (jaw) {
        jaw.userData.rest = jaw.quaternion.clone();
        this.jawBone = jaw;
      }
    }

    // the rest of the face, for rigs whose mouth is bones rather than blendshapes
    this.faceBones = null;
    if (!this.morphMap.has(VISEME_SHAPES.viseme_aa)) {
      const take = names => names
        .map(n => this.avatar.getObjectByName(n))
        .filter(Boolean);
      const corners = take(['Bip01_LMouthCorner', 'Bip01_RMouthCorner']);
      const faceBones = {
        upperLip: take(['Bip01_MUpperLip', 'Bip01_LUpperlip', 'Bip01_RUpperlip']),
        lowerLip: take(['Bip01_MBottomLip', 'Bip01_LMouthBottom', 'Bip01_RMouthBottom']),
        corners,
        tongue: take(['Bip01_MTongue'])
      };
      const any = faceBones.upperLip.length + faceBones.lowerLip.length + corners.length;
      if (any > 2) {
        for (const b of [...faceBones.upperLip, ...faceBones.lowerLip, ...corners, ...faceBones.tongue]) {
          if (!b.userData.rest) b.userData.rest = b.quaternion.clone();
        }
        faceBones.cornerSign = corners.map(b => (/(^|_)L/.test(b.name.replace(/^Bip01_/, '')) ? 1 : -1));
        this.faceBones = faceBones;
        this.#buildMouth();
      }
    }

    // Expressions ride on the same morph weights the visemes use, but the jaw is
    // left to the lip-sync layer, so 'surprise' cannot fight it.
    this.face = new ExpressionController({
      setMorph: (n, v) => this.morphTargets.set(n, v),
      skip: ['AK_25_JawOpen'],
      fade: 0.22
    });

    // The model is the blocking visual asset; animation clips are not. Start
    // their download in the background so a slow phone never sits at 99% while
    // waiting for a second GLB that is not needed to show the room.
    this.mixer = new THREE.AnimationMixer(this.avatar);
    if (this.clipsKey === clipsKey && this.clips) this.#activateBaseClip();
    else {
      this.clips = {};
      this.clipsKey = null;
      this.restPelvisHeight = null;
      this.clipLoad = this.#loadClips(loader, wantClips, this.avatar, this.mixer, clipsKey, new Map(this.rigTrackNames));
    }

    this.mixer.addEventListener('finished', () => this.#endOneShot());

    this.ready = true;
    if (onProgress) onProgress(1);
    this.#syncLoop();
    return this;
  }

  #activateBaseClip() {
    const clip = this.clips?.[this.baseName] || this.clips?.idle;
    if (!clip || !this.mixer) return;
    this.baseAction = this.mixer.clipAction(clip);
    this.baseAction.play();
  }

  async #loadClips(loader, wantClips, avatar, mixer, clipsKey, rigTrackNames) {
    try {
      let clipGltf;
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
      let restPelvisHeight = null;
      try {
        const idx = await clipsIndex();
        const sk = idx && idx.skeletons && idx.skeletons[this.gender === 'male' ? 'male' : 'female'];
        restPelvisHeight = (sk && sk.restPelvisHeight) || null;
      } catch (_) {}

      // The user may switch agents while this non-blocking request is in flight.
      if (this.avatar !== avatar || this.mixer !== mixer) return;
      const customRig = this.modelUrl?.includes('agent-layla-custom');
      // A Rocketbox FBX converted here carries the original bone rest orientations,
      // which are not the ones the shared clip set was authored against. Same fix as
      // the generated body: re-express each clip rotation in this rig's rest frame.
      const restCorrected = customRig || /agent-f01\d/.test(this.modelUrl || '');
      const sourceRest = new Map();
      if (restCorrected) {
        clipGltf.scene.traverse((o) => {
          const key = canonicalRigBone(o.name);
          if (rigTrackNames.has(key) && !sourceRest.has(key)) sourceRest.set(key, o.quaternion.clone());
        });
      }
      const available = new Set();
      avatar.traverse(o => available.add(o.name));
      const rocketboxRig = available.has('Bip01_Pelvis');
      const clips = {};
      for (const clip of clipGltf.animations) {
        if (rocketboxRig) {
          const usable = clip.tracks.filter(t => available.has(t.name.split('.')[0]));
          if (usable.length < clip.tracks.length * 0.5) continue;
          if (!restCorrected) {
            clips[clip.name] = clip;
            continue;
          }
          const tracks = [];
          for (const track of usable) {
            if (!track.name.endsWith('.quaternion')) continue;
            const bone = track.name.slice(0, track.name.indexOf('.'));
            const sourceBind = sourceRest.get(canonicalRigBone(bone));
            const target = avatar.getObjectByName(bone);
            if (!sourceBind || !target) continue;
            const mapped = track.clone();
            retargetQuaternionTrack(mapped, sourceBind, target.quaternion);
            tracks.push(mapped);
          }
          if (tracks.length < 12) continue;
          const mappedClip = clip.clone();
          mappedClip.tracks = tracks;
          clips[clip.name] = mappedClip;
          continue;
        }

        const tracks = [];
        for (const track of clip.tracks) {
          const dot = track.name.indexOf('.');
          if (dot < 0) continue;
          const sourceBone = track.name.slice(0, dot);
          const canonical = canonicalRigBone(sourceBone);
          const targetBone = rigTrackNames.get(canonical);
          if (!targetBone || !available.has(targetBone)) continue;
          if (customRig && track.name.slice(dot) !== '.quaternion') continue;
          const mapped = track.clone();
          mapped.name = `${targetBone}${track.name.slice(dot)}`;
          if (customRig) {
            const sourceBind = sourceRest.get(canonical);
            const target = avatar.getObjectByName(targetBone);
            if (!sourceBind || !target) continue;
            retargetQuaternionTrack(mapped, sourceBind, target.quaternion);
          }
          tracks.push(mapped);
        }
        if (tracks.length < Math.min(12, Math.max(3, clip.tracks.length * 0.35))) continue;
        const mappedClip = clip.clone();
        mappedClip.tracks = tracks;
        clips[clip.name] = mappedClip;
      }
      this.clips = clips;
      this.clipsKey = clipsKey;
      this.restPelvisHeight = restPelvisHeight;
      this.#activateBaseClip();
      this.#syncLoop();
    } catch (e) {
      if (this.avatar === avatar && this.mixer === mixer) {
        console.warn('clips failed to load', e);
        this.clips = {};
        this.clipsKey = null;
      }
    }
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
    if (!this.ready || !this.clips) return false;
    // A greeting one-shot runs for the first seconds after the room opens. A command
    // has to win over it, otherwise «روحي هناك» says she is walking and then does not.
    if (this.oneShot) this.#endOneShot();
    // Offsets are from her home spot, so a walk keeps her in the same part of the room.
    if (this.roomNav) {
      this.roomNav.moveInput = { x: 0, z: 0 };
      this.roomNav.manualPosition = false;
    }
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
    if (!this.screenFocus) return;
    // 1.15 fills most of the frame with the whole panel still inside it
    this.screenZoomK = this.screenZoomK || 1.15;
    if (this.screenMesh) {
      const p = new THREE.Vector3();
      this.screenMesh.getWorldPosition(p);
      this.screenFocusTarget = p;
    }
  }

  /** Pinch or +/- while the screen is in close-up. 1 = fills the frame. */
  zoomScreen(delta) {
    if (!this.screenFocus) return;
    const k = (this.screenZoomK || 1.15) * Math.exp(-delta * 0.0016);
    this.screenZoomK = Math.max(1, Math.min(3.2, k));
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
  /**
   * Put real content on the monitor instead of the built-in agent views.
   *   setScreenContent({ draw(ctx, W, H, t) })   a live canvas, redrawn every frame
   *   setScreenContent({ image })                an <img>, drawn 1:1 every frame
   *   setScreenContent({ video })                a <video>, so the screen plays
   *   setScreenContent({ canvas })               another canvas, used as the source
   *   setScreenContent({ texture })              a ready THREE texture
   *   setScreenContent(null)                     hand it back to the built-in views
   * Nothing is drawn until content is set, so the room is unchanged by default.
   */
  setScreenContent(content) {
    this.screenContent = content || null;
    const mesh = this.screenMesh;
    if (mesh && mesh.material) {
      if (!this.screenBaseMap) this.screenBaseMap = mesh.material.map;
      mesh.material.map = (content && content.texture) || this.screenBaseMap;
      mesh.material.needsUpdate = true;
    }
    let draw = null;
    if (content && typeof content.draw === 'function') draw = content.draw;
    else if (content) {
      const src = content.image || content.video || content.canvas;
      if (src) draw = (ctx, W, H) => { ctx.drawImage(src, 0, 0, W, H); };
    }
    this.screenDraw = draw;
    if (this.screenTexture) this.screenTexture.needsUpdate = true;
  }

  setScreen(task) {
    if (this.screenDraw || this.feedOn) return;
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
    if (this.screenDraw || this.feedOn) return;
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
    // the agent's own frame feed owns the screen: the old page-shot loop must not
    // paint over it with whatever page it was pointed at
    if (this.feedOn) return;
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

  /**
   * Follow an agent's live screen.
   *
   * `fetchState` is async and answers one of three things, which are the three
   * layers the monitor can show:
   *   { kind: 'frame', blob }        a real capture -> the picture
   *   { kind: 'step', name, step }   no capture, but the agent is working -> a status panel
   *   { kind: 'stopped' }            nothing at all -> the calm stopped state
   *
   * One request at a time: the next one is scheduled only after the previous has
   * settled, so a slow network never stacks requests, and a hidden tab pauses it.
   * Going up to a frame is immediate; dropping down a layer waits for a second
   * answer, so one lost request never blanks a working screen.
   */
  startFrameFeed(fetchState, { everyMs = 1000, name = '' } = {}) {
    this.stopFrameFeed();
    this.stopShotLoop();
    this.shotUrl = '';
    if (typeof fetchState !== 'function' || !this.screenCtx) return false;
    this.feedOn = true;
    this.feedFails = 0;
    this.feedDown = 0;
    this.feedKind = '';
    this.feedName = name || '';
    this.feedStep = '';
    const step = async () => {
      if (!this.feedOn) return;
      if (typeof document !== 'undefined' && document.hidden) {
        this.feedTimer = setTimeout(step, everyMs);
        return;
      }
      let next;
      try {
        next = await fetchState();
        this.feedFails = 0;
      } catch (e) {
        // A 401 is the server answering plainly: this device has no valid token.
        // That is a setup fact, not a lost request, so it shows at once.
        if (e && e.unpaired) {
          next = { kind: 'unpaired' };
        } else {
          this.feedFails++;
          next = this.feedFails >= 2 ? { kind: 'stopped' } : null;
        }
      }
      if (next && this.feedOn) await this.#applyFeedState(next);
      if (this.feedOn) this.feedTimer = setTimeout(step, everyMs);
    };
    step();
    return true;
  }

  async #applyFeedState(next) {
    const kind = next.kind || 'stopped';
    const rank = { stopped: 0, unpaired: 1, step: 2, frame: 3 };
    const changed = kind !== this.feedKind;
    if (changed && rank[kind] < rank[this.feedKind || 'stopped']) {
      // a downgrade has to be confirmed by a second answer before it shows
      if (++this.feedDown < 2) return;
    }
    this.feedDown = 0;
    if (kind === 'frame' && next.blob) {
      const objUrl = URL.createObjectURL(next.blob);
      const img = new Image();
      try {
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = objUrl; });
      } catch (e) {
        URL.revokeObjectURL(objUrl);
        return;
      }
      if (this.feedObjectUrl) URL.revokeObjectURL(this.feedObjectUrl);
      this.feedObjectUrl = objUrl;
      this.feedImage = img;
      this.feedKind = 'frame';
      this.feedStep = '';
      this.feedAgeMs = next.ageMs || 0;
      this.#drawFeedFrame(true);
      return;
    }
    // The body follows the same state that feeds the screen: a work step reads as
    // typing at the desk, a live frame as leaning into the search, nothing as idle.
    this.workState = kind === 'step' ? 'typing' : (kind === 'frame' ? 'searching' : 'idle');
    if (kind === 'unpaired') {
      if (this.feedKind === 'unpaired') return;
      this.feedKind = 'unpaired';
      this.feedStep = '';
      this.#drawFeedUnpaired();
      return;
    }
    if (kind === 'step') {
      const text = next.step || '';
      if (this.feedKind === 'step' && text === this.feedStep) return;
      this.feedStep = text;
      this.feedKind = 'step';
      if (next.name) this.feedName = next.name;
      this.#drawFeedStep();
      return;
    }
    if (this.feedKind !== 'stopped') {
      this.feedKind = 'stopped';
      this.#drawFeedStopped();
    }
  }

  stopFrameFeed() {
    this.feedOn = false;
    if (this.feedTimer) clearTimeout(this.feedTimer);
    this.feedTimer = null;
    if (this.feedObjectUrl) { URL.revokeObjectURL(this.feedObjectUrl); this.feedObjectUrl = null; }
  }

  get showingFeed() { return !!this.feedOn; }

  /** What she is doing right now, for the body: typing, thinking, searching, idle. */
  setWorkState(state) {
    this.workState = String(state || 'idle');
  }

  // Layer 1: the real capture, letterboxed so nothing is cropped.
  #drawFeedFrame(fresh) {
    const c = this.screenCtx;
    if (!c) return;
    const W = this.screenCanvas.width, H = this.screenCanvas.height;
    c.fillStyle = '#0a0f18';
    c.fillRect(0, 0, W, H);
    const img = this.feedImage;
    if (img) {
      const k = Math.min(W / img.width, H / img.height);
      const dw = img.width * k, dh = img.height * k;
      c.globalAlpha = fresh ? 0.82 : 1;
      c.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
      c.globalAlpha = 1;
      if (fresh) setTimeout(() => { if (this.feedKind === 'frame') this.#drawFeedFrame(false); }, 90);
    }
    this.#drawFeedBadge(true);
    if (this.screenTexture) this.screenTexture.needsUpdate = true;
  }

  // Layer 2: no capture yet, but the agent is mid-step. A work screen, not an off one.
  #drawFeedStep() {
    const c = this.screenCtx;
    if (!c) return;
    const W = this.screenCanvas.width, H = this.screenCanvas.height;
    const FONT = '"SF Arabic", "Geeza Pro", "Noto Sans Arabic", "Segoe UI", Arial, system-ui, sans-serif';
    const bg = c.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0b1526');
    bg.addColorStop(1, '#132540');
    c.fillStyle = bg;
    c.fillRect(0, 0, W, H);
    c.fillStyle = 'rgba(255,255,255,0.07)';
    c.fillRect(0, 0, W, 92);
    c.fillStyle = '#7aa2ff';
    c.fillRect(0, 0, W, 7);

    c.direction = 'rtl';
    c.textBaseline = 'middle';
    c.textAlign = 'right';
    c.fillStyle = '#43d18f';
    c.beginPath(); c.arc(W - 40, 48, 10, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#dfe8fb';
    c.font = `bold 34px ${FONT}`;
    c.fillText(this.feedName || 'الوكيل', W - 62, 48);
    c.fillStyle = '#8fb6ff';
    c.font = `26px ${FONT}`;
    c.fillText('شغال دلوقتي', W - 62 - 150, 48);

    c.fillStyle = '#9fb3d1';
    c.font = `24px ${FONT}`;
    c.fillText('آخر خطوة', W - 56, 168);
    c.fillStyle = '#eaf1ff';
    c.font = `bold 38px ${FONT}`;
    const lines = this.#wrap(c, this.feedStep || '…', W - 112, 2);
    let y = 232;
    for (const l of lines) { c.fillText(l, W - 56, y); y += 52; }

    c.fillStyle = '#6b7f9e';
    c.font = `22px ${FONT}`;
    c.fillText('أول ما تيجي صورة من الشغل هتظهر هنا', W - 56, H - 56);
    this.#drawFeedBadge(false);
    if (this.screenTexture) this.screenTexture.needsUpdate = true;
  }

  // Layer 0: the device has no valid token, so the server refuses every request.
  // Said as the setup problem it is, with the one thing to do about it.
  #drawFeedUnpaired() {
    const c = this.screenCtx;
    if (!c) return;
    const W = this.screenCanvas.width, H = this.screenCanvas.height;
    const FONT = '"SF Arabic", "Geeza Pro", "Noto Sans Arabic", "Segoe UI", Arial, system-ui, sans-serif';
    const bg = c.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#12100c');
    bg.addColorStop(1, '#1d1710');
    c.fillStyle = bg;
    c.fillRect(0, 0, W, H);
    c.fillStyle = '#e0c86a';
    c.fillRect(0, 0, W, 7);
    c.direction = 'rtl';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = '#f0d98a';
    c.font = `bold 40px ${FONT}`;
    c.fillText('الجهاز مش متزاوج', W / 2, H / 2 - 40);
    c.fillStyle = '#c9d3e4';
    c.font = `26px ${FONT}`;
    c.fillText('افتح الإعدادات ⚙ والصق رمز الاتصال', W / 2, H / 2 + 22);
    c.fillStyle = '#8d9ab0';
    c.font = `22px ${FONT}`;
    c.fillText('من غير الرمز السيرفر مش بيرد على أي طلب', W / 2, H / 2 + 70);
    c.textAlign = 'right';
    this.#drawFeedBadge(false);
    if (this.screenTexture) this.screenTexture.needsUpdate = true;
  }

  // Layer 3: nothing to show. Said plainly, once.
  #drawFeedStopped() {
    const c = this.screenCtx;
    if (!c) return;
    const W = this.screenCanvas.width, H = this.screenCanvas.height;
    const FONT = '"SF Arabic", "Geeza Pro", "Noto Sans Arabic", "Segoe UI", Arial, system-ui, sans-serif';
    const bg = c.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0a0f18');
    bg.addColorStop(1, '#121a26');
    c.fillStyle = bg;
    c.fillRect(0, 0, W, H);
    c.direction = 'rtl';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = '#e0876a';
    c.font = `bold 42px ${FONT}`;
    c.fillText('الشاشة واقفة', W / 2, H / 2 - 22);
    c.fillStyle = '#9fb3d1';
    c.font = `26px ${FONT}`;
    c.fillText('مفيش وكيل بيرفع صورة دلوقتي', W / 2, H / 2 + 36);
    c.textAlign = 'right';
    this.#drawFeedBadge(false);
    if (this.screenTexture) this.screenTexture.needsUpdate = true;
  }

  // A small name plate so the monitor says whose screen it is, in every layer.
  #drawFeedBadge(live) {
    const c = this.screenCtx;
    if (!c || !this.feedName) return;
    const W = this.screenCanvas.width, H = this.screenCanvas.height;
    const FONT = '"SF Arabic", "Geeza Pro", "Noto Sans Arabic", "Segoe UI", Arial, system-ui, sans-serif';
    c.direction = 'rtl';
    c.textAlign = 'right';
    c.textBaseline = 'middle';
    c.fillStyle = 'rgba(8,12,20,0.62)';
    c.fillRect(W - 250, H - 58, 250, 58);
    c.fillStyle = live ? '#43d18f' : '#e0c86a';
    c.beginPath(); c.arc(W - 30, H - 29, 8, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#dfe8fb';
    c.font = `bold 24px ${FONT}`;
    c.fillText(this.feedName, W - 50, H - 28);
    const age = this.feedAgeMs || 0;
    if (age > 90000) {
      const mins = Math.round(age / 60000);
      const when = mins >= 60 ? `${Math.round(mins / 60)} س` : `${mins} د`;
      c.fillStyle = '#e0c86a';
      c.font = `20px ${FONT}`;
      c.fillText(`آخر تحديث قبل ${when}`, W - 50, H - 6);
    }
  }

  /** Push the camera back if it is closer to the head than a wide shot allows. */
  #keepCameraOut() {
    const cam = this.camera;
    if (!cam || !this.avatar) return;
    // The close-up looks at the screen, not at her: this guard is about the body.
    if (this.screenFocus || (this.focusAmount || 0) > 0.4) return;
    const head = this.regions && this.regions.get('Bip01_Head');
    const target = new THREE.Vector3();
    if (head) head.getWorldPosition(target); else this.avatar.getWorldPosition(target);
    const min = (this.height || 1.72) * 1.75;
    const dir = cam.position.clone().sub(target);
    const d = dir.length();
    if (d >= min) return;
    if (d < 1e-4) dir.set(0, 0.15, 1);
    dir.normalize().multiplyScalar(min);
    cam.position.copy(target).add(dir);
    cam.lookAt(target.x, target.y - (this.height || 1.72) * 0.18, target.z);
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
      if (!this.screenCtx || this.screenDraw || this.feedOn) return;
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

  enableRoomNavigation({ center, bounds, obstacles = [], minDistance = 2.55, maxDistance = 11.5 } = {}) {
    const c = center || { x: 0, y: 0.88, z: -1.6 };
    const target = new THREE.Vector3(c.x || 0, c.y ?? 0.88, c.z || 0);
    // Start far enough back to show the broad room, with extra zoom range for detail.
    this.camera.position.set(c.x, 2.3, c.z + 7.0);
    const offset = this.camera.position.clone().sub(target);
    const distance = Math.max(0.1, offset.length());
    const yaw = Math.atan2(offset.x, offset.z);
    const pitch = Math.asin(THREE.MathUtils.clamp(offset.y / distance, -1, 1));
    const initialDistance = THREE.MathUtils.clamp(distance, minDistance, maxDistance);
    this.roomNav = {
      enabled: true,
      active: true,
      target,
      yaw,
      pitch,
      distance: initialDistance,
      initial: { yaw, pitch, distance: initialDistance },
      minDistance,
      maxDistance,
      bounds: bounds || { minX: -4.35, maxX: 4.35, minZ: -1.78, maxZ: 7.08 },
      obstacles: Array.isArray(obstacles) ? obstacles : [],
      moveInput: { x: 0, z: 0 },
      manualPosition: false,
      cameraBounds: { minX: -4.65, maxX: 4.65, minY: 0.16, maxY: 4.16, minZ: -1.84, maxZ: 7.3 }
    };
    this.canvas.style.touchAction = 'none';
    this.canvas.tabIndex = 0;
    this.#resize();
  }

  setRoomMovement(x = 0, z = 0) {
    const nav = this.roomNav;
    if (!nav?.enabled) return false;
    const length = Math.hypot(x, z);
    const scale = length > 1 ? 1 / length : 1;
    nav.moveInput = length > 0.02 ? { x: x * scale, z: z * scale } : { x: 0, z: 0 };
    if (length > 0.02) {
      nav.active = true;
      nav.manualPosition = true;
      this.screenFocus = false;
      this.focusAmount = 0;
      this.screenFocusTarget = null;
      this.walk = null;
      if (this.seated) this.standUp();
      if (this.oneShot) this.#endOneShot();
      if (!this.oneShot && !this.seated && this.baseName !== 'walk') this.#setBase('walk');
    } else if (!this.walk && !this.oneShot && !this.seated && this.baseName === 'walk') {
      this.#setBase('idle_breathe');
    }
    return true;
  }

  #applyRoomCamera() {
    const nav = this.roomNav;
    if (!nav?.enabled || !nav.active) return;
    const c = Math.cos(nav.pitch);
    const b = nav.cameraBounds;
    const h = this.height || 1.72;
    // Seated, the monitor is what the shot is about. The room camera is lifted and
    // its look point moves toward the desk, so the screen reads over her shoulder
    // instead of her head sitting in the middle of it. Zero when standing.
    const seat = this.camSwing || 0;
    const lift = h * 0.30 * seat;
    this.camera.position.set(
      THREE.MathUtils.clamp(nav.target.x + nav.distance * Math.sin(nav.yaw) * c, b.minX, b.maxX),
      THREE.MathUtils.clamp(nav.target.y + nav.distance * Math.sin(nav.pitch) + lift, b.minY, b.maxY),
      THREE.MathUtils.clamp(nav.target.z + nav.distance * Math.cos(nav.yaw) * c, b.minZ, b.maxZ)
    );
    const look = this.chairSpot || { x: 0, z: 0 };
    const lx = nav.target.x + (look.x * 0.30 - nav.target.x) * seat;
    const lz = nav.target.z + (look.z * 0.30 - nav.target.z) * seat;
    this.camera.lookAt(lx, nav.target.y + h * 0.10 * seat, lz);
  }

  orbitRoom(dx, dy) {
    const nav = this.roomNav;
    if (!nav?.enabled) return;
    nav.active = true;
    this.screenFocus = false;
    this.focusAmount = 0;
    this.screenFocusTarget = null;
    nav.yaw -= dx * 0.0054;
    nav.pitch = THREE.MathUtils.clamp(nav.pitch - dy * 0.0048, -0.58, 0.58);
    this.#applyRoomCamera();
  }

  zoomRoom(delta) {
    const nav = this.roomNav;
    if (!nav?.enabled) return;
    nav.active = true;
    this.screenFocus = false;
    this.focusAmount = 0;
    this.screenFocusTarget = null;
    nav.distance = THREE.MathUtils.clamp(nav.distance * Math.exp(delta * 0.001), nav.minDistance, nav.maxDistance);
    this.#applyRoomCamera();
  }

  resetRoomView() {
    const nav = this.roomNav;
    if (!nav?.enabled) return;
    nav.active = true;
    nav.yaw = nav.initial.yaw;
    nav.pitch = nav.initial.pitch;
    nav.distance = nav.initial.distance;
    this.screenFocus = false;
    this.focusAmount = 0;
    this.screenFocusTarget = null;
    this.#applyRoomCamera();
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
    if (this.roomNav?.active) {
      if (this.roomNav.manualPosition) {
        this.roomNav.target.x = damp(this.roomNav.target.x, this.rootOffset.x, 2.2, dt);
        this.roomNav.target.z = damp(this.roomNav.target.z, this.rootOffset.z, 2.2, dt);
      }
      this.#applyRoomCamera();
    } else {
      // follow the figure when it walks, so it never leaves the frame
      this.camFollowX = damp(this.camFollowX || 0, (this.avatar ? this.avatar.position.x : 0) * 0.6, 3.2, dt);
      this.camera.position.x = this.pointer.x * this.height * 0.035 + this.camFollowX;
      this.camera.position.y = this.height * 0.50 + this.pointer.y * this.height * 0.012;
      this.camera.lookAt(this.#lookX() + (this.camFollowX || 0) * 0.85, this.height * 0.47, 0);
    }

    // Close-up on the monitor: straight at the panel, close enough that the text is
    // readable on a phone. The old version added a fixed 1.25 m on the world +Z
    // axis, so on a rotated desk it looked at the screen from the side and stayed
    // far away; this one works off the panel's own normal and fills the frame.
    // 3.4 was slow enough that on a low-frame-rate phone the shot was still half
    // way between the room and the screen seconds after the tap.
    this.focusAmount = damp(this.focusAmount || 0, this.screenFocus ? 1 : 0, 9, dt);
    if (this.focusAmount > 0.002 && this.screenMesh) {
      const mesh = this.screenMesh;
      mesh.updateWorldMatrix(true, false);
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      mesh.matrixWorld.decompose(pos, quat, scale);
      const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(quat).normalize();
      const gp = mesh.geometry && mesh.geometry.parameters ? mesh.geometry.parameters : { width: 0.56, height: 0.315 };
      const w = gp.width * (scale.x || 1);
      const hh = gp.height * (scale.y || 1);
      const vFov = (this.camera.fov * Math.PI) / 180;
      const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect);
      const k = Math.max(1, this.screenZoomK || 1.15);
      // 1.06 leaves a hair of margin at k=1, so the whole page is in shot
      const dist = Math.max((w * 0.94) / (2 * Math.tan(hFov / 2)), (hh * 0.94) / (2 * Math.tan(vFov / 2))) / k;
      // Lift the camera a little above her head so she does not sit in front of the
      // panel: the screen is the subject of this shot, not her hair.
      const up = new THREE.Vector3(0, 1, 0);
      _v.copy(pos).addScaledVector(normal, dist).addScaledVector(up, hh * 0.62);
      this.camera.position.lerp(_v, this.focusAmount);
      _look.set(0, this.height * 0.47, 0).lerp(pos, this.focusAmount);
      this.camera.lookAt(_look);
    }

    // In the close-up the screen is the whole subject: she steps out of the shot
    // rather than putting her hair in front of the page.
    if (this.avatar) this.avatar.visible = this.focusAmount < 0.55;

    // idle life
    if (this.mixer) this.mixer.update(dt);

    // Plugged-in screen content runs after the clip so it owns the display.
    if (this.screenDraw) {
      try {
        this.screenDraw(this.screenCtx, this.screenCanvas.width, this.screenCanvas.height, performance.now() / 1000);
      } catch (e) { this.screenDraw = null; }
      if (this.screenTexture) this.screenTexture.needsUpdate = true;
    }

    // Life on top of the clip. The Rocketbox idle moves the head and hands a few
    // millimetres, which reads as a statue at phone size. A slow weight shift from
    // one leg to the other plus a slightly deeper breath costs two sines and no
    // animation, and the figure reads alive while it stands there.
    if (this.mixer && this.avatar && this.regions && !this.walk) {
      // wall-clock, not accumulated dt: a slow phone must not slow the sway down
      const t = performance.now() / 1000;
      const sway = Math.sin(t * 0.55);      // ~11 s: lean left, then right
      const breath = Math.sin(t * 1.35);    // ~4.6 s: in, out
      const pel = this.regions.get('Bip01_Pelvis');
      const sp1 = this.regions.get('Bip01_Spine1');
      const head = this.regions.get('Bip01_Head');
      // Undo last frame's offset before adding this one: the mixer rewrites the
      // bones the clip drives, but a bone it does not drive would otherwise drift
      // a little further every frame.
      const prev = this.idleLifeOffset || { px: 0, py: 0, pz: 0, psc: 1, spz: 0, sps: 1, hz: 0 };
      if (pel) {
        pel.position.x -= prev.px;
        pel.position.y -= prev.py;
        pel.rotation.z -= prev.pz;
        pel.scale.y /= prev.psc;
      }
      if (sp1) { sp1.rotation.z -= prev.spz; sp1.scale.y /= prev.sps; }
      if (head) { head.rotation.z -= prev.hz; head.rotation.y -= (prev.hy || 0); head.rotation.x -= (prev.hx || 0); }

      // The lateral half of the sway used to carry the whole body ~7 cm off the
      // pelvis centre line, which is what reads as a crooked body at phone size.
      // Kept small enough that the shoulders stay centred; the vertical breath and
      // the chest scale still carry the life.
      // Seated at the desk she used to be frozen: this whole layer was skipped
      // when sitting, so the figure read as a statue. Sitting has its own, smaller
      // amplitudes: less sway, more breath, and a slow head wander so she looks
      // like someone at a desk rather than a wax figure.
      const sitting = !!this.seated;
      const work = this.workState || 'idle';
      const px = sway * 0.006 * (sitting ? 0.7 : 1);
      const py = (0.5 - 0.5 * Math.cos(t * 1.1)) * (sitting ? -0.004 : -0.006);
      const pz = sway * (sitting ? 0.005 : 0.008);
      const psc = 1;
      const spz = -sway * (sitting ? 0.013 : 0.010);
      const sps = 1 + breath * (sitting ? 0.013 : 0.009);
      const hz = sway * (sitting ? 0.014 : 0.005);
      // head yaw: a slow look across the desk, plus a tilt while she thinks
      const wander = sitting ? Math.sin(t * 0.23) * 0.055 + Math.sin(t * 0.07) * 0.03 : 0;
      const think = work === 'thinking' ? 0.05 + Math.sin(t * 0.7) * 0.02 : 0;
      const hy = wander + (work === 'searching' ? Math.sin(t * 0.9) * 0.03 : 0);
      if (pel) { pel.position.x += px; pel.position.y += py; pel.rotation.z += pz; pel.scale.y *= psc; }
      if (sp1) { sp1.rotation.z += spz; sp1.scale.y *= sps; }
      if (head) { head.rotation.z += hz; head.rotation.y += hy; head.rotation.x += think; }
      this.idleLifeOffset = { px, py, pz, psc, spz, sps, hz, hy, hx: think };
    }

    // Standing arms. The idle clip parks the hands behind her hips, which on a phone
    // reads as hands clasped behind her back, so the arm chain is taken off the clip
    // here and posed from its rest orientation: arm down and a little forward, hand
    // open beside the hip. A breath sway and, while she talks, a small hand gesture
    // keep it from freezing. Seated, walking and one-shot clips keep the clip's arms.
    // one-shot clips (the greeting wave among them) drive the arms into the same
    // hands-behind pose, so the standing arms hold over them too; only sitting and
    // walking hand the arms back to the clip.
    if (this.mixer && this.regions && this.bindArm && !this.walk) {
      const tt = performance.now() / 1000;
      const breath = Math.sin(tt * 1.35);
      const talk = Math.min(1, Math.max(0, (this.lipTarget || 0) * 4));
      // a slow, uneven alternation so the two hands never move together
      const beat = 0.5 + 0.5 * Math.sin(tt * 1.9);
      // Seated, the chair-idle clip holds one hand out in the air, which reads as a
      // broken pose at phone size. Same override, different rest pose: upper arm a
      // hand's width forward, forearm swung down so both hands rest on the thighs.
      // The forearm flex is negative here because the euler order that carries the
      // standing pose flips that axis once the upper arm is only slightly rotated.
      const seated = !!this.seated;
      for (const side of ['L', 'R']) {
        const sign = side === 'L' ? 1 : -1;
        const clav = this.regions.get(`Bip01_${side}_Clavicle`);
        const ua = this.regions.get(`Bip01_${side}_UpperArm`);
        const fa = this.regions.get(`Bip01_${side}_Forearm`);
        const hand = this.regions.get(`Bip01_${side}_Hand`);
        if (!clav || !ua || !fa) continue;
        const gest = talk * (side === 'L' ? beat : 1 - beat);
        // the two arms do not share a roll: the right one needs more abduction and
        // less forearm travel to mirror the left (calibrated against the left hand)
        // seated, both arms mirror each other: same magnitudes on both sides, with the
        // twist flipped, which is what puts the left hand on the thigh beside the right
        const cal = seated
          ? { uz: 1.175, fz: 0.8, uy: (side === 'L' ? 0.20 : -0.20) }
          : (side === 'L' ? { uz: 1, fz: 1, uy: 0 } : { uz: 1.175, fz: 0.8, uy: -0.20 });
        const ux = seated ? 0.15 : (0.82 - gest * 0.14);
        const uz = seated ? -0.05 : (-0.95 + gest * 0.12);
        const fz = seated ? -0.95 : (0.06 + gest * 0.30);
        clav.quaternion.copy(this.bindArm.get(`Bip01_${side}_Clavicle`))
          .multiply(_q3.setFromEuler(_e.set(0, 0, breath * 0.012, 'YXZ')));
        ua.quaternion.copy(this.bindArm.get(`Bip01_${side}_UpperArm`))
          .multiply(_q3.setFromEuler(_e.set(
            sign * ux + breath * 0.012,
            cal.uy,
            uz * cal.uz,
            'XYZ')));
        // Typing: the two hands take turns on the keys, small and quick. It is the
        // cheapest way to make 'she is writing' visible on the body.
        const typing = seated && this.workState === 'typing'
          ? Math.sin(tt * 11 + (side === 'L' ? 0 : Math.PI)) * 0.075
          : 0;
        fa.quaternion.copy(this.bindArm.get(`Bip01_${side}_Forearm`))
          .multiply(_q3.setFromEuler(_e.set(0, 0, fz * cal.fz + (seated ? beat * 0.01 : 0) + typing, 'XYZ')));
        if (hand) {
          hand.quaternion.copy(this.bindArm.get(`Bip01_${side}_Hand`));
          if (seated) hand.quaternion.multiply(_q3.setFromEuler(_e.set(0, 0, sign * 0.12, 'XYZ')));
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
        if (Number.isFinite(lowest)) this.avatar.position.y -= (lowest - GROUND_Y);
      }
    }

    // Seated, the camera swings to a three-quarter view: from straight on, the desk
    // hides the chair and the pose cannot be read.
    this.camSwing = damp(this.camSwing || 0, this.seated ? 1 : 0, 1.6, dt);
    if (this.camSwing > 0.01 && !this.walk && this.baseDist && !this.roomNav?.active) {
      // Seated, the screen is the point of the shot: the camera goes further round
      // and higher so it looks over her shoulder at the monitor instead of her head
      // covering it.
      const a = 0.92 * this.camSwing;
      const h = this.height || 1.72;
      // Never closer than the wide shot: the whole desk has to stay in frame, and a
      // short baseDist used to put the camera inside her head.
      const d = Math.max(this.baseDist, h * 2.1);
      this.camera.position.x = Math.sin(a) * d;
      this.camera.position.z = Math.cos(a) * d;
      this.camera.position.y = h * 0.60;
      const look = this.chairSpot || { x: 0, z: 0 };
      this.camera.lookAt(look.x * this.camSwing, h * 0.40, look.z * this.camSwing);
    }

    // Last line of defence: whatever the room navigation, the seat swing or a saved
    // camera did, the lens never ends up inside the figure.
    this.#keepCameraOut();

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

    // Direct room movement is camera-relative, bounded by the room shell, and
    // stops at the furnished zones rather than letting the avatar pass through them.
    const nav = this.roomNav;
    const input = nav?.moveInput;
    if (nav?.enabled && input && Math.hypot(input.x, input.z) > 0.02 && !this.seated) {
      const yaw = nav.yaw;
      const speed = 1.65;
      const dx = (Math.cos(yaw) * input.x + Math.sin(yaw) * input.z) * speed * dt;
      const dz = (-Math.sin(yaw) * input.x + Math.cos(yaw) * input.z) * speed * dt;
      const radius = 0.24;
      const b = nav.bounds;
      const px = this.rootTarget.x, pz = this.rootTarget.z;
      const clear = (x, z) => !nav.obstacles.some(o =>
        x + radius > o.minX && x - radius < o.maxX && z + radius > o.minZ && z - radius < o.maxZ
      );
      let nx = THREE.MathUtils.clamp(px + dx, b.minX + radius, b.maxX - radius);
      let nz = THREE.MathUtils.clamp(pz + dz, b.minZ + radius, b.maxZ - radius);
      if (!clear(nx, nz)) {
        if (clear(nx, pz)) nz = pz;
        else if (clear(px, nz)) nx = px;
        else { nx = px; nz = pz; }
      }
      this.rootTarget.set(nx, 0, nz);
      if (Math.hypot(nx - px, nz - pz) > 0.0001) this.rootYawTarget = Math.atan2(nx - px, nz - pz);
      nav.manualPosition = true;
    } else if (nav?.manualPosition) {
      // Keep the last user-controlled destination; do not drift back to home.
    // walking: pick the target by phase, stop when it arrives, then come back
    } else if (this.walk) {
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
      _e.set(breath, g.lean * 0.5 + sway * 0.05, sway * 0.03, 'YXZ');
      spine.quaternion.multiply(_q3.setFromEuler(_e));
    }
    const chest = this.bones['Bip01_Spine2'];
    if (chest) {
      _e.set(-breath * 0.5, sway * 0.06, 0, 'YXZ');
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
    // Breathing used to move the two clavicles with opposite signs, which on this rig
    // twists the shoulder line: one shoulder goes forward, the other back, every
    // breath. It read as a crooked shoulder on the phone. The chest scale carries the
    // breath now; the clavicles only take the small, symmetric weight-shift roll.
    // Standing, the arm pose above already owns the clavicles; seated and walking
    // the clip does, so this small roll only applies there.
    if (clavL && (this.seated || this.walk || this.oneShot)) {
      _e.set(0, 0, weightLag * 0.014, 'YXZ');
      clavL.quaternion.multiply(_q3.setFromEuler(_e));
    }
    if (clavR && (this.seated || this.walk || this.oneShot)) {
      _e.set(0, 0, weightLag * 0.014, 'YXZ');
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
    // an open vowel should reach most of the jaw's travel, not a token 0.45 of it;
    // the jaw used to open about eleven degrees, which read as a slit rather than a mouth
    const visemeJaw = (talking && OPEN_JAW.has(name))
      ? (name === 'viseme_aa' ? 1.0 : 0.66) * Math.max(conf, 0.6)
      : 0;
    const jawOpen = Math.max(lvl * 0.5, visemeJaw);
    this.morphTargets.set(JAW, jawOpen);

    if (this.jawBone) {
      const rest = this.jawBone.userData.rest || this.jawBone.quaternion;
      this.jawBone.quaternion.copy(rest);
      if (jawOpen > 0.002) {
        this._jawSpin = this._jawSpin || new THREE.Quaternion();
        this._jawSpin.setFromAxisAngle(JAW_BONE_AXIS, Math.min(1, jawOpen) * 0.42);
        this.jawBone.quaternion.multiply(this._jawSpin);
      }
    }

    // The lip, corner and tongue bones on this rig break the mouth into a twisted
    // shape when they rotate, so they stay still: the jaw alone opens and closes it,
    // and the teeth and cavity keep the inside from reading as a hole.
    if (this.faceBones && FACE_BONE_VISEMES) this.#updateFaceBones();
  }

  // A rig with no blendshapes and no modelled mouth interior shows a black hole the
  // moment the jaw opens. The rig itself has what is needed to fill it: the lip bones
  // give the mouth's size and orientation, the head bone its direction, and the jaw
  // bone carries the lower row so the teeth travel with the chin. Everything is built
  // from measured distances, so it lands on any rig of this family.
  #buildMouth() {
    const head = this.avatar.getObjectByName('Bip01_Head');
    const jaw = this.jawBone;
    const up = this.avatar.getObjectByName('Bip01_MUpperLip');
    const lo = this.avatar.getObjectByName('Bip01_MBottomLip');
    const lc = this.avatar.getObjectByName('Bip01_LMouthCorner');
    const rc = this.avatar.getObjectByName('Bip01_RMouthCorner');
    if (!head || !jaw || !up || !lo || !lc || !rc) return;
    this.avatar.updateMatrixWorld(true);
    const P = o => new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
    const centre = P(up).add(P(lo)).add(P(lc)).add(P(rc)).multiplyScalar(0.25);
    const width = P(rc).distanceTo(P(lc));
    if (!(width > 0)) return;
    const right = P(rc).sub(P(lc)).normalize();
    const back = P(head).sub(centre).normalize();
    const upAxis = new THREE.Vector3().crossVectors(back, right).normalize();
    const quat = new THREE.Quaternion()
      .setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, upAxis, back));

    const teethMat = new THREE.MeshStandardMaterial({
      color: 0xd9d0be, roughness: 0.55, metalness: 0, side: THREE.DoubleSide
    });
    const cavityMat = new THREE.MeshStandardMaterial({
      color: 0x2b0d12, roughness: 0.85, metalness: 0, side: THREE.DoubleSide
    });
    const r = width * 0.42;
    // a row of separate teeth on an arc reads as teeth; one curved band read as a strip
    const row = (count, h, y, spread, front) => {
      const g = new THREE.Group();
      const w = (2 * r * Math.sin(spread / 2)) / count * 0.82;
      const geo = new THREE.BoxGeometry(w, h, width * 0.06);
      for (let i = 0; i < count; i++) {
        const a = count === 1 ? 0 : -spread / 2 + (spread * i) / (count - 1);
        const m = new THREE.Mesh(geo, teethMat);
        m.position.set(r * Math.sin(a), y, r * Math.cos(a) - r + front);
        m.rotation.y = a;
        g.add(m);
      }
      return g;
    };
    const upper = new THREE.Group();
    upper.add(row(8, width * 0.22, width * 0.05, 1.30, width * 0.12));
    const lower = new THREE.Group();
    lower.add(row(6, width * 0.18, -width * 0.06, 1.06, width * 0.12));
    const cavity = new THREE.Group();
    const cg = new THREE.SphereGeometry(width * 0.44, 16, 12);
    const cm = new THREE.Mesh(cg, cavityMat);
    cm.scale.set(1, 0.72, 0.7);
    cm.position.set(0, 0, width * 0.34);
    cavity.add(cm);

    const place = (group, parent) => {
      group.position.copy(centre);
      group.quaternion.copy(quat);
      this.avatar.add(group);
      this.avatar.updateMatrixWorld(true);
      parent.attach(group);
    };
    place(cavity, head);
    place(upper, head);
    place(lower, jaw);
    this.mouthParts = [cavity, upper, lower];
    // the tongue sits on its own bone, so it lifts with the jaw and can follow the voice
    const tongueBone = this.avatar.getObjectByName('Bip01_MTongue');
    if (tongueBone) {
      const tongue = new THREE.Group();
      const tm = new THREE.Mesh(
        new THREE.SphereGeometry(width * 0.15, 12, 8),
        new THREE.MeshStandardMaterial({ color: 0x7d3a45, roughness: 0.5, metalness: 0 })
      );
      // small and low, tucked behind the lower teeth: a tongue that fills the mouth hides them
      tm.scale.set(1, 0.26, 1.25);
      tm.position.set(0, -width * 0.10, width * 0.34);
      tongue.add(tm);
      place(tongue, tongueBone);
      this.tongueGroup = tongue;
      this.tongueRest = tongue.rotation.clone();
      this.mouthParts.push(tongue);
    }
  }

  // The bone-side of a viseme: the same blended weights the morphs use, summed per
  // mouth part, then applied as rotations on top of each bone's rest pose.
  #updateFaceBones() {
    const fb = this.faceBones;
    const acc = { jaw: 0, upperLip: 0, lowerLip: 0, spread: 0, pucker: 0, tongue: 0 };
    for (const [key, shape] of Object.entries(VISEME_SHAPES)) {
      const w = this.morphTargets.get(shape) || 0;
      if (w < 0.002) continue;
      const table = VISEME_BONES[key];
      if (!table) continue;
      for (const part in table) acc[part] += w * table[part];
    }
    const spin = this._faceSpin || (this._faceSpin = new THREE.Quaternion());
    const apply = (bone, axis, angle) => {
      const rest = bone.userData.rest || bone.quaternion;
      bone.quaternion.copy(rest);
      if (Math.abs(angle) > 0.0015) {
        spin.setFromAxisAngle(axis, angle);
        bone.quaternion.multiply(spin);
      }
    };
    for (const b of fb.upperLip) apply(b, FACE_BONE_AXIS, acc.upperLip * FACE_BONE_GAIN.upperLip);
    for (const b of fb.lowerLip) apply(b, FACE_BONE_AXIS, acc.lowerLip * FACE_BONE_GAIN.lowerLip);
    fb.corners.forEach((b, i) => {
      apply(b, FACE_BONE_AXIS, acc.spread * FACE_BONE_GAIN.spread);
      if (Math.abs(acc.pucker) > 0.0015) {
        spin.setFromAxisAngle(FACE_BONE_PUCKER_AXIS, acc.pucker * FACE_BONE_GAIN.pucker * fb.cornerSign[i]);
        b.quaternion.multiply(spin);
        spin.setFromAxisAngle(FACE_BONE_PUCKER_IN_AXIS, acc.pucker * FACE_BONE_GAIN.puckerIn * fb.cornerSign[i]);
        b.quaternion.multiply(spin);
      }
    });
    for (const b of fb.tongue) apply(b, FACE_BONE_AXIS, acc.tongue * FACE_BONE_GAIN.tongue);
    if (this.tongueGroup) {
      const lift = Math.min(1, this.lipLevel) * 0.05 + acc.tongue * 0.16;
      this.tongueGroup.rotation.x = (this.tongueRest ? this.tongueRest.x : 0) - lift;
    }
  }
}
