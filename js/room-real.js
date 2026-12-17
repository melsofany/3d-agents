// Real room: the fourteen GLB models Ahmed sent, dressed with photographic CC0
// materials and laid out to match the panorama the room was built from.
// Standalone page: room-real.html?view=default|close
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const BASE = './assets/room/';

// Model files, kept at their real metric size (Y up, metres).
const MODELS = {
  desk: 'models/Desk_HighDetail.glb',


  shelf: 'models/Bookshelf_HighDetail.glb',

  rug: 'models/Rug_HighDetail.glb',

  ceiling: 'models/Ceiling_HighDetail.glb',
  door: 'models/Door_HighDetail.glb',

  notebook: 'models/Notebook_HighDetail.glb'
};

// Photographic sets. Poly Haven ships an ARM map (R = AO, G = roughness,
// B = metalness); ambientCG ships roughness and metalness as separate greyscale
// maps and no AO, so those two are used on their own.
const TEX = {
  walnut: { diff: 'tex/walnut_diff.jpg', nor: 'tex/walnut_nor.jpg', arm: 'tex/walnut_arm.jpg' },
  plaster: { diff: 'tex/plaster_diff.jpg', nor: 'tex/plaster_nor.jpg', arm: 'tex/plaster_arm.jpg' },
  leather: { diff: 'tex/leather_color.jpg', nor: 'tex/leather_nor.jpg', rough: 'tex/leather_rough.jpg' },
  fabric: { diff: 'tex/fabric_color.jpg', nor: 'tex/fabric_nor.jpg', rough: 'tex/fabric_rough.jpg' },
  metal: { diff: 'tex/metal_dark_color.jpg', nor: 'tex/metal_dark_nor.jpg', rough: 'tex/metal_dark_rough.jpg', metal: 'tex/metal_dark_metal.jpg' },
  brass: { diff: 'tex/metal_brass_color.jpg', nor: 'tex/metal_brass_nor.jpg', rough: 'tex/metal_brass_rough.jpg', metal: 'tex/metal_brass_metal.jpg' }
};

// How many metres one tile of each material covers in the real world. This is
// what keeps the walnut on the desk reading differently from the walnut on the
// bookshelf: the repeat is worked out per mesh from its own size.
const TILE = { walnut: 0.85, plaster: 1.6, leather: 0.42, fabric: 0.65, metal: 0.5, brass: 0.35 };

// Material name inside the GLBs -> texture family. Names are left as they came
// out of the generator so a whole family can be swapped in one line.
const FAMILY = {
  Walnut_Dark: 'walnut',
  Walnut_Medium: 'walnut',
  Plaster_Charcoal: 'plaster',
  Pot_Charcoal: 'plaster',
  Leather_Black: 'leather',
  Leather_DarkGrey: 'leather',
  Cushion_Grey: 'fabric',
  Rug_Charcoal: 'fabric',
  Rug_Border: 'fabric',
  Metal_Black: 'metal',
  Black_Metal: 'metal',
  Metal_Chrome: 'metal',
  Brass: 'brass',
  DarkMetal: 'metal',
  Plaster: 'plaster',
  Glass: 'glass',
  Leaf_Green: 'leaf',
  Leaf_Dark: 'leaf',
  Stem_Green: 'stem',
  Soil: 'soil',
  LED_Warm: 'emissive',
  Spot_Warm: 'emissive'
};

// Room shell, metres. The panorama was shot from the desk corner looking across
// to the sofa, so the desk sits against the back wall on the left and the sofa
// runs along the right-hand wall.
const ROOM = { w: 6.4, d: 5.6, h: 2.9 };
const HALF_W = ROOM.w / 2;
const HALF_D = ROOM.d / 2;

// Where each piece stands. pos is the centre of its footprint on the floor, ry
// the turn around the vertical axis.
const LAYOUT = {
  desk: { pos: [-1.55, 0, -1.75], ry: 0 },
  chair: { pos: [-1.55, 0, -0.85], ry: Math.PI },
  shelf: { pos: [-2.35, 0, -2.55], ry: 0 },
  sofa: { pos: [2.15, 0, 0.35], ry: -Math.PI / 2 },
  table: { pos: [0.75, 0, 0.55], ry: 0 },
  rug: { pos: [0.75, 0, 0.55], ry: 0 },
  plant: { pos: [2.55, 0, 2.05], ry: 0.4 },
  clock: { pos: [3.19, 2.02, -0.9], ry: -Math.PI / 2 },
  door: { pos: [1.5, 0, -2.78], ry: 0 },
  window: { pos: [-3.19, 1.55, 0.4], ry: Math.PI / 2 },
  ceiling: { pos: [0, ROOM.h, 0], ry: 0 },
  laptop: { pos: [-1.55, 0.76, -1.62], ry: Math.PI },
  notebook: { pos: [-0.95, 0.76, -1.5], ry: 0.3 }
};

const VIEWS = {
  default: { pos: [-2.3, 1.6, 1.35], target: [1.0, 1.0, -1.2], fov: 68 },
  close: { pos: [0.9, 1.5, 1.15], target: [-2.0, 1.15, -2.15], fov: 58 }
};


// The generator left texture references in these files without the textures
// themselves, which makes GLTFLoader throw while it looks up an image that is not
// there. Every material is replaced with a photographic one anyway, so the
// references are stripped from the JSON chunk before parsing.

// A blank canvas for ten seconds reads as broken on a phone, so the page paints
// its own progress bar and takes it away on the first frame.
const LOADER = { done: 0, total: 34, el: null, bar: null, label: null, pct: null };
const AR = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
const arNum = (n) => String(n).split('').map((c) => AR[+c] || c).join('');
function makeLoader() {
  if (LOADER.el) return;
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;inset:0;background:#0a0908;display:flex;flex-direction:column;' +
    'align-items:center;justify-content:center;gap:10px;font:15px system-ui,sans-serif;color:#cdbfa8;z-index:10';
  const label = document.createElement('div');
  label.textContent = 'تجهيز الأوضة';
  const pct = document.createElement('div');
  pct.style.cssText = 'font-size:26px;color:#b08d57;letter-spacing:1px';
  pct.textContent = '٠٪';
  const track = document.createElement('div');
  track.style.cssText = 'width:220px;height:3px;background:#241f1a;border-radius:2px;overflow:hidden;margin-top:6px';
  const bar = document.createElement('div');
  bar.style.cssText = 'width:0%;height:100%;background:#b08d57;transition:width .2s';
  track.appendChild(bar);
  el.appendChild(label);
  el.appendChild(pct);
  el.appendChild(track);
  document.body.appendChild(el);
  LOADER.el = el; LOADER.bar = bar; LOADER.label = label; LOADER.pct = pct;
}
function bump(n) {
  LOADER.done += (n || 1);
  if (!LOADER.el) return;
  const pct = Math.min(99, Math.round((LOADER.done / LOADER.total) * 100));
  LOADER.bar.style.width = pct + '%';
  LOADER.pct.textContent = arNum(pct) + '٪';
}
function clearLoader() {
  if (!LOADER.el) return;
  const el = LOADER.el;
  el.style.transition = 'opacity .4s';
  el.style.opacity = '0';
  setTimeout(() => el.remove(), 450);
  LOADER.el = null;
}

function stripTextures(buf) {
  const dv = new DataView(buf);
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen)));
  const clean = (o) => {
    if (!o || typeof o !== 'object') return;
    for (const k of Object.keys(o)) {
      if (/texture|sampler/i.test(k)) { delete o[k]; continue; }
      clean(o[k]);
    }
  };
  clean(json.materials || []);
  delete json.textures;
  delete json.images;
  delete json.samplers;
  if (Array.isArray(json.extensionsUsed)) {
    json.extensionsUsed = json.extensionsUsed.filter((e) => !/texture|basisu/i.test(e));
  }
  let s = JSON.stringify(json);
  while (s.length % 4) s += ' ';
  const jsonOut = new TextEncoder().encode(s);
  const rest = new Uint8Array(buf, 20 + jsonLen);
  const total = 20 + jsonOut.length + rest.length;
  const out = new ArrayBuffer(total);
  const odv = new DataView(out);
  odv.setUint32(0, 0x46546c67, true);
  odv.setUint32(4, 2, true);
  odv.setUint32(8, total, true);
  odv.setUint32(12, jsonOut.length, true);
  odv.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(out, 20, jsonOut.length).set(jsonOut);
  new Uint8Array(out, 20 + jsonOut.length).set(rest);
  return out;
}

// Real scanned furniture from Poly Haven, kept in their own files with their own
// photographic maps. They replace the broken Meta pieces outright.
const SCANS = {
  sofa: { file: 'scan/sofa_02_2k.gltf', pos: [2.05, 0, 0.45], ry: -Math.PI / 2 },
  table: { file: 'scan/modern_coffee_table_01_2k.gltf', pos: [0.75, 0, 0.6], ry: 0 },
  plant: { file: 'scan/potted_plant_04_1k.gltf', pos: [2.55, 0, 2.05], ry: 0.4, scale: 2.8 },
  chair: { file: 'scan/modern_arm_chair_01_2k.gltf', pos: [-1.55, 0, -0.85], ry: Math.PI },
  clock: { file: 'scan/Clock_Fixed.glb', pos: [3.19, 1.95, -0.9], ry: -Math.PI / 2, dress: true },
  lamp: { file: 'scan/desk_lamp_arm_01_1k.gltf', pos: [-0.62, 0.83, -2.12], ry: -1.1, graphite: true }
};

const loader = new GLTFLoader();
const texLoader = new THREE.TextureLoader();

function loadTexture(path, srgb) {
  return new Promise((resolve, reject) => {
    texLoader.load(BASE + path, (t) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 8;
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      bump(1);
      resolve(t);
    }, undefined, reject);
  });
}

async function loadTextures() {
  const out = {};
  for (const [fam, set] of Object.entries(TEX)) {
    out[fam] = {};
    for (const [slot, path] of Object.entries(set)) {
      out[fam][slot] = await loadTexture(path, slot === 'diff');
    }
  }
  return out;
}

// One material per mesh so each gets its own repeat: the walnut grain on the
// desk top and on a bookshelf board have to sit at the same real-world scale.
function dressMesh(mesh, tex, size, forceFam) {
  const src = mesh.material;
  const name = (src && src.name) || '';
  const fam = forceFam || FAMILY[name] || null;
  // The wall and ceiling files come with their own wood-ish panel material; sharing
  // the shell's plaster makes them one surface with the rest of the room.
  if (forceFam === 'plaster' && tex.wallMat) {
    mesh.material = tex.wallMat;
    return name + ' -> shell plaster';
  }
  const span = Math.max(size.x, size.y, size.z) || 1;

  if (fam === 'glass') {
    mesh.material = new THREE.MeshPhysicalMaterial({
      color: 0xdfe7ef, metalness: 0, roughness: 0.05,
      transmission: 1, thickness: 0.01, ior: 1.45,
      transparent: true, opacity: 0.35, side: THREE.DoubleSide
    });
    return name + ' -> glass';
  }
  if (fam === 'emissive') {
    mesh.material = new THREE.MeshStandardMaterial({
      color: 0xffd9a8, emissive: 0xffc98a, emissiveIntensity: 2.2, roughness: 1
    });
    return name + ' -> emissive';
  }
  if (fam === 'leaf' || fam === 'stem' || fam === 'soil') {
    // Still no CC0 monstera foliage: the leaf carries the fabric weave tinted
    // green so it has surface texture instead of flat colour. Temporary.
    const base = fam === 'soil' ? 0x2a1f16 : fam === 'stem' ? 0x3d4a24 : 0x4e6b32;
    const weave = tex.fabric.diff.clone();
    weave.needsUpdate = true;
    weave.repeat.set(2, 2);
    mesh.material = new THREE.MeshStandardMaterial({
      map: fam === 'soil' ? null : weave,
      color: base, roughness: 0.6, metalness: 0, side: THREE.DoubleSide
    });
    return name + ' -> placeholder ' + fam;
  }
  if (!fam) {
    // Books and anything else without a photographic match keep their own colour.
    mesh.material = new THREE.MeshStandardMaterial({
      color: src ? src.color.clone() : 0x888888, roughness: 0.7, metalness: 0.05
    });
    return name + ' -> flat';
  }

  const set = tex[fam];
  const rep = Math.max(1, span / TILE[fam]);
  const map = set.diff.clone();
  map.needsUpdate = true;
  map.repeat.set(rep, rep);
  const nor = set.nor.clone();
  nor.needsUpdate = true;
  nor.repeat.set(rep, rep);

  const mat = new THREE.MeshStandardMaterial({
    map,
    normalMap: nor,
    color: fam === 'walnut' ? 0x3a3128 : forceFam === 'plaster' ? 0xe2d5c2 : 0xffffff,
    roughness: fam === 'metal' || fam === 'brass' ? 0.55 : fam === 'leather' ? 0.55 : 0.85,
    metalness: fam === 'metal' || fam === 'brass' ? 0.9 : 0.0
  });
  if (set.arm) {
    const arm = set.arm.clone();
    arm.needsUpdate = true;
    arm.repeat.set(rep, rep);
    mat.roughnessMap = arm;
    mat.metalnessMap = arm;
    mat.aoMap = arm;
    mat.aoMapIntensity = 0.8;
  }
  if (set.rough) {
    const r = set.rough.clone();
    r.needsUpdate = true;
    r.repeat.set(rep, rep);
    mat.roughnessMap = r;
  }
  if (set.metal) {
    const m = set.metal.clone();
    m.needsUpdate = true;
    m.repeat.set(rep, rep);
    mat.metalnessMap = m;
  }
  mesh.material = mat;
  return name + ' -> ' + fam + ' x' + rep.toFixed(1);
}

function prepare(gltf, key) {
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());

  // Sit the piece on the floor and centre its footprint, whatever the file's
  // own origin happened to be.
  const pivot = new THREE.Group();
  pivot.name = key;
  root.position.x -= centre.x;
  root.position.z -= centre.z;
  root.position.y -= box.min.y;
  pivot.add(root);
  pivot.userData.size = size;
  root.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  // The bookshelf's back panel is a closed slab that hides its own books from
  // the room. Drop it so the shelves read as a bookshelf, not a wood panel.
  if (key === 'shelf') {
    const back = pivot.getObjectByName('Shelf_Frame_Back');
    if (back) back.visible = false;
    // The Meta books are flat coloured blocks; real scans go on the boards instead.
    root.traverse((o) => { if (o.isMesh && /^Shelf_Book/.test(o.name)) o.visible = false; });
  }
  return { pivot, size, box };
}

function buildShell(scene, tex) {
  const wallMat = new THREE.MeshStandardMaterial({
    map: tex.plaster.diff.clone(),
    normalMap: tex.plaster.nor.clone(),
    roughnessMap: tex.plaster.arm.clone(),
    metalnessMap: tex.plaster.arm.clone(),
    aoMap: tex.plaster.arm.clone(),
    color: 0xe2d5c2, roughness: 1, metalness: 0, side: THREE.DoubleSide
  });
  wallMat.map.repeat.set(ROOM.w / TILE.plaster, ROOM.h / TILE.plaster);
  wallMat.normalMap.repeat.copy(wallMat.map.repeat);
  wallMat.roughnessMap.repeat.copy(wallMat.map.repeat);
  wallMat.metalnessMap.repeat.copy(wallMat.map.repeat);
  wallMat.aoMap.repeat.copy(wallMat.map.repeat);

  const walls = new THREE.Group();
  walls.name = 'shell';
  const back = new THREE.Mesh(new THREE.PlaneGeometry(ROOM.w, ROOM.h), wallMat);
  back.position.set(0, ROOM.h / 2, -HALF_D);
  const front = back.clone();
  front.position.z = HALF_D;
  front.rotation.y = Math.PI;
  const left = new THREE.Mesh(new THREE.PlaneGeometry(ROOM.d, ROOM.h), wallMat);
  left.position.set(-HALF_W, ROOM.h / 2, 0);
  left.rotation.y = Math.PI / 2;
  const right = left.clone();
  right.position.x = HALF_W;
  right.rotation.y = -Math.PI / 2;
  for (const m of [back, front, left, right]) {
    m.receiveShadow = true;
    walls.add(m);
  }

  // Floor: the walnut set at a wide repeat stands in for the dark boards.
  const floorMat = new THREE.MeshStandardMaterial({
    map: tex.walnut.diff.clone(),
    normalMap: tex.walnut.nor.clone(),
    roughnessMap: tex.walnut.arm.clone(),
    metalnessMap: tex.walnut.arm.clone(),
    aoMap: tex.walnut.arm.clone(),
    color: 0x3f3730, roughness: 0.78, metalness: 0.02
  });
  const fr = 8;
  floorMat.map.repeat.set(fr, fr);
  floorMat.normalMap.repeat.set(fr, fr);
  floorMat.roughnessMap.repeat.set(fr, fr);
  floorMat.metalnessMap.repeat.set(fr, fr);
  floorMat.aoMap.repeat.set(fr, fr);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(ROOM.w, ROOM.d), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  walls.add(floor);

  // The ceiling model covers only its own 3.2 m panel; this closes the rest of the
  // lid just above it, in the same plaster, so no black void shows at the edges.
  const lid = new THREE.Mesh(new THREE.PlaneGeometry(ROOM.w, ROOM.d), wallMat);
  lid.rotation.x = Math.PI / 2;
  lid.position.y = ROOM.h + 0.09;
  walls.add(lid);


  tex.wallMat = wallMat;
  scene.add(walls);
  return walls;
}

function contactShadow(scene, x, z, sx, sz, opacity) {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, 'rgba(0,0,0,0.55)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.22)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(sx, sz),
    new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, opacity: opacity || 0.9 })
  );
  m.rotation.x = -Math.PI / 2;
  m.position.set(x, 0.006, z);
  m.renderOrder = 2;
  scene.add(m);
  return m;
}


// A plain daylight window: the Meta file was a set of blank white slats. Frame,
// glazing, a linen roller blind two-thirds down, and a soft sky panel behind so
// the opening reads as outside light rather than a white rectangle.
function buildWindow(scene, tex) {
  const g = new THREE.Group();
  const W = 1.15, H = 1.45, cy = 1.6, cz = 0.4;
  const x = -HALF_W + 0.04;

  const wood = tex.walnut.diff.clone();
  wood.needsUpdate = true;
  wood.repeat.set(2, 2);
  const frameMat = new THREE.MeshStandardMaterial({ map: wood, color: 0x2b241e, roughness: 0.72, metalness: 0 });

  const box = (dx, dy, dz, px, py, pz) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(dx, dy, dz), frameMat);
    m.position.set(px, py, pz);
    m.castShadow = true; m.receiveShadow = true;
    g.add(m);
    return m;
  };
  const t = 0.07;
  box(0.12, H + t, t, x, cy, cz - W / 2);
  box(0.12, H + t, t, x, cy, cz + W / 2);
  box(0.12, t, W + t, x, cy + H / 2, cz);
  box(0.12, t, W + t, x, cy - H / 2, cz);
  box(0.09, 0.05, W, x, cy + 0.18, cz);          // transom bar
  box(0.09, H, 0.05, x, cy, cz);                  // centre mullion

  // sky behind the glass
  const skyCanvas = document.createElement('canvas');
  skyCanvas.width = 8; skyCanvas.height = 128;
  const sg = skyCanvas.getContext('2d');
  const grad = sg.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, '#a8bccd');
  grad.addColorStop(0.55, '#c8d6e0');
  grad.addColorStop(1, '#e2e8ec');
  sg.fillStyle = grad; sg.fillRect(0, 0, 8, 128);
  const skyTex = new THREE.CanvasTexture(skyCanvas);
  skyTex.colorSpace = THREE.SRGBColorSpace;
  const sky = new THREE.Mesh(
    new THREE.PlaneGeometry(W, H),
    new THREE.MeshBasicMaterial({ map: skyTex })
  );
  sky.rotation.y = Math.PI / 2;
  sky.position.set(x - 0.02, cy, cz);
  g.add(sky);

  const glass = new THREE.Mesh(
    new THREE.PlaneGeometry(W, H),
    new THREE.MeshPhysicalMaterial({
      color: 0xdfe8f0, metalness: 0, roughness: 0.06, transmission: 0.95,
      thickness: 0.01, ior: 1.45, transparent: true, opacity: 0.22, side: THREE.DoubleSide
    })
  );
  glass.rotation.y = Math.PI / 2;
  glass.position.set(x + 0.02, cy, cz);
  g.add(glass);

  // linen roller blind, two-thirds down
  const blindH = H * 0.45;
  const linen = tex.fabric.diff.clone();
  linen.needsUpdate = true;
  linen.repeat.set(2, 2);
  const blind = new THREE.Mesh(
    new THREE.PlaneGeometry(W - 0.02, blindH),
    new THREE.MeshStandardMaterial({ map: linen, color: 0xc8bda9, roughness: 0.95, metalness: 0, side: THREE.DoubleSide })
  );
  blind.rotation.y = Math.PI / 2;
  blind.position.set(x + 0.06, cy + H / 2 - blindH / 2 - 0.02, cz);
  blind.castShadow = true;
  g.add(blind);

  const rail = new THREE.Mesh(
    new THREE.BoxGeometry(0.05, 0.035, W - 0.02),
    new THREE.MeshStandardMaterial({ color: 0xb08d57, roughness: 0.45, metalness: 0.85 })
  );
  rail.position.set(x + 0.06, cy + H / 2 - blindH - 0.03, cz);
  g.add(rail);

  scene.add(g);
  return g;
}

function addLights(scene) {
  const hemi = new THREE.HemisphereLight(0xcfc0ad, 0x40332a, 2.7);
  scene.add(hemi);

  // The ceiling coves are the room's own light: three warm points under the slab.
  const cove = [[-1.8, 2.72, -1.4], [1.8, 2.72, -1.4], [0, 2.72, 1.6]];
  for (const [x, y, z] of cove) {
    const l = new THREE.PointLight(0xffe8d2, 26, 9, 2);
    l.position.set(x, y, z);
    scene.add(l);
  }

  // Daylight through the window, from the left wall.
  const sun = new THREE.DirectionalLight(0xcfe0ff, 0.6);
  sun.position.set(-5, 3.2, 1.5);
  sun.target.position.set(0.5, 0.8, -0.5);
  // No shadow map on the daylight: the shell walls are single-sided planes that
  // do not block it, so the map only painted a hard trapezoid on the right wall.
  sun.castShadow = false;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -6;
  sun.shadow.camera.right = 6;
  sun.shadow.camera.top = 6;
  sun.shadow.camera.bottom = -6;
  sun.shadow.bias = -0.0006;
  sun.shadow.radius = 6;
  scene.add(sun, sun.target);

  // Kept gentle and pulled away from the wall: at full strength it burned a warm
  // hotspot onto the plaster behind the desk that read as a wood panel.
  const deskLamp = new THREE.SpotLight(0xffd0a0, 5, 6, 0.95, 0.6, 2);
  deskLamp.position.set(-0.5, 1.58, -2.02);
  deskLamp.target.position.set(-1.5, 0.84, -1.85);
  deskLamp.castShadow = true;
  scene.add(deskLamp, deskLamp.target);
}

export async function mount() {
  makeLoader();
  const canvas = document.getElementById('room');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.3;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0a0908);

  const view = new URLSearchParams(location.search).get('view') || 'default';
  const v = VIEWS[view] || VIEWS.default;
  const camera = new THREE.PerspectiveCamera(v.fov, window.innerWidth / window.innerHeight, 0.05, 60);
  camera.position.set(...v.pos);
  camera.lookAt(new THREE.Vector3(...v.target));

  const tex = await loadTextures();
  buildShell(scene, tex);
  buildWindow(scene, tex);
  addLights(scene);

  const report = { models: {}, materials: [] };
  const load = (key, path) => fetch(BASE + path)
    .then((r) => r.arrayBuffer())
    .then((buf) => new Promise((resolve, reject) => {
      loader.parse(stripTextures(buf), BASE, (gltf) => {
      const { pivot, size } = prepare(gltf, key);
      const where = LAYOUT[key];
      if (where) {
        pivot.position.set(...where.pos);
        pivot.rotation.y = where.ry || 0;
      }
      gltf.scene.traverse((o) => {
        if (o.isMesh) {
          const s = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
          const force = (key === 'wall' || key === 'wall2' || key === 'ceiling') ? 'plaster' : null;
          const line = dressMesh(o, tex, s, force);
          if (!report.materials.includes(line)) report.materials.push(line);
        }
      });
      if (key === 'sofa' || key === 'clock') {
        const broken = key === 'sofa' ? /^Sofa_Button/ : /^Clock_(Frame|Face)/;
        pivot.traverse((o) => { if (o.isMesh && broken.test(o.name)) o.visible = false; });
        // Those meshes are oversized in the file, so they also stretch the box the
        // piece was seated on. Re-seat on what is actually visible.
        const vis = new THREE.Box3();
        pivot.traverse((o) => { if (o.isMesh && o.visible) vis.expandByObject(o); });
        if (isFinite(vis.min.y)) pivot.position.y = -vis.min.y;
      }
      scene.add(pivot);
      bump(1);
      report.models[key] = {
        size: [+size.x.toFixed(2), +size.y.toFixed(2), +size.z.toFixed(2)],
        pos: where ? where.pos : null
      };
        resolve(pivot);
      }, reject);
    }));

  await Promise.all(Object.entries(MODELS).map(([k, p]) => load(k, p)));

  contactShadow(scene, LAYOUT.desk.pos[0], LAYOUT.desk.pos[2], 3.0, 2.0, 0.95);


  const loadScan = (key, cfg) => new Promise((resolve, reject) => {
    loader.load(BASE + cfg.file, (gltf) => {
      const { pivot, size } = prepare(gltf, key);
      pivot.position.set(...cfg.pos);
      pivot.rotation.y = cfg.ry || 0;
      if (cfg.scale) pivot.scale.setScalar(cfg.scale);
      // The scan ships in a bright orange; a graphite body with a warm shade
      // reads as an office lamp instead of a colour accent.
      if (cfg.graphite) {
        gltf.scene.traverse((o) => {
          if (!o.isMesh || !o.material) return;
          const name = o.material.name || '';
          if (/light/i.test(name)) {
            o.material.color.setHex(0xffe0b0);
            o.material.emissive = new THREE.Color(0xffd39a);
            o.material.emissiveIntensity = 1.4;
          } else {
            o.material.color.setHex(0x2a2b2d);
            o.material.roughness = 0.55;
            o.material.metalness = 0.55;
          }
          o.material.needsUpdate = true;
        });
      }
      if (cfg.dress) {
        gltf.scene.traverse((o) => {
          if (o.isMesh) {
            const s = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
            dressMesh(o, tex, s);
          }
        });
      }
      scene.add(pivot);
      bump(1);
      report.models[key] = { size: [+size.x.toFixed(2), +size.y.toFixed(2), +size.z.toFixed(2)], pos: cfg.pos, scan: cfg.file };
      resolve(pivot);
    }, undefined, reject);
  });

  await Promise.all(Object.entries(SCANS).map(([k, cfg]) => loadScan(k, cfg)));

  contactShadow(scene, SCANS.sofa.pos[0], SCANS.sofa.pos[2], 2.2, 1.4, 0.95);
  contactShadow(scene, SCANS.table.pos[0], SCANS.table.pos[2], 1.4, 0.9, 0.7);
  contactShadow(scene, SCANS.chair.pos[0], SCANS.chair.pos[2], 1.15, 1.15, 0.95);
  contactShadow(scene, SCANS.plant.pos[0], SCANS.plant.pos[2], 1.05, 1.05, 0.9);
  contactShadow(scene, LAYOUT.shelf.pos[0], LAYOUT.shelf.pos[2], 2.0, 0.75, 0.85);

  // Real CC0 props from Poly Haven: a row of encyclopedias on every shelf board
  // and a laptop on the desk, in place of the Meta blocks.
  const loadProp = (file) => new Promise((res, rej) => loader.load(BASE + file, res, undefined, rej));
  const shelfPivot = scene.getObjectByName('shelf');
  try {
    // Thin spines in muted colours: the Poly Haven encyclopedia row is a 2.5 MB
    // high-poly scan that stutters this page on software GL, and at shelf distance
    // individual spines read better than a repeated scan.
    const sb = new THREE.Box3().setFromObject(shelfPivot);
    const levels = [0.30, 0.80, 1.30, 1.78];
    const palette = [0x7d6c55, 0x5d4c3b, 0x333c48, 0x8b7d64, 0x424a3c, 0x4e3a32, 0xa2917a, 0x3a4149];
    const x0 = sb.min.x + 0.14, x1 = sb.max.x - 0.10;
    const zc = (sb.min.z + sb.max.z) / 2 + 0.04;
    let k = 0;
    const mat = () => new THREE.MeshStandardMaterial({ color: palette[k++ % palette.length], roughness: 0.88, metalness: 0 });
    for (let li = 0; li < levels.length; li++) {
      const y = levels[li];
      let x = x0;
      const stackAt = li === 1 ? x0 + 0.42 : li === 3 ? x0 + 0.7 : null;
      while (x < x1 - 0.05) {
        if (stackAt !== null && Math.abs(x - stackAt) < 0.06) {
          let yy = y;
          for (let st = 0; st < 3; st++) {
            const bw = 0.17 - st * 0.012, bh = 0.026, bd = 0.115 + Math.random() * 0.02;
            const flat = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), mat());
            flat.position.set(x + bw / 2, yy + bh / 2, zc);
            flat.rotation.y = (Math.random() - 0.5) * 0.14;
            flat.castShadow = true; flat.receiveShadow = true;
            scene.add(flat);
            yy += bh + 0.0015;
          }
          x += 0.21;
          continue;
        }
        const w = 0.016 + Math.random() * 0.028;
        const h = 0.15 + Math.random() * 0.13;
        const d = 0.145 + Math.random() * 0.05;
        const spine = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat());
        const lean = k % 11 === 0 ? (Math.random() < 0.5 ? 0.15 : -0.15) : (Math.random() - 0.5) * 0.02;
        spine.position.set(x + w / 2, y + h / 2, zc + (Math.random() - 0.5) * 0.01);
        spine.rotation.z = lean;
        spine.rotation.y = (Math.random() - 0.5) * 0.02;
        spine.castShadow = true; spine.receiveShadow = true;
        scene.add(spine);
        x += w + 0.0028;
        if (k % 9 === 0) x += 0.018;               // an occasional gap
      }
    }
  } catch (e) { window.__bookErr = String(e && e.message || e); }

  try {
    const lap = await loadProp('scan/classic_laptop_1k.gltf');
    lap.scene.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    const lb = new THREE.Box3().setFromObject(lap.scene);
    const ls = lb.getSize(new THREE.Vector3());
    lap.scene.traverse((o) => {
      if (o.isMesh && o.material && o.material.color) {
        o.material.color.multiplyScalar(0.62);
        o.material.roughness = Math.max(0.55, o.material.roughness || 0.5);
      }
    });
    const deskTop = new THREE.Box3().setFromObject(scene.getObjectByName('desk')).max.y;
    const holder = new THREE.Group();
    lap.scene.position.x -= (lb.min.x + lb.max.x) / 2;
    lap.scene.position.z -= (lb.min.z + lb.max.z) / 2;
    lap.scene.position.y -= lb.min.y;
    holder.add(lap.scene);
    holder.scale.setScalar(0.34 / Math.max(ls.x, ls.z));
    holder.position.set(-1.55, deskTop + 0.004, -1.62);
    holder.rotation.y = Math.PI;
    scene.add(holder);
    bump(1);
  } catch (e) { window.__laptopErr = String(e && e.message || e); }

  // Ground-truth occlusion. Kept behind a guard: if the pass is missing or the
  // GPU cannot afford it, the page still renders straight to the canvas.
  let composer = null;
  const wantAO = new URLSearchParams(location.search).get('ao') === '1';
  try {
    if (!wantAO) throw new Error('GTAO off (add ?ao=1 to try it)');
    const [ec, rp, gp, op] = await Promise.all([
      import('three/addons/postprocessing/EffectComposer.js'),
      import('three/addons/postprocessing/RenderPass.js'),
      import('three/addons/postprocessing/GTAOPass.js'),
      import('three/addons/postprocessing/OutputPass.js')
    ]);
    composer = new ec.EffectComposer(renderer);
    composer.addPass(new rp.RenderPass(scene, camera));
    const gtao = new gp.GTAOPass(scene, camera, window.innerWidth, window.innerHeight);
    gtao.output = gp.GTAOPass.OUTPUT.Default;
    gtao.blendIntensity = 0.9;
    composer.addPass(gtao);
    composer.addPass(new op.OutputPass());
    composer.setSize(window.innerWidth, window.innerHeight);
    window.__gtao = 'on';
  } catch (e) {
    composer = null;
    window.__gtao = 'off: ' + (e && e.message ? e.message : e);
  }

  const clock = new THREE.Clock();
  const animate = new URLSearchParams(location.search).get('anim') === '1';
  let frames = 0;
  function frame() {
    clock.getDelta();
    if (composer) composer.render();
    else renderer.render(scene, camera);
    if (frames === 1) clearLoader();
    if (animate || frames++ < 4) requestAnimationFrame(frame);
  }
  frame();

  // What this page actually costs a phone: bytes pulled over the wire and the
  // time from navigation start to the first rendered frame.
  try {
    const res = performance.getEntriesByType('resource');
    let bytes = 0;
    for (const r of res) bytes += r.transferSize || r.encodedBodySize || 0;
    report.load = {
      files: res.length,
      mb: +(bytes / 1048576).toFixed(2),
      msToFirstFrame: Math.round(performance.now())
    };
    window.__loadStats = report.load;
  } catch (e) { window.__loadStats = { err: String(e) }; }

  window.__room = { scene, camera, renderer, report, THREE };
  window.__roomReady = true;
  return window.__room;
}

mount().catch((e) => {
  console.error('[room-real]', e);
  window.__roomError = String(e && e.message ? e.message : e);
});
