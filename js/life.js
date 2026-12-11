// Living world: pedestrians, gull flocks, pigeons that scatter from cars, helicopter, boats, Ferris wheel, fountain jets.
// Everything goes into track.live (kept dynamic), updates via track.animators; far objects are hidden and not animated.
import * as THREE from 'three';
import { loadGLTF } from './assets.js';
import { rng } from './track.js';

const cache = new Map();
export function clearLifeCache() { cache.clear(); }
async function loadAnim(name) {
  if (!cache.has(name)) cache.set(name, loadGLTF(`assets/p2/${name}.glb`).catch(() => null));
  return cache.get(name);
}
const inFront = (dx, dz, d2, fwd) => !fwd || d2 < 144 || (dx * fwd.x + dz * fwd.z) > -10;
// skinned-safe deep clone (same idea as SkeletonUtils.clone)
function cloneSkinned(src) {
  const clone = src.clone(true);
  const sLook = new Map(), cLook = new Map();
  (function par(a, b) { sLook.set(b, a); cLook.set(a, b); for (let i = 0; i < a.children.length; i++) par(a.children[i], b.children[i]); })(src, clone);
  clone.traverse((n) => {
    if (!n.isSkinnedMesh) return;
    const sm = sLook.get(n); n.skeleton = sm.skeleton.clone(); n.bindMatrix.copy(sm.bindMatrix);
    n.skeleton.bones = sm.skeleton.bones.map((b) => cLook.get(b)); n.bind(n.skeleton, n.bindMatrix);
    n.frustumCulled = false; n.castShadow = false;
  });
  return clone;
}
function ensure(track) {
  if (!track.live) { track.live = new THREE.Group(); track.live.name = 'live'; }
  if (!track.animators) track.animators = [];
  return track.live;
}

// ---------------------------------------------------------------- pedestrians
// paths: array of closed polylines [[x,z],...] (sidewalk loops). count: total walkers.
export async function addPedestrians(track, paths, count, { seed = 11, range = 140 } = {}) {
  if (!paths.length || !count) return;
  const live = ensure(track), R = rng(seed);
  const kinds = (await Promise.all(['a_walk_m', 'a_walk_f', 'a_walk_phone'].map(loadAnim))).filter(Boolean);
  if (!kinds.length) return;
  const lens = paths.map((p) => { let L = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; L += Math.hypot(b[0] - a[0], b[1] - a[1]); } return L; });
  const walkers = [];
  for (let k = 0; k < count; k++) {
    const g = kinds[k % kinds.length];
    const obj = cloneSkinned(g.scene); live.add(obj);
    const mixer = new THREE.AnimationMixer(obj); const clip = g.animations[0];
    if (clip) { const a = mixer.clipAction(clip); a.play(); a.time = R() * clip.duration; }
    const pi = Math.floor(R() * paths.length);
    walkers.push({ obj, mixer, path: paths[pi], L: lens[pi], s: R() * lens[pi], v: (1.05 + R() * 0.45) * (R() < 0.5 ? 1 : -1), off: (R() - 0.5) * 2.2, sc: 0.92 + R() * 0.16 });
  }
  const at = (w) => {
    let s = ((w.s % w.L) + w.L) % w.L; const p = w.path;
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (s <= l) { const t = s / l, dx = (b[0] - a[0]) / l, dz = (b[1] - a[1]) / l; return [a[0] + dx * s - dz * w.off, a[1] + dz * s + dx * w.off, Math.atan2(dx * Math.sign(w.v), dz * Math.sign(w.v))]; }
      s -= l;
    }
    return [p[0][0], p[0][1], 0];
  };
  let tick = 0;
  track.animators.push((dt, cam, cars, camFwd) => {
    tick++;
    for (const w of walkers) {
      w.s += w.v * dt;
      const [x, z, yaw] = at(w);
      const dx = x - cam.x, dz = z - cam.z, d2 = dx * dx + dz * dz;
      const vis = d2 < range * range && inFront(dx, dz, d2, camFwd); w.obj.visible = vis; if (!vis) continue;
      // step aside from cars on the sidewalk
      for (const c of cars) { const v = c.veh; if ((v.x - x) ** 2 + (v.z - z) ** 2 < 9 && Math.abs(v.u) > 2) { w.off = Math.max(-3, Math.min(3, w.off + (Math.random() < 0.5 ? -1 : 1) * 2)); w.v *= -1; break; } }
      w.obj.position.set(x, 0, z); w.obj.rotation.y = yaw; w.obj.scale.setScalar(w.sc);
      if (d2 < 45 * 45 || (tick & 3) === 0) w.mixer.update(d2 < 45 * 45 ? dt : dt * 4);
    }
  });
}

// ---------------------------------------------------------------- spectators: standing people facing the action (slow sway)
export async function addSpectators(track, spots, { seed = 51, range = 160 } = {}) {
  if (!spots.length) return;
  const live = ensure(track), R = rng(seed);
  const kinds = (await Promise.all(['a_walk_m', 'a_walk_f', 'a_walk_phone'].map(loadAnim))).filter(Boolean);
  if (!kinds.length) return;
  const list = [];
  spots.forEach((s, k) => {
    const g = kinds[k % kinds.length]; const obj = cloneSkinned(g.scene); live.add(obj);
    obj.position.set(s.x, s.y || 0, s.z); obj.rotation.y = s.yaw + (R() - 0.5) * 0.6; obj.scale.setScalar(0.9 + R() * 0.18);
    const mixer = new THREE.AnimationMixer(obj); const clip = g.animations[0];
    if (clip) { const a = mixer.clipAction(clip); a.play(); a.time = R() * clip.duration; a.timeScale = 0.06 + R() * 0.08; }
    mixer.update(0); list.push({ obj, mixer, base: obj.rotation.y, ph: R() * 6 });
  });
  let tick = 0;
  track.animators.push((dt, cam, _cars, camFwd) => {
    tick++;
    for (const p of list) {
      const dx = p.obj.position.x - cam.x, dz = p.obj.position.z - cam.z, d2 = dx * dx + dz * dz;
      const vis = d2 < range * range && inFront(dx, dz, d2, camFwd); p.obj.visible = vis; if (!vis) continue;
      if (d2 < 40 * 40 || (tick & 7) === 0) { p.ph += dt; p.obj.rotation.y = p.base + Math.sin(p.ph * 0.5) * 0.25; p.mixer.update(d2 < 40 * 40 ? dt : dt * 8); }
    }
  });
}

// ---------------------------------------------------------------- gulls circling
export async function addGulls(track, centers, perFlock, { seed = 21 } = {}) {
  const g = await loadAnim('a_bird'); if (!g) return;
  const live = ensure(track), R = rng(seed), birds = [];
  for (const [cx, cz, h] of centers) for (let k = 0; k < perFlock; k++) {
    const obj = cloneSkinned(g.scene); live.add(obj);
    const mixer = new THREE.AnimationMixer(obj); if (g.animations[0]) { const a = mixer.clipAction(g.animations[0]); a.play(); a.time = R(); a.timeScale = 0.8 + R() * 0.4; }
    birds.push({ obj, mixer, cx: cx + (R() - 0.5) * 30, cz: cz + (R() - 0.5) * 30, r: 25 + R() * 45, a: R() * 6.28, w: (0.18 + R() * 0.15) * (R() < 0.3 ? -1 : 1), h: h + R() * 18, bob: R() * 6.28 });
  }
  let tick = 0;
  track.animators.push((dt, cam, _cars, camFwd) => {
    tick++;
    for (const b of birds) {
      b.a += b.w * dt; b.bob += dt;
      const x = b.cx + Math.cos(b.a) * b.r, z = b.cz + Math.sin(b.a) * b.r;
      const dx = x - cam.x, dz = z - cam.z, d2 = dx * dx + dz * dz;
      const vis = d2 < 320 * 320 && inFront(dx, dz, d2, camFwd); b.obj.visible = vis; if (!vis) continue;
      b.obj.position.set(x, b.h + Math.sin(b.bob * 0.7) * 3, z);
      b.obj.rotation.set(0, -b.a + (b.w > 0 ? 0 : Math.PI), (b.w > 0 ? -0.25 : 0.25));
      if (d2 < 70 * 70 || (tick & 1) === 0) b.mixer.update(d2 < 70 * 70 ? dt : dt * 2);
    }
  });
}

// ---------------------------------------------------------------- pigeons: stand on plazas, scatter from cars
export async function addPigeons(track, spots, perSpot, { seed = 31 } = {}) {
  const g = await loadAnim('a_pigeon'); if (!g) return;
  const clip = (n) => g.animations.find((a) => a.name.includes(n)) || g.animations[0];
  const live = ensure(track), R = rng(seed), list = [];
  for (const [sx, sz] of spots) for (let k = 0; k < perSpot; k++) {
    const obj = cloneSkinned(g.scene); live.add(obj);
    const mixer = new THREE.AnimationMixer(obj);
    const idle = mixer.clipAction(clip('Idle')), flap = mixer.clipAction(clip('Flapping'));
    idle.play(); idle.time = R() * 4;
    const hx = sx + (R() - 0.5) * 10, hz = sz + (R() - 0.5) * 10;
    list.push({ obj, mixer, idle, flap, hx, hz, x: hx, z: hz, y: 0, st: 0, t: 0, dx: 0, dz: 0, yaw: R() * 6.28 });
  }
  let tick = 0;
  track.animators.push((dt, cam, cars, camFwd) => {
    tick++;
    for (const p of list) {
      const dx = p.x - cam.x, dz = p.z - cam.z, d2 = dx * dx + dz * dz;
      const vis = (d2 < 90 * 90 || p.st === 1) && inFront(dx, dz, d2, camFwd); p.obj.visible = vis; if (!vis) continue;
      if (p.st === 0) { // idle: scatter if a fast car is close
        for (const c of cars) { const v = c.veh; if ((v.x - p.x) ** 2 + (v.z - p.z) ** 2 < 14 * 14 && Math.abs(v.u) > 3) {
          p.st = 1; p.t = 0; const a = Math.atan2(p.x - v.x, p.z - v.z) + (Math.random() - 0.5); p.dx = Math.sin(a) * 7; p.dz = Math.cos(a) * 7; p.yaw = a;
          p.idle.stop(); p.flap.reset().play(); break; } }
      } else if (p.st === 1) { // fly away and up, then come back
        p.t += dt; p.x += p.dx * dt; p.z += p.dz * dt; p.y = Math.min(25, p.y + 4.5 * dt);
        if (p.t > 6) { p.st = 2; p.t = 0; }
      } else { // glide home
        p.t += dt; const k = Math.min(1, dt * 0.6);
        p.x += (p.hx - p.x) * k; p.z += (p.hz - p.z) * k; p.y += (0 - p.y) * k; p.yaw = Math.atan2(p.hx - p.x, p.hz - p.z);
        if (p.t > 7) { p.st = 0; p.y = 0; p.flap.stop(); p.idle.reset().play(); }
      }
      p.obj.position.set(p.x, p.y, p.z); p.obj.rotation.y = p.yaw;
      if (d2 < 35 * 35 || p.st === 1 || (tick & 3) === 0) p.mixer.update(d2 < 35 * 35 || p.st === 1 ? dt : dt * 4);
    }
  });
}

// ---------------------------------------------------------------- helicopter circling the skyline
export async function addHelicopter(track, cx, cz, r, h) {
  const g = await loadAnim('p_heli'); if (!g) return;
  const live = ensure(track); const obj = g.scene; live.add(obj);
  const mixer = new THREE.AnimationMixer(obj); if (g.animations[0]) mixer.clipAction(g.animations[0]).play();
  let a = 0;
  track.animators.push((dt) => {
    a += dt * 0.05; const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r * 0.7;
    obj.position.set(x, h + Math.sin(a * 3) * 8, z); obj.rotation.set(0.08, -a + Math.PI, 0.12);
    mixer.update(dt);
  });
}

// ---------------------------------------------------------------- boats drifting along a line segment (instanced: 1 draw call)
export async function addBoats(track, lanes, { seed = 41 } = {}) {
  const g = await loadAnim('p_boat'); if (!g) return;
  const live = ensure(track), R = rng(seed), list = [];
  g.scene.updateMatrixWorld(true);
  const parts = [];
  g.scene.traverse((o) => { if (o.isMesh) parts.push({ geo: o.geometry, mat: o.material, rel: o.matrixWorld.clone() }); });
  if (!parts.length) return;
  for (const [x0, z0, x1, z1, y, n] of lanes) for (let k = 0; k < n; k++) {
    list.push({ x0, z0, x1, z1, y, t: R(), v: (0.004 + R() * 0.006) * (R() < 0.5 ? 1 : -1), ph: R() * 6, sc: 1 + R() * 0.6 });
  }
  const ims = parts.map((p) => { const im = new THREE.InstancedMesh(p.geo, p.mat, list.length); im.frustumCulled = false; im.userData.shared = true; live.add(im); return { im, rel: p.rel }; });
  const m4 = new THREE.Matrix4(), wm = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), pos = new THREE.Vector3(), sc = new THREE.Vector3();
  track.animators.push((dt) => {
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      b.t += b.v * dt; if (b.t > 1 || b.t < 0) { b.v *= -1; b.t = Math.max(0, Math.min(1, b.t)); }
      b.ph += dt;
      pos.set(b.x0 + (b.x1 - b.x0) * b.t, b.y + Math.sin(b.ph * 1.3) * 0.08, b.z0 + (b.z1 - b.z0) * b.t);
      e.set(Math.sin(b.ph) * 0.04, Math.atan2(b.x1 - b.x0, b.z1 - b.z0) + (b.v < 0 ? Math.PI : 0), Math.sin(b.ph * 0.8) * 0.05);
      q.setFromEuler(e); sc.setScalar(b.sc); m4.compose(pos, q, sc);
      for (const p of ims) { wm.multiplyMatrices(m4, p.rel); p.im.setMatrixAt(i, wm); }
    }
    for (const p of ims) p.im.instanceMatrix.needsUpdate = true;
  });
}

// ---------------------------------------------------------------- Ferris wheel
export async function addFerris(track, x, z, yaw, night) {
  const [w, b] = await Promise.all([loadAnim('l_ferris_wheel'), loadAnim('l_ferris_base')]);
  if (!w || !b) return;
  const live = ensure(track);
  const HUB = 25.67;
  const root = new THREE.Group(); root.position.set(x, 0, z); root.rotation.y = yaw; live.add(root);
  root.add(b.scene);
  const wheel = w.scene; wheel.position.y = HUB; root.add(wheel);
  if (night) wheel.traverse((m) => { if (m.isMesh) { m.material = m.material.clone(); m.material.emissive = new THREE.Color(0xff7ad0); m.material.emissiveIntensity = 0.7; } });
  track.animators.push((dt) => { wheel.rotation.z += dt * 0.06; });
}

// ---------------------------------------------------------------- fountain water jets (Points, ballistic)
export function addFountainJets(track, spots, night) {
  const live = ensure(track);
  const N = 260;
  for (const [x, y0, z, h, spread] of spots) {
    const pos = new Float32Array(N * 3), vel = new Float32Array(N * 3), age = new Float32Array(N);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const m = new THREE.PointsMaterial({ color: night ? 0x9fd8ff : 0xe8f6ff, size: 0.28, transparent: true, opacity: 0.75, depthWrite: false, blending: night ? THREE.AdditiveBlending : THREE.NormalBlending });
    const pts = new THREE.Points(g, m); pts.frustumCulled = false; live.add(pts);
    const v0 = Math.sqrt(2 * 9.8 * h);
    const reset = (i) => { const a = Math.random() * 6.28, s = Math.random() * spread; pos[i * 3] = x; pos[i * 3 + 1] = y0; pos[i * 3 + 2] = z; vel[i * 3] = Math.cos(a) * s; vel[i * 3 + 1] = v0 * (0.85 + Math.random() * 0.15); vel[i * 3 + 2] = Math.sin(a) * s; age[i] = 0; };
    for (let i = 0; i < N; i++) { reset(i); const t = Math.random() * 2 * v0 / 9.8; for (let k = 0; k < 3; k++) pos[i * 3 + k] += vel[i * 3 + k] * t; vel[i * 3 + 1] -= 9.8 * t; }
    track.animators.push((dt, cam) => {
      const vis = (x - cam.x) ** 2 + (z - cam.z) ** 2 < 220 * 220; pts.visible = vis; if (!vis) return;
      for (let i = 0; i < N; i++) {
        vel[i * 3 + 1] -= 9.8 * dt; pos[i * 3] += vel[i * 3] * dt; pos[i * 3 + 1] += vel[i * 3 + 1] * dt; pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
        if (pos[i * 3 + 1] < y0 - 0.2) reset(i);
      }
      g.attributes.position.needsUpdate = true;
    });
  }
}
