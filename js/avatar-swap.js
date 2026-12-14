// Drop-in adapter: makes a HumanForge character answer to the names the 3D Agents app
// already uses (Rocketbox rig + Rocketbox morph naming), so avatar.js needs no rewrite.
//
//   import { installSwap } from './avatar-swap.js';
//   const gltf = await loader.loadAsync('assets/models/agents/secretary-f-01.glb');
//   installSwap(gltf.scene);          // <- call BEFORE new Avatar(...) builds its bone/morph maps
//
// What it does:
//   1. renames the 52 Mixamo bones to the Bip01_* names avatar.js looks up
//   2. adds AK_*/AA_VI_* alias keys to every morphTargetDictionary, pointing at the
//      matching ARKit shape, so the app's existing blink/smile/brow/viseme code keeps working
// It does not touch geometry, skinning or textures.

// ---- 1. skeleton -------------------------------------------------------------------
// verified against the 52 bones in the shipped GLBs; fingers are best-effort (the app
// only reads hands, upper arms, clavicles, head, spine, pelvis, thighs, feet and toes)
const BONE_ALIAS = {
  'mixamorig:Hips': 'Bip01_Pelvis',
  'mixamorig:Spine': 'Bip01_Spine',
  'mixamorig:Spine1': 'Bip01_Spine1',
  'mixamorig:Spine2': 'Bip01_Spine2',
  'mixamorig:Neck': 'Bip01_Neck',
  'mixamorig:Head': 'Bip01_Head',
  'mixamorig:LeftShoulder': 'Bip01_L_Clavicle',
  'mixamorig:LeftArm': 'Bip01_L_UpperArm',
  'mixamorig:LeftForeArm': 'Bip01_L_ForeArm',
  'mixamorig:LeftHand': 'Bip01_L_Hand',
  'mixamorig:RightShoulder': 'Bip01_R_Clavicle',
  'mixamorig:RightArm': 'Bip01_R_UpperArm',
  'mixamorig:RightForeArm': 'Bip01_R_ForeArm',
  'mixamorig:RightHand': 'Bip01_R_Hand',
  'mixamorig:LeftUpLeg': 'Bip01_L_Thigh',
  'mixamorig:LeftLeg': 'Bip01_L_Calf',
  'mixamorig:LeftFoot': 'Bip01_L_Foot',
  'mixamorig:LeftToeBase': 'Bip01_L_Toe0',
  'mixamorig:RightUpLeg': 'Bip01_R_Thigh',
  'mixamorig:RightLeg': 'Bip01_R_Calf',
  'mixamorig:RightFoot': 'Bip01_R_Foot',
  'mixamorig:RightToeBase': 'Bip01_R_Toe0',
  // fingers: index/middle/ring/pinky/thumb -> Rocketbox Finger0..Finger4 chains
  'mixamorig:LeftHandIndex1': 'Bip01_L_Finger0', 'mixamorig:LeftHandIndex2': 'Bip01_L_Finger01', 'mixamorig:LeftHandIndex3': 'Bip01_L_Finger02',
  'mixamorig:LeftHandMiddle1': 'Bip01_L_Finger1', 'mixamorig:LeftHandMiddle2': 'Bip01_L_Finger11', 'mixamorig:LeftHandMiddle3': 'Bip01_L_Finger12',
  'mixamorig:LeftHandRing1': 'Bip01_L_Finger2', 'mixamorig:LeftHandRing2': 'Bip01_L_Finger21', 'mixamorig:LeftHandRing3': 'Bip01_L_Finger22',
  'mixamorig:LeftHandPinky1': 'Bip01_L_Finger3', 'mixamorig:LeftHandPinky2': 'Bip01_L_Finger31', 'mixamorig:LeftHandPinky3': 'Bip01_L_Finger32',
  'mixamorig:LeftHandThumb1': 'Bip01_L_Finger4', 'mixamorig:LeftHandThumb2': 'Bip01_L_Finger41', 'mixamorig:LeftHandThumb3': 'Bip01_L_Finger42',
  'mixamorig:RightHandIndex1': 'Bip01_R_Finger0', 'mixamorig:RightHandIndex2': 'Bip01_R_Finger01', 'mixamorig:RightHandIndex3': 'Bip01_R_Finger02',
  'mixamorig:RightHandMiddle1': 'Bip01_R_Finger1', 'mixamorig:RightHandMiddle2': 'Bip01_R_Finger11', 'mixamorig:RightHandMiddle3': 'Bip01_R_Finger12',
  'mixamorig:RightHandRing1': 'Bip01_R_Finger2', 'mixamorig:RightHandRing2': 'Bip01_R_Finger21', 'mixamorig:RightHandRing3': 'Bip01_R_Finger22',
  'mixamorig:RightHandPinky1': 'Bip01_R_Finger3', 'mixamorig:RightHandPinky2': 'Bip01_R_Finger31', 'mixamorig:RightHandPinky3': 'Bip01_R_Finger32',
  'mixamorig:RightHandThumb1': 'Bip01_R_Finger4', 'mixamorig:RightHandThumb2': 'Bip01_R_Finger41', 'mixamorig:RightHandThumb3': 'Bip01_R_Finger42',
};

// ---- 2. morph names ---------------------------------------------------------------
// The GLB carries 34 ARKit shapes (camelCase, on the "body" mesh). avatar.js asks for
// Rocketbox AK_*/AA_VI_* names, so each alias points at the closest ARKit shape.
// Left/right Rocketbox pairs collapse onto our single shapes: two aliases, one index.
const MORPH_ALIAS = {
  AK_01_BrowDownLeft: 'browDownLeft', AK_02_BrowDownRight: 'browDownRight',
  AK_03_BrowInnerUp: 'browInnerUpLeft',
  AK_04_BrowOuterUpLeft: 'browOuterUpLeft', AK_05_BrowOuterUpRight: 'browOuterUpRight',
  AK_09_EyeBlinkLeft: 'eyeBlinkLeft', AK_10_EyeBlinkRight: 'eyeBlinkRight',
  AK_25_JawOpen: 'jawOpen',
  AK_30_MouthFrownLeft: 'mouthFrown', AK_31_MouthFrownRight: 'mouthFrown',
  AK_36_MouthPressLeft: 'mouthPress', AK_37_MouthPressRight: 'mouthPress',
  AK_44_MouthSmileLeft: 'mouthSmile', AK_45_MouthSmileRight: 'mouthSmile',
  // 15 Rocketbox visemes -> one primary ARKit shape each (blendVisemes() in
  // arkit-visemes.js is the better path; these aliases keep the old code alive)
  AA_VI_00_Sil: 'mouthClose',
  AA_VI_01_PP: 'mouthPress',
  AA_VI_02_FF: 'mouthRollOut',
  AA_VI_03_TH: 'mouthLowerDown',
  AA_VI_04_DD: 'mouthStretch',
  AA_VI_05_kk: 'mouthClose',
  AA_VI_06_CH: 'mouthFunnel',
  AA_VI_07_SS: 'mouthStretch',
  AA_VI_08_nn: 'mouthLowerDown',
  AA_VI_09_RR: 'mouthPucker',
  AA_VI_10_aa: 'jawOpen',
  AA_VI_11_E: 'mouthStretch',
  AA_VI_12_I: 'mouthSmile',
  AA_VI_13_O: 'mouthPucker',
  AA_VI_14_U: 'mouthPucker',
};

// Rocketbox eye-look shapes (AK_11..AK_18) have no counterpart here: the package has no
// eye bones and no eyeLook* blendshapes. Gaze has to come from the head bone instead.
export const UNSUPPORTED = ['AK_11_EyeLookDownLeft', 'AK_12_EyeLookDownRight', 'AK_13_EyeLookInLeft',
  'AK_14_EyeLookInRight', 'AK_15_EyeLookOutLeft', 'AK_16_EyeLookOutRight',
  'AK_17_EyeLookUpLeft', 'AK_18_EyeLookUpRight'];

// GLTFLoader sanitises node names and drops the colon: "mixamorig:Hips" arrives as
// "mixamorigHips" (verified with three r160 + GLTFLoader). Match ignoring ':' and '_'.
const norm = (n) => n.replace(/[:\s_]/g, '').toLowerCase();
const BONE_ALIAS_NORM = Object.fromEntries(
  Object.entries(BONE_ALIAS).map(([k, v]) => [norm(k), v]));

export function installSwap(root) {
  let bones = 0;
  let aliases = 0;
  root.traverse((o) => {
    const target = BONE_ALIAS[o.name] || BONE_ALIAS_NORM[norm(o.name)];
    if (target) { o.name = target; bones++; }
  });
  root.traverse((o) => {
    const dict = o.morphTargetDictionary;
    if (!dict) return;
    for (const [alias, shape] of Object.entries(MORPH_ALIAS)) {
      const i = dict[shape];
      if (i === undefined) continue;
      if (dict[alias] === undefined) { dict[alias] = i; aliases++; }
    }
  });
  return { bones, aliases };
}

// ---- 3. animation ---------------------------------------------------------------
// The pack bodies ship in a posed state and with no animation of their own: measured
// on procurement-m-01.glb, Spine2 sits at 41.7 degrees, so the character loads bent
// over. The fix is a real idle authored for this skeleton, and the one we ship is a
// Mixamo idle (three.js examples, MIT) whose bones are named the way this rig's bones
// arrive before installSwap renames them. This maps a clip's tracks onto the renamed
// bones, keeps rotations only, and drops position/scale: the hip height belongs to
// the model and the vertical belongs to the floor plant, so an idle from a taller rig
// cannot move the figure.
export const MIXAMO_IDLE_URL = 'assets/animations/mixamo-idle.glb';

export function retargetToBip(clip, restOf) {
  if (!clip || !clip.tracks) return null;
  const out = clip.clone();
  out.tracks = out.tracks.map((t) => {
    const dot = t.name.lastIndexOf('.');
    const node = dot > 0 ? t.name.slice(0, dot) : t.name;
    const prop = dot > 0 ? t.name.slice(dot + 1) : 'quaternion';
    if (prop !== 'quaternion') return null;      // rotations only, on purpose
    const mapped = BONE_ALIAS[node] || BONE_ALIAS_NORM[norm(node)];
    if (!mapped) return null;                    // eyes, finger tips, helpers
    // The arms are left to the stance layer: the pack's shoulder line is mirrored and
    // wider than the source rig's, so a retargeted arm rotation crosses the hands in
    // front of the body. Held at rest and turned down by the measured stance, they hang.
    if (/_(UpperArm|ForeArm|Hand|Clavicle|Finger\d+)$/.test(mapped)) return null;
    // The clip carries each bone's rotation relative to its own rest pose, so it can
    // be laid onto a rig whose rest pose is different: this rig's rest is the frame
    // the relative rotation is applied in. Without this the figure folds, because the
    // pack's bones do not share the source rig's rest orientation.
    const rest = restOf ? restOf(mapped) : null;
    if (rest) {
      const v = t.values;
      for (let i = 0; i < v.length; i += 4) {
        const x = v[i], y = v[i + 1], z = v[i + 2], w = v[i + 3];
        const rx = rest.x, ry = rest.y, rz = rest.z, rw = rest.w;
        v[i]     = rw * x + rx * w + ry * z - rz * y;
        v[i + 1] = rw * y - rx * z + ry * w + rz * x;
        v[i + 2] = rw * z + rx * y - ry * x + rz * w;
        v[i + 3] = rw * w - rx * x - ry * y - rz * z;
      }
    }
    t.name = mapped + '.' + prop;
    return t;
  }).filter(Boolean);
  out.name = 'idle';
  out.resetDuration();
  return out.tracks.length ? out : null;
}
