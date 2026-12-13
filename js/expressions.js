// js/expressions.js — six facial expressions for the Rocketbox rig, as weights
// on the 52 ARKit blendshapes the avatars already carry (AK_01 … AK_52).
//
// No dependencies. No build step. Plain ES module.
// New file: it does not touch avatar.js, audio.js or anything else.
//
// Why these names: the Rocketbox shape keys are FACS action units exported under
// ARKit names. The mapping is fixed and comes from Microsoft's own conversion
// notes (met4citizen/TalkingHead, blender/rename-rocketbox-shapekeys.py):
//   AA_VI_00_Sil … AA_VI_14_U  -> the 15 visemes (handled by lipsync.js)
//   AK_01_BrowDownLeft … AK_52_TongueOut -> the 52 ARKit shapes (handled here)
// avatar.js already uses the full names (AK_09_EyeBlinkLeft, AK_44_MouthSmileLeft),
// so no name guessing is involved.
//
// Usage (avatar.js):
//
//   import { ExpressionController, EXPRESSION_NAMES } from './expressions.js';
//
//   // once, after the GLB loads:
//   this.face = new ExpressionController({ meshes: this.faceMeshes, fade: 0.25 });
//   // or, if you already have a setMorph helper:
//   // this.face = new ExpressionController({ setMorph: (n, v) => this.setMorph(n, v) });
//
//   this.face.set('happy');          // crossfades from whatever is on screen
//   this.face.set('neutral');        // back to rest
//   // every frame, before render:
//   this.face.update(dt);
//
// Blending is per morph: each weight eases toward its target, so two expressions
// never snap. A weight that leaves the new expression eases back to 0 by itself.
//
// CONFLICT WITH THE MOUTH: 'surprise' sets AK_25_JawOpen. If the lip-sync layer
// also drives jawOpen from the audio level, drop it here - pass
// { skip: ['AK_25_JawOpen'] } to the constructor, or delete the line from the
// surprise preset. Everything else in these presets is above the mouth and out
// of the viseme set, so it cannot fight lipsync.js.

// The 52 ARKit shapes, in the order the Rocketbox files carry them.
export const AK_NAMES = Object.freeze([
  'AK_01_BrowDownLeft', 'AK_02_BrowDownRight', 'AK_03_BrowInnerUp',
  'AK_04_BrowOuterUpLeft', 'AK_05_BrowOuterUpRight',
  'AK_06_CheekPuff', 'AK_07_CheekSquintLeft', 'AK_08_CheekSquintRight',
  'AK_09_EyeBlinkLeft', 'AK_10_EyeBlinkRight',
  'AK_11_EyeLookDownLeft', 'AK_12_EyeLookDownRight',
  'AK_13_EyeLookInLeft', 'AK_14_EyeLookInRight',
  'AK_15_EyeLookOutLeft', 'AK_16_EyeLookOutRight',
  'AK_17_EyeLookUpLeft', 'AK_18_EyeLookUpRight',
  'AK_19_EyeSquintLeft', 'AK_20_EyeSquintRight',
  'AK_21_EyeWideLeft', 'AK_22_EyeWideRight',
  'AK_23_JawForward', 'AK_24_JawLeft', 'AK_25_JawOpen', 'AK_26_JawRight',
  'AK_27_MouthClose', 'AK_28_MouthDimpleLeft', 'AK_29_MouthDimpleRight',
  'AK_30_MouthFrownLeft', 'AK_31_MouthFrownRight', 'AK_32_MouthFunnel',
  'AK_33_MouthLeft', 'AK_34_MouthLowerDownLeft', 'AK_35_MouthLowerDownRight',
  'AK_36_MouthPressLeft', 'AK_37_MouthPressRight', 'AK_38_MouthPucker',
  'AK_39_MouthRight', 'AK_40_MouthRollLower', 'AK_41_MouthRollUpper',
  'AK_42_MouthShrugLower', 'AK_43_MouthShrugUpper',
  'AK_44_MouthSmileLeft', 'AK_45_MouthSmileRight',
  'AK_46_MouthStretchLeft', 'AK_47_MouthStretchRight',
  'AK_48_MouthUpperUpLeft', 'AK_49_MouthUpperUpRight',
  'AK_50_NoseSneerLeft', 'AK_51_NoseSneerRight', 'AK_52_TongueOut'
]);

// Six expressions. Weights are 0..1 and deliberately conservative: on a phone
// screen, half a smile reads better than a full one, and the extremes on the
// Rocketbox face look rubbery past ~0.8.
export const EXPRESSIONS = Object.freeze({
  // Rest. Every weight at zero, so it doubles as "clear".
  neutral: {},

  // Fröhlich / happy: the eyes have to join in or it reads as a grimace.
  happy: {
    'AK_44_MouthSmileLeft': 0.75,
    'AK_45_MouthSmileRight': 0.75,
    'AK_07_CheekSquintLeft': 0.45,
    'AK_08_CheekSquintRight': 0.45,
    'AK_19_EyeSquintLeft': 0.3,
    'AK_20_EyeSquintRight': 0.3,
    'AK_03_BrowInnerUp': 0.15
  },

  // غضب / angry: brows down and in, nose sneer, lips pressed.
  angry: {
    'AK_01_BrowDownLeft': 0.8,
    'AK_02_BrowDownRight': 0.8,
    'AK_03_BrowInnerUp': 0.1,
    'AK_50_NoseSneerLeft': 0.35,
    'AK_51_NoseSneerRight': 0.35,
    'AK_36_MouthPressLeft': 0.5,
    'AK_37_MouthPressRight': 0.5,
    'AK_30_MouthFrownLeft': 0.35,
    'AK_31_MouthFrownRight': 0.35,
    'AK_23_JawForward': 0.15
  },

  // تركيز / focus: the "reading a hard sentence" face. Asymmetric on purpose
  // (one brow up, the other down) - symmetry reads as a mask.
  focus: {
    'AK_01_BrowDownLeft': 0.45,
    'AK_02_BrowDownRight': 0.15,
    'AK_03_BrowInnerUp': 0.35,
    'AK_19_EyeSquintLeft': 0.35,
    'AK_20_EyeSquintRight': 0.35,
    'AK_36_MouthPressLeft': 0.3,
    'AK_37_MouthPressRight': 0.3,
    'AK_27_MouthClose': 0.2
  },

  // دهشة / surprise: brows up and eyes wide carry it; the jaw only opens a
  // little, because a wide open jaw looks like a scream.
  surprise: {
    'AK_03_BrowInnerUp': 0.85,
    'AK_04_BrowOuterUpLeft': 0.7,
    'AK_05_BrowOuterUpRight': 0.7,
    'AK_21_EyeWideLeft': 0.75,
    'AK_22_EyeWideRight': 0.75,
    'AK_25_JawOpen': 0.3,
    'AK_32_MouthFunnel': 0.2
  },

  // موافقة / agreement: a nod of the face, not of the head. Slight smile,
  // inner brows up, mouth closed.
  agreement: {
    'AK_44_MouthSmileLeft': 0.4,
    'AK_45_MouthSmileRight': 0.4,
    'AK_03_BrowInnerUp': 0.3,
    'AK_07_CheekSquintLeft': 0.2,
    'AK_08_CheekSquintRight': 0.2,
    'AK_27_MouthClose': 0.15
  }
});

export const EXPRESSION_NAMES = Object.freeze(Object.keys(EXPRESSIONS));

/**
 * Applies one expression at a time and crossfades between them.
 *
 * @param {object} opts
 * @param {function} [opts.setMorph]  (name, weight) => void — preferred
 * @param {Array}    [opts.meshes]    SkinnedMeshes with morphTargetDictionary
 * @param {number}   [opts.fade=0.25] seconds to reach ~95% of the target
 * @param {string[]} [opts.skip]      morph names this controller must not write
 */
export class ExpressionController {
  constructor(opts = {}) {
    this.setMorphFn = typeof opts.setMorph === 'function' ? opts.setMorph : null;
    this.meshes = opts.meshes || [];
    this.fade = opts.fade == null ? 0.25 : opts.fade;
    this.skip = new Set(opts.skip || []);

    this.name = 'neutral';
    this._current = new Map();  // name -> weight actually on the face
    this._target = new Map();   // name -> weight it is heading to
    this._bindings = null;      // name -> [{mesh, index}]
  }

  /** Look up every mesh that carries a given morph name. Built once, lazily. */
  _buildBindings() {
    const map = new Map();
    for (const mesh of this.meshes) {
      const dict = mesh && mesh.morphTargetDictionary;
      if (!dict) continue;
      for (const [name, index] of Object.entries(dict)) {
        if (!map.has(name)) map.set(name, []);
        map.get(name).push({ mesh, index });
      }
    }
    this._bindings = map;
  }

  /** Write one weight, by callback if given, otherwise straight to the meshes. */
  _write(name, value) {
    if (this.setMorphFn) {
      this.setMorphFn(name, value);
      return;
    }
    if (!this._bindings) this._buildBindings();
    const hits = this._bindings.get(name);
    if (!hits) return;                       // this avatar has no such shape
    for (const { mesh, index } of hits) mesh.morphTargetInfluences[index] = value;
  }

  /** Which of these names does this avatar actually have? */
  missing(names) {
    if (!this._bindings) this._buildBindings();
    return names.filter((n) => !this._bindings.has(n));
  }

  /**
   * Start crossfading to an expression.
   * @param {string} name  one of EXPRESSION_NAMES
   * @param {object} [opts]
   * @param {number} [opts.fade]  override the fade for this change, seconds
   * @param {boolean} [opts.reset] jump straight there, no fade
   */
  set(name, opts = {}) {
    const preset = EXPRESSIONS[name];
    if (!preset) return false;

    if (opts.fade != null) this._fadeOverride = opts.fade;
    this.name = name;

    // Every shape that is on the face but not in the new preset goes to zero,
    // so expressions cannot stack up by accident.
    const next = new Map();
    for (const [n, v] of Object.entries(preset)) {
      if (this.skip.has(n)) continue;
      next.set(n, v);
    }
    for (const n of this._current.keys()) {
      if (!next.has(n)) next.set(n, 0);
    }
    this._target = next;

    if (opts.reset) {
      for (const [n, v] of next) {
        this._current.set(n, v);
        this._write(n, v);
      }
      this._current = new Map(next);
      this._target = new Map(next);
    }
    return true;
  }

  /** Ease every weight toward its target. Call once per frame. */
  update(dt) {
    if (!(dt > 0)) return;
    const fade = this._fadeOverride != null ? this._fadeOverride : this.fade;
    // tau chosen so the remaining distance is ~5% after `fade` seconds.
    const tau = Math.max(fade, 0.01) / 3;
    const k = 1 - Math.exp(-dt / tau);

    for (const [name, target] of this._target) {
      const now = this._current.get(name) || 0;
      const next = now + (target - now) * k;
      if (Math.abs(target - next) < 0.002) {
        this._current.set(name, target);
        this._write(name, target);
        if (target === 0) { this._current.delete(name); this._target.delete(name); }
        continue;
      }
      this._current.set(name, next);
      this._write(name, next);
    }
    this._fadeOverride = null;
  }

  /** Back to rest, immediately. */
  reset() {
    for (const name of this._current.keys()) this._write(name, 0);
    this._current.clear();
    this._target.clear();
    this.name = 'neutral';
  }
}

export default ExpressionController;
