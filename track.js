// Track: spline sampling, spatial queries, racing line, and all world geometry.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { pbrMaterial, loadGLTF, loadTex, assetURL, fetchJSON, maxAniso } from './assets.js';
import { facadeMaterial } from './facade.js';

const STEP = 2; // meters between samples

function hash(x, z) { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); }
function vnoise(x, z) {
  const xi = Math.floor(x), zi = Math.floor(z), xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = hash(xi, zi), b = hash(xi + 1, zi), c = hash(xi, zi + 1), d = hash(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
export function fbm(x, z) { return vnoise(x, z) * 0.55 + vnoise(x * 2.1, z * 2.1) * 0.28 + vnoise(x * 4.3, z * 4.3) * 0.17; }
export function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

export class Track {
  constructor(def) {
    this.def = def;
    const pts = def.points.map((p) => new THREE.Vector3(p[0], p[2] || 0, p[1]));
    const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal', 0.5);
    this.length = curve.getLength();
    const N = Math.max(64, Math.round(this.length / STEP));
    this.N = N;
    const sp = curve.getSpacedPoints(N);
    this.px = new Float32Array(N); this.py = new Float32Array(N); this.pz = new Float32Array(N);
    this.tx = new Float32Array(N); this.tz = new Float32Array(N); this.s = new Float32Array(N);
    this.hw = new Float32Array(N); this.curv = new Float32Array(N); this.grade = new Float32Array(N);
    for (let i = 0; i < N; i++) { this.px[i] = sp[i].x; this.py[i] = sp[i].y; this.pz[i] = sp[i].z; this.hw[i] = def.width / 2; }
    // smooth heights a little
    for (let it = 0; it < 6; it++) { const y = this.py.slice(); for (let i = 0; i < N; i++) this.py[i] = (y[(i - 1 + N) % N] + 2 * y[i] + y[(i + 1) % N]) / 4; }
    let acc = 0;
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N, k = (i - 1 + N) % N;
      let dx = this.px[j] - this.px[k], dz = this.pz[j] - this.pz[k]; const l = Math.hypot(dx, dz) || 1;
      this.tx[i] = dx / l; this.tz[i] = dz / l;
      this.s[i] = acc; acc += Math.hypot(this.px[j] - this.px[i], this.pz[j] - this.pz[i]);
      this.grade[i] = (this.py[j] - this.py[k]) / (l || 1);
    }
    this.length = acc;
    for (let i = 0; i < N; i++) this.curv[i] = curvature(this.px, this.pz, i, N, 3);
    // loop orientation: >0 counter-clockwise when viewed from above (x right, z down) -> inside is on the left
    let area = 0; for (let i = 0; i < N; i++) { const j = (i + 1) % N; area += this.px[i] * this.pz[j] - this.px[j] * this.pz[i]; }
    this.orient = area > 0 ? -1 : 1; // sign of lateral d that points to the inside of the loop
    // spatial grid
    this.cell = 24; this.grid = new Map();
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      const x0 = Math.min(this.px[i], this.px[j]), x1 = Math.max(this.px[i], this.px[j]);
      const z0 = Math.min(this.pz[i], this.pz[j]), z1 = Math.max(this.pz[i], this.pz[j]);
      for (let gx = Math.floor(x0 / this.cell); gx <= Math.floor(x1 / this.cell); gx++)
        for (let gz = Math.floor(z0 / this.cell); gz <= Math.floor(z1 / this.cell); gz++) {
          const key = gx * 100003 + gz; if (!this.grid.has(key)) this.grid.set(key, []); this.grid.get(key).push(i);
        }
    }
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < N; i++) { minX = Math.min(minX, this.px[i]); maxX = Math.max(maxX, this.px[i]); minZ = Math.min(minZ, this.pz[i]); maxZ = Math.max(maxZ, this.pz[i]); }
    this.bounds = { minX, maxX, minZ, maxZ };
    this.center = new THREE.Vector3((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
    this.limit = def.limit; // max |lateral| for car center before wall
    this.flatZones = [];
    this._q = { i: 0, t: 0, s: 0, d: 0, y: 0, tx: 0, tz: 1, dist: 0 };
    this.computeRacingLine();
  }

  // nearest point on centerline. hint = previous sample index (fast local search)
  query(x, z, hint = -1, out = this._q) {
    const N = this.N;
    let best = Infinity, bi = 0, bt = 0;
    const test = (i) => {
      const j = (i + 1) % N;
      const ax = this.px[i], az = this.pz[i], bx = this.px[j] - ax, bz = this.pz[j] - az;
      const l2 = bx * bx + bz * bz || 1;
      let t = ((x - ax) * bx + (z - az) * bz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = x - (ax + bx * t), dz = z - (az + bz * t), d2 = dx * dx + dz * dz;
      if (d2 < best) { best = d2; bi = i; bt = t; }
    };
    if (hint >= 0) {
      for (let k = -12; k <= 12; k++) test((hint + k + N) % N);
    }
    if (hint < 0 || best > 30 * 30) {
      const gx = Math.floor(x / this.cell), gz = Math.floor(z / this.cell);
      let found = false;
      for (let r = 0; r <= 6 && !found; r++) {
        for (let ix = gx - r; ix <= gx + r; ix++) for (let iz = gz - r; iz <= gz + r; iz++) {
          if (Math.max(Math.abs(ix - gx), Math.abs(iz - gz)) !== r) continue;
          const l = this.grid.get(ix * 100003 + iz); if (l) { found = true; for (const i of l) test(i); }
        }
        if (found && r < 6) { // check one more ring for safety
          for (let ix = gx - r - 1; ix <= gx + r + 1; ix++) for (let iz = gz - r - 1; iz <= gz + r + 1; iz++) {
            if (Math.max(Math.abs(ix - gx), Math.abs(iz - gz)) !== r + 1) continue;
            const l = this.grid.get(ix * 100003 + iz); if (l) for (const i of l) test(i);
          }
        }
      }
      if (!found) for (let i = 0; i < N; i++) test(i);
    }
    const i = bi, j = (i + 1) % N;
    const tx = this.tx[i] + (this.tx[j] - this.tx[i]) * bt, tz = this.tz[i] + (this.tz[j] - this.tz[i]) * bt;
    const tl = Math.hypot(tx, tz) || 1;
    out.i = i; out.t = bt;
    out.s = this.s[i] + bt * STEP;
    out.tx = tx / tl; out.tz = tz / tl;
    const cx = this.px[i] + (this.px[j] - this.px[i]) * bt, cz = this.pz[i] + (this.pz[j] - this.pz[i]) * bt;
    // left normal = (tz, -tx)
    out.d = (x - cx) * out.tz + (z - cz) * -out.tx;
    out.y = this.py[i] + (this.py[j] - this.py[i]) * bt;
    out.dist = Math.sqrt(best);
    return out;
  }

  pointAt(i, lateral, out = new THREE.Vector3()) {
    i = ((i % this.N) + this.N) % this.N;
    return out.set(this.px[i] + this.tz[i] * lateral, this.py[i], this.pz[i] - this.tx[i] * lateral);
  }

  // ---------- racing line (min-curvature-ish relaxation) + speed profile ----------
  computeRacingLine() {
    const N = this.N, lim = new Float32Array(N), off = new Float32Array(N);
    for (let i = 0; i < N; i++) lim[i] = Math.max(0, this.limit - 1.6);
    const X = new Float32Array(N), Z = new Float32Array(N);
    for (let it = 0; it < 220; it++) {
      for (let i = 0; i < N; i++) { X[i] = this.px[i] + this.tz[i] * off[i]; Z[i] = this.pz[i] - this.tx[i] * off[i]; }
      for (let i = 0; i < N; i++) {
        const a = (i - 2 + N) % N, b = (i + 2) % N;
        const mx = (X[a] + X[b]) / 2, mz = (Z[a] + Z[b]) / 2;
        const target = (mx - this.px[i]) * this.tz[i] + (mz - this.pz[i]) * -this.tx[i];
        off[i] += (target - off[i]) * 0.5;
        if (off[i] > lim[i]) off[i] = lim[i]; if (off[i] < -lim[i]) off[i] = -lim[i];
      }
    }
    this.rlOff = off;
    this.rlX = new Float32Array(N); this.rlZ = new Float32Array(N);
    for (let i = 0; i < N; i++) { this.rlX[i] = this.px[i] + this.tz[i] * off[i]; this.rlZ[i] = this.pz[i] - this.tx[i] * off[i]; }
    this.rlCurv = new Float32Array(N);
    for (let i = 0; i < N; i++) this.rlCurv[i] = curvature(this.rlX, this.rlZ, i, N, 4);
    // smooth curvature
    const c = this.rlCurv.slice();
    for (let i = 0; i < N; i++) { let s = 0; for (let k = -3; k <= 3; k++) s += Math.abs(c[(i + k + N) % N]); this.rlCurv[i] = s / 7; }
  }

  speedProfile(mu, vmax, accel = 6, decel = 9.5) {
    const N = this.N, v = new Float32Array(N);
    for (let i = 0; i < N; i++) v[i] = Math.min(vmax, Math.sqrt((mu * 9.81) / Math.max(this.rlCurv[i], 1e-4)));
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 0; k < N; k++) { const i = k % N, j = (i + 1) % N; v[j] = Math.min(v[j], Math.sqrt(v[i] * v[i] + 2 * accel * STEP)); }
      for (let k = N * 2; k > 0; k--) { const i = k % N, j = (i - 1 + N) % N; v[j] = Math.min(v[j], Math.sqrt(v[i] * v[i] + 2 * decel * STEP)); }
    }
    return v;
  }

  // ---------- terrain height ----------
  terrainH(x, z) {
    const env = this.def.env;
    const q = this.query(x, z, -1, this._tq || (this._tq = {}));
    const road = q.y;
    const edge = Math.max(0, Math.abs(q.d) - (this.def.width / 2 + 1.5));
    let h;
    if (env === 'city') return -0.05;
    if (env === 'highway' || env === 'metro') return 0;
    if (env === 'touge') {
      const inner = q.d * this.orient > 0;
      const n = (fbm(x * 0.012, z * 0.012) - 0.5) * 18 + (fbm(x * 0.05, z * 0.05) - 0.5) * 3;
      if (inner) h = road + Math.min(edge * 0.75, 90) + n * smooth01(edge / 25);
      else h = Math.max(road - edge * 0.55, -15) + n * smooth01(edge / 30);
    } else {
      const n = (fbm(x * 0.008, z * 0.008) - 0.5) * 30 + (fbm(x * 0.04, z * 0.04) - 0.5) * 1.5;
      h = road + n * smooth01((edge - 40) / 120) + Math.max(0, edge - 220) * 0.12;
    }
    for (const f of this.flatZones) {
      const dd = Math.hypot(x - f.x, z - f.z);
      if (dd < f.r + 12) h = THREE.MathUtils.lerp(f.y, h, smooth01((dd - f.r) / 12));
    }
    // ravines carved under bridges (touge): depth follows a sine along the bridge, zero at the abutments
    if (this.carves) for (const c of this.carves) {
      const ad = Math.abs(q.d); if (ad > 95) continue;
      const k = ((q.i - c.i0) % this.N + this.N) % this.N; if (k > c.len) continue;
      h -= c.depth * Math.pow(Math.sin((Math.PI * k) / c.len), 0.8) * (1 - smooth01((ad - 70) / 25));
    }
    if (edge <= 0) h = Math.min(h, road - 0.25);
    return h;
  }
}

export function smooth01(t) { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); }
function curvature(X, Z, i, N, k) {
  const a = (i - k + N) % N, b = (i + k) % N;
  const ax = X[a], az = Z[a], bx = X[i], bz = Z[i], cx = X[b], cz = Z[b];
  const cross = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const ab = Math.hypot(bx - ax, bz - az), bc = Math.hypot(cx - bx, cz - bz), ca = Math.hypot(ax - cx, az - cz);
  return (2 * cross) / (ab * bc * ca || 1);
}

// =====================================================================================
//  World builder
// =====================================================================================
export async function buildWorld(track, scene, Q, lighting, onProgress = () => {}) {
  const def = track.def, env = def.env, N = track.N;
  const group = new THREE.Group(); group.name = 'world'; scene.add(group);
  const W = def.width, hw = W / 2;
  const R = rng(1234);
  const statics = [];
  if (env === 'highway' || env === 'metro') {
    track.cullables = []; track.cullRange = env === 'metro' ? [220, 320, 620][Q.level] : [350, 500, 1100][Q.level]; CULL = track.cullables;
    if (env === 'metro') { const { buildMetro, metroColliders } = await import('./metro.js'); track.colliders = metroColliders(); await buildMetro(track, group, Q, lighting, onProgress); }
    else { const { buildHighway } = await import('./highway.js'); await buildHighway(track, group, Q, lighting, onProgress); }
    group.traverse((o) => { o.matrixAutoUpdate = false; o.updateMatrix(); });
    group.updateMatrixWorld(true);
    if (track.live) group.add(track.live);
    return group;
  }

  if (env === 'touge') { const { planTouge } = await import('./extras.js'); planTouge(track); }
  const offBridge = track.onBridge ? (i) => !track.onBridge(i) : null;

  // ---------- materials ----------
  const asphaltName = env === 'circuit' ? 'asphalt_track' : 'asphalt_02';
  const roadMat = pbrMaterial(asphaltName, { normalScale: 0.6 });
  roadMat.roughness = 1; roadMat.envMapIntensity = lighting.night ? 0.6 : 0.8;
  if (lighting.night) roadMat.color.set(0x9a9a9a);
  const grassName = 'lawn';
  const groundMat = pbrMaterial(env === 'city' ? 'concrete_pavement' : grassName, { normal: Q.level > 0 });
  if (env === 'touge') groundMat.color.set(0x9aa572);
  const rockMat = pbrMaterial('rock_face_03', { normalScale: 1.2 });
  const concreteMat = pbrMaterial('concrete_wall_008', { normal: Q.level > 0 });
  const sidewalkMat = pbrMaterial('concrete_pavement', { normal: Q.level > 0 });

  // ---------- road surface ----------
  onProgress('Дорога');
  const roadGeo = stripGeometry(track, (i) => [[-hw, 0, 0], [hw, 0, 1]], 6, 6);
  const road = new THREE.Mesh(roadGeo, roadMat); road.receiveShadow = true; road.name = 'road'; group.add(road);

  // shoulders (blend road edge into terrain)
  if (env !== 'city') {
    const sh = stripGeometry(track, () => [[hw, 0, 0], [hw + 3.2, -0.32, 1]], 4, 4, offBridge);
    const sh2 = stripGeometry(track, () => [[-hw - 3.2, -0.32, 0], [-hw, 0, 1]], 4, 4, offBridge);
    const gravel = pbrMaterial('gravel_road', { normal: false });
    const m = new THREE.Mesh(mergeGeometries([sh, sh2]), gravel); m.receiveShadow = true; group.add(m);
  }

  // ---------- markings ----------
  const lineMat = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.65, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const yellowMat = lineMat.clone(); yellowMat.color.set(0xf0b400);
  const lines = [];
  lines.push(stripGeometry(track, () => [[hw - 0.55, 0.012, 0], [hw - 0.35, 0.012, 1]], 1, 1));
  lines.push(stripGeometry(track, () => [[-hw + 0.35, 0.012, 0], [-hw + 0.55, 0.012, 1]], 1, 1));
  group.add(new THREE.Mesh(mergeGeometries(lines), lineMat));
  if (env !== 'circuit') {
    const dash = stripGeometry(track, () => [[-0.12, 0.012, 0], [0.12, 0.012, 1]], 1, 1, (i) => Math.floor(track.s[i] / 6) % 2 === 0);
    group.add(new THREE.Mesh(dash, env === 'touge' ? yellowMat : lineMat));
    if (env === 'city') {
      for (const lane of [-hw / 2, hw / 2]) {
        const d2 = stripGeometry(track, () => [[lane - 0.08, 0.012, 0], [lane + 0.08, 0.012, 1]], 1, 1, (i) => Math.floor(track.s[i] / 6) % 3 === 0);
        group.add(new THREE.Mesh(d2, lineMat));
      }
    }
  }
  // start / finish line (checkered)
  {
    const cv = document.createElement('canvas'); cv.width = 128; cv.height = 16; const g = cv.getContext('2d');
    for (let x = 0; x < 16; x++) for (let y = 0; y < 2; y++) { g.fillStyle = (x + y) % 2 ? '#111' : '#eee'; g.fillRect(x * 8, y * 8, 8, 8); }
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(W, 1.6), new THREE.MeshStandardMaterial({ map: t, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -3 }));
    m.rotation.x = -Math.PI / 2; m.rotation.z = Math.atan2(track.tx[0], track.tz[0]) + Math.PI / 2;
    m.position.set(track.px[0], track.py[0] + 0.02, track.pz[0]); m.receiveShadow = true; group.add(m);
    // grid boxes
    const gb = [];
    for (let k = 1; k <= 12; k++) {
      const i = (N - Math.round((k * 8 + 6) / 2)) % N; const lat = (k % 2 ? 1 : -1) * W * 0.22;
      const p = track.pointAt(i, lat);
      const b = new THREE.PlaneGeometry(2.6, 0.18); b.rotateX(-Math.PI / 2); b.rotateY(Math.atan2(track.tx[i], track.tz[i]) + Math.PI / 2); b.translate(p.x, p.y + 0.013, p.z); gb.push(b);
    }
    group.add(new THREE.Mesh(mergeGeometries(gb), lineMat));
  }

  // ---------- kerbs (circuit + touge corners) ----------
  if (env !== 'city') {
    const cv = document.createElement('canvas'); cv.width = 16; cv.height = 64; const g = cv.getContext('2d');
    g.fillStyle = '#d01818'; g.fillRect(0, 0, 16, 32); g.fillStyle = '#f4f4f4'; g.fillRect(0, 32, 16, 32);
    const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
    const kerbMat = new THREE.MeshStandardMaterial({ map: t, roughness: 0.6 });
    const thr = env === 'circuit' ? 1 / 220 : 1 / 60;
    const on = (i) => { for (let k = -6; k <= 6; k++) if (Math.abs(track.curv[(i + k + N) % N]) > thr) return true; return false; };
    const kw = env === 'circuit' ? 1.3 : 0.6;
    const k1 = stripGeometry(track, () => [[hw - 0.05, 0.02, 0], [hw + kw, 0.06, 1]], 1, 5, on);
    const k2 = stripGeometry(track, () => [[-hw - kw, 0.06, 0], [-hw + 0.05, 0.02, 1]], 1, 5, on);
    const km = new THREE.Mesh(mergeGeometries([k1, k2]), kerbMat); km.receiveShadow = true; group.add(km);
  }

  // ---------- barriers / sidewalks ----------
  onProgress('Ограждения');
  if (env === 'circuit') {
    const wd = def.limit + 1.2;
    const wall = mergeGeometries([
      wallGeometry(track, wd, 1.05, 0.35), wallGeometry(track, -wd, 1.05, 0.35),
    ]);
    const wm = new THREE.Mesh(wall, concreteMat); wm.castShadow = Q.level >= 2; wm.receiveShadow = true; group.add(wm);
    // tecpro-style colored band on wall top
    const bandMat = new THREE.MeshStandardMaterial({ color: 0x1f5fbf, roughness: 0.5 });
    const band = mergeGeometries([wallGeometry(track, wd - 0.18, 0.35, 0.02, 0.62), wallGeometry(track, -wd + 0.18, 0.35, 0.02, 0.62)]);
    group.add(new THREE.Mesh(band, bandMat));
  } else if (env === 'touge') {
    // guardrail on the valley side, rock cut on the mountain side
    const side = -track.orient; // outer
    const gd = side * (def.limit + 1.05); // rail face = where the car side stops (limit + ~1 m)
    const railMat = new THREE.MeshStandardMaterial({ color: 0xc8ccd0, metalness: 0.85, roughness: 0.35 });
    group.add(new THREE.Mesh(wallGeometry(track, gd, 0.32, 0.06, 0.55), railMat));
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.8, 0.12), railMat, Math.ceil(N / 2));
    const m4 = new THREE.Matrix4(); let c = 0;
    for (let i = 0; i < N; i += 2) { const p = track.pointAt(i, gd + side * 0.08); m4.makeTranslation(p.x, p.y + 0.4, p.z); posts.setMatrixAt(c++, m4); }
    posts.count = c; group.add(posts);
    const inner = track.orient * (def.limit + 2.2);
    const rock = rockWallGeometry(track, inner, R, track.offStructures || null);
    const rm = new THREE.Mesh(rock, rockMat); rm.receiveShadow = true; group.add(rm);
    // low wall on inner side too (physical)
    group.add(new THREE.Mesh(wallGeometry(track, track.orient * (def.limit + 1.05), 0.5, 0.4, 0, offBridge), concreteMat));
  } else {
    // city: curbs + sidewalks
    const swW = 5;
    const sw = mergeGeometries([
      stripGeometry(track, () => [[hw, 0.16, 0], [hw + swW, 0.16, 1]], 2.5, 2.5),
      stripGeometry(track, () => [[-hw - swW, 0.16, 0], [-hw, 0.16, 1]], 2.5, 2.5),
    ]);
    const swm = new THREE.Mesh(sw, sidewalkMat); swm.receiveShadow = true; group.add(swm);
    const curb = mergeGeometries([wallGeometry(track, hw + 0.1, 0.17, 0.2, 0), wallGeometry(track, -hw - 0.1, 0.17, 0.2, 0)]);
    group.add(new THREE.Mesh(curb, concreteMat));
  }

  // ---------- terrain ----------
  onProgress('Ландшафт');
  {
    const b = track.bounds, pad = env === 'city' ? 220 : 600;
    const x0 = b.minX - pad, x1 = b.maxX + pad, z0 = b.minZ - pad, z1 = b.maxZ + pad;
    const res = env === 'city' ? 40 : Q.level >= 2 ? 6 : 8;
    const nx = Math.ceil((x1 - x0) / res), nz = Math.ceil((z1 - z0) / res);
    const geo = new THREE.PlaneGeometry(x1 - x0, z1 - z0, nx, nz); geo.rotateX(-Math.PI / 2); geo.translate((x0 + x1) / 2, 0, (z0 + z1) / 2);
    const pos = geo.attributes.position;
    if (env !== 'city') for (let i = 0; i < pos.count; i++) pos.setY(i, track.terrainH(pos.getX(i), pos.getZ(i)));
    else for (let i = 0; i < pos.count; i++) pos.setY(i, -0.05);
    geo.computeVertexNormals();
    const tScale = env === 'circuit' ? 3.5 : env === 'touge' ? 5 : 6;
    const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i) / tScale, pos.getZ(i) / tScale);
    let mat = groundMat;
    if (env === 'touge') mat = terrainBlendMaterial(groundMat, rockMat);
    const t = new THREE.Mesh(geo, mat); t.receiveShadow = true; t.name = 'terrain'; group.add(t);
    track.terrainMesh = t;
  }

  // ---------- scenery ----------
  onProgress('Окружение');
  track.cullables = []; track.cullRange = [220, 320, 600][Q.level]; CULL = track.cullables;
  const veg = await fetchJSON('assets/veg/veg.json');
  const night = lighting.night;
  if (env === 'circuit') await sceneryCircuit(track, group, Q, R, veg, concreteMat);
  if (env === 'touge') await sceneryTouge(track, group, Q, R, veg);
  if (env === 'city') await sceneryCity(track, group, Q, R, veg, night);
  onProgress('Зрители и жизнь');
  { const { dressTrack } = await import('./dress.js'); await dressTrack(track, group, Q, R, night); }
  { const { addExtras } = await import('./extras.js'); await addExtras(track, group, Q, R, lighting); }

  // freeze static matrices
  group.traverse((o) => { o.matrixAutoUpdate = false; o.updateMatrix(); });
  group.updateMatrixWorld(true);
  if (track.live) group.add(track.live);
  return group;
}

// strip along the track. cols(i) -> [[lateral, yOffset, u], ...]
export function stripGeometry(track, cols, uScale = 6, vScale = 6, filter = null) {
  const N = track.N; const pos = [], uv = [], idx = [];
  let vi = 0, prevOn = false;
  for (let k = 0; k <= N; k++) {
    const i = k % N;
    const on = !filter || filter(i);
    if (!on) { prevOn = false; continue; }
    const cs = cols(i);
    let acc = 0;
    for (let c = 0; c < cs.length; c++) {
      const lat = cs[c][0];
      if (c > 0) acc += Math.hypot(cs[c][0] - cs[c - 1][0], cs[c][1] - cs[c - 1][1]);
      pos.push(track.px[i] + track.tz[i] * lat, track.py[i] + cs[c][1], track.pz[i] - track.tx[i] * lat);
      uv.push((cs[0][0] + acc) / uScale, (k === N ? track.length : track.s[i]) / vScale);
    }
    if (prevOn) {
      const n = cs.length;
      for (let c = 0; c < n - 1; c++) { const a = vi - n + c, b = vi + c; idx.push(a, b, a + 1, a + 1, b, b + 1); }
    }
    vi += cs.length; prevOn = true;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

// vertical wall following the track at lateral offset `lat`
export function wallGeometry(track, lat, h, thick, base = 0, filter = null) {
  const s = Math.sign(lat) || 1, a = lat, b = lat + s * thick;
  const cols = s > 0 ? [[a, base, 0], [a, base + h, 0.33], [b, base + h, 0.66], [b, base, 1]] : [[b, base, 0], [b, base + h, 0.33], [a, base + h, 0.66], [a, base, 1]];
  return stripGeometry(track, () => cols, 3, 3, filter);
}

function rockWallGeometry(track, lat, R, filter = null) {
  const s = Math.sign(lat);
  const cols = [];
  return stripGeometry(track, (i) => {
    const h = 5 + 6 * vnoise(track.s[i] * 0.03, 3.1);
    const j = (k) => (vnoise(track.s[i] * 0.2, k) - 0.5) * 1.2;
    const c = [[lat, -0.3, 0], [lat + s * (0.6 + j(1)), h * 0.35, 0.3], [lat + s * (1.4 + j(2)), h * 0.7, 0.6], [lat + s * (2.6 + j(3)), h, 1]];
    return s > 0 ? c : c.reverse().map((x, k) => [x[0], x[1], k / 3]);
  }, 5, 5, filter);
}

function terrainBlendMaterial(grass, rock) {
  // slope-based blend grass -> rock
  const m = grass.clone();
  m.onBeforeCompile = (sh) => {
    sh.uniforms.rockMap = { value: rock.map };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vSlope;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSlope = 1.0 - normal.y;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D rockMap; varying float vSlope;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec4 rc = texture2D(rockMap, vMapUv * 0.5);
        float k = smoothstep(0.28, 0.5, vSlope);
        diffuseColor.rgb = mix(diffuseColor.rgb, rc.rgb, k);`);
  };
  return m;
}

// ---------- vegetation impostors (crossed quads, baked from Poly Haven photogrammetry) ----------
const vegMatCache = new Map();
export async function vegMaterial(file) {
  if (vegMatCache.has(file)) return vegMatCache.get(file);
  const load = (u) => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = assetURL(u); });
  const [a, b] = await Promise.all([load(`assets/veg/${file}_0.webp`), load(`assets/veg/${file}_1.webp`)]);
  const cv = document.createElement('canvas'); cv.width = a.width * 2; cv.height = a.height;
  const g = cv.getContext('2d'); g.drawImage(a, 0, 0); g.drawImage(b, a.width, 0);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  const m = new THREE.MeshLambertMaterial({ map: t, alphaTest: 0.45, side: THREE.FrontSide });
  // the baked impostor atlases are very dark (linear albedo: grass 0.027, jacaranda 0.032, bush 0.014, pine 0.007 = pure
  // black); real foliage reflects roughly 0.06-0.12, so each species gets its own gain
  const GAIN = { pine_tree_01: [9, 10, 8], fir_tree_01: [1.7, 1.75, 1.5], grass_medium_01: [3.5, 3.7, 3.2], island_tree_01: [1.7, 1.75, 1.5],
    jacaranda_tree: [3, 3.1, 2.8], tree_small_02: [1.7, 1.75, 1.5], wild_rooibos_bush: [6, 6, 5.5] };
  const gn = GAIN[file.replace(/_v\d+$/, '')] || [1.5, 1.55, 1.35];
  m.color.setRGB(gn[0], gn[1], gn[2]);
  // crossed quads carry a fixed "up" normal; with DoubleSide three.js flips it on back faces, so half of every
  // crown was lit from below (near black silhouettes). Keep the normal as authored on both sides.
  // Transparent texels of the atlas are black, so mip-mapping (every distant crown, every tuft of grass) blends black
  // into the colour and the foliage turns into dark specks. Dividing by alpha un-premultiplies the filtered texel.
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n\tnormal = normalize( vNormal );')
      .replace('#include <map_fragment>', `#ifdef USE_MAP
\tvec4 sampledDiffuseColor = texture2D( map, vMapUv );
\tsampledDiffuseColor.rgb = min( sampledDiffuseColor.rgb / max( sampledDiffuseColor.a, 0.3 ), vec3( 1.0 ) );
\tdiffuseColor *= sampledDiffuseColor;
#endif`);
  };
  m.customProgramCacheKey = () => 'veg-upnormal-unpremul';
  const dm = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: t, alphaTest: 0.45, side: THREE.FrontSide });
  m.userData.keep = dm.userData.keep = t.userData.keep = true;
  const r = { m, dm }; vegMatCache.set(file, r); return r;
}
export function crossGeometry(w, h) {
  const a = new THREE.PlaneGeometry(w, h); a.translate(0, h / 2, 0);
  const b = a.clone(); b.rotateY(Math.PI / 2);
  // atlas: view0 on left half, view1 on right half
  const ua = a.attributes.uv, ub = b.attributes.uv;
  for (let i = 0; i < ua.count; i++) { ua.setX(i, ua.getX(i) * 0.5); ub.setX(i, 0.5 + ub.getX(i) * 0.5); }
  const g = mergeGeometries([a, b]);
  const n = g.attributes.normal; for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
  // explicit back faces (reversed winding, same up-normal): with side: DoubleSide three flips the normal of
  // back-facing pixels to point down, so every quad seen from behind rendered pitch-black
  const idx = Array.from(g.index.array), back = [];
  for (let i = 0; i < idx.length; i += 3) back.push(idx[i], idx[i + 2], idx[i + 1]);
  g.setIndex([...idx, ...back]);
  return g;
}
export async function scatterVeg(group, Q, list, positions, castShadow) {
  // list: [{file,w,h}], positions: [{x,y,z,s,v}]
  const byV = new Map();
  // chunk by variant + 150 m cell so frustum/distance culling works
  const CELL = 320;
  for (const p of positions) { const k = p.v + ':' + Math.floor(p.x / CELL) + ',' + Math.floor(p.z / CELL); if (!byV.has(k)) byV.set(k, []); byV.get(k).push(p); }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const geos = new Map();
  for (const [key, arr] of byV) {
    const v = arr[0].v;
    const info = list[v]; const { m, dm } = await vegMaterial(info.file);
    if (!geos.has(v)) geos.set(v, crossGeometry(info.w, info.h));
    const im = new THREE.InstancedMesh(geos.get(v), m, arr.length);
    // p.r is optional (city/highway lists have none): without it the matrix was NaN and the tree invisible,
    // while its trunk collider still stopped cars ("invisible walls")
    arr.forEach((p, k) => { q.setFromAxisAngle(up, p.r ?? ((p.x * 12.9898 + p.z * 78.233) % 6.2832)); sc.setScalar(p.s); ps.set(p.x, p.y - 0.1, p.z); m4.compose(ps, q, sc); im.setMatrixAt(k, m4); });
    im.castShadow = castShadow && Q.level >= 2; im.customDepthMaterial = dm; im.receiveShadow = false;
    im.computeBoundingSphere(); im.frustumCulled = true;
    if (CULL) CULL.push(im);
    group.add(im);
  }
}
let CULL = null;
export function setCull(a) { CULL = a; }
export function scatterAround(track, R, count, dMin, dMax, opts = {}) {
  const out = []; const N = track.N; let tries = 0;
  while (out.length < count && tries < count * 12) {
    tries++;
    const i = Math.floor(R() * N);
    let side = R() < 0.5 ? -1 : 1;
    if (opts.side) side = opts.side;
    const lat = side * (track.def.width / 2 + dMin + Math.pow(R(), opts.pow || 1.6) * (dMax - dMin));
    const x = track.px[i] + track.tz[i] * lat + (R() - 0.5) * 4, z = track.pz[i] - track.tx[i] * lat + (R() - 0.5) * 4;
    const q = track.query(x, z, -1, {});
    if (Math.abs(q.d) < track.def.width / 2 + dMin) continue;
    if (opts.reject && opts.reject(x, z, q)) continue;
    out.push({ x, z, y: track.terrainH(x, z), q });
  }
  return out;
}
export const VEGSETS = {
  circuit: { trees: ['island_tree_01', 'jacaranda_tree', 'tree_small_02'], grass: 'grass_medium_01' },
  touge: { trees: ['pine_tree_01', 'fir_tree_01'], bush: 'wild_rooibos_bush', grass: 'grass_medium_01' },
  city: { trees: ['tree_small_02', 'island_tree_01'] },
};
export function vegList(veg, names) { const l = []; for (const n of names) for (const v of veg[n] || []) l.push(v); return l; }

// ---------- circuit scenery ----------
async function sceneryCircuit(track, group, Q, R, veg, concreteMat) {
  const set = VEGSETS.circuit;
  const trees = vegList(veg, set.trees);
  const nT = [250, 550, 1000][Q.level];
  const tp = scatterAround(track, R, nT, 22, 260).map((p) => ({ ...p, v: Math.floor(R() * trees.length), s: 0.7 + R() * 0.6, r: R() * 6.28 }));
  // keep tall jacarandas sane
  tp.forEach((p) => { if (trees[p.v].height > 15) p.s *= 0.55; });
  await scatterVeg(group, Q, trees, tp, true);
  if (Q.level >= 1) {
    const bl = vegList(veg, [set.grass]);
    const bp = scatterAround(track, R, [0, 900, 2200][Q.level], 3.5, 18, { pow: 1.2 }).map((p) => ({ ...p, v: Math.floor(R() * bl.length), s: 1.4 + R() * 1.4, r: R() * 6.28 }));
    await scatterVeg(group, Q, bl, bp, false);
  }
  // grandstands + pit building along the start straight (left side)
  const N = track.N, lat = track.def.limit + 6;
  const standMat = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.85 });
  const seatMat = new THREE.MeshStandardMaterial({ color: 0x2c5aa0, roughness: 0.6 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xe8e8e8, roughness: 0.4, metalness: 0.3 });
  const gs = [], ss = [], rs = [];
  for (let k = -60; k <= 20; k += 28) {
    const i = (k + N) % N; const p = track.pointAt(i, track.orient > 0 ? -lat - 8 : lat + 8);
    const yaw = Math.atan2(track.tx[i], track.tz[i]);
    const side = track.orient > 0 ? -1 : 1;
    for (let r = 0; r < 8; r++) {
      const b = new THREE.BoxGeometry(0.9, 0.5 + r * 0.55, 26); b.translate(side * (r * 0.9), (0.5 + r * 0.55) / 2, 0);
      b.rotateY(yaw); b.translate(p.x, p.y, p.z); gs.push(b);
      const s = new THREE.BoxGeometry(0.5, 0.45, 25.6); s.translate(side * (r * 0.9 - 0.1), 0.5 + r * 0.55 + 0.2, 0); s.rotateY(yaw); s.translate(p.x, p.y, p.z); ss.push(s);
    }
    const roof = new THREE.BoxGeometry(9, 0.25, 27); roof.rotateZ(side * 0.12); roof.translate(side * 3.4, 7.6, 0); roof.rotateY(yaw); roof.translate(p.x, p.y, p.z); rs.push(roof);
  }
  const addM = (gArr, m) => { const me = new THREE.Mesh(mergeGeometries(gArr), m); me.castShadow = Q.level >= 1; me.receiveShadow = true; group.add(me); };
  addM(gs, standMat); addM(ss, seatMat); addM(rs, roofMat);
  // pit building on the other side
  {
    const side = track.orient > 0 ? 1 : -1;
    const i = (N - 10) % N; const p = track.pointAt(i, side * (lat + 10)); const yaw = Math.atan2(track.tx[i], track.tz[i]);
    const b = new THREE.BoxGeometry(14, 7, 90); b.translate(0, 3.5, 0); b.rotateY(yaw); b.translate(p.x, p.y, p.z);
    const glass = new THREE.BoxGeometry(14.2, 2.2, 88); glass.translate(0, 5, 0); glass.rotateY(yaw); glass.translate(p.x, p.y, p.z);
    const me = new THREE.Mesh(b, concreteMat); me.castShadow = true; me.receiveShadow = true; group.add(me);
    group.add(new THREE.Mesh(glass, new THREE.MeshStandardMaterial({ color: 0x223344, metalness: 0.9, roughness: 0.08 })));
  }
  // start gantry
  {
    const i = 0, yaw = Math.atan2(track.tx[i], track.tz[i]), w = track.def.limit * 2 + 3;
    const parts = [];
    const beam = new THREE.BoxGeometry(w, 1.4, 1.0); beam.translate(0, 6.5, 0); parts.push(beam);
    for (const sx of [-1, 1]) { const c = new THREE.BoxGeometry(0.6, 7.2, 0.6); c.translate(sx * w / 2, 3.6, 0); parts.push(c); }
    const g = mergeGeometries(parts); g.rotateY(yaw); g.translate(track.px[0], track.py[0], track.pz[0]);
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x1a1d22, metalness: 0.6, roughness: 0.4 })); m.castShadow = true; group.add(m);
    track.gantry = { yaw, pos: new THREE.Vector3(track.px[0], track.py[0] + 6.5, track.pz[0]), w };
  }
  // ad boards on walls
  adBoards(track, group, track.def.limit + 1.55, Q);
}

function adBoards(track, group, lat, Q) {
  const texts = [['APEX', '#e10600'], ['CORSA', '#111'], ['TURBO', '#0b5cd6'], ['NITRO', '#e8a400'], ['GRIP', '#159a3c'], ['SPEED', '#7b2cbf']];
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 128; const g = cv.getContext('2d');
  texts.forEach(([t, c], k) => { const x = (k % 6) * 170; g.fillStyle = c; g.fillRect(x, 0, 170, 128); g.fillStyle = '#fff'; g.font = 'bold 54px Arial'; g.textAlign = 'center'; g.fillText(t, x + 85, 84); });
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.wrapS = THREE.RepeatWrapping;
  const geo = stripGeometry(track, () => [[lat, 0.1, 0], [lat, 1.0, 1]], 1, 30, (i) => Math.abs(track.curv[i]) < 1 / 300);
  // remap uv so u runs along track
  const uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) { const v = uv.getY(i), u = uv.getX(i); uv.setXY(i, v, (u - lat) / 0.9); }
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1 }));
  group.add(m);
}

// ---------- touge scenery ----------
async function sceneryTouge(track, group, Q, R, veg) {
  const set = VEGSETS.touge;
  const trees = vegList(veg, set.trees);
  const outer = -track.orient;
  const nT = [700, 1400, 2400][Q.level];
  const tp = scatterAround(track, R, nT, 6, 200, { pow: 1.3 }).map((p) => ({ ...p, v: Math.floor(R() * trees.length), s: 0.6 + R() * 0.5, r: R() * 6.28 }));
  tp.forEach((p) => { p.s *= 0.8; });
  await scatterVeg(group, Q, trees, tp, true);
  if (Q.level >= 1) {
    const bl = vegList(veg, [set.grass]);
    const bp = scatterAround(track, R, [0, 700, 1800][Q.level], 3, 14, { side: outer, pow: 1.1 }).map((p) => ({ ...p, v: Math.floor(R() * bl.length), s: 1.3 + R() * 1.5, r: R() * 6.28 }));
    await scatterVeg(group, Q, bl, bp, false);
  }
  // Japanese house + gas station near the summit start
  const props = [['assets/props/jp_house.glb', 0.12, 26], ['assets/props/gas_station.glb', 0.5, 24]];
  for (const [path, frac, off] of props) {
    const i = Math.floor(track.N * frac);
    const lat = outer * (track.def.width / 2 + off);
    const p = track.pointAt(i, lat);
    const yaw = Math.atan2(track.tx[i], track.tz[i]) + (outer > 0 ? Math.PI / 2 : -Math.PI / 2);
    track.flatZones.push({ x: p.x, z: p.z, r: 18, y: p.y - 0.2 });
    const g = await loadGLTF(path); const o = g.scene.clone(); o.userData.shared = true; o.position.set(p.x, p.y - 0.2, p.z); o.rotation.y = yaw;
    o.traverse((m) => { if (m.isMesh) { m.castShadow = Q.level >= 1; m.receiveShadow = true; } });
    group.add(o);
  }
  // rebuild terrain heights around flat zones
  if (track.terrainMesh) {
    const pos = track.terrainMesh.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      if (track.flatZones.some((f) => Math.hypot(x - f.x, z - f.z) < f.r + 14)) pos.setY(i, track.terrainH(x, z));
    }
    pos.needsUpdate = true; track.terrainMesh.geometry.computeVertexNormals();
  }
}

// ---------- city scenery ----------
async function sceneryCity(track, group, Q, R, veg, night) {
  const N = track.N, hw = track.def.width / 2;
  const sw = 5;
  const clearOf = (x, z, need) => { const q = track.query(x, z, -1, {}); return Math.abs(q.d) >= need; };
  const pieces = (sc) => { let n = sc; while (n.children.length === 1 && !n.children[0].isMesh) n = n.children[0]; return n.children.length > 1 ? n.children : [n]; };
  const shops = (await loadGLTF('assets/props/shops.glb')).scene;
  const towerA = (await loadGLTF('assets/props/tower_a.glb')).scene;
  const towerB = (await loadGLTF('assets/props/tower_b.glb')).scene;
  const bgPieces = pieces((await loadGLTF('assets/props/bg_buildings.glb')).scene);
  const neonPieces = pieces((await loadGLTF('assets/props/neon.glb')).scene);
  const lists = new Map(); // proto -> [{x,y,z,ry,s}]
  const put = (proto, x, y, z, ry, s = 1) => { if (!lists.has(proto)) lists.set(proto, []); lists.get(proto).push({ x, y, z, ry, s }); };
  const shopDepth = 6.3, shopLen = 24;
  const placed = [];
  const free = (x, z, r) => placed.every((p) => Math.hypot(p.x - x, p.z - z) > p.r + r);
  for (const side of [-1, 1]) {
    for (let s = 10; s < track.length - 10; s += shopLen + 2) {
      const i = Math.floor(s / 2) % N;
      if (Math.abs(track.curv[i]) > 1 / 60) continue;
      const lat = side * (hw + sw + shopDepth / 2 + 0.3);
      const p = track.pointAt(i, lat);
      if (!clearOf(p.x, p.z, hw + sw + 1)) continue;
      if (!free(p.x, p.z, 11)) continue;
      const ok = [-1, 1].every((e) => clearOf(p.x + track.tx[i] * e * 12, p.z + track.tz[i] * e * 12, hw + sw));
      if (!ok) continue;
      put(shops, p.x, 0.16, p.z, Math.atan2(track.tx[i], track.tz[i]) + (side > 0 ? -Math.PI / 2 : Math.PI / 2) + SHOP_YAW);
      placed.push({ x: p.x, z: p.z, r: 12 });
      for (let k = 0; k < 2; k++) {
        const along = (k ? 1 : -1) * (4 + R() * 6);
        const np = track.pointAt(i, side * (hw + sw + 0.4)); np.x += track.tx[i] * along; np.z += track.tz[i] * along;
        put(neonPieces[Math.floor(R() * neonPieces.length)], np.x, 5.2 + R() * 1.5, np.z, Math.atan2(track.tx[i], track.tz[i]) + Math.PI / 2, 0.7);
      }
    }
  }
  // towers + background blocks behind the shops
  let count = 0;
  for (let tries = 0; tries < 1200 && count < [45, 75, 110][Q.level]; tries++) {
    const i = Math.floor(R() * N), side = R() < 0.5 ? -1 : 1;
    const big = R() < 0.3;
    const r = big ? 34 : 16;
    const lat = side * (hw + sw + 12 + r + R() * 90);
    const p = track.pointAt(i, lat);
    if (!clearOf(p.x, p.z, hw + sw + r + 3) || !free(p.x, p.z, r)) continue;
    const ry = Math.atan2(track.tx[i], track.tz[i]) + Math.round(R() * 4) * Math.PI / 2;
    if (big) put(R() < 0.5 ? towerA : towerB, p.x, 0, p.z, ry, 0.42 + R() * 0.25);
    else put(bgPieces[Math.floor(R() * bgPieces.length)], p.x, 0, p.z, ry, 0.45 + R() * 0.55);
    placed.push({ x: p.x, z: p.z, r }); count++;
  }
  const litCache = new Map();
  const bgMatFor = (m) => {
    if (night && m.map) {
      if (!litCache.has(m)) { const n = m.clone(); n.emissiveMap = m.map; n.emissive = new THREE.Color(0xffc98a); n.emissiveIntensity = 0.5; litCache.set(m, n); }
      return litCache.get(m);
    }
    return m;
  };
  // 1) Shops: pack all 31 unit-UV textures into ONE crisp atlas -> 1 draw call per cell (was 31!), tight LOD range
  const shopArr = lists.get(shops);
  if (shopArr && shopArr.length) {
    const shopMesh = buildShopAtlas(shops, night, Q);
    const shopProxy = new THREE.MeshStandardMaterial({ color: 0x6f675e, roughness: 0.85, emissive: night ? 0x4a3420 : 0x000000 });
    instanceProto(group, shopMesh, shopArr, {
      cast: Q.level >= 2, cull: track.cullables, cell: 75, owned: true,
      lod: { range: [60, 85, 165][Q.level], material: shopProxy },
    });
  }
  // 2) Towers: merge all towerA + towerB into 1 glass facade mesh per cell
  const towerEntries = [];
  for (const tp2 of [towerA, towerB]) { const a = lists.get(tp2); if (a && a.length) towerEntries.push({ proto: tp2, list: a }); }
  if (towerEntries.length) {
    const gMat = facadeMaterial('glass', night, true);
    batchProtos(group, towerEntries, { cell: 200, cull: track.cullables, matFor: () => gMat, cast: Q.level >= 2, seed: true, needUv: false });
  }
  // 3) Background buildings: 19 pieces sharing only 2 materials -> batch into ~4-6 static meshes total
  const bgEntries = [];
  for (const bp of bgPieces) { const a = lists.get(bp); if (a && a.length) bgEntries.push({ proto: bp, list: a }); }
  if (bgEntries.length) {
    batchProtos(group, bgEntries, { cell: 220, cull: track.cullables, matFor: bgMatFor, cast: Q.level >= 2 });
  }
  // 4) Neon signs: pack all 18 sign textures into 1 atlas -> 1 draw call for the entire city!
  const neonEntries = [];
  for (const np of neonPieces) { const a = lists.get(np); if (a && a.length) neonEntries.push({ proto: np, list: a }); }
  if (neonEntries.length) buildNeonBatch(group, neonEntries, night);
  // street lamps
  const lampGeo = (() => {
    const pole = new THREE.CylinderGeometry(0.09, 0.13, 8, 8); pole.translate(0, 4, 0);
    const arm = new THREE.BoxGeometry(0.12, 0.12, 2.4); arm.translate(0, 7.9, -1.1);
    return mergeGeometries([pole.toNonIndexed(), arm.toNonIndexed()]);
  })();
  const headGeo = new THREE.BoxGeometry(0.4, 0.14, 0.9); headGeo.translate(0, 7.8, -2.1);
  const lampMat = new THREE.MeshStandardMaterial({ color: 0x30343a, metalness: 0.7, roughness: 0.4 });
  const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: night ? 0xffd9a0 : 0x000000, emissiveIntensity: 3 });
  const lamps = []; for (let i = 0; i < N; i += 16) for (const side of [-1, 1]) {
    const p = track.pointAt(i, side * (hw + 1.6)); if (!clearOf(p.x, p.z, hw + 1.3)) continue; // behind the kerb fence, out of the car's reach
    lamps.push({ p, yaw: Math.atan2(track.tx[i], track.tz[i]) + (side > 0 ? -Math.PI / 2 : Math.PI / 2) });
  }
  const im1 = new THREE.InstancedMesh(lampGeo, lampMat, lamps.length), im2 = new THREE.InstancedMesh(headGeo, headMat, lamps.length);
  const m4 = new THREE.Matrix4(), qq = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1);
  lamps.forEach((l, k) => { qq.setFromAxisAngle(new THREE.Vector3(0, 1, 0), l.yaw); m4.compose(new THREE.Vector3(l.p.x, 0.16, l.p.z), qq, one); im1.setMatrixAt(k, m4); im2.setMatrixAt(k, m4); });
  im1.castShadow = Q.level >= 2; group.add(im1, im2);
  // fake light pools on the road at night (additive decals, no real lights = cheap)
  if (night) {
    const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d');
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(255,214,150,0.55)'); gr.addColorStop(1, 'rgba(255,214,150,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(cv);
    const pm = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4 });
    const pg = new THREE.PlaneGeometry(13, 13); pg.rotateX(-Math.PI / 2);
    const pools = new THREE.InstancedMesh(pg, pm, lamps.length);
    lamps.forEach((l, k) => { const dx = Math.sin(l.yaw) * -2.1, dz = Math.cos(l.yaw) * -2.1; m4.makeTranslation(l.p.x + dx, 0.03, l.p.z + dz); pools.setMatrixAt(k, m4); });
    group.add(pools);
  }
  // a few trees on sidewalks
  const trees = vegList(veg, VEGSETS.city.trees);
  const tp = [];
  for (let i = 8; i < N; i += 11) for (const side of [-1, 1]) {
    if (R() < 0.45) continue;
    const p = track.pointAt(i, side * (hw + sw - 1.2)); if (!clearOf(p.x, p.z, hw + 2)) continue;
    tp.push({ x: p.x, y: 0.16, z: p.z, v: Math.floor(R() * trees.length), s: 0.75 + R() * 0.3, r: R() * 6.28 });
  }
  await scatterVeg(group, Q, trees, tp, true);
}
const SHOP_YAW = 0; // shop pack facade faces +Z after export

// Normalizes a BufferGeometry (handles quantized int16/int8 attributes, transforms by mat4, ensures Uint32 index)
// so heterogeneous GLB submeshes can be merged safely into one draw call.
export function normGeo(src, mat4 = null, { needUv = true, color = null, seed = null, uvRect = null } = {}) {
  const g = new THREE.BufferGeometry();
  const sp = src.attributes.position, n = sp.count;
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { pos[i * 3] = sp.getX(i); pos[i * 3 + 1] = sp.getY(i); pos[i * 3 + 2] = sp.getZ(i); }
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  if (src.attributes.normal) {
    const sn = src.attributes.normal, nrm = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { nrm[i * 3] = sn.getX(i); nrm[i * 3 + 1] = sn.getY(i); nrm[i * 3 + 2] = sn.getZ(i); }
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  }
  if (needUv) {
    const uv = new Float32Array(n * 2);
    const su = src.attributes.uv;
    if (su) {
      if (uvRect) {
        const [u0, v0, us, vs] = uvRect;
        for (let i = 0; i < n; i++) {
          const u = Math.max(0, Math.min(1, su.getX(i))), v = Math.max(0, Math.min(1, su.getY(i)));
          uv[i * 2] = u0 + u * us; uv[i * 2 + 1] = v0 + v * vs;
        }
      } else {
        for (let i = 0; i < n; i++) { uv[i * 2] = su.getX(i); uv[i * 2 + 1] = su.getY(i); }
      }
    }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  }
  if (color) {
    const ca = new Float32Array(n * 3), r = color.r, gr = color.g, b = color.b;
    for (let i = 0; i < n; i++) { ca[i * 3] = r; ca[i * 3 + 1] = gr; ca[i * 3 + 2] = b; }
    g.setAttribute('color', new THREE.BufferAttribute(ca, 3));
  }
  if (seed !== null) {
    const sa = new Float32Array(n); sa.fill(seed);
    g.setAttribute('aSeed', new THREE.BufferAttribute(sa, 1));
  }
  if (src.index) {
    const si = src.index, idx = new Uint32Array(si.count);
    for (let i = 0; i < si.count; i++) idx[i] = si.getX(i);
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  } else {
    const idx = new Uint32Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  if (mat4) {
    g.applyMatrix4(mat4);
    if (mat4.determinant() < 0) {
      const a = g.index.array;
      for (let i = 0; i < a.length; i += 3) { const t = a[i]; a[i] = a[i + 2]; a[i + 2] = t; }
    }
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

// Packs all textured submeshes of a unit-UV prop (shops.glb) into one CanvasTexture atlas -> 1 draw call per cell.
function buildShopAtlas(proto, night, Q) {
  proto.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(proto.matrixWorld).invert();
  const parts = [];
  proto.traverse((m) => m.isMesh && parts.push({ m, rel: new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld) }));
  const n = parts.length;
  const cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
  const size = Q.level >= 2 ? 2048 : 1024;
  const cw = Math.floor(size / cols), ch = Math.floor(size / rows), pad = 2;
  const cv = document.createElement('canvas'); cv.width = cols * cw; cv.height = rows * ch;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#555'; ctx.fillRect(0, 0, cv.width, cv.height);
  const geos = [];
  parts.forEach(({ m, rel }, idx) => {
    const col = idx % cols, row = Math.floor(idx / cols);
    const x0 = col * cw, y0 = row * ch;
    const img = m.material?.map?.image;
    if (img && img.width) {
      ctx.drawImage(img, x0, y0, cw, ch);
      ctx.drawImage(img, x0 + pad, y0 + pad, cw - pad * 2, ch - pad * 2);
    } else {
      const c = m.material?.color;
      ctx.fillStyle = c ? '#' + c.getHexString() : '#888';
      ctx.fillRect(x0, y0, cw, ch);
    }
    const u0 = (x0 + pad) / cv.width, v0 = (y0 + pad) / cv.height;
    const us = (cw - pad * 2) / cv.width, vs = (ch - pad * 2) / cv.height;
    const tint = m.material?.color || new THREE.Color(1, 1, 1);
    geos.push(normGeo(m.geometry, rel, { needUv: true, color: tint, uvRect: [u0, v0, us, vs] }));
  });
  const tex = new THREE.CanvasTexture(cv);
  tex.flipY = false; tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = maxAniso;
  const mat = new THREE.MeshStandardMaterial({
    map: tex, vertexColors: true, roughness: 0.85, metalness: 0.05,
    emissive: night ? new THREE.Color(0xffd9b0) : new THREE.Color(0x000000),
    emissiveMap: night ? tex : null, emissiveIntensity: night ? 0.3 : 0,
  });
  const merged = mergeGeometries(geos, false);
  geos.forEach((g) => g.dispose());
  return new THREE.Mesh(merged, mat);
}

// Packs all neon sign pieces into one atlas and merges every placed sign into ONE draw call.
function buildNeonBatch(group, entries, night) {
  const n = entries.length;
  const cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
  const cw = 128, ch = 128, pad = 2;
  const cv = document.createElement('canvas'); cv.width = cols * cw; cv.height = rows * ch;
  const ctx = cv.getContext('2d');
  const geos = [];
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), ps = new THREE.Vector3(), sc = new THREE.Vector3(), wm = new THREE.Matrix4();
  entries.forEach(({ proto, list }, idx) => {
    proto.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(proto.matrixWorld).invert();
    const parts = []; proto.traverse((m) => m.isMesh && parts.push({ m, rel: new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld) }));
    if (!parts.length) return;
    const col = idx % cols, row = Math.floor(idx / cols);
    const x0 = col * cw, y0 = row * ch;
    const srcM = parts[0].m.material;
    const img = (srcM.emissiveMap || srcM.map)?.image;
    if (img && img.width) ctx.drawImage(img, x0 + pad, y0 + pad, cw - pad * 2, ch - pad * 2);
    const uvRect = [(x0 + pad) / cv.width, (y0 + pad) / cv.height, (cw - pad * 2) / cv.width, (ch - pad * 2) / cv.height];
    for (const t of list) {
      q.setFromAxisAngle(up, t.ry || 0); m4.compose(ps.set(t.x, t.y || 0, t.z), q, sc.setScalar(t.s || 1));
      for (const { m, rel } of parts) { wm.multiplyMatrices(m4, rel); geos.push(normGeo(m.geometry, wm, { needUv: true, uvRect })); }
    }
  });
  if (!geos.length) return;
  const tex = new THREE.CanvasTexture(cv); tex.flipY = false; tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: true });
  mat.color.setScalar(night ? 1.6 : 0.6);
  const merged = mergeGeometries(geos, false); geos.forEach((g) => g.dispose());
  const mesh = new THREE.Mesh(merged, mat);
  mesh.frustumCulled = false;
  group.add(mesh);
}

// Batches multiple static prototypes sharing materials into ONE static Mesh per (cell, material).
// Supports per-instance facade shader seeds (aSeed) and untextured vertex-color baking.
const sharedVcolMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.12 });
sharedVcolMat.userData.keep = true;

export function batchProtos(group, entries, { cell = 220, cull = null, matFor = (m) => m, cast = false, seed = false, needUv = true, vertexColor = false, cullR = undefined } = {}) {
  const buckets = new Map(); // cellKey -> Map<mat, BufferGeometry[]>
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), ps = new THREE.Vector3(), sc = new THREE.Vector3(), wm = new THREE.Matrix4();
  for (const entry of entries) {
    const { proto, list } = entry;
    if (!list || !list.length) continue;
    proto.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(proto.matrixWorld).invert();
    const parts = []; proto.traverse((m) => m.isMesh && parts.push({ m, rel: new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld) }));
    if (!parts.length) continue;
    for (const t of list) {
      const ck = Math.floor(t.x / cell) + ',' + Math.floor(t.z / cell);
      let byMat = buckets.get(ck); if (!byMat) { byMat = new Map(); buckets.set(ck, byMat); }
      q.setFromAxisAngle(up, t.ry || 0); m4.compose(ps.set(t.x, t.y || 0, t.z), q, sc.setScalar(t.s || 1));
      const sd = seed ? ((Math.sin(t.x * 12.9898 + t.z * 78.233) * 43758.5453) % 1 + 1) % 1 : null;
      for (const { m, rel } of parts) {
        let outMat = matFor(m.material, entry);
        let col = null, uv = needUv;
        if (vertexColor && !outMat.map && !outMat.emissiveMap) {
          col = outMat.color || new THREE.Color(1, 1, 1);
          outMat = sharedVcolMat; uv = false;
        }
        wm.multiplyMatrices(m4, rel);
        let arr = byMat.get(outMat); if (!arr) { arr = []; byMat.set(outMat, arr); }
        arr.push(normGeo(m.geometry, wm, { needUv: uv, color: col, seed: sd }));
      }
    }
  }
  for (const byMat of buckets.values()) {
    for (const [mat, geos] of byMat) {
      if (!geos.length) continue;
      const merged = geos.length > 1 ? mergeGeometries(geos, false) : geos[0];
      if (geos.length > 1) geos.forEach((g) => g.dispose());
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = cast; mesh.receiveShadow = true;
      merged.computeBoundingSphere();
      mesh.boundingSphere = merged.boundingSphere;
      mesh.frustumCulled = true;
      if (cullR !== undefined) mesh.userData.cullR = cullR;
      if (cull) cull.push(mesh);
      group.add(mesh);
    }
  }
}

// Instanced placement of a prop, chunked into cells so frustum culling still works.
// Merges submeshes that share the same material so multi-part GLBs cost 1 draw call per material instead of per mesh.
// lod: { range, material } -> beyond `range` metres the cell is drawn as one box per instance (proxy)
export function instanceProto(group, proto, list, { cast = false, matFor = (m) => m, cell = 160, cull = null, lod = null, owned = false } = {}) {
  proto.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(proto.matrixWorld).invert();
  const meshes = []; proto.traverse((m) => m.isMesh && meshes.push({ m, rel: new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld) }));
  let proxyGeo = null;
  if (lod) {
    const bb = new THREE.Box3();
    for (const { m, rel } of meshes) { m.geometry.computeBoundingBox(); bb.union(m.geometry.boundingBox.clone().applyMatrix4(rel)); }
    const sz = bb.getSize(new THREE.Vector3()), c = bb.getCenter(new THREE.Vector3());
    proxyGeo = new THREE.BoxGeometry(sz.x, sz.y, sz.z); proxyGeo.translate(c.x, c.y, c.z);
  }
  // group submeshes by final material and merge multi-mesh groups into one geometry
  const byMat = new Map();
  for (const { m, rel } of meshes) {
    const mat = matFor(m.material);
    let arr = byMat.get(mat); if (!arr) { arr = []; byMat.set(mat, arr); }
    arr.push({ m, rel });
  }
  const baked = [];
  for (const [mat, parts] of byMat) {
    if (parts.length === 1) {
      baked.push({ geo: parts[0].m.geometry, mat, rel: parts[0].rel, shared: !owned });
    } else {
      const needUv = !!(mat.map || mat.emissiveMap || mat.normalMap || mat.alphaMap);
      const gs = parts.map(({ m, rel }) => normGeo(m.geometry, rel, { needUv }));
      const merged = mergeGeometries(gs, false);
      gs.forEach((g) => g.dispose());
      if (merged) baked.push({ geo: merged, mat, rel: null, shared: false });
    }
  }
  const cells = new Map();
  for (const t of list) { const k = Math.floor(t.x / cell) + ',' + Math.floor(t.z / cell); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(t); }
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), ps = new THREE.Vector3(), sc = new THREE.Vector3();
  const add = (geo, mat, arr, rel, cx, cz, tag, shared) => {
    const im = new THREE.InstancedMesh(geo, mat, arr.length);
    arr.forEach((t, k) => { q.setFromAxisAngle(up, t.ry || 0); m4.compose(ps.set(t.x, t.y || 0, t.z), q, sc.setScalar(t.s || 1)); if (rel) m4.multiply(rel); im.setMatrixAt(k, m4); });
    im.castShadow = cast; im.receiveShadow = true;
    if (shared) im.userData.shared = true;
    im.computeBoundingSphere();
    if (lod) { im.userData.lodC = [cx, cz]; im.userData[tag] = lod.range; }
    if (cull) cull.push(im);
    group.add(im);
  };
  for (const arr of cells.values()) {
    let cx = 0, cz = 0; for (const t of arr) { cx += t.x; cz += t.z; } cx /= arr.length; cz /= arr.length;
    for (const b of baked) add(b.geo, b.mat, arr, b.rel, cx, cz, 'lodNear', b.shared);
    if (lod) add(proxyGeo, lod.material, arr, null, cx, cz, 'lodFar', false);
  }
}

export function neonMaterial(src, night) {
  const m = new THREE.MeshBasicMaterial({ map: src.map, transparent: true, alphaTest: 0.1, side: THREE.DoubleSide, depthWrite: false });
  m.color.setScalar(night ? 2.2 : 0.9);
  return m;
}
