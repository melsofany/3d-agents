import * as THREE from 'three';

const standard = (color, roughness = 0.7, metalness = 0) => new THREE.MeshStandardMaterial({
  color, roughness, metalness
});

function part(parent, geometry, material, x, y, z, castShadow = true) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function buildSign({ x = 0.1, y = 2.72, z = -1.985, w = 1.38, h = 0.29 } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = 1024; canvas.height = 256;
  const c = canvas.getContext('2d');
  c.textAlign = 'center'; c.textBaseline = 'middle';
  c.font = '500 140px Arial, sans-serif';
  c.lineJoin = 'round'; c.lineWidth = 5;
  c.shadowColor = '#ffd298'; c.shadowBlur = 24;
  c.strokeStyle = '#ffe8bf';
  c.strokeText('AL-KHEDIVI', 512, 128);
  c.shadowBlur = 0; c.lineWidth = 2; c.strokeStyle = '#fff9e8';
  c.strokeText('AL-KHEDIVI', 512, 128);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({
    map: texture, transparent: true, depthWrite: false, toneMapped: false
  }));
  mesh.position.set(x, y, z);
  return mesh;
}

function buildDoor({ x = -1.34, z = -2.015, w = 0.70, h = 2.28 } = {}) {
  const group = new THREE.Group();
  const wood = standard(0x382317, 0.56, 0.05);
  const trim = standard(0x171719, 0.55, 0.1);
  const grain = standard(0x4a2d1d, 0.65, 0);
  const brass = standard(0xa5855e, 0.3, 0.65);
  part(group, new THREE.BoxGeometry(w + 0.12, h + 0.09, 0.10), trim, 0, h / 2, 0);
  part(group, new THREE.BoxGeometry(w, h, 0.07), wood, 0, h / 2, 0.065);
  for (let i = -3; i <= 3; i++) {
    part(group, new THREE.BoxGeometry(0.01, h - 0.04, 0.003), grain, i * 0.09, h / 2, 0.102, false);
  }
  part(group, new THREE.BoxGeometry(0.035, 0.13, 0.035), brass, w * 0.34, 1.04, 0.12);
  group.position.set(x, 0, z);
  return group;
}

function addCeilingRing(parent, rx, rz, y, color, radius, centerZ = 1.9) {
  const points = [];
  for (let i = 0; i < 96; i++) {
    const a = (i / 96) * Math.PI * 2;
    points.push(new THREE.Vector3(rx * Math.cos(a), y, centerZ + rz * Math.sin(a)));
  }
  const curve = new THREE.CatmullRomCurve3(points, true, 'catmullrom', 0.45);
  const mesh = new THREE.Mesh(
    new THREE.TubeGeometry(curve, 192, radius, 8, true),
    new THREE.MeshBasicMaterial({ color, toneMapped: false })
  );
  mesh.frustumCulled = false;
  parent.add(mesh);
}

export function buildRoomArchitecture() {
  const group = new THREE.Group();
  const darkPanel = standard(0x10141c, 0.55, 0.28);
  const wood = standard(0x392a1e, 0.56, 0.08);
  const warmLine = new THREE.MeshBasicMaterial({ color: 0xffd39b, toneMapped: false });

  // Centered charcoal sign wall, bordered by the warm vertical light in the photo.
  part(group, new THREE.BoxGeometry(1.70, 3.50, 0.075), darkPanel, 0.1, 1.75, -2.035);
  for (const side of [-1, 1]) {
    part(group, new THREE.BoxGeometry(0.028, 3.48, 0.035), warmLine, 0.1 + side * 0.85, 1.75, -1.985, false);
  }

  group.add(buildDoor());
  group.add(buildSign());

  // A full return wall and ceiling close the room for 360-degree exploration.
  const wall = new THREE.Mesh(
    new THREE.PlaneGeometry(7.2, 4.4),
    new THREE.MeshStandardMaterial({ color: 0x171b22, roughness: 0.86, side: THREE.DoubleSide })
  );
  wall.position.set(0, 2.2, 5.89);
  wall.rotation.y = Math.PI;
  wall.receiveShadow = true;
  group.add(wall);
  const ceiling = new THREE.Mesh(
    new THREE.PlaneGeometry(7.2, 8),
    new THREE.MeshStandardMaterial({ color: 0x090c12, roughness: 0.9, metalness: 0.12, side: THREE.DoubleSide })
  );
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.set(0, 4.38, 1.9);
  ceiling.receiveShadow = true;
  group.add(ceiling);

  // Curved double LED coves: cool blue outside, warm white inside.
  addCeilingRing(group, 3.18, 3.62, 4.29, 0x577dff, 0.022);
  addCeilingRing(group, 2.72, 3.14, 4.27, 0xf2c893, 0.018);
  addCeilingRing(group, 2.22, 2.56, 4.26, 0x7197ff, 0.012);
  const blue = new THREE.PointLight(0x527bff, 1.3, 7.5, 2);
  blue.position.set(-1.6, 3.92, 0.8);
  group.add(blue);
  const warm = new THREE.PointLight(0xffd09a, 1.45, 6.0, 2);
  warm.position.set(1.2, 3.86, -1.0);
  group.add(warm);
  const signGlow = new THREE.PointLight(0xffcf84, 0.55, 2.5, 2);
  signGlow.position.set(0, 2.72, -1.75);
  group.add(signGlow);

  // Small recessed downlights bring warm pools of light to the desk and seating zone.
  for (const [x, z] of [[-2.3, -0.2], [0.2, -0.3], [2.45, -0.25], [0, 3.4]]) {
    const bezel = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.025, 24), standard(0x242933, 0.36, 0.7));
    bezel.position.set(x, 4.32, z);
    group.add(bezel);
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.066, 24), new THREE.MeshBasicMaterial({ color: 0xffd9ae, toneMapped: false }));
    lens.rotation.x = Math.PI / 2;
    lens.position.set(x, 4.303, z);
    group.add(lens);
    const spot = new THREE.PointLight(0xffd0a0, 0.55, 3.6, 2);
    spot.position.set(x, 4.12, z);
    group.add(spot);
  }
  return group;
}

function buildSofa({ x, z, w = 2.05, depth = 0.78, rotation = 0, color = 0x353b46 } = {}) {
  const sofa = new THREE.Group();
  const fabric = standard(color, 0.96, 0.02);
  const seam = standard(0x252a33, 0.9, 0.02);
  const feet = standard(0x17191e, 0.35, 0.65);
  const wood = standard(0x493626, 0.5, 0.12);

  part(sofa, new THREE.BoxGeometry(w, 0.32, depth), wood, 0, 0.28, 0);
  part(sofa, new THREE.BoxGeometry(w - 0.12, 0.20, depth - 0.12), fabric, 0, 0.48, 0.06);
  part(sofa, new THREE.BoxGeometry(w - 0.04, 0.60, 0.19), fabric, 0, 0.81, -depth / 2 + 0.10);
  for (const side of [-1, 1]) {
    part(sofa, new THREE.BoxGeometry(0.19, 0.56, depth), fabric, side * (w / 2 - 0.095), 0.57, 0.005);
    part(sofa, new THREE.BoxGeometry(0.12, 0.025, depth - 0.08), seam, side * (w / 2 - 0.095), 0.86, 0.005, false);
    for (const zf of [-depth * 0.34, depth * 0.34]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.03, 0.19, 12), feet);
      leg.position.set(side * (w / 2 - 0.16), 0.095, zf);
      sofa.add(leg);
    }
  }
  const cushionW = (w - 0.34) / 2;
  for (const side of [-1, 1]) {
    const cushion = part(sofa, new THREE.BoxGeometry(cushionW, 0.16, depth - 0.29), fabric, side * (cushionW / 2 + 0.04), 0.59, 0.09);
    cushion.material = fabric.clone();
    cushion.material.color.offsetHSL(0, 0.025, 0.025);
    const pillow = part(sofa, new THREE.BoxGeometry(cushionW * 0.78, 0.43, 0.13), fabric, side * (cushionW / 2 + 0.03), 0.88, -depth / 2 + 0.23);
    pillow.rotation.x = -0.08;
  }
  sofa.position.set(x, 0, z);
  sofa.rotation.y = rotation;
  return sofa;
}

function buildCoffeeTable(x = 2.05, z = -0.26) {
  const table = new THREE.Group();
  const metal = standard(0x242932, 0.3, 0.8);
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x26313e, roughness: 0.16, metalness: 0.35, transparent: true, opacity: 0.8, clearcoat: 0.9, clearcoatRoughness: 0.12 });
  const wood = standard(0x403126, 0.55, 0.08);
  part(table, new THREE.BoxGeometry(1.12, 0.055, 0.62), glass, 0, 0.39, 0);
  part(table, new THREE.BoxGeometry(0.86, 0.035, 0.43), wood, 0, 0.20, 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.028, 0.38, 12), metal);
    leg.position.set(sx * 0.47, 0.19, sz * 0.24);
    table.add(leg);
  }
  const book = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.025, 0.16), standard(0x74533b, 0.88, 0));
  book.position.set(-0.27, 0.43, 0.04);
  table.add(book);
  const bowl = new THREE.Mesh(new THREE.SphereGeometry(0.09, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), standard(0xb9a77e, 0.28, 0.28));
  bowl.position.set(0.26, 0.43, -0.08);
  table.add(bowl);
  table.position.set(x, 0, z);
  return table;
}

export function buildLounge() {
  const lounge = new THREE.Group();
  // Main sofa faces the room; a shorter return creates the L-shaped conversation area.
  lounge.add(buildSofa({ x: 2.1, z: -1.19, w: 2.14, depth: 0.78, color: 0x343a45 }));
  lounge.add(buildSofa({ x: 2.95, z: -0.40, w: 1.55, depth: 0.74, rotation: Math.PI / 2, color: 0x3a414c }));
  lounge.add(buildCoffeeTable(2.02, -0.12));
  return lounge;
}
