// Ambient traffic: kinematic cars that follow lanes, keep distance, change lanes and react to hits.
// Rendered with one InstancedMesh per (model, material) so dozens of cars cost only a few draw calls.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadGLTF } from './assets.js';
import { normGeo } from './track.js';

const TRAFFIC_MODELS_FULL = [
  { id: 'tr_sedan', w: 5 }, { id: 'tr_taxi', w: 3 }, { id: 'tr_cop', w: 1 }, { id: 'tr_van', w: 2 },
  { id: 'tr_pickup', w: 2 }, { id: 'tr_truck', w: 1.2 }, { id: 'tr_bus', w: 0.8 },
  ...Array.from({ length: 10 }, (_, i) => ({ id: 'tr_car' + (i + 1), w: 2 })),
];
// Mobile / medium quality uses a diverse 8-model subset (taxi, police, truck, bus, 4 car styles) -> 60% less VRAM & draw calls
const TRAFFIC_MODELS_LITE = [
  { id: 'tr_taxi', w: 3 }, { id: 'tr_cop', w: 1 }, { id: 'tr_truck', w: 1.4 }, { id: 'tr_bus', w: 0.9 },
  { id: 'tr_car1', w: 3 }, { id: 'tr_car2', w: 3 }, { id: 'tr_car3', w: 3 }, { id: 'tr_car4', w: 3 },
];

const trVcolMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 });
trVcolMat.userData.keep = true;

function avgMatCol(m) {
  const c = m.color ? m.color.clone() : new THREE.Color(0.5, 0.5, 0.5);
  if (/glass|window/i.test(m.name || '')) return new THREE.Color(0x10141a);
  const img = m.map && m.map.image;
  if (img && img.width) {
    try {
      const cv = document.createElement('canvas'); cv.width = cv.height = 4; const g = cv.getContext('2d');
      g.drawImage(img, 0, 0, 4, 4); const d = g.getImageData(0, 0, 4, 4).data; let r = 0, gg = 0, b = 0;
      for (let i = 0; i < 64; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; }
      c.multiply(new THREE.Color().setRGB(r / 4080, gg / 4080, b / 4080, THREE.SRGBColorSpace));
    } catch {}
  }
  return c;
}

// loads traffic models; returns [{id, parts:[{geo, mat}], len, wid, hgt, w}]
export async function loadTrafficKinds(night, qLevel = 2) {
  const models = qLevel <= 1 ? TRAFFIC_MODELS_LITE : TRAFFIC_MODELS_FULL;
  const out = [];
  for (const m of models) {
    let g; try { g = await loadGLTF(`assets/p2/${m.id}.glb`); } catch { continue; }
    const raw = []; const box = new THREE.Box3().setFromObject(g.scene);
    g.scene.updateMatrixWorld(true);
    g.scene.traverse((o) => {
      if (!o.isMesh) return;
      let mat = o.material;
      if (night && /light|lamp|glass_front/i.test(mat.name)) { mat = mat.clone(); mat.emissive = new THREE.Color(0xfff0d0); mat.emissiveIntensity = 1.2; }
      const tris = (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
      raw.push({ geo: o.geometry, wm: o.matrixWorld.clone(), mat, tris });
    });
    const parts = [];
    if (qLevel <= 1 && raw.length > 2) {
      // Keep the single largest textured mesh (car body / decals) + bake all trim/wheels/glass into 1 vertex-color mesh
      let mainMat = null, bestT = -1;
      const byTexMat = new Map();
      for (const r of raw) {
        if (r.mat.map) byTexMat.set(r.mat, (byTexMat.get(r.mat) || 0) + r.tris);
      }
      for (const [mt, t] of byTexMat) if (t > bestT) { bestT = t; mainMat = mt; }
      const mainGs = [], restGs = [];
      for (const r of raw) {
        if (r.mat === mainMat) mainGs.push(normGeo(r.geo, r.wm, { needUv: true }));
        else restGs.push(normGeo(r.geo, r.wm, { needUv: false, color: avgMatCol(r.mat) }));
      }
      if (mainGs.length) {
        const mg = mainGs.length > 1 ? mergeGeometries(mainGs, false) : mainGs[0];
        if (mainGs.length > 1) mainGs.forEach((x) => x.dispose());
        if (mg) parts.push({ geo: mg, mat: mainMat });
      }
      if (restGs.length) {
        const rg = restGs.length > 1 ? mergeGeometries(restGs, false) : restGs[0];
        if (restGs.length > 1) restGs.forEach((x) => x.dispose());
        if (rg) parts.push({ geo: rg, mat: trVcolMat });
      }
    } else {
      // Merge parts that share a material
      const byM = new Map();
      for (const r of raw) { if (!byM.has(r.mat)) byM.set(r.mat, []); byM.get(r.mat).push(r); }
      for (const [mat, list] of byM) {
        const needUv = !!(mat.map || mat.emissiveMap);
        const gs = list.map((r) => normGeo(r.geo, r.wm, { needUv }));
        const mg = gs.length > 1 ? mergeGeometries(gs, false) : gs[0];
        if (gs.length > 1) gs.forEach((x) => x.dispose());
        if (mg) parts.push({ geo: mg, mat });
      }
    }
    const s = box.getSize(new THREE.Vector3());
    out.push({ id: m.id, parts, len: s.z, wid: s.x, hgt: s.y, w: m.w });
  }
  return out;
}

const glowTex = (() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 32; const g = cv.getContext('2d');
  const gr = g.createRadialGradient(16, 16, 0, 16, 16, 16); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.3, 'rgba(255,255,255,.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 32, 32);
  const t = new THREE.CanvasTexture(cv); t.userData.keep = true; return t;
})();

// Path interface used by Traffic:  path.sample(s, lat, out) -> {x,y,z,yaw};  path.length;  lanes: [{lat, dir}]
export class TrackPath {
  constructor(track) { this.t = track; this.length = track.length; this._v = new THREE.Vector3(); }
  sample(s, lat, out) {
    const T = this.t, L = this.length; s = ((s % L) + L) % L;
    const f = s / 2, i = Math.floor(f) % T.N, j = (i + 1) % T.N, k = f - Math.floor(f);
    const tx = T.tx[i] + (T.tx[j] - T.tx[i]) * k, tz = T.tz[i] + (T.tz[j] - T.tz[i]) * k;
    const cx = T.px[i] + (T.px[j] - T.px[i]) * k, cz = T.pz[i] + (T.pz[j] - T.pz[i]) * k;
    out.x = cx + tz * lat; out.z = cz - tx * lat; out.y = T.py[i] + (T.py[j] - T.py[i]) * k; out.yaw = Math.atan2(tx, tz);
    return out;
  }
}

export class Traffic {
  // lanes: [{lat, dir:+1|-1, vmin, vmax}], count per lane
  constructor(scene, kinds, path, lanes, { perLane = 6, seed = 7, night = false, keepClear = null, cullRange = 300 } = {}) {
    this.path = path; this.lanes = lanes; this.kinds = kinds; this.night = night; this.cullRange = cullRange;
    this.multi = lanes.some((l) => l.path && l.path !== path);
    let s = seed >>> 0; const R = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    this.R = R;
    const total = kinds.reduce((a, k) => a + k.w, 0);
    const pick = () => { let r = R() * total; for (const k of kinds) { if ((r -= k.w) <= 0) return k; } return kinds[0]; };
    this.cars = [];
    lanes.forEach((ln, li) => {
      for (let n = 0; n < perLane; n++) {
        const k = pick(); const v = (ln.vmin + R() * (ln.vmax - ln.vmin)) / 3.6;
        const P = ln.path || path;
        let s0 = (n + R() * 0.6) * P.length / perLane;
        if (keepClear && !ln.path && ln.dir > 0 && (s0 > keepClear[0] || s0 < keepClear[1])) s0 = (s0 + 220) % P.length;
        this.cars.push({ path: P, kind: k, lane: li, lat: ln.lat, tlat: ln.lat, s: s0, v, vDes: v, dir: ln.dir,
          x: 0, y: 0, z: 0, yaw: 0, hit: 0, spin: 0, spinYaw: 0, changeT: 2 + R() * 10 });
      }
    });
    // instanced meshes per kind/part
    this.group = new THREE.Group(); this.group.name = 'traffic'; scene.add(this.group);
    this.byKind = new Map();
    for (const k of kinds) {
      const list = this.cars.filter((c) => c.kind === k); if (!list.length) continue;
      const ims = k.parts.map((p) => { const im = new THREE.InstancedMesh(p.geo, p.mat, list.length); im.castShadow = false; im.receiveShadow = false; im.frustumCulled = false; im.userData.shared = true; this.group.add(im); return im; });
      this.byKind.set(k, { list, ims });
    }
    // lights (instanced additive quads facing up a bit; sprites would cost one call each)
    const n = this.cars.length;
    const quad = new THREE.PlaneGeometry(0.5, 0.5);
    const mk = (color, op) => new THREE.MeshBasicMaterial({ map: glowTex, color, transparent: true, opacity: op, depthWrite: false, blending: THREE.AdditiveBlending, fog: true });
    this.tail = new THREE.InstancedMesh(quad, mk(0xff2020, night ? 1 : 0.55), n * 2);
    this.head = new THREE.InstancedMesh(quad, mk(0xfff2cc, 1), n * 2);
    this.tail.frustumCulled = this.head.frustumCulled = false;
    this.group.add(this.tail); if (night) this.group.add(this.head);
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._p = new THREE.Vector3(); this._sc = new THREE.Vector3(1, 1, 1); this._o = {};
    this._up = new THREE.Vector3(0, 1, 0); this._fq = new THREE.Quaternion(); this._e = new THREE.Euler();
    this.update(0, []);
  }

  // as collision bodies for collideCars(): immovable heavy objects
  bodies() {
    if (!this._bodies) this._bodies = this.cars.map((c) => ({ traffic: c, remote: true, ghost: false, veh: { x: 0, z: 0, yaw: 0, u: 0, w: 0, r: 0, m: 1500, I: 2500, impact: 0, dims: { length: c.kind.len } } }));
    for (const b of this._bodies) { const c = b.traffic, v = b.veh; v.x = c.x; v.z = c.z; v.yaw = c.yaw; v.u = c.v * c.dir; v.impact = 0; }
    return this._bodies;
  }
  // what AI racers see: same-direction traffic as slow "cars" with progress + lateral position
  aiBodies() {
    if (!this._ai) this._ai = this.cars.filter((c) => c.dir > 0).map((c) => ({ traffic: c, progress: 0, veh: { q: { d: 0, s: 0 }, u: 0 } }));
    for (const b of this._ai) { const c = b.traffic; b.progress = c.s; b.veh.q.d = c.lat; b.veh.q.s = c.s; b.veh.u = c.v; }
    return this._ai;
  }
  afterCollisions() {
    for (const b of this._bodies || []) if (b.veh.impact > 2 && b.traffic.hit <= 0) { const c = b.traffic; c.hit = 4; c.v *= 0.3; c.spin = (this.R() - 0.5) * 2.5; }
  }

  update(dt, raceCars, camPos = null, camFwd = null) {
    const cars = this.cars, o = this._o;
    // sort per lane by s for following logic
    const lanes = this.lanes.map(() => []);
    for (const c of cars) lanes[c.lane].push(c);
    for (const arr of lanes) arr.sort((a, b) => a.s - b.s);
    for (const arr of lanes) {
      for (let k = 0; k < arr.length; k++) {
        const c = arr[k], L = c.path.length;
        const ahead = c.dir > 0 ? arr[(k + 1) % arr.length] : arr[(k - 1 + arr.length) % arr.length];
        let gap = arr.length > 1 ? ((ahead.s - c.s) * c.dir + L) % L : 1e9;
        // race cars ahead of me (world-space check in my frame)
        const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);
        for (const rc of raceCars) {
          const v = rc.veh; if (!v) continue;
          const dx = v.x - c.x, dz = v.z - c.z, along = dx * fx + dz * fz, side = dx * fz - dz * fx;
          if (along > 0 && along < 60 && Math.abs(side) < 2.4) gap = Math.min(gap, along);
        }
        c.waitT = c.v < 0.5 ? (c.waitT || 0) + dt : 0;
        if (c.waitT > 2.5) { c.ignoreT = 2.5; c.waitT = 0; }
        if (c.ignoreT > 0) c.ignoreT -= dt;
        else if (this.multi) for (const o2 of cars) { // cars on other loops crossing my way (intersections)
          if (o2.path === c.path) continue;
          const dx = o2.x - c.x, dz = o2.z - c.z; if (dx * dx + dz * dz > 900) continue;
          const along = dx * fx + dz * fz, side = dx * fz - dz * fx;
          if (along > 2 && along < 22 && Math.abs(side) < 3) gap = Math.min(gap, along + (o2.s % 7)); // jitter breaks deadlocks
        }
        const safe = 8 + c.v * 1.1;
        let target = c.vDes;
        if (gap < safe) target = Math.min(target, Math.max(0, (gap - 6) / 1.1));
        if (c.hit > 0) { c.hit -= dt; target = c.hit > 2 ? 0 : c.vDes * 0.5; }
        const acc = target > c.v ? 2.5 : 7;
        c.v += Math.sign(target - c.v) * Math.min(Math.abs(target - c.v), acc * dt);
        // lane change when blocked
        c.changeT -= dt;
        if (c.changeT < 0 && gap < safe * 1.3 && c.hit <= 0) {
          c.changeT = 4 + this.R() * 6;
          const opts = this.lanes.map((ln, i) => i).filter((i) => i !== c.lane && this.lanes[i].dir === c.dir && (this.lanes[i].path || this.path) === c.path && Math.abs(this.lanes[i].lat - c.lat) < 4.5);
          if (opts.length) { const ni = opts[Math.floor(this.R() * opts.length)]; c.lane = ni; c.tlat = this.lanes[ni].lat; }
        }
      }
    }
    const maxR2 = this.cullRange * this.cullRange;
    for (const c of cars) {
      const L = c.path.length;
      c.s = (c.s + c.v * c.dir * dt + L) % L;
      c.lat += Math.sign(c.tlat - c.lat) * Math.min(Math.abs(c.tlat - c.lat), 1.6 * dt);
      c.path.sample(c.s, c.lat, o);
      c.x = o.x; c.y = o.y; c.z = o.z;
      if (c.hit > 0) c.spinYaw += c.spin * dt * Math.min(1, c.hit / 2); else c.spinYaw *= 0.98;
      c.yaw = o.yaw + (c.dir < 0 ? Math.PI : 0) + c.spinYaw + (c.tlat - c.lat) * -0.05 * c.dir;
      if (camPos) {
        const dx = c.x - camPos.x, dz = c.z - camPos.z, d2 = dx * dx + dz * dz;
        c.vis = d2 < maxR2 && (!camFwd || d2 < 35 * 35 || dx * camFwd.x + dz * camFwd.z > -25);
      } else c.vis = true;
    }
    // write only visible instances (distance + behind-camera culled!)
    const m = this._m, q = this._q, p = this._p, up = this._up;
    this._sc.setScalar(1);
    for (const { list, ims } of this.byKind.values()) {
      let k = 0;
      for (const c of list) {
        if (!c.vis) continue;
        q.setFromAxisAngle(up, c.yaw); m.compose(p.set(c.x, c.y, c.z), q, this._sc);
        for (const im of ims) im.setMatrixAt(k, m);
        k++;
      }
      for (const im of ims) { im.count = k; im.visible = k > 0; if (k > 0) im.instanceMatrix.needsUpdate = true; }
    }
    let n = 0; const fq = this._fq, e = this._e;
    for (const c of cars) {
      if (!c.vis) continue;
      const sy = Math.sin(c.yaw), cy = Math.cos(c.yaw), hl = c.kind.len / 2, hw = c.kind.wid * 0.36, h = Math.min(0.85, c.kind.hgt * 0.5);
      const brake = c.v < c.vDes * 0.8 ? 2.2 : 1;
      for (const sd of [-1, 1]) {
        e.set(0, c.yaw + Math.PI, 0); fq.setFromEuler(e);
        m.compose(p.set(c.x - sy * (hl + 0.05) + cy * sd * hw, c.y + h, c.z - cy * (hl + 0.05) - sy * sd * hw), fq, this._sc.setScalar(brake)); this.tail.setMatrixAt(n, m);
        if (this.night) {
          e.set(0, c.yaw, 0); fq.setFromEuler(e);
          m.compose(p.set(c.x + sy * (hl + 0.05) + cy * sd * hw, c.y + h * 0.85, c.z + cy * (hl + 0.05) - sy * sd * hw), fq, this._sc.setScalar(1.6)); this.head.setMatrixAt(n, m);
        }
        n++;
      }
    }
    this._sc.setScalar(1);
    this.tail.count = n; this.tail.visible = n > 0; if (n > 0) this.tail.instanceMatrix.needsUpdate = true;
    if (this.night) { this.head.count = n; this.head.visible = n > 0; if (n > 0) this.head.instanceMatrix.needsUpdate = true; }
  }

  dispose() {
    this.group.parent?.remove(this.group);
    for (const k of this.kinds) for (const p of k.parts) p.geo.dispose();
    this.tail.geometry.dispose(); this.tail.material.dispose(); this.head.material.dispose();
  }
}
