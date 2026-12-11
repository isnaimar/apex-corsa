// Car entity: 3D model instance + physics + race progress.
import * as THREE from 'three';
import { loadGLTF, forgetGLTF, disposeTexture } from './assets.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Vehicle } from './vehicle.js';

// Loaded car models, least recently used first. Phones keep only a few in memory: flicking through the garage
// would otherwise pile up 49 models (textures + geometry) and run the GPU out of memory. Active car ids are pinned
// so they are never evicted while on screen.
const templates = new Map();
const pinned = new Set();
const KEEP = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || matchMedia('(pointer:coarse)').matches ? 4 : 16;
export function pinCarTemplates(ids) { pinned.clear(); for (const id of ids) if (id) pinned.add(id); trimTemplates(); }
function disposeTemplate(t) {
  const tex = new Set(), geos = new Set(), mats = new Set();
  const free = (g, m) => {
    if (g) geos.add(g);
    for (const mt of [].concat(m || [])) { if (!mt) continue; mats.add(mt); for (const k in mt) if (mt[k] && mt[k].isTexture) tex.add(mt[k]); }
  };
  t.root.traverse((o) => { if (o.isMesh) free(o.geometry, o.material); });
  if (t.lod) { if (t.lod.paint) geos.add(t.lod.paint); if (t.lod.rest) geos.add(t.lod.rest); for (const k in t.lod.wheels) if (t.lod.wheels[k]) geos.add(t.lod.wheels[k]); }
  geos.forEach((g) => g.dispose());
  tex.forEach(disposeTexture);
  mats.forEach((m) => m.dispose());
}
function trimTemplates() {
  for (const [id, p] of [...templates.entries()]) {
    if (templates.size <= KEEP) break;
    if (pinned.has(id)) continue;
    templates.delete(id); forgetGLTF(`assets/cars/${id}.glb`);
    p.then(disposeTemplate).catch(() => {});
  }
}
export async function loadCarTemplate(spec) {
  if (templates.has(spec.id)) { const p = templates.get(spec.id); templates.delete(spec.id); templates.set(spec.id, p); return p; }
  const p = (async () => {
    const g = await loadGLTF(`assets/cars/${spec.id}.glb`);
    const scene = g.scene;
    let root = scene.getObjectByName('car') || scene;
    // light stand-in baked by tools/rebuild.html: casts the shadow and draws bots far away (see Car)
    const lodSrc = takeBakedLOD(root);
    const box = new THREE.Box3().setFromObject(root), size = box.getSize(new THREE.Vector3());
    const wheels = {};
    for (const k of ['FL', 'FR', 'RL', 'RR']) { const w = root.getObjectByName('wheel_' + k); if (w) wheels[k] = w; }
    const dims = { length: size.z, width: size.x, height: size.y, wheelR: 0.32, wheelbase: 2.6 };
    if (wheels.FL && wheels.RL) { dims.wheelbase = wheels.FL.position.z - wheels.RL.position.z; dims.wheelR = wheels.FL.position.y; }
    root.traverse((m) => {
      if (!m.isMesh) return;
      m.castShadow = true; m.receiveShadow = false;
      const mt = m.material;
      // transmissive materials make three.js render the whole scene a second time each frame (transmission pass)
      if (mt.transmission > 0) { mt.transmission = 0; mt.transparent = true; mt.opacity = Math.min(mt.opacity, 0.45); mt.depthWrite = false; }
      if (mt.name.startsWith('GLASS')) { mt.transparent = true; mt.depthWrite = false; mt.envMapIntensity = 1.5; }
      if (mt.name === 'PAINT') { mt.envMapIntensity = 1.2; }
    });
    // LOD is built lazily only when non-player cars need it (saves ~50% geometry RAM in garage/solo/city/traffic)
    return { root, dims, lod: lodSrc };
  })();
  templates.set(spec.id, p); trimTemplates();
  p.catch(() => templates.delete(spec.id)); // a failed download can be retried
  return p;
}

// ---- distance LOD: whole car collapsed to paint + one vertex-coloured mesh (+1 per wheel)
const lodMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 });
const lodMatDS = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25, side: THREE.DoubleSide });
// shadow caster that draws nothing on screen (three.js decides shadow casting by the main camera's layers,
// so the stand-in must stay on the default layer)
const shadowOnly = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide });
// Models from tools/rebuild.html carry a 'lod' group (lod_paint, lod_rest) and a 'lod_wheel' mesh per wheel:
// a 5 cm vertex-clustered copy (~2-10% of the triangles). Taken out of the template here.
function takeBakedLOD(root) {
  const g = root.getObjectByName('lod'); if (!g) return null;
  const geo = (m) => { if (!m) return null; m.updateMatrix(); const x = m.geometry; if (!m.matrix.equals(new THREE.Matrix4())) x.applyMatrix4(m.matrix); return x; };
  const out = { paint: geo(g.getObjectByName('lod_paint')), rest: geo(g.getObjectByName('lod_rest')), wheels: {}, baked: true };
  g.parent.remove(g);
  for (const k of ['FL', 'FR', 'RL', 'RR']) {
    // GLTFLoader makes names unique: lod_wheel, lod_wheel_1, ...
    const w = root.getObjectByName('wheel_' + k); let m = null; if (w) w.traverse((o) => { if (!m && o.isMesh && o.name.startsWith('lod_wheel')) m = o; });
    if (m) { out.wheels['wheel_' + k] = geo(m); m.parent.remove(m); }
  }
  return out;
}
const avgColor = new WeakMap();
function matColor(mt) {
  const c = mt.color ? mt.color.clone() : new THREE.Color(1, 1, 1);
  if (mt.name.startsWith('GLASS')) return new THREE.Color(0x0c0f13);
  const img = mt.map && mt.map.image;
  if (img && img.width) {
    if (!avgColor.has(img)) {
      try {
        const cv = document.createElement('canvas'); cv.width = cv.height = 4; const g = cv.getContext('2d');
        g.drawImage(img, 0, 0, 4, 4); const d = g.getImageData(0, 0, 4, 4).data; let r = 0, gg = 0, b = 0;
        for (let i = 0; i < 64; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; }
        avgColor.set(img, new THREE.Color().setRGB(r / 4080, gg / 4080, b / 4080, THREE.SRGBColorSpace));
      } catch { avgColor.set(img, new THREE.Color(0.5, 0.5, 0.5)); }
    }
    c.multiply(avgColor.get(img));
  }
  return c;
}
function bakeMeshes(list, rootInv) {
  const geos = [];
  for (const m of list) {
    const src = m.geometry; const g = new THREE.BufferGeometry();
    // attributes may be quantized (KHR_mesh_quantization: int16 positions, int8 normals); merging needs one type
    const f32 = (s) => { const a = new Float32Array(s.count * 3); for (let i = 0; i < s.count; i++) { a[i * 3] = s.getX(i); a[i * 3 + 1] = s.getY(i); a[i * 3 + 2] = s.getZ(i); } return new THREE.BufferAttribute(a, 3); };
    g.setAttribute('position', f32(src.attributes.position));
    if (src.attributes.normal) g.setAttribute('normal', f32(src.attributes.normal)); else g.computeVertexNormals();
    const n = g.attributes.position.count;
    g.setIndex(src.index ? src.index.clone() : [...Array(n).keys()]);
    const col = matColor(m.material); const ca = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { ca[i * 3] = col.r; ca[i * 3 + 1] = col.g; ca[i * 3 + 2] = col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(ca, 3));
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(rootInv, m.matrixWorld));
    geos.push(g);
  }
  return geos.length ? mergeGeometries(geos) : null;
}
function buildLOD(root) {
  root.updateMatrixWorld(true);
  const isWheel = (o) => { for (let p = o; p && p !== root; p = p.parent) if (/^wheel_/.test(p.name)) return p.name; return null; };
  const paint = [], rest = [], wheels = {};
  root.traverse((m) => {
    if (!m.isMesh) return;
    const w = isWheel(m);
    if (w) (wheels[w] = wheels[w] || []).push(m);
    else if (m.material.name === 'PAINT') paint.push(m); else rest.push(m);
  });
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const out = { paint: null, rest: bakeMeshes(rest, inv), wheels: {} };
  if (paint.length) { const g = bakeMeshes(paint, inv); g.deleteAttribute('color'); out.paint = g; }
  for (const k in wheels) { const wg = root.getObjectByName(k); out.wheels[k] = bakeMeshes(wheels[k], new THREE.Matrix4().copy(wg.matrixWorld).invert()); }
  return out;
}

const glowTex = (() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64; const g = cv.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.6)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(cv);
})();
const shadowTex = (() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64; const g = cv.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 4, 32, 32, 32); gr.addColorStop(0, 'rgba(0,0,0,0.75)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(cv);
})();

export class Car {
  constructor(spec, tpl, opts = {}) {
    this.spec = spec; this.name = opts.name || spec.name; this.id = opts.id || Math.random().toString(36).slice(2);
    this.isPlayer = !!opts.isPlayer; this.remote = !!opts.remote; this.ghost = !!opts.ghost;
    this.color = opts.color || spec.defaultColor;
    this.root = new THREE.Group();
    this.body = tpl.root.clone(true);
    this.root.add(this.body);
    this.dims = tpl.dims;
    this.wheels = {};
    for (const k of ['FL', 'FR', 'RL', 'RR']) { const w = this.body.getObjectByName('wheel_' + k); if (w) { w.rotation.order = 'YXZ'; this.wheels[k] = w; } }
    this.paintMats = [];
    const lowQ = opts.quality === 0 || (!this.isPlayer && opts.quality < 2);
    this.body.traverse((m) => {
      if (!m.isMesh) return;
      if (m.material.name === 'PAINT') {
        let pm;
        if (lowQ) pm = new THREE.MeshStandardMaterial({ name: 'PAINT', color: this.color, metalness: 0.5, roughness: 0.3, envMapIntensity: 1.3 });
        else { pm = m.material.clone(); pm.color.set(this.color); }
        m.material = pm; this.paintMats.push(pm);
      }
      m.castShadow = (!lowQ || this.isPlayer) && !(tpl.lod && tpl.lod.baked); // baked models: the stand-in casts it
      if (this.ghost) { m.material = m.material.clone(); m.material.transparent = true; m.material.opacity = 0.35; m.material.depthWrite = false; m.castShadow = false; }
    });
    // distance LOD meshes (built lazily only for non-player cars, hidden until far away)
    this.detail = []; this.lodMeshes = []; this.lodOn = false;
    this._ownedGeos = []; this._ownedMats = [...this.paintMats];
    if (!this.isPlayer && !this.ghost) {
      if (!tpl.lod) tpl.lod = buildLOD(tpl.root);
      this.body.traverse((m) => { if (m.isMesh) this.detail.push(m); });
      const add = (parent, geo, mat) => { if (!geo) return; const m = new THREE.Mesh(geo, mat); m.visible = false; parent.add(m); this.lodMeshes.push(m); };
      const baked = !!tpl.lod.baked;
      let lodPaint = this.paintMats[0] || lodMat;
      if (baked && this.paintMats[0]) { // clustered stand-in: thin panels may face either way, so no back-face culling
        lodPaint = new THREE.MeshStandardMaterial({ name: 'PAINT', color: this.color, metalness: 0.5, roughness: 0.3, envMapIntensity: 1.3, side: THREE.DoubleSide });
        this.paintMats.push(lodPaint); this._ownedMats.push(lodPaint);
      }
      add(this.body, tpl.lod.rest, baked ? lodMatDS : lodMat);
      add(this.body, tpl.lod.paint, lodPaint);
      for (const k in this.wheels) {
        add(this.wheels[k], tpl.lod.wheels['wheel_' + k], baked ? lodMatDS : lodMat);
      }
    }
    // shadow: cast by the light stand-in (a few % of the triangles) instead of the full model
    if (tpl.lod && tpl.lod.baked && !this.ghost && (!lowQ || this.isPlayer)) {
      const sh = (parent, geo) => { if (!geo) return; const m = new THREE.Mesh(geo, shadowOnly); m.castShadow = true; m.renderOrder = -1; parent.add(m); };
      sh(this.body, tpl.lod.rest); sh(this.body, tpl.lod.paint);
      for (const k in this.wheels) sh(this.wheels[k], tpl.lod.wheels['wheel_' + k]);
    }
    if (this.ghost) this.body.traverse((m) => { if (m.isMesh) this._ownedMats.push(m.material); });
    // contact shadow blob (cheap, always on)
    const shGeo = new THREE.PlaneGeometry(this.dims.width * 1.25, this.dims.length * 1.12);
    const shMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: this.ghost ? 0.2 : 0.85 });
    this._ownedGeos.push(shGeo); this._ownedMats.push(shMat);
    const sh = new THREE.Mesh(shGeo, shMat);
    sh.rotation.x = -Math.PI / 2; sh.position.y = 0.03; sh.renderOrder = 1; this.root.add(sh);
    // lights (glow sprites)
    const L = this.dims.length, Wd = this.dims.width;
    this.brakeGlow = []; this.headGlow = [];
    for (const s of [-1, 1]) {
      const bm = new THREE.SpriteMaterial({ map: glowTex, color: 0xff1a1a, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
      const b = new THREE.Sprite(bm);
      b.position.set(s * Wd * 0.36, 0.78, -L / 2 + 0.02); b.scale.setScalar(0.55); this.body.add(b); this.brakeGlow.push(b);
      const hm = new THREE.SpriteMaterial({ map: glowTex, color: 0xfff4dd, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
      const h = new THREE.Sprite(hm);
      h.position.set(s * Wd * 0.35, 0.66, L / 2 - 0.05); h.scale.setScalar(0.9); this.body.add(h); this.headGlow.push(h);
      b.visible = h.visible = false;
      this._ownedMats.push(bm, hm);
    }
    this.veh = new Vehicle(spec, this.dims, { ai: !!opts.ai, assist: opts.assist ?? 0.6, auto: opts.auto !== false, grip: !!opts.grip });
    // race state
    this.lap = 0; this.progress = 0; this.lapStart = 0; this.lastLap = 0; this.bestLap = 0; this.finished = false; this.finishTime = 0;
    this.half = false; this.lastS = 0; this.raceActive = false; this.position = 1; this.wrongWay = 0; this.lapTimes = [];
    this.track = null;
  }

  setLOD(on) {
    if (on === this.lodOn || !this.lodMeshes.length) return;
    this.lodOn = on;
    for (const d of this.detail) d.visible = !on;
    for (const m of this.lodMeshes) m.visible = on;
  }

  dispose() {
    this.root.parent?.remove(this.root);
    for (const g of this._ownedGeos) g.dispose();
    for (const m of this._ownedMats) m.dispose();
    this._ownedGeos.length = 0; this._ownedMats.length = 0;
  }

  setColor(hex) { this.color = hex; this.paintMats.forEach((m) => m.color.set(hex)); }
  setNight(on) { this.headGlow.forEach((h) => { h.material.opacity = on ? 0.9 : 0; h.visible = on; }); this.night = on; }

  placeOnGrid(track, slot, rolling = false) {
    this.track = track;
    const N = track.N;
    const back = 6 + slot * 8;
    const i = (N - Math.round(back / 2)) % N;
    const lat = (slot % 2 ? 1 : -1) * track.def.width * 0.22;
    this.veh.place(track, i, lat);
    if (rolling) this.veh.u = 22;
    this.lap = 0; this.half = false; this.lastS = this.veh.q.s; this.progress = this.veh.q.s - track.length;
    this.finished = false; this.lapTimes = []; this.bestLap = 0; this.lastLap = 0;
  }

  respawn() {
    const tr = this.track; if (!tr) return;
    const q = this.veh.q;
    const i = (q.i + 1) % tr.N;
    this.veh.place(tr, i, THREE.MathUtils.clamp(q.d, -tr.limit + 2, tr.limit - 2) * 0.3);
  }

  // progress & laps. returns 'lap' when a lap is completed
  updateProgress(time, dt = 1 / 60) {
    const tr = this.track, q = this.veh.q, L = tr.length;
    const s = q.s;
    let ev = null;
    if (s > L * 0.4 && s < L * 0.6) this.half = true;
    if (this.lastS > L * 0.8 && s < L * 0.2) {
      if (this.half || this.lap === 0) {
        if (this.lap > 0 || this.progress > -L * 0.5) {
          if (this.lap > 0) { this.lastLap = time - this.lapStart; this.lapTimes.push(this.lastLap); if (!this.bestLap || this.lastLap < this.bestLap) this.bestLap = this.lastLap; ev = 'lap'; }
          this.lap++; this.lapStart = time; this.half = false;
        }
      }
    } else if (this.lastS < L * 0.2 && s > L * 0.8) {
      // drove backwards over the line
      if (this.lap > 0) { this.lap--; this.half = true; }
    }
    this.lastS = s;
    this.progress = (this.lap - 1) * L + s;
    // wrong way
    const fx = Math.sin(this.veh.yaw), fz = Math.cos(this.veh.yaw);
    if (fx * q.tx + fz * q.tz < -0.4 && Math.abs(this.veh.u) > 4) this.wrongWay += dt; else this.wrongWay = 0;
    return ev;
  }

  syncVisual(dt, braking) {
    const v = this.veh;
    v.updateVisual(dt);
    this.root.position.set(v.x, v.y, v.z);
    // road pitch from grade
    const tr = this.track; const grade = tr ? tr.grade[v.q.i] || 0 : 0;
    const relYaw = tr ? Math.cos(v.yaw - Math.atan2(v.q.tx, v.q.tz)) : 1;
    this.root.rotation.set(0, v.yaw, 0, 'YXZ');
    // suspension bounce (Maybach mode): body hops like a ball, ~18 cm, 0.7 s per hop, rocking nose/tail a little;
    // wheels are children of the body, so they are pushed back down by the same lift and stay on the road
    let lift = 0, rock = 0;
    if (v.bounceAmp > 0.001) {
      lift = 0.18 * v.bounceAmp * Math.abs(Math.sin(Math.PI * v.bounceT / 0.7));
      rock = 0.014 * v.bounceAmp * Math.sin(Math.PI * v.bounceT / 0.7 * 2);
    }
    this.body.position.y = lift + (v.vibY || 0);
    this.body.rotation.set(-Math.atan(grade) * relYaw + v.pitch + rock + (v.vibP || 0), 0, v.roll + (v.vibR || 0), 'YXZ');
    for (const k in this.wheels) {
      const w = this.wheels[k];
      if (w.userData.y0 == null) w.userData.y0 = w.position.y;
      w.position.y = w.userData.y0 - lift;
      w.rotation.x = v.spin;
      if (k[0] === 'F') w.rotation.y = v.steer;
    }
    const b = braking ? 1 : 0;
    this.brakeGlow.forEach((g) => { g.material.opacity += (b * 0.95 + (this.night ? 0.35 : 0) - g.material.opacity) * Math.min(1, dt * 20); g.visible = g.material.opacity > 0.02; });
  }
}
