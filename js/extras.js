// Extra trackside dressing for the classic tracks (Circuit / Touge / Street) + a hill/mountain ring that closes
// the horizon. Everything is merged or instanced (a handful of draw calls per track) and sits outside the
// physical limits (track.limit = max |lateral| of the car centre), so it never adds invisible collisions.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { wallGeometry, stripGeometry as stripGeometryFor } from './track.js';

const yawAt = (track, i) => Math.atan2(track.tx[i], track.tz[i]);
const wrap = (track, i) => ((i % track.N) + track.N) % track.N;

// geometry helper: clone g, rotate by yaw, move to p
function placed(g, p, yaw, y = 0) { const c = g.clone(); c.rotateY(yaw); c.translate(p.x, p.y + y, p.z); return c; }

function cornersOf(track, minCurv, gap) {
  const N = track.N, out = [];
  for (let i = 0; i < N; i++) {
    const c = Math.abs(track.curv[i]); if (c < minCurv) continue;
    let peak = true; for (let k = -12; k <= 12 && peak; k++) if (Math.abs(track.curv[wrap(track, i + k)]) > c) peak = false;
    if (peak && out.every((j) => Math.min(Math.abs(j - i), N - Math.abs(j - i)) > gap)) out.push(i);
  }
  return out.sort((a, b) => Math.abs(track.curv[b]) - Math.abs(track.curv[a]));
}
// +1 / -1: lateral side that is on the inside of the corner at i
const insideOf = (track, i) => (track.curv[i] > 0 ? 1 : -1) * (track.orient > 0 ? 1 : -1);

function canvasTex(w, h, draw) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; draw(cv.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}

export async function addExtras(track, group, Q, R, lighting) {
  const env = track.def.env, lvl = Q.level;
  if (env === 'circuit') circuitExtras(track, group, Q, R, lighting);
  if (env === 'touge') tougeExtras(track, group, Q, R, lighting);
  if (env === 'city') cityExtras(track, group, Q, R, lighting);
  if (env === 'circuit' || env === 'touge') horizonRing(track, group, R, env, lighting, lvl);
  await sketchfabProps(track, group, Q, R, lighting);
}

// Sketchfab models added in the 3rd batch (assets/p2/p_*.glb, see CREDITS.md). All instanced via placeProps and
// placed outside the physical limits, so they need no extra colliders on these closed tracks.
async function sketchfabProps(track, group, Q, R, L) {
  const { placeProps } = await import('./cityprops.js');
  const env = track.def.env, N = track.N, lim = track.def.limit, hw = track.def.width / 2, lvl = Q.level, night = L.night;
  const items = new Map();
  const add = (name, x, y, z, ry = 0, s = 1, piece) => { if (!items.has(name)) items.set(name, []); items.get(name).push({ x, y, z, ry, s, piece }); };
  const facing = (i, side) => yawAt(track, i) + (side > 0 ? -Math.PI / 2 : Math.PI / 2); // front (+Z) towards the road
  const flat = (i, k) => { for (let d = -k; d <= k; d++) if (Math.abs(track.curv[wrap(track, i + d)]) > 1 / 70) return false; return true; };

  if (env === 'city' || env === 'touge') { // START arch over the grid, banner towards the cars behind the line
    add('p_start_arch', track.px[0], track.py[0], track.pz[0], yawAt(track, 0) + Math.PI, env === 'touge' ? 0.75 : 1, 0);
  }
  if (env === 'city') { // vending machines against the shop fronts, every ~75 m on straights
    for (let i = 9; i < N; i += 37) for (const side of [-1, 1]) {
      if (!flat(i, 5)) continue;
      const p = track.pointAt(i, side * (hw + 5 - 0.3));
      add('p_vending_jp', p.x, p.y + 0.16, p.z, facing(i, side));
      if (R() < 0.5) { const t = new THREE.Vector3(track.tx[i], 0, track.tz[i]); add('p_vending_jp', p.x + t.x * 1.05, p.y + 0.16, p.z + t.z * 1.05, facing(i, side)); }
    }
  }
  if (env === 'touge') {
    // curve warning signs 45 m before the sharpest corners, on the left (Japan drives on the left)
    for (const c of cornersOf(track, 1 / 45, 25).slice(0, [6, 9, 12][lvl])) {
      const i = wrap(track, c - 22); if ((track.inShed && track.inShed(i)) || (track.onBridge && track.onBridge(i))) continue;
      const p = track.pointAt(i, lim + 1.75);
      add('p_road_signs', p.x, p.y, p.z, yawAt(track, i) + Math.PI, 1, insideOf(track, c) > 0 ? 0 : 2);
    }
    // rural bus stop + vending machines by the farm house
    const outer = -track.orient;
    { const i = Math.floor(N * 0.12) + 6, p = track.pointAt(i, outer * (hw + 10));
      add('p_busstop_jp', p.x, track.terrainH(p.x, p.z), p.z, facing(i, outer));
      for (const k of [1, 2]) { const q = track.pointAt(i + 3, outer * (hw + 8.5)); const t = k * 1.05; add('p_vending_jp', q.x + track.tx[i] * t, track.terrainH(q.x, q.z), q.z + track.tz[i] * t, facing(i, outer)); } }
  }
  if (env === 'circuit' && lvl >= 1) { // red stadium seats on the grandstand steps (front rows on medium, all on high)
    const lat = lim + 6, side = track.orient > 0 ? -1 : 1, rows = lvl >= 2 ? 8 : 4;
    for (let k = -60; k <= 20; k += 28) {
      const i = wrap(track, k), tx = track.tx[i], tz = track.tz[i];
      for (let r = 0; r < rows; r++) {
        const p = track.pointAt(i, side * (lat + 8 + r * 0.9 - 0.1)), y = p.y + 0.5 + r * 0.55 + 0.43;
        for (let z = -12.2; z <= 12.2; z += 0.75) add('p_stadium_seats', p.x + tx * z, y, p.z + tz * z, facing(i, side), 1, 4);
      }
    }
  }
  const glow = new Map();
  const matFor = (m) => { // vending machines light up at night
    if (!night || !m.map) return m;
    if (!glow.has(m)) { const n = m.clone(); n.emissiveMap = m.map; n.emissive = new THREE.Color(0xffffff); n.emissiveIntensity = 0.7; glow.set(m, n); }
    return glow.get(m);
  };
  for (const [name, at] of items) {
    const c0 = track.cullables.length;
    await placeProps(group, Q, night, [{ name, at }], { cull: track.cullables, cast: lvl >= 2 && name !== 'p_stadium_seats', cell: 140, matFor: name === 'p_vending_jp' ? matFor : null });
    for (let i = c0; i < track.cullables.length; i++) track.cullables[i].userData.cullR = name === 'p_start_arch' ? undefined : name === 'p_stadium_seats' ? [0, 160, 260][lvl] : [120, 180, 260][lvl];
  }
}

// =====================================================================================  CIRCUIT
function circuitExtras(track, group, Q, R, L) {
  const N = track.N, lim = track.def.limit, wd = lim + 1.2, lvl = Q.level;
  const H = (x, z) => track.terrainH(x, z);
  const corners = cornersOf(track, 1 / 160, 30);

  // --- tyre walls behind the concrete wall on the outside of the corners (painted stacks, 5 high)
  {
    const tyre = new THREE.CylinderGeometry(0.36, 0.36, 0.26, 10, 1, false); tyre.translate(0, 0.13, 0);
    const list = [];
    for (const i of corners.slice(0, [5, 8, 12][lvl])) {
      const side = -insideOf(track, i);
      for (let k = -14; k <= 14; k += 1) {
        const j = wrap(track, i + k), p = track.pointAt(j, side * (wd + 0.86));
        for (let h = 0; h < 5; h++) list.push({ x: p.x, y: p.y + h * 0.26, z: p.z, c: (Math.floor((k + 14) / 2) % 2) ? 0xe8e8e8 : 0xd01c1c, top: h === 4 });
      }
    }
    const im = new THREE.InstancedMesh(tyre, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 }), list.length);
    const m4 = new THREE.Matrix4(), col = new THREE.Color(), dark = new THREE.Color(0x1b1b1d);
    list.forEach((t, n) => { m4.makeTranslation(t.x, t.y, t.z); im.setMatrixAt(n, m4); im.setColorAt(n, t.top || n % 5 === 2 ? col.set(t.c) : dark); });
    im.receiveShadow = true; im.castShadow = lvl >= 2; group.add(im);
  }

  // --- marshal posts: orange/white cabins on stilts outside the main corners
  {
    const white = [], orange = [];
    for (const i of corners.slice(0, [4, 6, 9][lvl])) {
      const side = -insideOf(track, i), j = wrap(track, i - 6), p = track.pointAt(j, side * (wd + 4.5));
      p.y = H(p.x, p.z); const yaw = yawAt(track, j);
      for (const sx of [-0.9, 0.9]) for (const sz of [-0.9, 0.9]) { const g = new THREE.BoxGeometry(0.16, 3, 0.16); g.translate(sx, 1.5, sz); white.push(placed(g, p, yaw)); }
      const cab = new THREE.BoxGeometry(2.3, 2.1, 2.3); cab.translate(0, 4.05, 0); white.push(placed(cab, p, yaw));
      const band = new THREE.BoxGeometry(2.36, 0.45, 2.36); band.translate(0, 4.6, 0); orange.push(placed(band, p, yaw));
      const roof = new THREE.BoxGeometry(2.8, 0.18, 2.8); roof.translate(0, 5.2, 0); orange.push(placed(roof, p, yaw));
      const deck = new THREE.BoxGeometry(2.8, 0.14, 2.8); deck.translate(0, 3.0, 0); white.push(placed(deck, p, yaw));
    }
    if (white.length) {
      const a = new THREE.Mesh(mergeGeometries(white), new THREE.MeshStandardMaterial({ color: 0xf0f0ec, roughness: 0.7 }));
      const b = new THREE.Mesh(mergeGeometries(orange), new THREE.MeshStandardMaterial({ color: 0xff7a00, roughness: 0.5 }));
      a.castShadow = b.castShadow = lvl >= 1; group.add(a, b);
    }
  }

  // --- flag poles with sponsor banners along the main straight (both sides, behind the walls)
  {
    const cols = ['#e10600', '#0b5cd6', '#f2b200', '#159a3c', '#111111', '#7b2cbf'];
    const tex = canvasTex(512, 128, (g) => { cols.forEach((c, k) => { g.fillStyle = c; g.fillRect(k * 85, 0, 86, 128); g.fillStyle = '#fff'; g.font = 'bold 30px Arial'; g.textAlign = 'center'; g.fillText(['APEX', 'CORSA', 'TURBO', 'GRIP', 'NITRO', 'RACE'][k], k * 85 + 43, 76); }); });
    const poles = [], flags = [];
    let n = 0;
    for (let k = -110; k <= 40; k += 10) for (const side of [-1, 1]) {
      const i = wrap(track, k), p = track.pointAt(i, side * (wd + 2.2)); p.y = H(p.x, p.z);
      const g = new THREE.CylinderGeometry(0.06, 0.08, 9, 6); g.translate(0, 4.5, 0); poles.push(placed(g, p, 0));
      const f = new THREE.PlaneGeometry(1.1, 3.2); f.translate(0.6, 7.2, 0);
      const uv = f.attributes.uv, slot = n++ % 6; for (let v = 0; v < uv.count; v++) uv.setX(v, (slot + uv.getX(v)) / 6.02);
      flags.push(placed(f, p, yawAt(track, i) + Math.PI / 2));
    }
    group.add(new THREE.Mesh(mergeGeometries(poles), new THREE.MeshStandardMaterial({ color: 0xcfd3d8, metalness: 0.7, roughness: 0.35 })));
    group.add(new THREE.Mesh(mergeGeometries(flags), new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.8 })));
  }

  // --- helipad + two hangars in the paddock, far side of the pit building
  {
    const pitSide = track.orient > 0 ? 1 : -1, i = wrap(track, -70), yaw = yawAt(track, i);
    const p = track.pointAt(i, pitSide * (lim + 70)); p.y = H(p.x, p.z);
    const padTex = canvasTex(256, 256, (g) => {
      g.fillStyle = '#3b3f45'; g.fillRect(0, 0, 256, 256); g.strokeStyle = '#f2f2f2'; g.lineWidth = 10; g.beginPath(); g.arc(128, 128, 104, 0, 7); g.stroke();
      g.fillStyle = '#f2c200'; g.font = 'bold 150px Arial'; g.textAlign = 'center'; g.fillText('H', 128, 180);
    });
    const pad = new THREE.Mesh(new THREE.CircleGeometry(11, 32), new THREE.MeshStandardMaterial({ map: padTex, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2 }));
    pad.rotation.x = -Math.PI / 2; pad.rotation.z = yaw; pad.position.set(p.x, p.y + 0.06, p.z); pad.receiveShadow = true; group.add(pad);
    const shells = [], doors = [];
    for (const along of [-38, 38]) {
      const q = track.pointAt(wrap(track, i + Math.round(along / 2)), pitSide * (lim + 74)); q.y = H(q.x, q.z);
      const sh = new THREE.CylinderGeometry(10, 10, 30, 18, 1, true, -Math.PI / 2, Math.PI); sh.rotateX(-Math.PI / 2);
      shells.push(placed(sh, q, yaw + Math.PI / 2, -0.5));
      const d = new THREE.CircleGeometry(10, 18, 0, Math.PI); d.translate(0, 0, 15.01); doors.push(placed(d, q, yaw + Math.PI / 2, -0.5));
      const d2 = new THREE.CircleGeometry(10, 18, 0, Math.PI); d2.rotateY(Math.PI); d2.translate(0, 0, -15.01); doors.push(placed(d2, q, yaw + Math.PI / 2, -0.5));
    }
    const hm = new THREE.Mesh(mergeGeometries(shells), new THREE.MeshStandardMaterial({ color: 0xb8c0c8, metalness: 0.6, roughness: 0.45, side: THREE.DoubleSide }));
    hm.castShadow = lvl >= 2; hm.receiveShadow = true; group.add(hm);
    group.add(new THREE.Mesh(mergeGeometries(doors), new THREE.MeshStandardMaterial({ color: 0x5a6470, roughness: 0.6 })));
  }

  // --- start lights on the gantry (5 pods, 2 lamps each). main.js drives them through track.startLights
  if (track.gantry) {
    const { yaw, pos, w } = track.gantry, back = -0.62;
    const pods = [];
    const lampGeo = new THREE.CircleGeometry(0.2, 14);
    const lamps = new THREE.InstancedMesh(lampGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), 10);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw + Math.PI);
    const off = new THREE.Color(0x250404), red = new THREE.Color(0xff1a10), green = new THREE.Color(0x22ff55);
    for (let k = 0; k < 5; k++) {
      const x = (k - 2) * 1.05;
      const pod = new THREE.BoxGeometry(0.8, 1.25, 0.3); pod.translate(x, -1.35, back + 0.12); pods.push(pod);
      for (let r = 0; r < 2; r++) {
        const local = new THREE.Vector3(x, -1.05 - r * 0.55, back - 0.04).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw).add(pos);
        m4.compose(local, q, new THREE.Vector3(1, 1, 1)); lamps.setMatrixAt(k * 2 + r, m4); lamps.setColorAt(k * 2 + r, off);
      }
    }
    const pg = mergeGeometries(pods); pg.rotateY(yaw); pg.translate(pos.x, pos.y, pos.z);
    group.add(new THREE.Mesh(pg, new THREE.MeshStandardMaterial({ color: 0x0c0d10, roughness: 0.5 })));
    lamps.frustumCulled = false; group.add(lamps);
    let last = -1;
    track.startLights = {
      update(t) { // t: session time, -3.6 .. 0 countdown, then racing
        const lit = t < 0 ? Math.max(0, Math.min(5, Math.floor((t + 3.3) / 0.6) + 1)) : t < 1.2 ? 6 : 0;
        if (lit === last) return; last = lit;
        for (let k = 0; k < 5; k++) for (let r = 0; r < 2; r++) lamps.setColorAt(k * 2 + r, lit === 6 ? green : k < lit ? red : off);
        lamps.instanceColor.needsUpdate = true;
      },
    };
  }
}

// =====================================================================================  TOUGE
// Picks a straight-ish stretch for a bridge over a carved ravine and another for a rock-shed tunnel.
// Must run before the terrain is built (the ravine lives in track.terrainH via track.carves).
export function planTouge(track) {
  const N = track.N, ds = track.length / N;
  const span = (i0, len) => (i) => { const k = ((i - i0) % N + N) % N; return k <= len; };
  const pick = (len, avoid) => {
    let best = -1, bestC = Infinity;
    for (let i0 = Math.floor(N * 0.06); i0 < N * 0.94 - len; i0 += 2) {
      if (avoid.some((a) => Math.min(Math.abs(a - i0), N - Math.abs(a - i0)) < len + 70 / ds)) continue;
      let c = 0; for (let k = -6; k <= len + 6; k++) c = Math.max(c, Math.abs(track.curv[(i0 + k + N) % N]));
      if (c < bestC) { bestC = c; best = i0; }
    }
    return best;
  };
  // keep away from the grid, the summit gas station (N*0.5) and the house (N*0.12)
  const avoid = [0, Math.floor(N * 0.12), Math.floor(N * 0.5)];
  const bLen = Math.round(64 / ds), b0 = pick(bLen, avoid);
  const sLen = Math.round(84 / ds), s0 = pick(sLen, [...avoid, b0]);
  track.bridge = { i0: b0, len: bLen }; track.shed = { i0: s0, len: sLen };
  track.onBridge = span(b0, bLen); track.inShed = span(s0, sLen);
  track.offStructures = (i) => !track.onBridge(i) && !track.inShed(i);
  track.carves = [{ i0: b0 - 3, len: bLen + 6, depth: 26 }];
}

function tougeStructures(track, group, Q, L) {
  const lim = track.def.limit, hw = track.def.width / 2, lvl = Q.level, inn = track.orient, out = -inn, N = track.N;
  const concrete = new THREE.MeshStandardMaterial({ color: 0xa9a59c, roughness: 0.9, side: THREE.DoubleSide });
  const dark = new THREE.MeshStandardMaterial({ color: 0x6f6c66, roughness: 0.95 });
  const night = L.night || /dusk/.test(L.hdri);
  const along = (i0, len, fn) => { for (let k = 0; k <= len; k++) fn((i0 + k) % N, k); };
  const box = (w, h, d, i, lat, y, yawOff = 0) => { const p = track.pointAt(i, lat); const g = new THREE.BoxGeometry(w, h, d); g.translate(0, y, 0); return placed(g, p, yawAt(track, i) + yawOff); };

  // ---------------- bridge
  if (track.bridge && track.bridge.i0 >= 0) {
    const { i0, len } = track.bridge, W = lim + 1.45;
    const on = (i) => track.onBridge(i);
    const deck = [], piers = [];
    // deck: top slab beyond the asphalt, sides and soffit
    deck.push(profileStrip(track, [[-W, -0.03], [W, -0.03]], on));
    deck.push(profileStrip(track, [[W, -0.03], [W, -1.5], [-W, -1.5], [-W, -0.03]], on));
    // inner parapet (the valley side keeps its guardrail)
    deck.push(wallGeometry(track, inn * (lim + 1.05), 0.95, 0.35, 0, on));
    for (const f of [0.28, 0.72]) {
      const i = (i0 + Math.round(len * f)) % N, p = track.pointAt(i, 0);
      const ground = Math.min(track.terrainH(p.x + 4, p.z), track.terrainH(p.x - 4, p.z), track.terrainH(p.x, p.z + 4), track.terrainH(p.x, p.z - 4));
      const h = p.y - 1.5 - ground + 3;
      const g = new THREE.BoxGeometry(W * 1.4, h, 2.6); g.translate(0, -1.5 - h / 2, 0); piers.push(placed(g, p, yawAt(track, i)));
      const cap = new THREE.BoxGeometry(W * 2.1, 1.1, 3.2); cap.translate(0, -2.0, 0); piers.push(placed(cap, p, yawAt(track, i)));
    }
    const dm = new THREE.Mesh(mergeGeometries(deck.map(clean)), concrete); dm.castShadow = lvl >= 1; dm.receiveShadow = true; group.add(dm);
    const pm = new THREE.Mesh(mergeGeometries(piers.map(clean)), dark); pm.castShadow = lvl >= 1; pm.receiveShadow = true; group.add(pm);
  }

  // ---------------- rock shed (half-open tunnel): mountain wall, roof, pillars on the valley side, portals, lights
  if (track.shed && track.shed.i0 >= 0) {
    const { i0, len } = track.shed, inS = (i) => track.inShed(i);
    const wallLat = lim + 1.9, pillarLat = lim + 1.85, H = 6.2;
    const parts = [], pil = [];
    parts.push(wallGeometry(track, inn * wallLat, H + 0.7, 0.8, -0.3, inS));
    parts.push(profileStrip(track, [[inn * (wallLat + 0.8), H + 0.7], [out * (pillarLat + 0.7), H + 0.7], [out * (pillarLat + 0.7), H], [inn * (wallLat + 0.8), H]], inS));
    along(i0, len, (i, k) => { if (k % 4 === 0) pil.push(box(0.7, H + 0.3, 0.7, i, out * pillarLat, (H + 0.3) / 2 - 0.3)); });
    // portals: deep frames with a dark-orange hazard band at both mouths
    const band = [];
    for (const i of [i0, (i0 + len) % N]) {
      const w = wallLat + pillarLat + 1.6, c = (inn * wallLat + out * pillarLat) / 2;
      parts.push(box(w, 1.4, 1.6, i, c, H + 0.4));
      band.push(box(w + 0.05, 0.35, 1.65, i, c, H - 0.25));
      parts.push(box(1.4, H + 1, 1.6, i, out * (pillarLat + 0.2), (H + 1) / 2 - 0.3));
    }
    const sm = new THREE.Mesh(mergeGeometries(parts.map(clean)), concrete); sm.castShadow = lvl >= 1; sm.receiveShadow = true; group.add(sm);
    const pm = new THREE.Mesh(mergeGeometries(pil.map(clean)), concrete); pm.castShadow = lvl >= 1; group.add(pm);
    group.add(new THREE.Mesh(mergeGeometries(band.map(clean)), new THREE.MeshStandardMaterial({ color: 0xe8a200, roughness: 0.6 })));
    // ceiling lights (always on inside a tunnel)
    const lights = []; along(i0 + 2, len - 4, (i, k) => { if (k % 3 === 0) lights.push(box(0.35, 0.12, 1.6, i, 0, H - 0.08)); });
    group.add(new THREE.Mesh(mergeGeometries(lights.map(clean)), new THREE.MeshBasicMaterial({ color: night ? 0xffcf8a : 0xfff0d0, toneMapped: false })));
  }
}
// strip following the track from a closed/open lateral profile [[lat, y], ...]
function profileStrip(track, prof, filter) {
  let acc = 0; const cols = prof.map((p, k) => { if (k) acc += Math.hypot(p[0] - prof[k - 1][0], p[1] - prof[k - 1][1]); return [p[0], p[1], acc]; });
  const tot = acc || 1;
  return stripGeometryFor(track, () => cols.map((c) => [c[0], c[1], c[2] / tot]), 6, 6, filter);
}
const clean = (g) => { const n = g.index ? g.toNonIndexed() : g; if (n.attributes.uv) n.deleteAttribute('uv'); if (!n.attributes.normal) n.computeVertexNormals(); return n; };

function tougeExtras(track, group, Q, R, L) {
  tougeStructures(track, group, Q, L);
  const N = track.N, lim = track.def.limit, hw = track.def.width / 2, lvl = Q.level, night = L.night || /dusk/.test(L.hdri);
  const side = -track.orient, gd = side * (lim + 1.05);
  const m4 = new THREE.Matrix4(), qt = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();

  // --- reflectors (catadioptres) on every 3rd guardrail post, facing the traffic both ways
  {
    const geo = new THREE.BoxGeometry(0.09, 0.16, 0.04);
    const im = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ color: 0xff9418, toneMapped: false }), Math.ceil(N / 6) + 1);
    let c = 0;
    for (let i = 0; i < N; i += 6) {
      const p = track.pointAt(i, gd - side * 0.02); qt.setFromAxisAngle(up, yawAt(track, i));
      m4.compose(v.set(p.x, p.y + 0.86, p.z), qt, one); im.setMatrixAt(c++, m4);
    }
    im.count = c; group.add(im);
  }

  // --- convex traffic mirrors on the outside of the blind hairpins
  {
    const poles = [], rims = [], glass = [];
    for (const i of cornersOf(track, 1 / 45, 25).slice(0, [5, 8, 12][lvl])) {
      const out = -insideOf(track, i), p = track.pointAt(i, out * (lim + 1.5));
      const face = Math.atan2(track.px[i] - p.x, track.pz[i] - p.z); // towards the road centre
      const pole = new THREE.CylinderGeometry(0.05, 0.05, 2.9, 6); pole.translate(0, 1.45, 0); poles.push(placed(pole, p, 0));
      const rim = new THREE.TorusGeometry(0.42, 0.06, 6, 18); rims.push(placed(rim, p, face, 2.95));
      const disc = new THREE.SphereGeometry(0.75, 16, 6, 0, Math.PI * 2, 0, 0.6); disc.rotateX(Math.PI / 2); disc.scale(1, 1, 0.35); disc.translate(0, 0, -0.2); glass.push(placed(disc, p, face, 2.95));
    }
    if (poles.length) {
      group.add(new THREE.Mesh(mergeGeometries(poles), new THREE.MeshStandardMaterial({ color: 0xe8eaec, metalness: 0.5, roughness: 0.4 })));
      group.add(new THREE.Mesh(mergeGeometries(rims), new THREE.MeshStandardMaterial({ color: 0xff6a00, roughness: 0.5 })));
      group.add(new THREE.Mesh(mergeGeometries(glass), new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.04, envMapIntensity: 1.4 })));
    }
  }

  // --- street lamps along the whole pass on the valley side (emissive heads + light pools when dark)
  {
    const step = [30, 22, 18][lvl], poles = [], heads = [], pools = [];
    for (let i = 0; i < N; i += step) {
      if (track.inShed && track.inShed(i)) continue;
      const p = track.pointAt(i, side * (lim + 1.7));
      const arm = Math.atan2(track.px[i] - p.x, track.pz[i] - p.z);
      const g = new THREE.CylinderGeometry(0.07, 0.1, 7, 6); g.translate(0, 3.5, 0); poles.push(placed(g, p, 0));
      const a = new THREE.BoxGeometry(0.08, 0.08, 2.2); a.translate(0, 6.95, 1.05); poles.push(placed(a, p, arm));
      const h = new THREE.BoxGeometry(0.34, 0.12, 0.62); h.translate(0, 6.86, 2.05); heads.push(placed(h, p, arm));
      if (night) { const c = track.pointAt(i, side * (hw - 2.2)); const d = new THREE.CircleGeometry(4.2, 16); d.rotateX(-Math.PI / 2); d.translate(c.x, c.y + 0.03, c.z); pools.push(d); }
    }
    group.add(new THREE.Mesh(mergeGeometries(poles), new THREE.MeshStandardMaterial({ color: 0x6d737a, metalness: 0.6, roughness: 0.45 })));
    group.add(new THREE.Mesh(mergeGeometries(heads), new THREE.MeshBasicMaterial({ color: night ? 0xffd9a0 : 0xe8e4da, toneMapped: !night })));
    if (pools.length) {
      const tex = canvasTex(64, 64, (g) => { const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,214,150,0.55)'); gr.addColorStop(1, 'rgba(255,214,150,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64); });
      const m = new THREE.Mesh(mergeGeometries(pools), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4 }));
      m.renderOrder = 2; group.add(m);
    }
  }
}

// =====================================================================================  STREET (city loop)
function cityExtras(track, group, Q, R, L) {
  const N = track.N, hw = track.def.width / 2, lim = track.def.limit;
  // Tokyo-style pedestrian guard fence on the kerb: it is exactly where the physics stops the car
  // (car centre <= limit, car side ~ limit + 1 m), so the street no longer has an invisible wall mid-sidewalk.
  {
    const rails = [], pts = [];
    for (const side of [-1, 1]) {
      const lat = side * (lim + 1.0);
      rails.push(wallGeometry(track, lat, 0.07, 0.05, 1.14), wallGeometry(track, lat, 0.06, 0.05, 0.71)); // +0.16 sidewalk
      for (let i = 0; i < N; i += 1) pts.push(track.pointAt(i, lat + side * 0.03));
    }
    const mat = new THREE.MeshStandardMaterial({ color: 0xe9ecef, metalness: 0.4, roughness: 0.45 });
    group.add(new THREE.Mesh(mergeGeometries(rails), mat));
    const pg = new THREE.CylinderGeometry(0.035, 0.035, 1.05, 5); pg.translate(0, 0.525 + 0.16, 0);
    const im = new THREE.InstancedMesh(pg, mat, pts.length), m4 = new THREE.Matrix4();
    pts.forEach((p, k) => { m4.makeTranslation(p.x, p.y, p.z); im.setMatrixAt(k, m4); });
    im.computeBoundingSphere(); group.add(im);
  }
  // glowing chevron boards on the outside of every corner, facing the approaching car
  const mkTex = (dir) => canvasTex(256, 128, (g, w, h) => {
    g.fillStyle = '#0d0d0d'; g.fillRect(0, 0, w, h); g.fillStyle = '#ffcc00';
    for (let k = 0; k < 3; k++) {
      const x0 = 40 + k * 66; g.beginPath();
      if (dir > 0) { g.moveTo(x0, 18); g.lineTo(x0 + 34, 64); g.lineTo(x0, 110); g.lineTo(x0 + 22, 110); g.lineTo(x0 + 56, 64); g.lineTo(x0 + 22, 18); }
      else { g.moveTo(x0 + 56, 18); g.lineTo(x0 + 22, 64); g.lineTo(x0 + 56, 110); g.lineTo(x0 + 34, 110); g.lineTo(x0, 64); g.lineTo(x0 + 34, 18); }
      g.closePath(); g.fill();
    }
    g.strokeStyle = '#ffcc00'; g.lineWidth = 6; g.strokeRect(3, 3, w - 6, h - 6);
  });
  const boards = { 1: [], [-1]: [] }, posts = [];
  for (const i of cornersOf(track, 1 / 60, 20)) {
    const inside = insideOf(track, i), out = -inside;
    const turn = inside > 0 ? -1 : 1; // +lateral is the driver's left
    for (const k of [-7, 0, 7]) {
      const j = wrap(track, i + k), p = track.pointAt(j, out * (hw + 1.6));
      const face = Math.atan2(-track.tx[wrap(track, i - 14)], -track.tz[wrap(track, i - 14)]);
      const b = new THREE.PlaneGeometry(2.4, 1.2); b.translate(0, 1.6, 0); boards[turn].push(placed(b, p, face, 0.16));
      for (const sx of [-0.9, 0.9]) { const g = new THREE.BoxGeometry(0.08, 1.1, 0.08); g.translate(sx, 0.55, -0.03); posts.push(placed(g, p, face, 0.16)); }
    }
  }
  for (const dir of [1, -1]) if (boards[dir].length) {
    group.add(new THREE.Mesh(mergeGeometries(boards[dir]), new THREE.MeshBasicMaterial({ map: mkTex(dir), toneMapped: false, side: THREE.DoubleSide })));
  }
  if (posts.length) group.add(new THREE.Mesh(mergeGeometries(posts), new THREE.MeshStandardMaterial({ color: 0x555a60, metalness: 0.6, roughness: 0.4 })));
}

// =====================================================================================  HORIZON
// Two continuous mountain ridges around the track (near + far), coloured with aerial perspective towards the fog
// colour by hand (fog itself is off for them, it would wash them out completely at this distance).
function horizonRing(track, group, R, env, L, lvl) {
  const b = track.bounds, cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
  const half = Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ) / 2;
  const fog = new THREE.Color(L.fog), seg = [120, 180, 240][lvl];
  const touge = env === 'touge';
  const layers = touge
    ? [{ r: half + 1500, h0: 260, amp: 300, base: 0x55606e, haze: 0.62 }, { r: half + 850, h0: 120, amp: 190, base: 0x34432f, haze: 0.42 }]
    : [{ r: half + 1300, h0: 70, amp: 150, base: 0x5d6d7a, haze: 0.6 }, { r: half + 700, h0: 25, amp: 70, base: 0x3f5a35, haze: 0.38 }];
  const geos = [];
  for (const Ly of layers) {
    const ph = [R() * 6.28, R() * 6.28, R() * 6.28, R() * 6.28], fr = [2 + Math.floor(R() * 2), 5 + Math.floor(R() * 3), 11 + Math.floor(R() * 4), 23 + Math.floor(R() * 6)];
    const hAt = (t) => {
      const n = 0.5 * Math.sin(fr[0] * t + ph[0]) + 0.28 * Math.sin(fr[1] * t + ph[1]) + 0.15 * Math.sin(fr[2] * t + ph[2]) + 0.07 * Math.abs(Math.sin(fr[3] * t + ph[3]));
      return Ly.h0 + Ly.amp * Math.max(0, 0.45 + n);
    };
    const yBase = touge ? -40 : -12;
    const pos = [], col = [], idx = [];
    const cLow = new THREE.Color(Ly.base).lerp(fog, Ly.haze), cHigh = new THREE.Color(Ly.base).offsetHSL(0, -0.08, 0.08).lerp(fog, Math.min(1, Ly.haze + 0.15));
    for (let k = 0; k <= seg; k++) {
      const t = (k / seg) * Math.PI * 2, ca = Math.cos(t), sa = Math.sin(t);
      const r = Ly.r * (1 + 0.08 * Math.sin(3 * t + ph[0]));
      const h = hAt(t);
      // three rows: foot (further in, below ground), shoulder, crest -> slopes instead of a vertical wall
      const rows = [[r - h * 0.9, yBase, 0], [r - h * 0.35, yBase + h * 0.55, 0.55], [r, yBase + h, 1]];
      for (const [rr, y, f] of rows) { pos.push(cx + ca * rr, y, cz + sa * rr); const c = cLow.clone().lerp(cHigh, f); col.push(c.r, c.g, c.b); }
      if (k < seg) for (let row = 0; row < 2; row++) { const a = k * 3 + row, bq = a + 3; idx.push(a, a + 1, bq, bq, a + 1, bq + 1); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx); geos.push(g);
  }
  const m = new THREE.Mesh(mergeGeometries(geos), new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide }));
  m.frustumCulled = false; m.renderOrder = -1; group.add(m);
}