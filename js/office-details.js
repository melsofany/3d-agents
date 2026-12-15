import * as THREE from 'three';

const standard = (color, roughness = 0.7, metalness = 0) => new THREE.MeshStandardMaterial({
  color, roughness, metalness
});

export function woodGrainTexture(direction = 'horizontal') {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext('2d');
  const grain = ctx.createLinearGradient(0, 0, direction === 'vertical' ? 512 : 0, direction === 'vertical' ? 0 : 512);
  grain.addColorStop(0, '#67472f');
  grain.addColorStop(0.48, '#513522');
  grain.addColorStop(1, '#3a261b');
  ctx.fillStyle = grain;
  ctx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 112; i++) {
    const offset = (i * 137.5) % 512;
    const phase = i * 0.73;
    const alpha = 0.018 + (i % 5) * 0.006;
    ctx.strokeStyle = i % 4 === 0
      ? `rgba(220,176,126,${alpha})`
      : `rgba(17,10,6,${alpha + 0.018})`;
    ctx.lineWidth = 0.7 + (i % 4) * 0.45;
    ctx.beginPath();
    if (direction === 'vertical') {
      ctx.moveTo(offset, 0);
      for (let y = 32; y <= 512; y += 32) ctx.lineTo(offset + Math.sin(y / 37 + phase) * 2.2, y);
    } else {
      ctx.moveTo(0, offset);
      for (let x = 32; x <= 512; x += 32) ctx.lineTo(x, offset + Math.sin(x / 37 + phase) * 2.2);
    }
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

function part(parent, geometry, material, x, y, z, castShadow = true) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function buildSign({ x = 0.2, y = 2.72, z = -1.985, w = 1.38, h = 0.29 } = {}) {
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

function buildDoor(mats, { x = -1.25, z = -2.015, w = 0.95, h = 2.48 } = {}) {
  const group = new THREE.Group();
  // Walnut, with the grain turned to run up the door leaf.
  const wood = new THREE.MeshStandardMaterial({
    map: mats.wood.map, normalMap: mats.wood.normalMap,
    roughnessMap: mats.wood.roughnessMap, aoMap: mats.wood.aoMap,
    roughness: 0.78, metalness: 0.0, color: 0x4a3226
  });
  const trim = standard(0x171719, 0.62, 0.08);
  const inset = standard(0x39271c, 0.62, 0.02);
  const brass = mats.metal;   // dark brushed metal, not bright steel
  part(group, new THREE.BoxGeometry(w + 0.14, h + 0.12, 0.11), trim, 0, h / 2, 0);
  part(group, new THREE.BoxGeometry(w, h, 0.07), wood, 0, h / 2, 0.065);
  const panelW = w - 0.16;
  const panelH = h - 0.72;
  const panelY = h * 0.54;
  for (const y of [panelY - panelH / 2, panelY + panelH / 2]) {
    part(group, new THREE.BoxGeometry(panelW, 0.014, 0.008), inset, 0, y, 0.106, false);
  }
  for (const x of [-panelW / 2, panelW / 2]) {
    part(group, new THREE.BoxGeometry(0.014, panelH, 0.008), inset, x, panelY, 0.106, false);
  }
  const handleX = w * 0.34;
  const handleY = 1.06;
  part(group, new THREE.BoxGeometry(0.055, 0.16, 0.012), brass, handleX, handleY, 0.112, false);
  part(group, new THREE.BoxGeometry(0.105, 0.018, 0.022), brass, handleX + 0.045, handleY + 0.012, 0.125, false);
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
    new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(0.45), toneMapped: false })
  );
  mesh.frustumCulled = false;
  parent.add(mesh);
}

export function buildRoomArchitecture(mats) {
  const group = new THREE.Group();
  // The sign wall is the same plaster as the room, tinted a shade deeper so the
  // illuminated sign has a panel to sit on.
  const darkPanel = new THREE.MeshStandardMaterial({
    map: mats.wall.map, normalMap: mats.wall.normalMap,
    roughnessMap: mats.wall.roughnessMap, aoMap: mats.wall.aoMap,
    roughness: 0.9, metalness: 0.03, color: 0x2b2a2d
  });
  const wood = mats.wood;
  const warmLine = new THREE.MeshBasicMaterial({ color: 0xffd39b, toneMapped: false });

  // Centered charcoal sign wall, bordered by the warm vertical light in the photo.
  part(group, new THREE.BoxGeometry(1.70, 3.50, 0.075), darkPanel, 0.2, 1.75, -2.035);
  for (const side of [-1, 1]) {
    part(group, new THREE.BoxGeometry(0.028, 3.48, 0.035), warmLine, 0.2 + side * 0.85, 1.75, -1.985, false);
  }

  group.add(buildDoor(mats));
  group.add(buildSign());

  // A full return wall and ceiling close the room for 360-degree exploration.
  const wall = new THREE.Mesh(
    new THREE.PlaneGeometry(9.6, 4.4),
    new THREE.MeshStandardMaterial({
      map: mats.wall.map, normalMap: mats.wall.normalMap, roughnessMap: mats.wall.roughnessMap,
      color: 0x353437, roughness: 1, side: THREE.DoubleSide
    })
  );
  wall.position.set(0, 2.2, 7.49);
  wall.rotation.y = Math.PI;
  wall.receiveShadow = true;
  group.add(wall);
  const ceiling = new THREE.Mesh(
    new THREE.PlaneGeometry(9.6, 9.6),
    new THREE.MeshStandardMaterial({ color: 0x171719, roughness: 0.94, metalness: 0.02, side: THREE.DoubleSide })
  );
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.set(0, 4.38, 2.7);
  ceiling.receiveShadow = true;
  group.add(ceiling);

  // Curved double LED coves: cool blue outside, warm white inside.
  addCeilingRing(group, 4.42, 4.55, 4.29, 0x76b2f2, 0.022, 2.7);
  addCeilingRing(group, 3.82, 3.86, 4.27, 0xffe3bd, 0.018, 2.7);
  addCeilingRing(group, 3.12, 3.18, 4.26, 0x8fc4f5, 0.012, 2.7);
  const blue = new THREE.PointLight(0x76b2f2, 1.0, 8.4, 2);
  blue.position.set(-2.0, 3.92, 2.1);
  group.add(blue);
  const warm = new THREE.PointLight(0xffd9aa, 1.35, 7.0, 2);
  warm.position.set(1.2, 3.86, 1.8);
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

function buildSofa(mats, { x, z, w = 2.05, depth = 0.78, rotation = 0, color = 0x45464a } = {}) {
  const sofa = new THREE.Group();
  // Woven upholstery instead of a flat grey box: the weave catches the cove light
  // and the seams read as fabric at phone size.
  const fabric = mats.fabric.clone();
  fabric.color.set(color);
  const pillowFabric = mats.fabric.clone();
  pillowFabric.color.set(0x8a8073);
  const seam = standard(0x252a33, 0.9, 0.02);
  const feet = mats.metal;
  const wood = mats.wood;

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
    const pillow = part(sofa, new THREE.BoxGeometry(cushionW * 0.78, 0.43, 0.13), pillowFabric, side * (cushionW / 2 + 0.03), 0.88, -depth / 2 + 0.23);
    pillow.rotation.x = -0.08;
  }
  sofa.position.set(x, 0, z);
  sofa.rotation.y = rotation;
  return sofa;
}

function buildCoffeeTable(mats, x = 2.05, z = -0.26) {
  const table = new THREE.Group();
  const metal = mats.metal;
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x26313e, roughness: 0.16, metalness: 0.35, transparent: true, opacity: 0.8, clearcoat: 0.9, clearcoatRoughness: 0.12 });
  const wood = mats.wood;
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

export function buildLounge({ x = 2.52, z = -0.55 } = {}, mats) {
  const lounge = new THREE.Group();
  // Main sofa faces the room; a shorter return creates the L-shaped conversation area.
  lounge.add(buildSofa(mats, { x: -0.07, z: -0.64, w: 1.72, depth: 0.78, color: 0x5b6069 }));
  lounge.add(buildSofa(mats, { x: 0.63, z: 0.15, w: 1.55, depth: 0.74, rotation: Math.PI / 2, color: 0x53575f }));
  lounge.add(buildCoffeeTable(mats, -0.32, 0.43));
  lounge.position.set(x, 0, z);
  return lounge;
}
