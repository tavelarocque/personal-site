// 3D replay of real forest-flight flights (flights3d.json, made by tools/forest-flight/export_3d.py).
// World geometry and vehicle states come from the simulator; leaves and the vehicle's parts are drawn
// for presentation only. MuJoCo is z-up, so the scene is too.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const $ = (id) => document.getElementById(id);
const canvas = $('v3d');
const hud = $('v3d-hud');
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

const C = {
  bark: 0x55402c, post: 0x8c7a62, wire: 0x9aa0a6, hedge: [0x2a4a22, 0x335a28, 0x24401d, 0x3b632d],
  beam: 0xffc53d, near: 0xff5a3c, learned: 0x5adcff, gap: 0xff6ec8, goal: 0x3ddc84, spray: 0x4d9fff,
};
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let D, F, scene, camera, renderer, controls, sun, world, drone, props = [], beams, hits, trail, swath, mist, goalMark;
let frame = 0, playing = false, speed = 1, acc = 0, last = 0, view = 'chase', visible = true;
let showBeams = true, showTrail = true, showLeaves = true;
const leafMeshes = [];
const chase = { az: null, look: new THREE.Vector3() };

// ------------------------------------------------------------------ helpers
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function groundTexture() {
  // Soil patches from a coarse blob field, smoothed up to full size, then fine grain on top. Tiles seamlessly.
  const s = 128, n = 512, r = rng(11);
  const small = document.createElement('canvas');
  small.width = small.height = s;
  const sg = small.getContext('2d');
  const si = sg.createImageData(s, s);
  const blobs = Array.from({ length: 40 }, () => [r() * s, r() * s, 5 + r() * 18]);
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    let v = 0;
    for (const [bx, by, br] of blobs) for (const ox of [-s, 0, s]) for (const oy of [-s, 0, s]) {
      const d = Math.hypot(x - bx - ox, y - by - oy);
      if (d < br) v = Math.max(v, 1 - d / br);
    }
    const i = (y * s + x) * 4;
    si.data[i] = si.data[i + 1] = si.data[i + 2] = Math.round(255 * v);
    si.data[i + 3] = 255;
  }
  sg.putImageData(si, 0, 0);
  const cv = document.createElement('canvas');
  cv.width = cv.height = n;
  const g = cv.getContext('2d');
  g.imageSmoothingEnabled = true;
  g.drawImage(small, 0, 0, n, n);
  const img = g.getImageData(0, 0, n, n);
  for (let i = 0; i < n * n * 4; i += 4) {
    const v = img.data[i] / 255, f = (r() - 0.5) * 18, soil = v > 0.5 ? Math.min(1, (v - 0.5) * 4) : 0;
    img.data[i] = 74 + (96 - 74) * soil + f;
    img.data[i + 1] = 92 + (82 - 92) * soil + f;
    img.data[i + 2] = 52 + (58 - 52) * soil + f;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(40, 40);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function alongZ(mesh) { mesh.rotation.x = Math.PI / 2; return mesh; }

function segment(a, b, radius, mat) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
  const len = A.distanceTo(B);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, len, 6), mat);
  m.position.copy(A).add(B).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
  return m;
}

// ------------------------------------------------------------------ scene
function initScene() {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xc6d3dc);
  scene.fog = new THREE.Fog(0xc6d3dc, 18, 70);
  camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.01, 400);
  camera.up.set(0, 0, 1);
  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.minDistance = 0.15;
  controls.maxDistance = 60;
  controls.addEventListener('start', () => { if (view === 'chase') setView('orbit'); });
  scene.add(new THREE.HemisphereLight(0xcfe0f0, 0x4b5a38, 1.1));
  sun = new THREE.DirectionalLight(0xfff1dc, 2.2);
  sun.position.set(-12, 8, 26);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -22, right: 22, top: 22, bottom: -22, near: 1, far: 80 });
  sun.shadow.bias = -0.0004;
  scene.add(sun, sun.target);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400),
    new THREE.MeshStandardMaterial({ map: groundTexture(), roughness: 1 }));
  ground.receiveShadow = true;
  scene.add(ground);
  drone = buildDrone();
  scene.add(drone);
  const bg = new THREE.BufferGeometry();
  bg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(21 * 6), 3));
  bg.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(21 * 6), 3));
  beams = new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85 }));
  beams.frustumCulled = false;
  scene.add(beams);
  hits = new THREE.InstancedMesh(new THREE.SphereGeometry(0.02, 10, 8), new THREE.MeshBasicMaterial(), 27);
  hits.frustumCulled = false;
  scene.add(hits);
  const mg = new THREE.BufferGeometry();
  mg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(180 * 3), 3));
  mist = new THREE.Points(mg, new THREE.PointsMaterial({ color: 0xd8ecff, size: 0.035, transparent: true, opacity: 0.7, depthWrite: false }));
  mist.frustumCulled = false;
  scene.add(mist);
}

function buildDrone() {
  const g = new THREE.Group();
  const M = (c, r = 0.5, m = 0) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m });
  const frame = M(0xeeeef2, 0.4), dark = M(0x101214, 0.5), motor = M(0x2a2a2e, 0.3, 0.6);
  const add = (mesh, x = 0, y = 0, z = 0) => { mesh.position.set(x, y, z); mesh.castShadow = true; g.add(mesh); return mesh; };
  add(new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.032, 0.0016), M(0x0f1411, 0.5)));
  add(new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.025, 0.0014), dark), 0, 0, 0.0042);
  add(new THREE.Mesh(new THREE.SphereGeometry(0.0062, 16, 10), M(0x050506, 0.1, 0.3)), 0, 0, 0.0055).scale.set(1, 1, 0.5);
  add(new THREE.Mesh(new THREE.BoxGeometry(0.029, 0.017, 0.0068), M(0xa0a8b4, 0.3, 0.4)), 0, 0, -0.0052);
  add(new THREE.Mesh(new THREE.SphereGeometry(0.0014, 8, 6), new THREE.MeshBasicMaterial({ color: 0x33ff66 })), 0.017, 0.011, 0.0012);
  add(new THREE.Mesh(new THREE.SphereGeometry(0.0014, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff2a1a })), 0.017, -0.011, 0.0012);
  const tank = add(new THREE.Mesh(new THREE.CapsuleGeometry(0.0085, 0.024, 6, 12),
    new THREE.MeshStandardMaterial({ color: 0xd8ebff, transparent: true, opacity: 0.4, roughness: 0.1 })), 0, 0, -0.016);
  tank.rotation.z = Math.PI / 2;
  const liquid = add(new THREE.Mesh(new THREE.CapsuleGeometry(0.0066, 0.021, 6, 12), M(0x3f9cf2, 0.3)), 0, 0, -0.0175);
  liquid.rotation.copy(tank.rotation);
  g.userData.tank = [tank, liquid];
  const xy = D.meta.rotor_xy, spin = D.meta.rotor_spin;
  xy.forEach(([x, y], i) => {
    add(segment([0.009 * Math.sign(x), 0.009 * Math.sign(y), 0], [x, y, 0.001], 0.0026, frame));
    add(alongZ(new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.010, 16), frame)), x, y, 0.0005);
    add(alongZ(new THREE.Mesh(new THREE.CylinderGeometry(0.0036, 0.0036, 0.007, 16), motor)), x, y, 0.0085);
    const p = new THREE.Group();
    p.position.set(x, y, 0.0135);
    const blade = M(x > 0 ? 0xff8c1a : 0x1e1e22, 0.45);
    for (const s of [1, -1]) {
      const b = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 8), blade);
      b.scale.set(0.0112, 0.003, 0.00045);
      b.position.x = 0.0112 * s;
      b.rotation.x = 0.25 * spin[i] * s;
      b.castShadow = true;
      p.add(b);
    }
    const disc = alongZ(new THREE.Mesh(new THREE.CylinderGeometry(0.0225, 0.0225, 0.0003, 32),
      new THREE.MeshBasicMaterial({ color: 0xc8c8d0, transparent: true, opacity: 0.16, depthWrite: false })));
    p.add(disc);
    p.userData.spin = spin[i];
    props.push(p);
    g.add(p);
  });
  return g;
}

function buildWorld(f) {
  if (world) scene.remove(world);
  leafMeshes.length = 0;
  world = new THREE.Group();
  const bark = new THREE.MeshStandardMaterial({ color: C.bark, roughness: 0.95 });
  const post = new THREE.MeshStandardMaterial({ color: C.post, roughness: 0.9 });
  const wireMat = new THREE.LineBasicMaterial({ color: C.wire, transparent: true, opacity: 0.8 });
  const r = rng(f.key.length * 977 + 3);
  const leaves = [];
  const wirePts = [];
  for (const g of f.world) {
    if (g.t === 'cylinder') {
      const [rad, half] = g.s;
      const m = alongZ(new THREE.Mesh(new THREE.CylinderGeometry(rad, rad, 2 * half, 14), g.k === 'post' ? post : bark));
      m.position.set(...g.p);
      m.castShadow = m.receiveShadow = true;
      world.add(m);
      if (g.k === 'tree') {
        const top = 2 * half;
        const n = 3 + Math.floor(r() * 3);
        for (let k = 0; k < n; k++) {
          const a = r() * Math.PI * 2, d = rad + r() * 0.45, s = (0.4 + r() * 0.25) * (0.8 + 1.4 * rad);
          leaves.push([g.p[0] + d * Math.cos(a), g.p[1] + d * Math.sin(a), top - 0.1 - r() * 0.7, s, s * (0.8 + r() * 0.3), s * (0.45 + r() * 0.2)]);
        }
      }
    } else if (g.t === 'box' && g.k === 'canopy') {
      const [hx, hy, hz] = g.s, [cx, cy, cz] = g.p;
      const n = Math.max(1, Math.floor((2 * hx) / 0.32)), lv = Math.max(1, Math.round((2 * hz) / 0.5));
      for (let k = 0; k < n; k++) for (let j = 0; j < lv; j++) {
        leaves.push([cx - hx + (k + 0.5) * (2 * hx) / n + (r() - 0.5) * 0.12, cy + (r() - 0.5) * 0.1 * hy,
          cz - hz + (j + 0.5) * (2 * hz) / lv + (r() - 0.5) * 0.16, 0.26 + r() * 0.08, hy * (0.96 + r() * 0.12),
          Math.min(hz, 0.34) * (0.95 + r() * 0.2)]);
      }
    } else if (g.t === 'capsule' && g.ft) {
      wirePts.push(...g.ft);
    }
  }
  if (wirePts.length) {
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.Float32BufferAttribute(wirePts, 3));
    world.add(new THREE.LineSegments(wg, wireMat));
  }
  if (leaves.length) {
    const lm = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 14, 10),
      new THREE.MeshStandardMaterial({ roughness: 0.9, transparent: true, opacity: 1 }), leaves.length);
    const o = new THREE.Object3D(), col = new THREE.Color();
    leaves.forEach(([x, y, z, sx, sy, sz], i) => {
      o.position.set(x, y, z);
      o.scale.set(sx, sy, sz);
      o.updateMatrix();
      lm.setMatrixAt(i, o.matrix);
      lm.setColorAt(i, col.setHex(C.hedge[Math.floor(r() * 4)]));
    });
    lm.castShadow = lm.receiveShadow = true;
    world.add(lm);
    leafMeshes.push(lm);
  }
  // trail, sprayed path and goal
  const fr = f.frames, n = fr.t.length;
  const tg = new THREE.BufferGeometry();
  const pos = new Float32Array(n * 3), cols = new Float32Array(n * 3), c = new THREE.Color();
  fr.p.forEach((p, i) => {
    pos.set(p, i * 3);
    c.setHex((fr.pilot ? fr.pilot[i] : f.pilot === 'gap') ? C.gap : C.learned);
    cols.set([c.r, c.g, c.b], i * 3);
  });
  tg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  tg.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  trail = new THREE.Line(tg, new THREE.LineBasicMaterial({ vertexColors: true }));
  trail.frustumCulled = false;
  world.add(trail);
  swath = null;
  if (fr.spray) {
    const v = [];
    for (let i = 1; i < n; i++) {
      const a = fr.p[i - 1], b = fr.p[i];
      const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
      const nx = -dy / L * 0.5, ny = dx / L * 0.5, z = 0.006;
      const on = fr.spray[i] ? 1 : 0;
      const q = [a[0] + nx, a[1] + ny, a[0] - nx, a[1] - ny, b[0] + nx, b[1] + ny, b[0] - nx, b[1] - ny].map((u) => u * on);
      v.push(q[0], q[1], z, q[2], q[3], z, q[4], q[5], z, q[2], q[3], z, q[6], q[7], z, q[4], q[5], z);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    swath = new THREE.Mesh(sg, new THREE.MeshBasicMaterial({ color: C.spray, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide }));
    swath.frustumCulled = false;
    world.add(swath);
  }
  goalMark = new THREE.Group();
  if (f.goal) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.3, 40), new THREE.MeshBasicMaterial({ color: C.goal, transparent: true, opacity: 0.7, side: THREE.DoubleSide }));
    ring.position.set(f.goal[0], f.goal[1], 0.01);
    const col = segment([f.goal[0], f.goal[1], 0], [f.goal[0], f.goal[1], 3.2], 0.006, new THREE.MeshBasicMaterial({ color: C.goal, transparent: true, opacity: 0.45 }));
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.04, 16, 12), new THREE.MeshBasicMaterial({ color: C.goal }));
    ball.position.set(...f.goal);
    goalMark.add(ring, col, ball);
  }
  world.add(goalMark);
  scene.add(world);
  drone.userData.tank.forEach((m) => { m.visible = !!fr.payload; });
}

// ------------------------------------------------------------------ per frame
const tmpQ = new THREE.Quaternion(), tmpV = new THREE.Vector3(), dir = new THREE.Vector3(), col = new THREE.Color();

function pose(i, dt) {
  const fr = F.frames, p = fr.p[i], q = fr.q[i];
  drone.position.set(p[0], p[1], p[2]);
  drone.quaternion.set(q[1], q[2], q[3], q[0]);
  const load = fr.m[i];
  props.forEach((pr) => { pr.rotation.z += pr.userData.spin * Math.min(load, 2) * 30 * dt; });
  if (fr.payload) {
    const lv = fr.payload[i] ?? 0;
    const liq = drone.userData.tank[1];
    liq.visible = lv > 0.02;
    liq.scale.set(Math.max(lv, 0.05) ** 0.5, 1, Math.max(lv, 0.05) ** 0.5);
  }
  // beams
  const bp = beams.geometry.attributes.position, bc = beams.geometry.attributes.color;
  const angles = D.meta.beam_angles, rmax = D.meta.beam_range;
  let nh = 0;
  const m4 = new THREE.Matrix4();
  for (let k = 0; k < angles.length; k++) {
    const a = angles[k] * Math.PI / 180, r = fr.r[i][k];
    const hit = r >= 0 && r < rmax;
    dir.set(Math.cos(a), Math.sin(a), 0).applyQuaternion(drone.quaternion);
    tmpV.copy(drone.position).addScaledVector(dir, hit ? r : rmax);
    bp.setXYZ(2 * k, p[0], p[1], p[2]);
    bp.setXYZ(2 * k + 1, tmpV.x, tmpV.y, tmpV.z);
    col.setHex(hit && r < 0.8 ? C.near : C.beam).multiplyScalar(hit ? 1 : 0.35);
    bc.setXYZ(2 * k, col.r, col.g, col.b);
    bc.setXYZ(2 * k + 1, col.r, col.g, col.b);
    if (hit) {
      m4.makeTranslation(tmpV.x, tmpV.y, tmpV.z);
      hits.setMatrixAt(nh, m4);
      hits.setColorAt(nh, col.setHex(r < 0.8 ? C.near : C.beam));
      nh++;
    }
  }
  hits.count = nh;
  hits.instanceMatrix.needsUpdate = true;
  if (hits.instanceColor) hits.instanceColor.needsUpdate = true;
  bp.needsUpdate = bc.needsUpdate = true;
  beams.visible = hits.visible = showBeams;
  trail.geometry.setDrawRange(0, i + 1);
  trail.visible = showTrail;
  if (swath) swath.geometry.setDrawRange(0, i * 6);
  // spray mist
  const mp = mist.geometry.attributes.position;
  const on = fr.spray && fr.spray[i];
  mist.visible = !!on;
  if (on) {
    const r = rng(i * 7 + 1);
    for (let k = 0; k < 180; k++) {
      const age = (k % 60) / 60 * 0.7, j = Math.max(0, i - Math.round(age * D.meta.hz)), s = r() < 0.5 ? -1 : 1;
      const pp = fr.p[j];
      mp.setXYZ(k, pp[0] + (r() - 0.5) * 0.12, pp[1] + s * (0.05 + 1.1 * age) + (r() - 0.5) * 0.2,
        Math.max(0.02, pp[2] - 0.03 - 0.5 * age - 1.2 * age * age));
    }
    mp.needsUpdate = true;
  }
  leafMeshes.forEach((m) => { m.visible = showLeaves; });
  updateHud(i);
}

function updateCamera(i, dt) {
  const fr = F.frames, p = new THREE.Vector3(...fr.p[i]);
  if (view === 'chase') {
    const a = Math.max(0, i - 8), b = Math.min(fr.t.length - 1, i + 8);
    const vx = fr.p[b][0] - fr.p[a][0], vy = fr.p[b][1] - fr.p[a][1];
    const head = Math.hypot(vx, vy) > 0.05 ? Math.atan2(vy, vx) : (chase.az ?? 0);
    if (chase.az === null) { chase.az = head; chase.look.copy(p); }
    const k = 1 - Math.exp(-dt / 0.35);
    chase.az += k * (((head - chase.az + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI);
    chase.look.lerp(p, 1 - Math.exp(-dt / 0.08));
    const dist = F.key === 'forest' ? 1.1 : 1.7, az = chase.az + 0.2;
    camera.position.set(chase.look.x - dist * Math.cos(az) * 0.94, chase.look.y - dist * Math.sin(az) * 0.94, chase.look.z + dist * 0.33);
    camera.lookAt(chase.look);
    controls.target.copy(chase.look);
  } else if (view === 'orbit') {
    const delta = p.clone().sub(controls.target);
    controls.target.add(delta);
    camera.position.add(delta);
    controls.update();
  } else {
    controls.update();
  }
  sun.target.position.copy(p);
  sun.position.set(p.x - 12, p.y + 8, 26);
}

function setView(v) {
  view = v;
  document.querySelectorAll('#v3d-view button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === v)));
  const fr = F.frames, p = fr.p[frame];
  if (v === 'top') {
    const xs = F.world.flatMap((g) => (g.p ? [g.p[0]] : [])), ys = F.world.flatMap((g) => (g.p ? [g.p[1]] : []));
    const cx = (Math.min(...xs, ...fr.p.map((q) => q[0])) + Math.max(...xs, ...fr.p.map((q) => q[0]))) / 2;
    const cy = (Math.min(...ys, ...fr.p.map((q) => q[1])) + Math.max(...ys, ...fr.p.map((q) => q[1]))) / 2;
    controls.target.set(cx, cy, 0);
    camera.position.set(cx - 0.01, cy - 9, F.key === 'forest' ? 14 : 24);
  } else if (v === 'orbit') {
    controls.target.set(...p);
    camera.position.set(p[0] - 1.6, p[1] - 1.2, p[2] + 0.9);
  } else {
    chase.az = null;
  }
  controls.update();
}

function updateHud(i) {
  const fr = F.frames, t = fr.t[i], chips = [];
  if (fr.pilot) chips.push(fr.pilot[i] ? ['gap pilot', '#ff6ec8'] : ['learned stack', '#5adcff']);
  else chips.push(F.pilot === 'gap' ? ['gap pilot', '#ff6ec8'] : ['learned stack', '#5adcff']);
  if (fr.payload) chips.push([`tank ${Math.round(100 * (fr.payload[i] ?? 0))}%`, '#5aa0ff']);
  if (fr.spray) chips.push(fr.spray[i] ? ['spraying', '#8fd0ff'] : ['transit', '#9aa4ae']);
  if (i === fr.t.length - 1) chips.push([F.result.outcome.replace(/_/g, ' '), F.result.outcome === 'success' ? '#3ddc84' : '#ff6b57']);
  hud.innerHTML = chips.map(([s, c]) => `<span class="chip"><i style="background:${c}"></i>${s}</span>`).join('');
  $('v3d-clock').textContent = `t = ${t.toFixed(2)} s`;
  $('v3d-scrub').value = String(i);
}

// ------------------------------------------------------------------ loop and UI
function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) {
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
}

function tick(now) {
  requestAnimationFrame(tick);
  if (!visible || !F) return;
  const dt = Math.min(0.1, (now - (last || now)) / 1000);
  last = now;
  if (playing) {
    acc += dt * speed * D.meta.hz;
    while (acc >= 1) {
      acc -= 1;
      if (frame < F.frames.t.length - 1) frame++;
      else { setPlaying(false); break; }
    }
  }
  pose(frame, playing ? dt * speed : 0);
  updateCamera(frame, dt);
  resize();
  renderer.render(scene, camera);
}

function setPlaying(p) {
  playing = p;
  $('v3d-play').setAttribute('aria-pressed', String(p));
  $('v3d-playicon').textContent = p ? '❚❚' : '▶';
  $('v3d-playlabel').textContent = p ? 'Pause' : 'Play';
}

function selectFlight(k) {
  F = D.flights[k];
  document.querySelectorAll('#v3d-flights button').forEach((b, j) => b.setAttribute('aria-pressed', String(j === k)));
  buildWorld(F);
  frame = 0;
  acc = 0;
  $('v3d-scrub').max = String(F.frames.t.length - 1);
  $('v3d-title').textContent = F.title;
  $('v3d-sub').textContent = F.sub;
  const r = F.result;
  const parts = [`${r.outcome.replace(/_/g, ' ')} in ${r.model_time_s.toFixed(2)} s`];
  if (r.coverage !== undefined) parts.push(`coverage ${(100 * r.coverage).toFixed(1)}%`);
  if (r.handover_time_s) parts.push(`handover at ${r.handover_time_s.toFixed(2)} s`);
  $('v3d-result').textContent = parts.join(' · ');
  setView(view === 'top' ? 'top' : view);
  pose(0, 0);
}

async function main() {
  D = await (await fetch('flights3d.json')).json();
  initScene();
  const tabs = $('v3d-flights');
  const names = { forest: 'Forest', orchard: 'Orchard handover', spray: 'Vineyard spraying', gap40: 'Where it broke', gap40fix: 'The fix' };
  D.flights.forEach((f, k) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = names[f.key] || f.key;
    b.addEventListener('click', () => { selectFlight(k); setPlaying(!reduced); });
    tabs.appendChild(b);
  });
  $('v3d-play').addEventListener('click', () => {
    if (!playing && frame >= F.frames.t.length - 1) frame = 0;
    setPlaying(!playing);
  });
  document.querySelectorAll('#v3d-speed button').forEach((b) => b.addEventListener('click', () => {
    speed = Number(b.dataset.speed);
    document.querySelectorAll('#v3d-speed button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));
  document.querySelectorAll('#v3d-view button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  document.querySelectorAll('#v3d-show button').forEach((b) => b.addEventListener('click', () => {
    const on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(on));
    if (b.dataset.show === 'beams') showBeams = on;
    if (b.dataset.show === 'trail') showTrail = on;
    if (b.dataset.show === 'leaves') showLeaves = on;
  }));
  $('v3d-scrub').addEventListener('input', (e) => { frame = Number(e.target.value); setPlaying(false); });
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(canvas);
  selectFlight(0);
  setPlaying(!reduced);
  requestAnimationFrame(tick);
}

main().catch((e) => { $('v3d-title').textContent = 'Could not load the 3D replay.'; console.error(e); });
