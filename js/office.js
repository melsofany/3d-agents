// The office: a navigable 3D room inspired by the AL-KHEDIVI reference.
//
// Scanned CC0 furniture and textures are combined with procedural architecture,
// seating, the illuminated sign and curved night-light coves. Mounting swaps only
// stage.office, so the avatar, its animation and the live monitor remain intact.
//
// Contract with avatar.js (which this module never edits):
//   stage.scene         - the three.js scene
//   stage.office        - the old room group; removed and disposed here
//   stage.screenTexture - the live canvas texture the monitor shows
//   stage.screenMesh    - the raycast target for "tap the monitor"; re-pointed here
//   stage.renderer      - for PMREM and anisotropy
//
// An asset failure is reported by the caller; it never draws a second fallback room.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { buildRoomArchitecture, buildLounge } from './office-details.js?v=2026-12-15room-materials1';

const BASE = 'assets/env/';

// Rounded box: furniture edges in a real room are never razor sharp, and that one
// 90-degree corner is what makes a box read as a render. Built in place from a
// segmented box: every vertex is snapped onto the rounded-box surface, so the flat
// faces stay flat and only the edges and corners roll. Radius is clamped so a thin
// sheet of paper still works.
function rbox(w, h, d, r = 0.01, seg = 3) {
  const rr = Math.max(0.0015, Math.min(r, Math.min(w, h, d) / 2 - 0.0008));
  const g = new THREE.BoxGeometry(w, h, d, seg, seg, seg);
  const pos = g.attributes.position;
  const hx = w / 2 - rr, hy = h / 2 - rr, hz = d / 2 - rr;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const cx = Math.max(-hx, Math.min(hx, x));
    const cy = Math.max(-hy, Math.min(hy, y));
    const cz = Math.max(-hz, Math.min(hz, z));
    const dx = x - cx, dy = y - cy, dz = z - cz;
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-6) {
      const k = rr / len;
      pos.setXYZ(i, cx + dx * k, cy + dy * k, cz + dz * k);
    }
  }
  pos.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

// A broad, walkable reception room; the back wall stays at z = -2.1 while the
// floor and return wall extend to give the character a real exploration area.
const ROOM = { width: 9.6, depth: 9.6, height: 4.4, centerZ: 2.7, backZ: -2.1, frontZ: 7.5 };

// Furniture positions are in metres. Keep the desk and lounge to the back/right,
// leaving the middle and front of the room clear for walking.
const LAYOUT = {
  desk: { x: 0.45, z: -1.24, ry: 0.02, w: 1.45 },
  monitor: { x: 0.50, z: -1.14, ry: 0.10 },
  lamp: { x: 0.92, z: -1.44, ry: -0.25, w: 0.34 },
  chair: { x: 0.45, z: -1.75, ry: -0.08, w: 0.60 },
  guestChair: { x: 2.72, z: 0.48, ry: -1.20, w: 0.78 },
  plant: { x: 3.20, z: -1.88, ry: 0.5, w: 0.62 },
  shelf: { x: -2.30, z: -1.94, ry: 0, w: 0.92 },
  plantSmall: { x: 0.52, z: -1.16, w: 0.15 },
  books: { x: -1.98, z: -1.89, ry: 0, w: 1.02 },
  window: { x: -3.02, y: 1.82, w: 1.14, h: 1.18 },
  home: { x: 0.0, z: -0.20 },
  flag: { x: 0.65, z: -0.96, h: 0.28 },
  clock: { x: -2.54, y: 2.78, r: 0.20 },
  lounge: { x: 2.52, z: -0.55 }
};

// Where a free employee can stand and how they can get between the spots.
// Measured from the furniture footprints in this file and the room shell, with a
// 0.32 m body radius and a 0.05 m grid: 59.07 m2 of floor is actually walkable.
export const ROOM_WALK = {
  bodyRadius: 0.32,
  bounds: {minX: -4.35, maxX: 4.35, minZ: -1.78, maxZ: 7.08},
  obstacles: [
    { name: 'desk', minX: -0.28, maxX: 1.18, minZ: -1.6, maxZ: -0.88 },
    { name: 'chair', minX: 0.14, maxX: 0.76, minZ: -2.06, maxZ: -1.44 },
    { name: 'bookcase-left', minX: -2.73, maxX: -1.87, minZ: -2.1, maxZ: -1.76 },
    { name: 'bookcase-right', minX: 1.51, maxX: 2.29, minZ: -2.1, maxZ: -1.76 },
    { name: 'sofa-main', minX: 1.58, maxX: 3.32, minZ: -1.59, maxZ: -0.79 },
    { name: 'sofa-return', minX: 2.77, maxX: 3.53, minZ: -1.19, maxZ: 0.39 },
    { name: 'coffee-table', minX: 1.63, maxX: 2.77, minZ: -0.44, maxZ: 0.2 },
    { name: 'plant-right', minX: 2.88, maxX: 3.52, minZ: -2.1, maxZ: -1.62 },
    { name: 'bin', minX: 1.44, maxX: 1.72, minZ: -1.0, maxZ: -0.72 },
  ],
  waypoints: [
    { id: 'desk-front', x: 0.45, z: 0.07, clearance: 0.95 },
    { id: 'desk-side', x: 1.05, z: -0.33, clearance: 0.55 },
    { id: 'shelf-left', x: -2.25, z: -1.03, clearance: 0.73 },
    { id: 'sofa-front', x: 2.55, z: 1.07, clearance: 0.71 },
    { id: 'sofa-side', x: 1.05, z: 0.17, clearance: 0.58 },
    { id: 'door', x: -1.3, z: -1.23, clearance: 0.55 },
    { id: 'window', x: -3.1, z: -1.13, clearance: 0.65 },
    { id: 'centre', x: 0.0, z: 2.62, clearance: 1.5 },
    { id: 'front-left', x: -2.6, z: 3.42, clearance: 1.5 },
    { id: 'front-right', x: 2.6, z: 3.42, clearance: 1.5 },
  ],
  edges: [
    { a: 'desk-front', b: 'desk-side', length: 1.0, minClearance: 0.55 },
    { a: 'desk-front', b: 'shelf-left', length: 3.8, minClearance: 0.73 },
    { a: 'desk-front', b: 'sofa-front', length: 3.1, minClearance: 0.71 },
    { a: 'desk-front', b: 'sofa-side', length: 0.7, minClearance: 0.58 },
    { a: 'desk-front', b: 'door', length: 3.05, minClearance: 0.55 },
    { a: 'desk-front', b: 'window', length: 4.75, minClearance: 0.56 },
    { a: 'desk-front', b: 'centre', length: 3.0, minClearance: 0.95 },
    { a: 'desk-front', b: 'front-left', length: 6.4, minClearance: 0.95 },
    { a: 'desk-front', b: 'front-right', length: 5.5, minClearance: 0.95 },
    { a: 'desk-side', b: 'shelf-left', length: 4.0, minClearance: 0.55 },
    { a: 'desk-side', b: 'sofa-front', length: 2.9, minClearance: 0.55 },
    { a: 'desk-side', b: 'sofa-side', length: 0.5, minClearance: 0.55 },
    { a: 'desk-side', b: 'door', length: 3.25, minClearance: 0.55 },
    { a: 'desk-side', b: 'window', length: 4.95, minClearance: 0.55 },
    { a: 'desk-side', b: 'centre', length: 4.0, minClearance: 0.55 },
    { a: 'desk-side', b: 'front-left', length: 7.4, minClearance: 0.55 },
    { a: 'desk-side', b: 'front-right', length: 5.3, minClearance: 0.55 },
    { a: 'shelf-left', b: 'sofa-front', length: 6.9, minClearance: 0.71 },
    { a: 'shelf-left', b: 'sofa-side', length: 4.5, minClearance: 0.58 },
    { a: 'shelf-left', b: 'door', length: 1.15, minClearance: 0.53 },
    { a: 'shelf-left', b: 'window', length: 0.95, minClearance: 0.65 },
    { a: 'shelf-left', b: 'centre', length: 5.9, minClearance: 0.73 },
    { a: 'shelf-left', b: 'front-left', length: 4.8, minClearance: 0.73 },
    { a: 'shelf-left', b: 'front-right', length: 9.3, minClearance: 0.73 },
    { a: 'sofa-front', b: 'sofa-side', length: 2.4, minClearance: 0.48 },
    { a: 'sofa-front', b: 'door', length: 6.15, minClearance: 0.55 },
    { a: 'sofa-front', b: 'window', length: 7.85, minClearance: 0.35 },
    { a: 'sofa-front', b: 'centre', length: 4.1, minClearance: 0.71 },
    { a: 'sofa-front', b: 'front-left', length: 7.5, minClearance: 0.71 },
    { a: 'sofa-front', b: 'front-right', length: 2.4, minClearance: 0.71 },
    { a: 'sofa-side', b: 'door', length: 3.75, minClearance: 0.55 },
    { a: 'sofa-side', b: 'window', length: 5.45, minClearance: 0.58 },
    { a: 'sofa-side', b: 'centre', length: 3.5, minClearance: 0.58 },
    { a: 'sofa-side', b: 'front-left', length: 6.9, minClearance: 0.58 },
    { a: 'sofa-side', b: 'front-right', length: 4.8, minClearance: 0.58 },
    { a: 'door', b: 'window', length: 1.9, minClearance: 0.53 },
    { a: 'door', b: 'centre', length: 5.15, minClearance: 0.55 },
    { a: 'door', b: 'front-left', length: 5.95, minClearance: 0.55 },
    { a: 'door', b: 'front-right', length: 8.55, minClearance: 0.55 },
    { a: 'window', b: 'centre', length: 6.85, minClearance: 0.65 },
    { a: 'window', b: 'front-left', length: 5.05, minClearance: 0.65 },
    { a: 'window', b: 'front-right', length: 10.25, minClearance: 0.65 },
    { a: 'centre', b: 'front-left', length: 3.4, minClearance: 1.5 },
    { a: 'centre', b: 'front-right', length: 3.4, minClearance: 1.5 },
    { a: 'front-left', b: 'front-right', length: 5.2, minClearance: 1.5 },
  ]
};

const MODELS = {
  lamp: 'lamp.glb',
  plant: 'plant.glb',
  plantSmall: 'plant-small.glb'
};

// Every surface is a photographed material from ambientCG (CC0, no attribution
// required, free for commercial use): albedo, normal and a packed AO/roughness/
// metalness map, exactly like the Poly Haven sets the room shipped with, only at a
// real resolution instead of a 1K placeholder.
// NOTE: the numeric prefixes are the names the GitHub web uploader gave these files.
// They should be renamed to floor/wall/fabric/wood/metal before this merges.
const TEX = {
  floor: ['tex/4-floor.webp', 'tex/5-floor_nor.webp', 'tex/6-floor_arm.webp'],
  wall: ['tex/7-wall.webp', 'tex/8-wall_nor.webp', 'tex/9-wall_arm.webp'],
  rug: ['tex/rug.webp', 'tex/rug_nor.webp', 'tex/rug_arm.webp'],
  fabric: ['tex/18-fabric.webp', 'tex/19-fabric_nor.webp', 'tex/20-fabric_arm.webp'],
  wood: ['tex/21-wood.webp', 'tex/22-wood_nor.webp', 'tex/23-wood_arm.webp'],
  metal: ['tex/2-metal.webp', 'tex/metal_nor.webp', 'tex/3-metal_arm.webp']
};

// A warm, dark interior rather than a daylight exterior: the room's own LED coves
// and window do the storytelling, and this only supplies the soft bounce and the
// reflections that stop skin and parquet from reading as plastic.
const HDRI = 'hdri/night_interior_1k.hdr';

let assetsPromise = null;

/* --------------------------------------------------------------- loading */

function loader() {
  const l = new GLTFLoader();
  l.setMeshoptDecoder(MeshoptDecoder);
  return l;
}

function pbrTextures(tl, [map, nor, arm], { repeat = 1, repeatX = null, repeatY = null, aniso = 8 } = {}) {
  const rx = repeatX ?? repeat;
  const ry = repeatY ?? repeat;
  const set = (t, colorSpace, sx, sy) => {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(sx, sy);
    t.colorSpace = colorSpace;
    t.anisotropy = aniso;
    return t;
  };
  const diffuse = set(tl.load(BASE + map), THREE.SRGBColorSpace, rx, ry);
  const normal = set(tl.load(BASE + nor), THREE.NoColorSpace, rx, ry);
  // AO (R), roughness (G) and metalness (B) packed into one map, as before.
  const armMap = set(tl.load(BASE + arm), THREE.NoColorSpace, rx, ry);
  return { diffuse, normal, arm: armMap };
}

// A material set built from the photographed textures. Tiles are sized in metres
// (a parquet tile is ~2.2 m, a plaster patch ~2.4 m), so the grain and the plaster
// mottle read at the right scale instead of looking like wallpaper.
function roomMaterials(tex) {
  const floorT = pbrTextures(tex, TEX.floor, { repeat: ROOM.width / 2.2, aniso: 8 });
  // The parquet keeps its own albedo: a white tint lets the photographed wood
  // colour through, where the old flat tint turned it into orange plastic.
  const floor = new THREE.MeshPhysicalMaterial({
    map: floorT.diffuse, normalMap: floorT.normal,
    roughnessMap: floorT.arm, aoMap: floorT.arm,
    roughness: 1.0, metalness: 0.0, color: 0x9b8574,
    clearcoat: 0.0, clearcoatRoughness: 0.5
  });
  floor.normalScale.set(1.0, 1.0);

  // Painted plaster, tinted down to the room's charcoal. The normal map is what
  // stops the wall reading as a flat fill under the LED coves.
  const wallT = pbrTextures(tex, TEX.wall, {
    repeatX: ROOM.width / 2.4, repeatY: ROOM.height / 2.4, aniso: 8
  });
  const wall = new THREE.MeshStandardMaterial({
    map: wallT.diffuse, normalMap: wallT.normal,
    aoMap: wallT.arm, roughnessMap: wallT.arm, metalnessMap: wallT.arm,
    roughness: 1, metalness: 0, color: 0x2c3038, side: THREE.DoubleSide
  });

  // Dark walnut for the desk, the bookcases and the door.
  const woodT = pbrTextures(tex, TEX.wood, { repeat: 1.4, aniso: 8 });
  const wood = new THREE.MeshStandardMaterial({
    map: woodT.diffuse, normalMap: woodT.normal,
    roughnessMap: woodT.arm, aoMap: woodT.arm,
    roughness: 0.9, metalness: 0.0, color: 0x452b20
  });

  // Upholstery weave for the sofa and the cushions. The weave only reads if the
  // normal map is pushed a little: at 1.0 the cushions were a flat dark mass.
  // (normalScale is set below.)
  const fabricT = pbrTextures(tex, TEX.fabric, { repeat: 2.2, aniso: 8 });
  const fabric = new THREE.MeshStandardMaterial({
    map: fabricT.diffuse, normalMap: fabricT.normal,
    roughnessMap: fabricT.arm, aoMap: fabricT.arm,
    roughness: 0.82, metalness: 0.0, color: 0x6d737f
  });

  // Brushed steel for the chair base, the table legs and the door handle.
  const metalT = pbrTextures(tex, TEX.metal, { repeat: 1.2, aniso: 4 });
  const metal = new THREE.MeshStandardMaterial({
    map: metalT.diffuse, normalMap: metalT.normal,
    roughnessMap: metalT.arm, metalnessMap: metalT.arm, aoMap: metalT.arm,
    roughness: 0.62, metalness: 0.85, color: 0x33373c
  });

  fabric.normalScale.set(1.7, 1.7);

  return { floor, wall, wood, fabric, metal };
}

async function loadAssets() {
  if (assetsPromise) return assetsPromise;
  assetsPromise = (async () => {
    const gl = loader();
    const tex = new THREE.TextureLoader();
    const rgbe = new RGBELoader();

    const models = {};
    const jobs = Object.entries(MODELS).map(async ([key, file]) => {
      const gltf = await gl.loadAsync(BASE + file);
      models[key] = gltf.scene;
    });
    jobs.push(rgbe.loadAsync(BASE + HDRI).then((t) => { models.hdri = t; }));

    await Promise.all(jobs);
    return { models, tex };
  })();
  assetsPromise.catch(() => { assetsPromise = null; });
  return assetsPromise;
}

/* --------------------------------------------------------------- helpers */

// Wrap a model so its feet sit on y = 0, its footprint is centred on x/z = 0,
// and its widest horizontal side matches `w` (or its height matches `h`).
// The wrapper's userData keeps the placed size, in the wrapper's own space.
function stand(model, { x = 0, z = 0, y = 0, ry = 0, w = null, h = null } = {}) {
  const wrap = new THREE.Group();
  const inner = model.clone(true);
  wrap.add(inner);
  const box = new THREE.Box3().setFromObject(inner);
  const size = box.getSize(new THREE.Vector3());
  const scale = w ? w / Math.max(size.x, size.z, 1e-6) : h ? h / Math.max(size.y, 1e-6) : 1;
  inner.scale.setScalar(scale);
  inner.position.set(
    -(box.min.x + box.max.x) / 2 * scale,
    -box.min.y * scale,
    -(box.min.z + box.max.z) / 2 * scale
  );
  wrap.position.set(x, y, z);
  wrap.rotation.y = ry;
  wrap.userData.size = size.clone().multiplyScalar(scale);
  return wrap;
}

function dressMaterials(root, { cast = true, receive = true, env = 1.0 } = {}) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = cast;
    o.receiveShadow = receive;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      m.envMapIntensity = env;
      for (const key of ['map', 'normalMap', 'aoMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) {
        if (m[key]) m[key].anisotropy = 4;
      }
      m.needsUpdate = true;
    }
  });
  return root;
}

function disposeTree(root, keep = []) {
  root.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) {
      for (const key of Object.keys(m)) {
        const v = m[key];
        if (v && v.isTexture && !keep.includes(v)) v.dispose();
      }
      m.dispose();
    }
  });
}

/* ------------------------------------------------------------ the room */

function buildReferenceBookcase(mats) {
  const g = new THREE.Group();
  // Real walnut, not a flat brown: the shelf boards carry the same grain as the desk.
  const wood = mats.wood;
  const recess = new THREE.MeshStandardMaterial({ color: 0x1b1512, roughness: 0.88, map: mats.wood.map });
  recess.mapIntensity = 0.35;
  const light = new THREE.MeshBasicMaterial({ color: 0x7a5c3d, toneMapped: false });
  const bookColors = [0xd7cec0, 0x29282a, 0xb4aa99, 0xede7dc, 0x5d5348, 0x97918a];
  const box = (w, h, d, x, y, z, mat) => {
    const m = new THREE.Mesh(rbox(w, h, d, Math.min(0.012, Math.min(w, h, d) * 0.2)), mat);
    m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; g.add(m);
    return m;
  };
  box(0.98, 2.65, 0.24, 0, 1.325, -0.05, recess);
  for (const x of [-0.49, 0.49]) box(0.055, 2.65, 0.31, x, 1.325, 0, wood);
  box(1.02, 0.58, 0.32, 0, 0.29, 0, wood);
  box(0.02, 0.54, 0.014, 0, 0.29, 0.17, recess);
  for (const y of [0.58, 1.14, 1.70, 2.26, 2.62]) {
    box(1.02, 0.06, 0.32, 0, y, 0, wood);
    if (y > 0.58) box(0.88, 0.012, 0.02, 0, y - 0.04, 0.13, light);
  }
  for (let row = 0; row < 3; row++) {
    let x = -0.42;
    for (let i = 0; i < 10; i++) {
      // A real shelf is not one rank of identical spines: widths, heights and
      // depths all vary, and one book in five leans on its neighbour.
      const seed = (i * 7 + row * 5) % 11;
      const width = 0.036 + seed * 0.0055;
      const height = 0.21 + ((i * 3 + row) % 5) * 0.035;
      const depth = 0.115 + ((i + row) % 3) * 0.022;
      const color = bookColors[(i * 5 + row * 2) % bookColors.length];
      const m = new THREE.MeshStandardMaterial({ color, roughness: 0.88 });
      const book = box(width, height, depth, x + width / 2, 0.62 + row * 0.56 + height / 2, 0.07, m);
      if (seed === 3 || seed === 8) book.rotation.z = 0.06;
      x += width + 0.006 + (seed % 3) * 0.004;
    }
  }
  const glow = new THREE.PointLight(0xffc384, 0.5, 2.0, 2);
  glow.position.set(0, 2.3, 0.15); g.add(glow);
  g.position.set(LAYOUT.shelf.x, 0, -1.93);
  return g;
}

function buildReferenceDesk(mats) {
  const g = new THREE.Group();
  const wood = mats.wood;
  const dark = new THREE.MeshStandardMaterial({ color: 0x1d1410, roughness: 0.7, map: mats.wood.map });
  dark.mapIntensity = 0.4;
  const box = (w, h, d, x, y, z, mat = wood) => {
    const m = new THREE.Mesh(rbox(w, h, d, Math.min(0.014, Math.min(w, h, d) * 0.2)), mat);
    m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; g.add(m);
  };
  box(1.45, 0.075, 0.70, 0, 0.735, 0);
  box(0.42, 0.70, 0.60, -0.49, 0.35, 0);
  box(0.09, 0.70, 0.60, 0.65, 0.35, 0);
  box(1.35, 0.45, 0.06, 0, 0.42, -0.28, dark);
  for (const y of [0.24, 0.46, 0.66]) box(0.38, 0.008, 0.012, -0.49, y, 0.309, dark);
  g.position.set(LAYOUT.desk.x, 0, LAYOUT.desk.z);
  g.rotation.y = LAYOUT.desk.ry;
  return g;
}

function buildReferenceChair(mats) {
  const g = new THREE.Group();
  // Black leather keeps its own look; the base and the arms are real brushed steel.
  const leather = new THREE.MeshStandardMaterial({ color: 0x14171a, roughness: 0.58 });
  const metal = mats.metal;
  const box = (w, h, d, x, y, z, mat) => {
    const m = new THREE.Mesh(rbox(w, h, d, Math.min(0.012, Math.min(w, h, d) * 0.2)), mat);
    m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; g.add(m);
    return m;
  };
  box(0.58, 0.12, 0.54, 0, 0.46, 0, leather);
  const back = box(0.57, 0.76, 0.12, 0, 0.86, -0.24, leather);
  back.rotation.x = -0.08;
  for (const x of [-0.32, 0.32]) {
    box(0.06, 0.26, 0.06, x, 0.57, 0.02, metal);
    box(0.10, 0.055, 0.40, x, 0.70, 0.02, leather);
  }
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.40, 12), metal);
  post.position.y = 0.23; g.add(post);
  for (let i = 0; i < 5; i++) {
    const a = i * Math.PI * 2 / 5;
    const arm = box(0.38, 0.028, 0.035, Math.cos(a) * 0.18, 0.055, Math.sin(a) * 0.18, metal);
    arm.rotation.y = -a;
  }
  g.position.set(LAYOUT.chair.x, 0, LAYOUT.chair.z);
  return g;
}

function buildRoom(stage, { models, tex }) {
  const room = new THREE.Group();
  room.name = 'office';
  const mats = roomMaterials(tex);

  // Floor: real herringbone parquet, tiled at a room-scale board size.
  const floorMat = mats.floor;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(ROOM.width, ROOM.depth), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.z = ROOM.centerZ;
  floor.receiveShadow = true;
  // The parquet takes no environment reflection at all: the fireplace HDRI has a
  // blown-out fire hotspot, and at grazing angles the polished boards mirror it into
  // a yellow pool around her feet. The floor is lit by the room's lights instead.
  floorMat.envMapIntensity = 0.0;
  room.add(floor);

  // Walls: photographed plaster, kept dark so the character and the window carry it.
  const wallMat = mats.wall;
  const back = new THREE.Mesh(new THREE.PlaneGeometry(ROOM.width, ROOM.height), wallMat);
  back.position.set(0, ROOM.height / 2, ROOM.backZ);
  back.receiveShadow = true;
  wallMat.envMapIntensity = 0.45;
  room.add(back);
  for (const sx of [-1, 1]) {
    const side = new THREE.Mesh(new THREE.PlaneGeometry(ROOM.depth, ROOM.height), wallMat);
    side.position.set(sx * ROOM.width / 2, ROOM.height / 2, ROOM.centerZ);
    side.rotation.y = sx * Math.PI / 2;
    side.receiveShadow = true;
    room.add(side);
  }

  // Wood slats, the illuminated AL-KHEDIVI sign, full room shell and curved coves.
  room.add(buildRoomArchitecture(mats));

  // Window: a night city view, framed into the left end of the back wall.
  const win = LAYOUT.window;
  // Night city outside, drawn here so it costs no download: buildings, scattered
  // blue and warm windows, a few stars and a warm haze low on the horizon.
  const nightTex = (() => {
    const cv = document.createElement('canvas');
    cv.width = 640; cv.height = 400;
    const c = cv.getContext('2d');
    const sky = c.createLinearGradient(0, 0, 0, 400);
    sky.addColorStop(0, '#070d1c');
    sky.addColorStop(0.45, '#122036');
    sky.addColorStop(0.78, '#2a2b3a');
    sky.addColorStop(1, '#4a3327');
    c.fillStyle = sky; c.fillRect(0, 0, 640, 400);
    for (let i = 0; i < 130; i++) {
      const sx = Math.random() * 640, sy = Math.random() * 190;
      c.fillStyle = 'rgba(210,228,255,' + (0.12 + Math.random() * 0.5).toFixed(2) + ')';
      c.fillRect(sx, sy, 1, 1);
    }
    const block = (bx, bw, top, tone, cap) => {
      c.fillStyle = tone;
      c.fillRect(bx, top, bw, 400 - top);
      for (let wy = top + 6; wy < 392; wy += 9) {
        for (let wx = bx + 4; wx < bx + bw - 4; wx += 7) {
          if (Math.random() > 0.45) continue;
          c.fillStyle = Math.random() < 0.45
            ? 'rgba(255,186,112,' + (0.3 + Math.random() * 0.5).toFixed(2) + ')'
            : 'rgba(120,196,255,' + (0.22 + Math.random() * 0.45).toFixed(2) + ')';
          c.fillRect(wx, wy, 3, 4);
        }
      }
      if (cap) { c.fillStyle = 'rgba(255,150,90,0.5)'; c.fillRect(bx, top - 3, bw, 3); }
    };
    let bx = -10;
    while (bx < 650) {
      const bw = 26 + Math.random() * 46;
      block(bx, bw, 150 + Math.random() * 120, '#0b1220', Math.random() < 0.25);
      bx += bw + 4;
    }
    bx = -6;
    while (bx < 650) {
      const bw = 40 + Math.random() * 70;
      block(bx, bw, 235 + Math.random() * 90, '#050a12', false);
      bx += bw + 6;
    }
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  })();
  const glass = new THREE.Mesh(
    new THREE.PlaneGeometry(win.w, win.h),
    new THREE.MeshBasicMaterial({ map: nightTex, toneMapped: true })
  );
  glass.position.set(win.x, win.y, -2.09);
  room.add(glass);

  // Glass is not a photograph: a faint tint that deepens towards the top and one
  // soft diagonal reflection keep the view reading as a window rather than a
  // bright poster on the wall.
  const winGlassTex = (() => {
    const cv = document.createElement('canvas');
    cv.width = 128; cv.height = 128;
    const c = cv.getContext('2d');
    const tint = c.createLinearGradient(0, 0, 0, 128);
    tint.addColorStop(0, 'rgba(120,150,185,0.10)');
    tint.addColorStop(0.55, 'rgba(120,150,185,0.03)');
    tint.addColorStop(1, 'rgba(120,150,185,0)');
    c.fillStyle = tint; c.fillRect(0, 0, 128, 128);
    const sheen = c.createLinearGradient(0, 128, 128, 0);
    sheen.addColorStop(0.0, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.38, 'rgba(255,255,255,0.05)');
    sheen.addColorStop(0.50, 'rgba(255,255,255,0.10)');
    sheen.addColorStop(0.64, 'rgba(255,255,255,0.03)');
    sheen.addColorStop(1.0, 'rgba(255,255,255,0)');
    c.fillStyle = sheen; c.fillRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  })();
  const winGlass = new THREE.Mesh(
    new THREE.PlaneGeometry(win.w, win.h),
    new THREE.MeshBasicMaterial({ map: winGlassTex, transparent: true, depthWrite: false })
  );
  winGlass.position.set(win.x, win.y, -2.085);
  room.add(winGlass);

  const frameMat = new THREE.MeshStandardMaterial({ color: 0x2a2b30, roughness: 0.55, metalness: 0.1 });
  const bar = 0.05;
  const mk = (gw, gh, gx, gy) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(gw, gh, 0.07), frameMat);
    m.position.set(win.x + gx, win.y + gy, -2.06);
    m.castShadow = true;
    room.add(m);
  };
  mk(win.w + bar * 2, bar, 0, win.h / 2 + bar / 2);
  mk(win.w + bar * 2, bar, 0, -win.h / 2 - bar / 2);
  mk(bar, win.h, -win.w / 2 - bar / 2, 0);
  mk(bar, win.h, win.w / 2 + bar / 2, 0);
  mk(bar * 0.6, win.h, 0, 0);
  mk(win.w, bar * 0.6, 0, 0);
  // A roller blind, rolled up at the top of the window. Every office in this city
  // has one, and the roll plus the few centimetres of cloth give the window head a
  // shadow line instead of a flat band of frame.
  const blindMat = new THREE.MeshStandardMaterial({ color: 0x8b8577, roughness: 0.94, metalness: 0 });
  const roll = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, win.w + 0.14, 18), blindMat);
  roll.rotation.z = Math.PI / 2;
  roll.position.set(win.x, win.y + win.h / 2 + 0.02, -2.0);
  roll.castShadow = true;
  room.add(roll);
  const cloth = new THREE.Mesh(new THREE.BoxGeometry(win.w + 0.08, 0.07, 0.012), blindMat);
  cloth.position.set(win.x, win.y + win.h / 2 - 0.045, -2.0);
  cloth.castShadow = true; cloth.receiveShadow = true;
  room.add(cloth);
  // the hem: a darker line at the bottom edge, which is what makes a blind read as
  // cloth and not as a painted band
  const hem = new THREE.Mesh(
    new THREE.BoxGeometry(win.w + 0.08, 0.012, 0.016),
    new THREE.MeshStandardMaterial({ color: 0x54504a, roughness: 0.9, metalness: 0 })
  );
  hem.position.set(win.x, win.y + win.h / 2 - 0.084, -1.999);
  room.add(hem);
  // sill
  const sill = new THREE.Mesh(new THREE.BoxGeometry(win.w + 0.2, 0.04, 0.16), frameMat);
  sill.position.set(win.x, win.y - win.h / 2 - 0.06, -2.04);
  room.add(sill);

  // A stack of files and a book on the window sill: the sill is the one horizontal
  // surface in the frame that was still bare.
  const sillY = win.y - win.h / 2 - 0.06 + 0.02;
  const stack = new THREE.Group();
  const coverMat = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.85, metalness: 0 });
  const items = [
    [0.215, 0.030, 0.150, 0x8d8471, 0],
    [0.205, 0.026, 0.145, 0xb9b2a2, 0.030],
    [0.195, 0.034, 0.140, 0x3f4a56, 0.056]
  ];
  for (const [w, h, d, col, y] of items) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), coverMat(col));
    m.position.set(0, h / 2 + y, 0);
    m.rotation.y = 0.06 * (y * 20);
    m.castShadow = true; m.receiveShadow = true;
    stack.add(m);
  }
  stack.position.set(win.x - 0.46, sillY, -2.02);
  room.add(stack);

  // Rug: a wool carpet, thin enough to sit under the feet without a gap.
  const r = pbrTextures(tex, TEX.rug, { repeat: 1, aniso: 8 });
  // Wool under a window: it should read as a lit fabric with a visible weave, not
  // as a black hole in the floor. A brighter tint and a touch of environment do it.
  const rugMat = new THREE.MeshStandardMaterial({
    map: r.diffuse, normalMap: r.normal,
    roughness: 0.96, metalness: 0, color: 0x55514d
  });
  const rug = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.012, 1.76), rugMat);
  rug.position.set(LAYOUT.lounge.x, 0.006, LAYOUT.lounge.z);
  rug.receiveShadow = true;
  rugMat.envMapIntensity = 1.05;

  // The rug is 12 mm thick, so its edge on the parquet is a hard cut with nothing
  // under it. A soft line of shadow along the edge is what makes it sit on the
  // floor instead of float a millimetre above it.
  const rugEdgeTex = (() => {
    const cv = document.createElement('canvas');
    cv.width = 4; cv.height = 64;
    const c = cv.getContext('2d');
    const gr = c.createLinearGradient(0, 0, 0, 64);
    gr.addColorStop(0, 'rgba(0,0,0,0.42)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = gr; c.fillRect(0, 0, 4, 64);
    const t = new THREE.CanvasTexture(cv);
    return t;
  })();
  const rugEdgeMat = new THREE.MeshBasicMaterial({ map: rugEdgeTex, transparent: true, depthWrite: false, toneMapped: false });
  const rugFront = new THREE.Mesh(new THREE.PlaneGeometry(2.05, 0.07), rugEdgeMat);
  rugFront.rotation.x = -Math.PI / 2;
  rugFront.position.set(LAYOUT.lounge.x, 0.0135, LAYOUT.lounge.z + 0.88);
  rugFront.renderOrder = 2;
  room.add(rugFront);
  for (const sx of [-1, 1]) {
    const side = new THREE.Mesh(new THREE.PlaneGeometry(0.07, 1.76), rugEdgeMat);
    side.rotation.x = -Math.PI / 2;
    side.rotation.z = sx * Math.PI / 2;
    side.position.set(LAYOUT.lounge.x + sx * 1.025, 0.0135, LAYOUT.lounge.z);
    side.renderOrder = 2;
    room.add(side);
  }
  room.add(rug);

  // Cool city spill from the night window; no daylight patch in this room.
  room.add(buildWindowGlow(win));
  // Soft contact shadows: without them the furniture reads as pasted on the parquet.
  room.add(buildContactShadow(LAYOUT.desk.x, LAYOUT.desk.z, 1.58, 0.82, 0.58));
  room.add(buildContactShadow(LAYOUT.chair.x, LAYOUT.chair.z, 0.74, 0.74, 0.55));
  room.add(buildContactShadow(LAYOUT.plant.x, LAYOUT.plant.z, 0.66, 0.66, 0.45));
  room.add(buildContactShadow(LAYOUT.shelf.x, LAYOUT.shelf.z, 1.06, 0.5, 0.4));
  room.add(buildContactShadow(LAYOUT.lounge.x, LAYOUT.lounge.z, 2.35, 1.95, 0.5));
  room.add(buildContactShadow(1.60, -0.90, 0.34, 0.34, 0.45));
  // A skirting board and a socket: the two things every real room has and every
  // 3D room forgets. They cost two boxes and they fix the wall/floor seam.
  room.add(buildSkirting(win));
  room.add(buildWallAO());
  room.add(buildTrashBin());
  room.add(buildSocket());

  // Furniture.
  const desk = buildReferenceDesk(mats);
  // a touch more of the room in the desk top, so the window and the screen leave a
  // faint reflection on it instead of a dead grey surface
  dressMaterials(desk, { cast: true, receive: true, env: 1.12 });
  room.add(desk);
  const deskBox = new THREE.Box3().setFromObject(desk);
  const gapMat = new THREE.MeshBasicMaterial({ color: 0x14151a });
  const gapW = (deskBox.max.x - deskBox.min.x) * 0.98;
  // The window is behind the figure, so the body should lay a soft shadow forward
  // across the desk top. Without it the dark trousers end on a bright surface at a
  // clean line and read as a body cut in half by the desk.
  const bodyShadowTex = (() => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const c = cv.getContext('2d');
    const gr = c.createRadialGradient(64, 64, 6, 64, 64, 62);
    gr.addColorStop(0, 'rgba(0,0,0,0.42)');
    gr.addColorStop(0.55, 'rgba(0,0,0,0.18)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = gr; c.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(cv);
  })();
  const bodyShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.66, 0.52),
    new THREE.MeshBasicMaterial({ map: bodyShadowTex, transparent: true, depthWrite: false, toneMapped: false })
  );
  bodyShadow.rotation.x = -Math.PI / 2;
  bodyShadow.position.set(LAYOUT.home.x, deskBox.max.y + 0.0015, LAYOUT.home.z + 0.42);
  bodyShadow.renderOrder = 2;
  room.add(bodyShadow);

  const gap = new THREE.Mesh(rbox(gapW, 0.010, 0.006, 0.002), gapMat);
  gap.position.set(
    (deskBox.min.x + deskBox.max.x) / 2,
    deskBox.max.y - 0.022,
    deskBox.max.z - 0.004
  );
  gap.rotation.y = LAYOUT.desk.ry;
  room.add(gap);

  const chair = buildReferenceChair(mats);
  dressMaterials(chair, { cast: true, receive: true, env: 0.9 });
  room.add(chair);
  // Where the seat actually is: the chair's own centre, not the spot we placed it
  // at, so the pelvis lands on the cushion instead of beside it.
  const chairBox = new THREE.Box3().setFromObject(chair);
  stage.chairSpot = {
    x: (chairBox.min.x + chairBox.max.x) / 2,
    z: (chairBox.min.z + chairBox.max.z) / 2,
    yaw: 0.08
  };
  stage.seatY = Math.min(0.52, Math.max(0.38, chairBox.max.y * 0.62));

  // A dark L-shaped conversation sofa and a glass coffee table on the right.
  room.add(buildLounge(LAYOUT.lounge, mats));
  // A soft, unshadowed bounce over the seating corner: the lounge sat in its own
  // shadow and read as one black mass. This is fill, not a lamp.
  const loungeFill = new THREE.PointLight(0xc3cad8, 0.55, 4.2, 2);
  loungeFill.position.set(2.2, 2.05, 0.35);
  room.add(loungeFill);

  const shelf = buildReferenceBookcase(mats);
  shelf.scale.x = 0.92;
  room.add(shelf);

  // The reference has a second, slimmer lit book bay just to the right of the sign.
  // A scaled companion shelf fills that otherwise blank wall without crossing the desk.
  const rightShelf = buildReferenceBookcase(mats);
  rightShelf.position.set(1.90, 0, -1.93);
  rightShelf.scale.set(0.82, 1, 1);
  room.add(rightShelf);

  const plant = stand(models.plant, LAYOUT.plant);
  dressMaterials(plant, { cast: true, receive: true, env: 0.9 });
  room.add(plant);

  // Measure the desk instead of trusting a number: whatever the model's real top
  // is, the monitor, lamp and plant stand on it and never float above it.
  const deskTop = new THREE.Box3().setFromObject(desk).max.y;

  const plantSmall = stand(models.plantSmall, LAYOUT.plantSmall);
  dressMaterials(plantSmall, { cast: false, receive: true, env: 0.9 });
  plantSmall.position.y = deskTop;
  room.add(plantSmall);

  const lamp = stand(models.lamp, LAYOUT.lamp);
  dressMaterials(lamp, { cast: true, receive: true, env: 1.0 });
  lamp.position.y = deskTop;
  room.add(lamp);

  // The lamp is a real light: a warm bulb where the shade is.
  // Distance is kept just past the desk so the bulb lights the lamp, the papers
  // and the screen, but stops before the floor: at 2.0 m it reached the parquet
  // and threw a bright glint across the boards in front of the desk.
  const bulb = new THREE.PointLight(0xffc98d, 1.5, 1.05, 2);
  bulb.position.set(LAYOUT.lamp.x + 0.14, deskTop + 0.34, LAYOUT.lamp.z + 0.06);
  room.add(bulb);

  // The live monitor: a slim modern panel, because Poly Haven has no CC0 flat
  // screen (its only TVs are CRT). The screen plane is avatar.js's canvas
  // texture and the tap target, so the live UI and tap-to-focus keep working.
  const monitor = buildMonitor(stage);
  monitor.position.set(LAYOUT.monitor.x, deskTop, LAYOUT.monitor.z);
  room.add(buildScreenSpill(deskTop));
  // The things a desk actually has on it: a keyboard in front of the screen, a mouse
  // beside it, and a stack of paper. Without them the desk reads as a display stand.
  room.add(buildDeskProps(deskTop));
  monitor.rotation.y = LAYOUT.monitor.ry;
  room.add(monitor);

  // The company flag, on the desk's right corner where it clears both the screen
  // and her.
  const flag = buildDeskFlag(LAYOUT.flag);
  flag.position.y = deskTop;
  room.add(flag);
  stage.monitor = monitor;

  // Home position: in front of the desk, centred in the reference composition.
  // avatar.js reads this for idle, walk and stand.
  stage.home = { x: LAYOUT.home.x, z: LAYOUT.home.z };
  if (stage.rootOffset) stage.rootOffset.set(LAYOUT.home.x, 0, LAYOUT.home.z);
  if (stage.rootTarget) stage.rootTarget.set(LAYOUT.home.x, 0, LAYOUT.home.z);
  if (stage.avatar) {
    stage.avatar.position.x = LAYOUT.home.x;
    stage.avatar.position.z = LAYOUT.home.z;
  }

  room.add(buildWallClock(LAYOUT.clock));

  // LED cornice: a soft blue line where the wall meets the ceiling, and a warm
  // line under the shelf. Emissive strips plus three cheap point lights, so the
  // glow costs no shadow map and no extra draw call per frame.
  const ledMat = new THREE.MeshBasicMaterial({ color: 0x3d6b96, toneMapped: false });
  const cove = (w, x, z, ry) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.03, 0.045), ledMat);
    m.position.set(x, 4.3, z);
    m.rotation.y = ry;
    room.add(m);
  };
  cove(9.42, 0, -2.03, 0);
  cove(9.42, -4.73, ROOM.centerZ, Math.PI / 2);
  cove(9.42, 4.73, ROOM.centerZ, Math.PI / 2);
  const coveLight = new THREE.PointLight(0x76b2f2, 1.7, 8.2, 2);
  coveLight.position.set(0, 3.95, -1.2);
  room.add(coveLight);
  const coveLight2 = new THREE.PointLight(0x76b2f2, 1.1, 7.2, 2);
  coveLight2.position.set(0, 3.95, 3.0);
  room.add(coveLight2);

  const shelfBox = new THREE.Box3().setFromObject(shelf);
  const warmMat = new THREE.MeshBasicMaterial({ color: 0xa8845f, toneMapped: false });
  const warmStrip = new THREE.Mesh(
    new THREE.BoxGeometry(Math.max(0.3, shelfBox.max.x - shelfBox.min.x - 0.06), 0.018, 0.03),
    warmMat
  );
  warmStrip.position.set(
    (shelfBox.min.x + shelfBox.max.x) / 2,
    shelfBox.max.y - 0.05,
    shelfBox.max.z - 0.03
  );
  room.add(warmStrip);
  const shelfGlow = new THREE.PointLight(0xffcf9e, 0.55, 2.2, 2);
  shelfGlow.position.set(warmStrip.position.x, warmStrip.position.y - 0.06, warmStrip.position.z + 0.12);
  room.add(shelfGlow);

  return room;
}

// The light the screen throws onto the desk in front of it. Cool, additive, so it
// tints the wood instead of painting a rectangle on it.
function buildScreenSpill(deskTop) {
  const cv = document.createElement('canvas');
  cv.width = 128; cv.height = 128;
  const c = cv.getContext('2d');
  const g = c.createRadialGradient(64, 64, 4, 64, 64, 62);
  g.addColorStop(0, 'rgba(150,190,255,0.85)');
  g.addColorStop(0.5, 'rgba(120,160,235,0.28)');
  g.addColorStop(1, 'rgba(90,130,210,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.86, 0.42),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, opacity: 0.55 })
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(LAYOUT.monitor.x + 0.02, deskTop + 0.004, LAYOUT.monitor.z + 0.26);
  mesh.renderOrder = 3;
  return mesh;
}

// A dark gradient at the foot of the walls. No real room has an even wall right
// down to the floor, and the eye reads this as the corner being in shadow.
function buildWallAO() {
  const cv = document.createElement('canvas');
  cv.width = 8; cv.height = 128;
  const c = cv.getContext('2d');
  const g = c.createLinearGradient(0, 0, 0, 128);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.55)');
  c.fillStyle = g;
  c.fillRect(0, 0, 8, 128);
  const tex = new THREE.CanvasTexture(cv);
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false, opacity: 0.7 });
  const back = new THREE.Mesh(new THREE.PlaneGeometry(ROOM.width, 0.42), mat);
  back.position.set(0, 0.21, ROOM.backZ + 0.005);
  back.renderOrder = 2;
  const g2 = new THREE.Group();
  g2.add(back);
  for (const sx of [-1, 1]) {
    const side = new THREE.Mesh(new THREE.PlaneGeometry(ROOM.depth, 0.42), mat);
    side.position.set(sx * (ROOM.width / 2 - 0.005), 0.21, ROOM.centerZ);
    side.rotation.y = -sx * Math.PI / 2;
    side.renderOrder = 2;
    g2.add(side);
  }
  return g2;
}

// The bin beside the desk, with a black liner over the rim.
function buildTrashBin() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.105, 0.088, 0.30, 20, 1, true),
    new THREE.MeshStandardMaterial({ color: 0x4a4d52, roughness: 0.45, metalness: 0.55, side: THREE.DoubleSide, envMapIntensity: 1.0 })
  );
  body.position.y = 0.15;
  body.castShadow = true; body.receiveShadow = true;
  g.add(body);
  const liner = new THREE.Mesh(
    new THREE.CylinderGeometry(0.098, 0.098, 0.03, 20, 1, true),
    new THREE.MeshStandardMaterial({ color: 0x14151a, roughness: 0.85, metalness: 0.1, side: THREE.DoubleSide })
  );
  liner.position.y = 0.295;
  g.add(liner);
  g.position.set(1.58, 0, -0.86);
  return g;
}

// Skirting board along the back and side walls, and the power socket above it.
function buildSkirting(win) {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x6e7078, roughness: 0.75, metalness: 0.02, envMapIntensity: 0.7 });
  const h = 0.095, d = 0.022;
  const back = new THREE.Mesh(rbox(ROOM.width, h, d, 0.004), mat);
  back.position.set(0, h / 2, ROOM.backZ + d / 2);
  back.castShadow = true; back.receiveShadow = true;
  g.add(back);
  for (const sx of [-1, 1]) {
    const side = new THREE.Mesh(rbox(d, h, ROOM.depth, 0.004), mat);
    side.position.set(sx * ROOM.width / 2 - sx * d / 2, h / 2, ROOM.centerZ);
    side.receiveShadow = true;
    g.add(side);
  }
  return g;
}

function buildSocket() {
  const g = new THREE.Group();
  const plate = new THREE.Mesh(
    new THREE.BoxGeometry(0.086, 0.086, 0.008),
    new THREE.MeshStandardMaterial({ color: 0xe9e6df, roughness: 0.6, metalness: 0 })
  );
  plate.position.set(0, 0, 0);
  g.add(plate);
  const holeMat = new THREE.MeshStandardMaterial({ color: 0x2b2b2e, roughness: 0.9 });
  for (const dy of [-0.014, 0.014]) {
    const hole = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.008, 0.004), holeMat);
    hole.position.set(0, dy, 0.005);
    g.add(hole);
  }
  g.position.set(-1.72, 0.30, -2.09);
  return g;
}

// Keyboard, mouse and a stack of paper, built here so they cost no download.
function buildDeskProps(deskTop) {
  const g = new THREE.Group();
  const dark = new THREE.MeshStandardMaterial({ color: 0x1b1d21, roughness: 0.55, metalness: 0.25, envMapIntensity: 0.8 });
  const keyMat = new THREE.MeshStandardMaterial({ color: 0x2e3238, roughness: 0.7, metalness: 0.1 });

  // keyboard: a slab with two rows of key ridges so it reads at phone size
  const kb = new THREE.Group();
  const base = new THREE.Mesh(rbox(0.36, 0.012, 0.125, 0.005), dark);
  base.castShadow = true; base.receiveShadow = true;
  kb.add(base);
  for (let r = 0; r < 3; r++) {
    const row = new THREE.Mesh(rbox(0.335, 0.006, 0.03, 0.002), keyMat);
    row.position.set(0, 0.008, -0.038 + r * 0.038);
    kb.add(row);
  }
  kb.position.set(LAYOUT.desk.x - 0.28, deskTop + 0.007, LAYOUT.desk.z + 0.27);
  kb.rotation.y = LAYOUT.desk.ry + 0.20;
  g.add(kb);

  // mouse
  const mouse = new THREE.Mesh(new THREE.SphereGeometry(0.032, 18, 12), dark);
  mouse.scale.set(1, 0.55, 1.45);
  mouse.position.set(LAYOUT.desk.x + 0.04, deskTop + 0.018, LAYOUT.desk.z + 0.25);
  mouse.castShadow = true;
  g.add(mouse);

  // a small stack of paper, slightly askew, with a second sheet peeking out
  const paperMat = new THREE.MeshStandardMaterial({ color: 0xf3efe6, roughness: 0.92, metalness: 0 });
  for (let i = 0; i < 3; i++) {
    const sheet = new THREE.Mesh(rbox(0.21, 0.0016, 0.297, 0.0006), paperMat);
    sheet.position.set(LAYOUT.desk.x + 0.46 + i * 0.004, deskTop + 0.001 + i * 0.0018, LAYOUT.desk.z + 0.21 - i * 0.002);
    sheet.rotation.y = -0.06 + i * 0.02;
    sheet.receiveShadow = true;
    g.add(sheet);
  }
  return g;
}

// Sunlight through the window: four warm panes with the mullions still dark,
// laid on the floor where the window throws them. Additive so the parquet's own
// grain shows through the light instead of being painted over.
// Daylight does not stop at the window frame: it bleeds onto the wall around it.
// A soft additive falloff centred on the window, so the wall brightens near the
// glass and falls back to its own colour before it reaches the framed print.
function buildWindowGlow(win) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const c = cv.getContext('2d');
  const g = c.createRadialGradient(128, 128, 10, 128, 128, 128);
  g.addColorStop(0.0, 'rgba(132,170,255,0.42)');
  g.addColorStop(0.42, 'rgba(110,153,244,0.22)');
  g.addColorStop(0.72, 'rgba(104,142,220,0.07)');
  g.addColorStop(1.0, 'rgba(100,140,220,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({
    map: tex, transparent: true, blending: THREE.AdditiveBlending,
    depthWrite: false, opacity: 0.5
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(win.w * 2.9, win.h * 3.1), mat);
  m.position.set(win.x, win.y - 0.05, -2.095);
  m.renderOrder = 1;
  return m;
}

function buildSunPatch(win) {
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 384;
  const c = cv.getContext('2d');
  const pad = 16, gap = 12;
  const pw = (256 - pad * 2 - gap) / 2;
  const ph = (384 - pad * 2 - gap) / 2;
  c.filter = 'blur(7px)';
  const pane = (x, y) => {
    const g = c.createLinearGradient(x, y, x + pw, y + ph);
    g.addColorStop(0, 'rgba(255,232,186,0.95)');
    g.addColorStop(0.55, 'rgba(255,206,142,0.8)');
    g.addColorStop(1, 'rgba(255,176,104,0.5)');
    c.fillStyle = g;
    c.fillRect(x, y, pw, ph);
  };
  pane(pad, pad);
  pane(pad + pw + gap, pad);
  pane(pad, pad + ph + gap);
  pane(pad + pw + gap, pad + ph + gap);
  c.filter = 'none';
  // let the far end of the patch fade out so it has no hard edge on the floor
  c.globalCompositeOperation = 'destination-out';
  const fade = c.createLinearGradient(0, 0, 0, 384);
  fade.addColorStop(0, 'rgba(0,0,0,0)');
  fade.addColorStop(0.6, 'rgba(0,0,0,0.05)');
  fade.addColorStop(1, 'rgba(0,0,0,0.45)');
  c.fillStyle = fade;
  c.fillRect(0, 0, 256, 384);
  const side = c.createLinearGradient(0, 0, 256, 0);
  side.addColorStop(0, 'rgba(0,0,0,0.5)');
  side.addColorStop(0.18, 'rgba(0,0,0,0)');
  side.addColorStop(0.82, 'rgba(0,0,0,0)');
  side.addColorStop(1, 'rgba(0,0,0,0.5)');
  c.fillStyle = side;
  c.fillRect(0, 0, 256, 384);
  c.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(win.w * 1.05, 2.15),
    new THREE.MeshBasicMaterial({
      map: tex, transparent: true, blending: THREE.AdditiveBlending,
      depthWrite: false, toneMapped: false, opacity: 0.72
    })
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.rotation.z = 0.10;
  mesh.position.set(win.x + 0.52, 0.011, -0.30);
  mesh.renderOrder = 3;
  return mesh;
}

// A soft dark ellipse on the floor under a piece of furniture.
function buildContactShadow(x, z, w, d, strength = 0.55) {
  const cv = document.createElement('canvas');
  cv.width = 128; cv.height = 128;
  const c = cv.getContext('2d');
  const g = c.createRadialGradient(64, 64, 6, 64, 64, 62);
  g.addColorStop(0, 'rgba(0,0,0,0.9)');
  g.addColorStop(0.45, 'rgba(0,0,0,0.45)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(cv);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, d),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: strength, toneMapped: false })
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, 0.0135, z);
  mesh.renderOrder = 2;
  return mesh;
}

// A small framed print for the wall: a wood frame and a warm abstract canvas.
function buildFramedPrint({ x = 0, y = 1.6, w = 0.6, h = 0.45 } = {}) {
  const g = new THREE.Group();
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2f, roughness: 0.55, metalness: 0.05 });
  const frame = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, h + 0.06, 0.03), frameMat);
  frame.castShadow = true;
  g.add(frame);

  const W = 512, H = 384;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const c = cv.getContext('2d');
  // sky: a low desert sun, warm at the horizon and cooler above it
  const sky = c.createLinearGradient(0, 0, 0, H * 0.72);
  sky.addColorStop(0, '#2f4a6b');
  sky.addColorStop(0.45, '#8a6b7a');
  sky.addColorStop(0.78, '#d9925f');
  sky.addColorStop(1, '#f2c089');
  c.fillStyle = sky;
  c.fillRect(0, 0, W, H * 0.72);
  // the sun and its glow
  const glow = c.createRadialGradient(W * 0.62, H * 0.55, 4, W * 0.62, H * 0.55, 130);
  glow.addColorStop(0, 'rgba(255,244,214,0.95)');
  glow.addColorStop(0.25, 'rgba(255,208,140,0.55)');
  glow.addColorStop(1, 'rgba(255,180,110,0)');
  c.fillStyle = glow;
  c.fillRect(0, 0, W, H);
  c.fillStyle = '#fff3d2';
  c.beginPath(); c.arc(W * 0.62, H * 0.55, 22, 0, Math.PI * 2); c.fill();
  // dune ridges, three layers, darker as they come forward
  const ridge = (base, amp, phase, color) => {
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(0, H);
    for (let x = 0; x <= W; x += 8) {
      const y = base + Math.sin(x / 120 + phase) * amp + Math.sin(x / 47 + phase * 2) * amp * 0.35;
      c.lineTo(x, y);
    }
    c.lineTo(W, H);
    c.closePath();
    c.fill();
  };
  ridge(H * 0.63, 22, 0.6, '#c08a5e');
  ridge(H * 0.72, 16, 2.1, '#a06f4c');
  ridge(H * 0.82, 11, 3.4, '#6f4c37');
  // two palms on the left, a silhouette
  c.strokeStyle = '#3b2a20';
  c.lineWidth = 6;
  c.beginPath(); c.moveTo(W * 0.16, H); c.quadraticCurveTo(W * 0.15, H * 0.82, W * 0.19, H * 0.66); c.stroke();
  c.lineWidth = 4;
  for (const a of [-2.6, -2.0, -1.2, -0.5, 0.2]) {
    c.beginPath();
    c.moveTo(W * 0.19, H * 0.66);
    c.quadraticCurveTo(W * 0.19 + Math.cos(a) * 40, H * 0.66 + Math.sin(a) * 26, W * 0.19 + Math.cos(a) * 74, H * 0.66 + Math.sin(a) * 40);
    c.stroke();
  }
  // a light canvas grain so it reads as a print, not a gradient
  const img = c.getImageData(0, 0, W, H);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 12;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  c.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const print = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 }));
  print.position.z = 0.017;
  g.add(print);

  // Glass over the print: one diagonal sheen, the way a framed picture under glass
  // picks up the window. Without it the print reads as a flat image on the wall.
  const gw = 64, gh = 64;
  const gcv = document.createElement('canvas');
  gcv.width = gw; gcv.height = gh;
  const gc = gcv.getContext('2d');
  const sheen = gc.createLinearGradient(0, gh, gw, 0);
  sheen.addColorStop(0.0, 'rgba(255,255,255,0)');
  sheen.addColorStop(0.34, 'rgba(255,252,244,0.055)');
  sheen.addColorStop(0.46, 'rgba(255,252,244,0.16)');
  sheen.addColorStop(0.58, 'rgba(255,252,244,0.045)');
  sheen.addColorStop(1.0, 'rgba(255,255,255,0)');
  gc.fillStyle = sheen;
  gc.fillRect(0, 0, gw, gh);
  const gtex = new THREE.CanvasTexture(gcv);
  gtex.colorSpace = THREE.SRGBColorSpace;
  const glass = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ map: gtex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  );
  glass.position.z = 0.019;
  g.add(glass);

  g.position.set(x, y, -2.06);
  return g;
}

// The cloth: white, a thin gold border, the company logo in the middle.
function flagTexture() {
  const cv = document.createElement('canvas');
  cv.width = 512; cv.height = 384;
  const c = cv.getContext('2d');
  c.fillStyle = '#fbf8f3';
  c.fillRect(0, 0, 512, 384);
  c.strokeStyle = '#d8a441';
  c.lineWidth = 10;
  c.strokeRect(5, 5, 502, 374);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const img = new Image();
  img.onload = () => {
    const maxW = 300, maxH = 220;
    const k = Math.min(maxW / img.width, maxH / img.height);
    const w = img.width * k, h = img.height * k;
    c.drawImage(img, (512 - w) / 2, (384 - h) / 2, w, h);
    tex.needsUpdate = true;
  };
  img.src = 'assets/brand/alkhedivi-logo.png';
  return tex;
}

// A table flag on a metal stand: base, pole, finial, and cloth that hangs with a
// slight curve so it reads as fabric instead of a flat card.
function buildDeskFlag({ x = 0, z = 0, h = 0.23 } = {}) {
  const g = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({ color: 0xd9d9d9, metalness: 0.95, roughness: 0.2 });

  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.033, 0.037, 0.012, 28), metal);
  base.position.y = 0.006;
  base.castShadow = true;
  g.add(base);

  const poleH = h - 0.03;
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, poleH, 12), metal);
  pole.position.y = poleH / 2 + 0.012;
  pole.castShadow = true;
  g.add(pole);

  const finial = new THREE.Mesh(new THREE.SphereGeometry(0.009, 12, 10), metal);
  finial.position.y = h - 0.008;
  g.add(finial);

  const cw = 0.15, ch = 0.11;
  const geo = new THREE.PlaneGeometry(cw, ch, 24, 14);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const u = THREE.MathUtils.clamp(pos.getX(i) / cw + 0.5, 0, 1); // 0 at the pole, 1 at the free edge
    const v = pos.getY(i) / ch + 0.5;
    pos.setZ(i, Math.sin(u * Math.PI * 1.9 + 0.5) * 0.013 * u + Math.sin(v * Math.PI) * 0.004 * u);
    pos.setY(i, pos.getY(i) - Math.pow(u, 1.7) * ch * 0.6);   // the free edge droops
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();

  const cloth = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    map: flagTexture(), side: THREE.DoubleSide, roughness: 0.88
  }));
  cloth.castShadow = true;
  cloth.position.set(0.004 + cw / 2, h - 0.022 - ch / 2, 0);
  g.add(cloth);

  g.position.set(x, 0, z);
  g.rotation.y = 0.34;   // turned toward the camera, so the cloth reads and the logo shows
  return g;
}

// A wall clock for the bare left wall: one object, drawn here so it costs nothing.
function buildWallClock({ x = -1.4, y = 1.7, r = 0.21 } = {}) {
  const g = new THREE.Group();
  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(r, 0.018, 12, 48),
    new THREE.MeshStandardMaterial({ color: 0x2b2b2b, roughness: 0.4, metalness: 0.6 })
  );
  rim.castShadow = true;
  g.add(rim);

  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const c = cv.getContext('2d');
  c.fillStyle = '#f4efe6';
  c.beginPath(); c.arc(128, 128, 124, 0, Math.PI * 2); c.fill();
  c.strokeStyle = '#2b2b2b';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const inner = i % 3 === 0 ? 92 : 104;
    c.lineWidth = i % 3 === 0 ? 6 : 3;
    c.beginPath();
    c.moveTo(128 + Math.sin(a) * inner, 128 - Math.cos(a) * inner);
    c.lineTo(128 + Math.sin(a) * 118, 128 - Math.cos(a) * 118);
    c.stroke();
  }
  // ten past ten, the time every clock in every photograph shows
  const hand = (angle, len, width) => {
    c.lineWidth = width;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(128, 128);
    c.lineTo(128 + Math.sin(angle) * len, 128 - Math.cos(angle) * len);
    c.stroke();
  };
  hand(((10 + 50 / 60) / 12) * Math.PI * 2, 62, 7);
  hand((10 / 60) * Math.PI * 2, 96, 5);
  c.lineWidth = 4;
  c.beginPath(); c.arc(128, 128, 6, 0, Math.PI * 2); c.fillStyle = '#2b2b2b'; c.fill();

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const face = new THREE.Mesh(new THREE.CircleGeometry(r * 0.96, 40), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.75 }));
  face.position.z = 0.006;
  g.add(face);

  g.position.set(x, y, -2.05);
  return g;
}

// A modern flat panel: anodised shell, glass, a thin neck and a low base.
// Sized so the 1024x640 live canvas fills it without distortion.
function buildMonitor(stage) {
  const g = new THREE.Group();
  const shell = new THREE.MeshStandardMaterial({ color: 0x191b1f, roughness: 0.38, metalness: 0.62, envMapIntensity: 1.0 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x0a0b0e, roughness: 0.28, metalness: 0.35, envMapIntensity: 1.0 });

  const screenW = 0.48;
  const screenH = screenW / (1024 / 640);
  const panelW = screenW + 0.022;
  const panelH = screenH + 0.022;
  const lift = 0.155;                       // top of the neck

  const panel = new THREE.Mesh(rbox(panelW, panelH, 0.014, 0.006), shell);
  panel.position.set(0, lift + panelH / 2, 0);
  panel.castShadow = true;
  panel.receiveShadow = true;
  g.add(panel);

  const bezel = new THREE.Mesh(new THREE.PlaneGeometry(panelW - 0.004, panelH - 0.004), dark);
  bezel.position.set(0, lift + panelH / 2, 0.0075);
  g.add(bezel);

  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(screenW, screenH),
    new THREE.MeshBasicMaterial({ map: stage.screenTexture, toneMapped: false })
  );
  screen.position.set(0, lift + panelH / 2, 0.0085);
  screen.name = 'live-screen';
  g.add(screen);

  // Glass over the panel: a diagonal reflection of the room and a soft vignette at
  // the edges. A bare canvas texture reads as a bright rectangle pasted on the
  // bezel; these two cost a plane each and make it read as a lit display.
  const mkGrad = (w, h, draw) => {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    draw(cv.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const sheenTex = mkGrad(64, 64, (c, w, h) => {
    const gr = c.createLinearGradient(0, h, w, 0);
    gr.addColorStop(0.0, 'rgba(255,255,255,0)');
    gr.addColorStop(0.30, 'rgba(240,246,255,0.05)');
    gr.addColorStop(0.44, 'rgba(240,246,255,0.15)');
    gr.addColorStop(0.60, 'rgba(240,246,255,0.035)');
    gr.addColorStop(1.0, 'rgba(255,255,255,0)');
    c.fillStyle = gr; c.fillRect(0, 0, w, h);
  });
  const sheen = new THREE.Mesh(
    new THREE.PlaneGeometry(screenW, screenH),
    new THREE.MeshBasicMaterial({ map: sheenTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false })
  );
  sheen.position.set(0, lift + panelH / 2, 0.0092);
  g.add(sheen);

  const vigTex = mkGrad(128, 128, (c, w, h) => {
    const gr = c.createRadialGradient(w / 2, h / 2, w * 0.18, w / 2, h / 2, w * 0.62);
    gr.addColorStop(0, 'rgba(0,0,0,0)');
    gr.addColorStop(0.72, 'rgba(0,0,0,0.06)');
    gr.addColorStop(1, 'rgba(0,0,0,0.30)');
    c.fillStyle = gr; c.fillRect(0, 0, w, h);
  });
  const vignette = new THREE.Mesh(
    new THREE.PlaneGeometry(screenW, screenH),
    new THREE.MeshBasicMaterial({ map: vigTex, transparent: true, depthWrite: false, toneMapped: false })
  );
  vignette.position.set(0, lift + panelH / 2, 0.0094);
  g.add(vignette);
  stage.screenMesh = screen;

  const led = new THREE.Mesh(
    new THREE.CircleGeometry(0.0035, 10),
    new THREE.MeshBasicMaterial({ color: 0x6fe3b0, toneMapped: false })
  );
  led.position.set(panelW / 2 - 0.014, lift + 0.008, 0.0076);
  g.add(led);

  const neck = new THREE.Mesh(rbox(0.075, lift, 0.022, 0.007), shell);
  neck.position.set(0, lift / 2, -0.008);
  neck.castShadow = true;
  g.add(neck);

  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.125, 0.011, 30), shell);
  base.position.set(0, 0.006, -0.008);
  base.scale.z = 0.72;
  base.castShadow = true;
  base.receiveShadow = true;
  g.add(base);

  return g;
}

/* --------------------------------------------------------------- lights */

function applyLighting(stage, hdri) {
  // The environment map is the room's ambient light on every device, phones included.
  // three prefiltering is a one-off cube pass at 256px per face, not a full-screen
  // convolution, so it is cheap to build once and then costs one texture fetch per
  // lit pixel. Without it the character has no reflections at all and reads as plastic.
  const pmrem = new THREE.PMREMGenerator(stage.renderer);
  pmrem.compileEquirectangularShader();
  const env = pmrem.fromEquirectangular(hdri).texture;
  pmrem.dispose();
  hdri.dispose();

  if (stage.scene.environment && stage.scene.environment !== env) stage.scene.environment.dispose();
  stage.scene.environment = env;

  // The HDRI carries the ambient, so the built-in lights drop to shaping only:
  // one warm key from the cove, one cold spill from the night window, and a very
  // low hemisphere for the floor bounce. Flat fill on top of an environment is what
  // made the figure look like painted plastic.
  const lowPower = !!stage.lowPower;
  stage.scene.traverse((o) => {
    if (o.isHemisphereLight) {
      o.color.set(0x4d5462);
      o.groundColor.set(0x2a2018);
      o.intensity = lowPower ? 1.15 : 0.8;
    } else if (o.isDirectionalLight) {
      if (o.castShadow) {
        o.color.set(0xffd3a6);
        o.intensity = lowPower ? 2.2 : 1.8;
      } else {
        o.color.set(0x8fb6ea);
        // Kept as a rim, not a lamp: at 1.3 this cool fill laid a broad specular
        // pool across the parquet that read as a blue spotlight on the floor.
        o.intensity = lowPower ? 0.18 : 0.22;
      }
    }
    // The key light's shadow box was sized for the bare figure. The furnished room
    // is wider than that, so the desk and the chair sat outside the frustum and cast
    // nothing. Widen it to the room, keep the map the app already picked.
    if (o.isDirectionalLight && o.castShadow && o.shadow) {
      const cam = o.shadow.camera;
      cam.left = -4.0; cam.right = 4.0; cam.top = 4.3; cam.bottom = -1.2;
      cam.near = 0.4; cam.far = 14;
      cam.updateProjectionMatrix();
      o.shadow.bias = -0.0006;
      o.shadow.normalBias = 0.02;
      if (o.shadow.radius !== undefined) o.shadow.radius = 3;
    }
  });
  // ACES with a slightly lifted exposure: the room stays dark and cinematic but the
  // face and the jacket keep detail instead of crushing to black.
  if (stage.renderer) stage.renderer.toneMappingExposure = lowPower ? 1.25 : 1.15;
}

/* ---------------------------------------------------------- post effects */

// Film grain and a vignette, run after the tone map so they sit in display space
// where film grain actually lives. The grain is monochrome and weaker in the
// highlights, the way a real emulsion behaves.
const GrainVignetteShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uGrain: { value: 0.045 },
    uVignette: { value: 0.55 },
    uAspect: { value: 1 }
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uGrain;
    uniform float uVignette;
    uniform float uAspect;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
    }

    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      float luma = dot(c.rgb, vec3(0.299, 0.587, 0.114));
      // one grain sample per pixel, re-seeded every frame, and damped in the lights
      float n = hash(vUv * vec2(1920.0 * uAspect, 1920.0) + fract(uTime) * 91.7) - 0.5;
      c.rgb += n * uGrain * (1.0 - 0.7 * clamp(luma, 0.0, 1.0));
      // vignette: an ellipse that matches the frame, so it darkens the corners of a
      // phone screen the way a lens does and leaves the middle alone
      vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
      float d = length(p) / length(vec2(0.5 * uAspect, 0.5));
      float v = smoothstep(0.35, 1.0, d);
      c.rgb *= mix(1.0, 1.0 - 0.42 * v, uVignette);
      gl_FragColor = vec4(c.rgb, c.a);
    }
  `
};

// The room's photographic finish. It rides on the composer avatar.js already owns
// (GTAO + OutputPass), so the app's own watchdog can still drop the whole chain on a
// phone that cannot hold 30 fps, and nothing here edits avatar.js.
// ?post=0 and ?gtao=0 turn the chain off from the URL: the only honest way to
// measure what the finish costs is to run the same scene with and without it.
const POST_OFF = /[?&]post=0/.test(location.search);
const GTAO_OFF = /[?&]gtao=0/.test(location.search);

function installPostFX(stage) {
  if (POST_OFF) return null;
  let composer = stage.composer;
  if (!composer || !Array.isArray(composer.passes)) {
    // The app skips the composer on a device it judges low-power from memory or
    // core count alone, which is most phones. Build the chain here instead: the
    // app's own watchdog still drops it the moment the real frame rate cannot
    // hold 30 fps, so the decision is made on measured speed, not on a guess.
    const w = Math.max(2, Math.round(stage.renderer.domElement.clientWidth || 1));
    const h = Math.max(2, Math.round(stage.renderer.domElement.clientHeight || 1));
    composer = new EffectComposer(stage.renderer);
    composer.setSize(w, h);
    composer.addPass(new RenderPass(stage.scene, stage.camera));
    // Ground-truth ambient occlusion: it is what puts weight under the desk, in the
    // bookcase bays and along the sofa, and the single biggest step from "flat
    // shaded boxes" to a room. Same settings the app uses when it builds its own.
    if (!GTAO_OFF) {
      try {
        const gtao = new GTAOPass(stage.scene, stage.camera, w, h);
        gtao.output = GTAOPass.OUTPUT.Default;
        gtao.blendIntensity = 0.85;
        gtao.updateGtaoMaterial({
          radius: 0.30, distanceExponent: 1.0, thickness: 0.6, scale: 1.0,
          samples: 12, distanceFallOff: 1.0, screenSpaceRadius: false
        });
        gtao.updatePdMaterial({
          lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4,
          radiusExponent: 1, rings: 2, samples: 12
        });
        composer.addPass(gtao);
        stage.__roomGTAO = gtao;
      } catch (e) {
        console.warn('[room] gtao skipped', e);
      }
    }
    composer.addPass(new OutputPass());
    stage.composer = composer;
    stage.gtaoAllowed = !!stage.__roomGTAO;
  }
  if (stage.__roomPostFX) return stage.__roomPostFX;
  const size = stage.renderer.getDrawingBufferSize(new THREE.Vector2());
  const w = Math.max(2, Math.round(size.x));
  const h = Math.max(2, Math.round(size.y));

  // Bloom that only the light sources reach: the cove LEDs, the lamp bulb, the sign.
  // Threshold is high on purpose, so the parquet and the wall never glow.
  const bloom = new UnrealBloomPass(new THREE.Vector2(w * 0.5, h * 0.5), 0.26, 0.5, 0.86);
  const grade = new ShaderPass(GrainVignetteShader);
  grade.uniforms.uAspect.value = w / h;

  const passes = composer.passes;
  const outIdx = passes.findIndex((p) => p && p.constructor && p.constructor.name === 'OutputPass');
  if (outIdx >= 0) composer.insertPass(bloom, outIdx);
  else composer.addPass(bloom);
  composer.addPass(grade);

  // The pass owns its own clock: no extra animation loop for one uniform.
  const renderGrade = grade.render.bind(grade);
  grade.render = (...args) => {
    const s = stage.renderer.getDrawingBufferSize(new THREE.Vector2());
    grade.uniforms.uTime.value = performance.now() / 1000;
    grade.uniforms.uAspect.value = s.x / Math.max(1, s.y);
    renderGrade(...args);
  };

  stage.__roomPostFX = { bloom, grade, composer };
  return stage.__roomPostFX;
}

/* ------------------------------------------------------------- the lens */

// The room is shot at eye level through a normal lens. The walk-around camera
// defaults to a 72-degree horizontal view, which on a 390x844 phone works out to
// ~110 degrees vertically: that is a GoPro, not a photograph, and it bends the room.
// 62 degrees vertically is what a phone's own camera looks like in portrait.
const ROOM_VFOV = 62;

function applyRoomLens(stage) {
  const cam = stage.camera;
  if (!cam) return;
  // Force the fov through the one call every resize path goes through, so a window
  // resize cannot quietly put the fisheye back.
  const base = cam.updateProjectionMatrix.bind(cam);
  cam.updateProjectionMatrix = () => {
    if (stage.roomNav?.enabled) cam.fov = ROOM_VFOV;
    base();
  };
  if (stage.roomNav?.enabled) {
    // A slightly low, closer eye line: 1.62 m is standing eye height, and 6.4 m back
    // frames the desk, the figure and the sign the way the reference photo does.
    const nav = stage.roomNav;
    nav.distance = Math.min(nav.maxDistance, Math.max(nav.minDistance, 6.4));
    nav.pitch = Math.asin(THREE.MathUtils.clamp((1.62 - nav.target.y) / nav.distance, -1, 1));
    nav.initial = { yaw: nav.yaw, pitch: nav.pitch, distance: nav.distance };
    stage.resetRoomView?.();
  }
  cam.fov = ROOM_VFOV;
  cam.updateProjectionMatrix();
}

/* ---------------------------------------------------------------- mount */

export async function mountOffice(stage) {
  if (!stage || !stage.scene || !stage.renderer) throw new Error('no stage');
  if (stage.officeReady && stage.office) {
    if (stage.roomNav) {
      stage.roomNav.moveInput = { x: 0, z: 0 };
      stage.roomNav.manualPosition = false;
    }
    if (stage.rootOffset) stage.rootOffset.set(LAYOUT.home.x, 0, LAYOUT.home.z);
    if (stage.rootTarget) stage.rootTarget.set(LAYOUT.home.x, 0, LAYOUT.home.z);
    if (Number.isFinite(stage.rootYaw)) stage.rootYaw = 0;
    if (Number.isFinite(stage.rootYawTarget)) stage.rootYawTarget = 0;
    if (stage.avatar) {
      stage.avatar.position.x = LAYOUT.home.x;
      stage.avatar.position.z = LAYOUT.home.z;
      stage.avatar.rotation.y = 0;
    }
    stage.resetRoomView?.();
    return stage.office;
  }
  const { models, tex } = await loadAssets();

  const room = buildRoom(stage, { models, tex });

  // Keep a single room root: a successful rebuild replaces, never stacks on, it.
  const old = stage.office;
  stage.scene.add(room);
  if (old) {
    stage.scene.remove(old);
    disposeTree(old, [stage.screenTexture]);
  }
  stage.office = room;

  applyLighting(stage, models.hdri);
  applyRoomLens(stage);
  installPostFX(stage);
  if (typeof stage.enableRoomNavigation === 'function') {
    stage.enableRoomNavigation({
      center: { x: LAYOUT.home.x, y: 1.42, z: LAYOUT.home.z },
      bounds: { minX: -4.35, maxX: 4.35, minZ: -1.78, maxZ: 7.08 },
      obstacles: [
        { minX: -0.48, maxX: 1.30, minZ: -2.10, maxZ: -0.76 },
        { minX: -2.98, maxX: -1.68, minZ: -2.12, maxZ: -1.55 },
        { minX: 1.42, maxX: 2.42, minZ: -2.12, maxZ: -1.55 },
        { minX: 1.42, maxX: 3.82, minZ: -1.84, maxZ: 0.58 }
      ],
      minDistance: 2.55,
      maxDistance: 11.5
    });
  }
  // The character is a free employee: the scene hands over where it is actually
  // possible to stand and walk, so its own logic never has to guess the furniture.
  stage.roomWalk = ROOM_WALK;
  stage.officeReady = true;
  return room;
}

export function officePreload() {
  return loadAssets().catch(() => null);
    }
