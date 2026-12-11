// Normalizes an arbitrary Sketchfab car scene into a game rig:
//   Group 'car' { 'body' meshes (merged per material), 'wheel_FL','wheel_FR','wheel_RL','wheel_RR' groups at hub centers }
//   Units: meters. Forward = +Z, up = +Y, origin = ground level at mid-wheelbase.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const ROT = {
  '+z': new THREE.Matrix4(),
  '-z': new THREE.Matrix4().makeRotationY(Math.PI),
  '+x': new THREE.Matrix4().makeRotationY(-Math.PI / 2),
  '-x': new THREE.Matrix4().makeRotationY(Math.PI / 2),
};

function attrSig(g) {
  return Object.keys(g.attributes).sort().map((k) => k + g.attributes[k].itemSize).join('|') + (g.index ? '+i' : '-i');
}

export function prepareCar(scene, cfg, log = () => {}) {
  scene.updateMatrixWorld(true);
  const items = [];
  scene.traverse((o) => {
    if (!o.isMesh || o.isSkinnedMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    let g = o.geometry.clone();
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k)) g.deleteAttribute(k);
    g.morphAttributes = {};
    for (const k of Object.keys(g.attributes)) {
      const a = g.attributes[k];
      if (a.isInterleavedBufferAttribute || !(a.array instanceof Float32Array) || a.normalized) {
        const arr = new Float32Array(a.count * a.itemSize); const get = [a.getX, a.getY, a.getZ, a.getW];
        for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) arr[i * a.itemSize + c] = get[c].call(a, i);
        g.setAttribute(k, new THREE.BufferAttribute(arr, a.itemSize));
      }
    }
    if (!g.attributes.normal) g.computeVertexNormals();
    g.applyMatrix4(o.matrixWorld);
    if (o.matrixWorld.determinant() < 0) {
      // mirrored node: flip winding so faces don't render inside-out
      if (g.index) { const a = g.index.array; for (let i = 0; i < a.length; i += 3) { const t = a[i]; a[i] = a[i + 2]; a[i + 2] = t; } }
    }
    if (mats.length > 1 && g.groups.length) {
      // split multi-material meshes into one geometry per material
      for (const grp of g.groups) {
        const sub = g.index ? splitIndexed(g, grp.start, grp.count) : null;
        if (sub) items.push({ g: sub, mat: mats[grp.materialIndex], name: o.name });
      }
    } else items.push({ g, mat: mats[0], name: o.name });
  });

  const rot = ROT[cfg.front || '+z'];
  items.forEach((it) => it.g.applyMatrix4(rot));
  // scale to real length
  let box = new THREE.Box3();
  items.forEach((it) => { it.g.computeBoundingBox(); box.union(it.g.boundingBox); });
  const size = box.getSize(new THREE.Vector3());
  const s = (cfg.length || 4.4) / size.z;
  const center = box.getCenter(new THREE.Vector3());
  const m = new THREE.Matrix4().makeScale(s, s, s).multiply(new THREE.Matrix4().makeTranslation(-center.x, -box.min.y, -center.z));
  items.forEach((it) => { it.g.applyMatrix4(m); it.g.computeBoundingBox(); });
  box = new THREE.Box3(); items.forEach((it) => box.union(it.g.boundingBox));
  const W = box.max.x - box.min.x, H = box.max.y - box.min.y, L = box.max.z - box.min.z;

  // ---- split meshes that contain all four wheels into per-corner pieces ----
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    const b = it.g.boundingBox, c = b.getCenter(new THREE.Vector3()), sz = b.getSize(new THREE.Vector3());
    if (!(c.y < H * 0.42 && sz.x > W * 0.55 && sz.y > 0.25 && sz.y < 1.0)) continue;
    const parts = splitQuadrants(it.g).filter(Boolean);
    const round = parts.length >= 2 && parts.every((p) => {
      p.computeBoundingBox(); const s2 = p.boundingBox.getSize(new THREE.Vector3());
      return Math.abs(s2.z - s2.y) < s2.y * 0.35 && s2.x < s2.y * 0.8 && s2.y > 0.2;
    });
    if (round) items.splice(i, 1, ...parts.map((g) => ({ g, mat: it.mat, name: it.name })));
  }

  // ---- wheel detection ----
  const corners = { FL: [], FR: [], RL: [], RR: [] };
  for (const it of items) {
    const b = it.g.boundingBox, c = b.getCenter(new THREE.Vector3()), sz = b.getSize(new THREE.Vector3());
    if (cfg.wheelNames && !cfg.wheelNames.some((n) => it.name.includes(n))) continue;
    const isRound = sz.y > 0.25 && sz.y < 1.0 && Math.abs(sz.z - sz.y) < sz.y * 0.3 && sz.x < sz.y * 0.75;
    const low = c.y < H * 0.42;
    const side = Math.abs(c.x) > W * 0.18;
    const endish = Math.abs(c.z) > L * 0.12;
    if (isRound && low && side && endish) {
      const k = (c.z > 0 ? 'F' : 'R') + (c.x > 0 ? 'L' : 'R'); // +x is car's left when facing +z
      it.wheel = k; it.c = c; it.sz = sz;
      corners[k].push(it);
    }
  }
  const ok = Object.values(corners).every((a) => a.length > 0);
  const rig = new THREE.Group(); rig.name = 'car';
  const hubs = {};
  let wheelR = 0.33;
  if (ok) {
    const radii = [];
    // the tyre: the biggest round piece, but never a round body panel (wheel arch, wing end plate: R8 rear)
    const tireScore = (it) => {
      const nm = (it.mat.name || '') + ' ' + it.name;
      const round = Math.abs(it.sz.z - it.sz.y) < it.sz.y * 0.08 ? 1 : 0.6;
      return it.sz.y * round * (/paint|body|chassis|fender|arch/i.test(nm) ? 0.1 : 1);
    };
    for (const k of Object.keys(corners)) {
      const tire = corners[k].reduce((a, b) => (tireScore(b) > tireScore(a) ? b : a));
      hubs[k] = tire.c.clone(); radii.push(tire.sz.y / 2);
      // only parts centred on this hub spin with it; anything else round-ish nearby stays on the body
      const R = tire.sz.y / 2;
      for (const it of corners[k]) {
        if (it === tire) continue;
        const nm = (it.mat.name || '') + ' ' + it.name;
        if (Math.hypot(it.c.y - tire.c.y, it.c.z - tire.c.z) > R * 0.2 || Math.abs(it.c.x - tire.c.x) > W * 0.2 || it.sz.y > tire.sz.y * 1.05 || (/paint|body|chassis|fender|arch/i.test(nm) && Math.abs(it.sz.z - it.sz.y) > it.sz.y * 0.06)) {
          delete it.wheel; log(`not part of wheel ${k}: ${it.mat.name} d=${Math.hypot(it.c.y - tire.c.y, it.c.z - tire.c.z).toFixed(3)} sz=${it.sz.toArray().map((v) => v.toFixed(2))}`);
        }
      }
      corners[k] = corners[k].filter((it) => it.wheel);
      // steering pivot across the middle of the whole wheel (the tyre piece may be a thin inner disc)
      const ub = new THREE.Box3(); for (const it of corners[k]) ub.union(it.g.boundingBox);
      hubs[k].x = (ub.min.x + ub.max.x) / 2;
    }
    wheelR = radii.reduce((a, b) => a + b) / 4;
    // each pivot stays exactly at its own tyre's centre: an averaged ("symmetric") pivot makes the wheel wobble
    // around it when it spins
  } else {
    log('wheel detection failed: ' + Object.entries(corners).map(([k, v]) => k + v.length).join(' '));
    items.forEach((it) => delete it.wheel);
    const zf = L * 0.3, zr = -L * 0.32, tx = W * 0.4;
    hubs.FL = new THREE.Vector3(tx, wheelR, zf); hubs.FR = new THREE.Vector3(-tx, wheelR, zf);
    hubs.RL = new THREE.Vector3(tx, wheelR, zr); hubs.RR = new THREE.Vector3(-tx, wheelR, zr);
  }
  // ground = bottom of tires; origin z = mid wheelbase
  const minWheelY = ok ? Math.min(...items.filter((i) => i.wheel).map((i) => i.g.boundingBox.min.y)) : 0;
  const midZ = (hubs.FL.z + hubs.RL.z) / 2;
  const shift = new THREE.Matrix4().makeTranslation(0, -minWheelY, -midZ);
  items.forEach((it) => { it.g.applyMatrix4(shift); it.g.computeBoundingBox(); });
  for (const k in hubs) { hubs[k].y = ok ? hubs[k].y - minWheelY : wheelR; hubs[k].z -= midZ; }

  // ---- materials ----
  const matInfo = new Map();
  for (const it of items) {
    if (it.wheel) continue;
    const area = triArea(it.g);
    const e = matInfo.get(it.mat) || { area: 0 }; e.area += area; matInfo.set(it.mat, e);
  }
  let paint = null;
  if (cfg.paint) {
    for (const mt of matInfo.keys()) if (cfg.paint.some((n) => mt.name === n)) { paint = paint || mt; }
  }
  if (!paint && !cfg.noPaint) {
    let best = 0;
    for (const [mt, e] of matInfo) {
      const c = mt.color || new THREE.Color(1, 1, 1);
      const lum = c.r + c.g + c.b;
      const glassy = mt.transparent || /glass|window|vidro|cristal/i.test(mt.name);
      const score = e.area * (glassy ? 0 : 1) * (lum < 0.12 && !mt.map ? 0.15 : 1) * (mt.map ? 0.6 : 1);
      if (score > best) { best = score; paint = mt; }
    }
  }
  const paintMats = new Set();
  for (const mt of matInfo.keys()) if (mt === paint || (cfg.paint && cfg.paint.includes(mt.name))) paintMats.add(mt);
  const unifiedPaint = new THREE.MeshPhysicalMaterial({
    name: 'PAINT', color: new THREE.Color(cfg.defaultColor || '#c0c0c0'), metalness: 0.55, roughness: 0.32,
    clearcoat: 1, clearcoatRoughness: 0.06,
  });
  if (paint && paint.map && cfg.keepPaintMap) unifiedPaint.map = paint.map;
  for (const it of items) {
    if (paintMats.has(it.mat)) it.mat = unifiedPaint;
    const mt = it.mat;
    if (mt !== unifiedPaint && (mt.transparent || /glass|window|windshield|vidro/i.test(mt.name)) && mt.opacity < 0.99 || /glass|window|windshield/i.test(mt.name)) {
      mt.transparent = true; mt.opacity = Math.min(mt.opacity, 0.45); mt.depthWrite = false; mt.roughness = 0.05; mt.metalness = 0.2;
      if (mt.transmission) { mt.transmission = 0; mt.thickness = 0; } // transmission re-renders the whole scene every frame
      if (!mt.name.startsWith('GLASS_')) mt.name = 'GLASS_' + mt.name;
    }
  }

  // ---- build ----
  const body = new THREE.Group(); body.name = 'body'; rig.add(body);
  const byMat = new Map();
  for (const it of items) {
    if (it.wheel) continue;
    const key = it.mat.uuid + attrSig(it.g);
    if (!byMat.has(key)) byMat.set(key, { mat: it.mat, gs: [] });
    byMat.get(key).gs.push(it.g);
  }
  for (const { mat, gs } of byMat.values()) {
    const g = gs.length > 1 ? mergeGeometries(gs, false) : gs[0];
    if (!g) continue;
    const mesh = new THREE.Mesh(g, mat); mesh.name = mat.name || 'part';
    body.add(mesh);
  }
  for (const k of ['FL', 'FR', 'RL', 'RR']) {
    const wg = new THREE.Group(); wg.name = 'wheel_' + k; wg.position.copy(hubs[k]); rig.add(wg);
    const parts = items.filter((i) => i.wheel === k);
    const byM = new Map();
    for (const it of parts) {
      it.g.translate(-hubs[k].x, -hubs[k].y, -hubs[k].z);
      const key = it.mat.uuid + attrSig(it.g);
      if (!byM.has(key)) byM.set(key, { mat: it.mat, gs: [] });
      byM.get(key).gs.push(it.g);
    }
    for (const { mat, gs } of byM.values()) {
      const g = gs.length > 1 ? mergeGeometries(gs, false) : gs[0];
      if (g) wg.add(new THREE.Mesh(g, mat));
    }
  }
  rig.userData = {
    length: +L.toFixed(3), width: +W.toFixed(3), height: +H.toFixed(3), wheelR: +wheelR.toFixed(3),
    wheelbase: +(hubs.FL.z - hubs.RL.z).toFixed(3), track: +(hubs.FL.x * 2).toFixed(3), wheelsOk: ok,
  };
  let tris = 0; rig.traverse((o) => { if (o.isMesh) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
  let dc = 0; rig.traverse((o) => o.isMesh && dc++);
  log(`prepared: ${JSON.stringify(rig.userData)} tris=${tris} drawcalls=${dc} paint=${paint && paint.name}`);
  return rig;
}

function splitQuadrants(src) {
  const g = src.index ? src.toNonIndexed() : src;
  const names = Object.keys(g.attributes);
  const buckets = [[], [], [], []];
  const p = g.attributes.position;
  for (let t = 0; t < p.count; t += 3) {
    const cx = (p.getX(t) + p.getX(t + 1) + p.getX(t + 2)) / 3, cz = (p.getZ(t) + p.getZ(t + 1) + p.getZ(t + 2)) / 3;
    buckets[(cx > 0 ? 1 : 0) + (cz > 0 ? 2 : 0)].push(t);
  }
  return buckets.map((tris) => {
    if (!tris.length) return null;
    const out = new THREE.BufferGeometry();
    for (const n of names) {
      const a = g.attributes[n], sz = a.itemSize, arr = new Float32Array(tris.length * 3 * sz);
      let o = 0;
      const get = [a.getX, a.getY, a.getZ, a.getW];
      for (const t of tris) for (let v = 0; v < 3; v++) for (let k = 0; k < sz; k++) arr[o++] = get[k].call(a, t + v);
      out.setAttribute(n, new THREE.BufferAttribute(arr, sz, false));
    }
    out.computeBoundingBox();
    return out;
  });
}

function splitIndexed(g, start, count) {
  const out = g.clone();
  out.setIndex(Array.from(g.index.array.slice(start, start + count)));
  out.clearGroups();
  return out;
}

function triArea(g) {
  const p = g.attributes.position, idx = g.index;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let sum = 0; const n = idx ? idx.count : p.count;
  for (let i = 0; i < n; i += 3) {
    const i0 = idx ? idx.getX(i) : i, i1 = idx ? idx.getX(i + 1) : i + 1, i2 = idx ? idx.getX(i + 2) : i + 2;
    a.fromBufferAttribute(p, i0); b.fromBufferAttribute(p, i1); c.fromBufferAttribute(p, i2);
    sum += b.sub(a).cross(c.sub(a)).length() / 2;
  }
  return sum;
}
