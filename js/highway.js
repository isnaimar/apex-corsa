// Wangan-style elevated expressway: two carriageways, median, sound walls, lights, gantries, bay bridge, city around.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { pbrMaterial, fetchJSON } from './assets.js';
import { stripGeometry, wallGeometry, scatterVeg, vegList, rng } from './track.js';
import { placeCity, loadSet, BUILDINGS_TALL, BUILDINGS_MID, BUILDINGS_LOW } from './cityprops.js';

export const HW = {
  lanes: [-5.4, -1.8, 1.8, 5.4],           // our carriageway (driving direction of the track)
  oppLanes: [11.6, 15.2, 18.8, 22.4],      // oncoming carriageway (left of the median)
  oppCenter: 17, oppHalf: 8.2,
};

export function inWater(x, z) { return z < -1760 && x > 900 && x < 2600 || z < -2050; }

export async function buildHighway(track, group, Q, L, onProgress) {
  const N = track.N, hw = track.def.width / 2, night = L.night;
  const R = rng(4242);
  const roadMat = pbrMaterial('asphalt_02', { normalScale: 0.5 }); roadMat.roughness = 1; if (night) roadMat.color.set(0x8c8c8c);
  const concrete = pbrMaterial('concrete_wall_008', { normal: Q.level > 0 });
  const ground = pbrMaterial(night ? 'concrete_pavement' : 'lawn', { normal: false });
  if (night) ground.color.set(0x55585c);

  onProgress('Шоссе');
  // decks: ours [-hw-0.6, hw+0.6], median, opposite
  const oc = HW.oppCenter, oh = HW.oppHalf;
  group.add(mesh(stripGeometry(track, () => [[-hw - 0.6, 0, 0], [hw + 0.6, 0, 1]], 6, 6), roadMat, { receive: true }));
  group.add(mesh(stripGeometry(track, () => [[oc - oh, 0, 0], [oc + oh, 0, 1]], 6, 6), roadMat, { receive: true }));
  // median strip (concrete) + jersey barrier
  group.add(mesh(stripGeometry(track, () => [[hw + 0.6, 0.02, 0], [oc - oh, 0.02, 1]], 2, 2), concrete));
  group.add(mesh(jersey(track, hw + 1.1), concrete, { receive: true }));
  group.add(mesh(jersey(track, oc - oh - 0.3), concrete));
  // outer parapets + sound wall panels
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x9fc6d8, transparent: true, opacity: 0.28, roughness: 0.08, metalness: 0.2, side: THREE.DoubleSide, depthWrite: false });
  group.add(mesh(mergeGeometries([wallGeometry(track, -hw - 0.6, 1.1, 0.45), wallGeometry(track, oc + oh + 0.1, 1.1, 0.45)]), concrete, { receive: true }));
  const panelOn = (i) => Math.floor(track.s[i] / 400) % 3 !== 2;
  group.add(mesh(mergeGeometries([
    stripGeometry(track, () => [[-hw - 0.9, 1.1, 0], [-hw - 0.9, 3.6, 1]], 3, 3, panelOn),
    stripGeometry(track, () => [[oc + oh + 0.35, 1.1, 0], [oc + oh + 0.35, 3.6, 1]], 3, 3, panelOn),
  ]), glassMat));
  // deck sides + underside
  const deckMat = concrete.clone(); deckMat.color.set(0x9a9a9a); deckMat.side = THREE.DoubleSide;
  group.add(mesh(mergeGeometries([
    stripGeometry(track, () => [[-hw - 1.05, -1.6, 0], [-hw - 1.05, 0, 1]], 3, 3),
    stripGeometry(track, () => [[oc + oh + 0.55, 0, 0], [oc + oh + 0.55, -1.6, 1]], 3, 3),
    stripGeometry(track, () => [[oc + oh + 0.55, -1.6, 0], [-hw - 1.05, -1.6, 1]], 8, 8),
  ]), deckMat));

  // lane markings
  onProgress('Разметка');
  const lineMat = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.6, emissive: night ? 0x222222 : 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const lines = [];
  const dashed = (i) => Math.floor(track.s[i] / 6) % 3 === 0;
  for (const base of [0, oc]) {
    lines.push(stripGeometry(track, () => [[base - 7.4, 0.012, 0], [base - 7.2, 0.012, 1]], 1, 1));
    lines.push(stripGeometry(track, () => [[base + 7.2, 0.012, 0], [base + 7.4, 0.012, 1]], 1, 1));
    for (const l of [-3.6, 0, 3.6]) lines.push(stripGeometry(track, () => [[base + l - 0.08, 0.012, 0], [base + l + 0.08, 0.012, 1]], 1, 1, dashed));
  }
  group.add(new THREE.Mesh(mergeGeometries(lines), lineMat));

  // pillars where the deck is elevated
  onProgress('Опоры');
  {
    const pg = []; const step = 16;
    for (let i = 0; i < N; i += step) {
      const y = track.py[i]; if (y < 2.2) continue;
      for (const lat of [0, oc]) {
        const p = track.pointAt(i, lat);
        const b = new THREE.BoxGeometry(2.2, y - 1.4, 2.2); b.translate(p.x, (y - 1.4) / 2, p.z); pg.push(b.toNonIndexed());
        const cap = new THREE.BoxGeometry(11, 1.2, 2.6); cap.rotateY(Math.atan2(track.tx[i], track.tz[i])); cap.translate(p.x, y - 2.0, p.z); pg.push(cap.toNonIndexed());
      }
    }
    if (pg.length) group.add(mesh(mergeGeometries(pg), concrete, { cast: Q.level >= 2, receive: true }));
  }

  // lights on the median every 42 m (instanced poles + glow heads + light pools on the road)
  onProgress('Освещение');
  const lamps = [];
  for (let s = 0; s < track.length; s += 42) { const i = Math.floor(s / 2) % N; lamps.push(i); }
  {
    const ml = hw + 1.1 + (oc - oh - 0.3 - hw - 1.1) / 2; // middle of median
    const pole = new THREE.CylinderGeometry(0.12, 0.16, 11, 8); pole.translate(0, 5.5, 0);
    const armA = new THREE.BoxGeometry(0.12, 0.12, 5.5); armA.translate(0, 10.9, 2.75);
    const armB = armA.clone(); armB.translate(0, 0, -5.5);
    const poleGeo = mergeGeometries([pole.toNonIndexed(), armA.toNonIndexed(), armB.toNonIndexed()]);
    const headGeo = mergeGeometries([new THREE.BoxGeometry(0.5, 0.18, 1.1).translate(0, 10.8, 5.4).toNonIndexed(), new THREE.BoxGeometry(0.5, 0.18, 1.1).translate(0, 10.8, -5.4).toNonIndexed()]);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x8a9097, metalness: 0.7, roughness: 0.4 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: night ? 0xffcf8a : 0x000000, emissiveIntensity: 4 });
    const ip = new THREE.InstancedMesh(poleGeo, poleMat, lamps.length), ih = new THREE.InstancedMesh(headGeo, headMat, lamps.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
    lamps.forEach((i, k) => { const p = track.pointAt(i, ml); q.setFromAxisAngle(up, Math.atan2(track.tx[i], track.tz[i]) + Math.PI / 2); m4.compose(p, q, one); ip.setMatrixAt(k, m4); ih.setMatrixAt(k, m4); });
    group.add(ip, ih);
    if (night) {
      // fake light pools: additive radial decals on both carriageways
      const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d');
      const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(255,214,150,0.55)'); gr.addColorStop(0.5, 'rgba(255,190,120,0.18)'); gr.addColorStop(1, 'rgba(255,180,110,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
      const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
      const pm = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
      const pg = new THREE.PlaneGeometry(16, 22); pg.rotateX(-Math.PI / 2);
      const pools = new THREE.InstancedMesh(pg, pm, lamps.length * 2); let n = 0;
      for (const i of lamps) for (const lat of [ml - 5.4 - 2, ml + 5.4 + 2]) { const p = track.pointAt(i, lat); p.y += 0.03; q.setFromAxisAngle(up, Math.atan2(track.tx[i], track.tz[i])); m4.compose(p, q, one); pools.setMatrixAt(n++, m4); }
      pools.count = n; group.add(pools);
    }
  }

  // overhead sign gantries
  onProgress('Знаки');
  {
    const signs = ['WANGAN 湾岸線 →', 'DAIKOKU JCT 2 km', 'YOKOHAMA 12 km', 'TOKYO 湾岸 →', 'APEX CORSA'];
    const frame = []; const panels = new Map();
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x6f7780, metalness: 0.7, roughness: 0.45 });
    let k = 0;
    for (let s = 300; s < track.length - 100; s += 900, k++) {
      const i = Math.floor(s / 2) % N, yaw = Math.atan2(track.tx[i], track.tz[i]);
      const a = track.pointAt(i, -hw - 0.4), b = track.pointAt(i, hw + 1.2), y = track.py[i];
      for (const p of [a, b]) { const c = new THREE.BoxGeometry(0.4, 7.4, 0.4); c.translate(p.x, y + 3.7, p.z); frame.push(c.toNonIndexed()); }
      const mid = track.pointAt(i, 0.4); const beam = new THREE.BoxGeometry(hw * 2 + 2, 0.5, 0.5); beam.rotateY(yaw); beam.translate(mid.x, y + 7.2, mid.z); frame.push(beam.toNonIndexed());
      const txt = signs[k % signs.length];
      if (!panels.has(txt)) panels.set(txt, []);
      const pp = track.pointAt(i, -2.5); panels.get(txt).push({ x: pp.x, y: y + 6.0, z: pp.z, yaw });
    }
    if (frame.length) group.add(mesh(mergeGeometries(frame), steelMat));
    for (const [txt, list] of panels) {
      const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128; const g = cv.getContext('2d');
      g.fillStyle = '#0f6a3a'; g.fillRect(0, 0, 512, 128); g.strokeStyle = '#fff'; g.lineWidth = 6; g.strokeRect(8, 8, 496, 112);
      g.fillStyle = '#fff'; g.font = 'bold 54px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, 256, 66);
      const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
      const mat = new THREE.MeshStandardMaterial({ map: t, roughness: 0.5, emissive: night ? 0xffffff : 0, emissiveMap: night ? t : null, emissiveIntensity: 0.35 });
      const geo = new THREE.PlaneGeometry(8, 2);
      for (const p of list) { const m = new THREE.Mesh(geo, mat); m.position.set(p.x, p.y, p.z); m.rotation.y = p.yaw + Math.PI; group.add(m); }
    }
  }

  // ground + bay water
  onProgress('Залив');
  {
    const b = track.bounds, pad = 1400;
    const g = new THREE.PlaneGeometry(b.maxX - b.minX + pad * 2, b.maxZ - b.minZ + pad * 2, 1, 1); g.rotateX(-Math.PI / 2);
    g.translate((b.minX + b.maxX) / 2, -0.02, (b.minZ + b.maxZ) / 2);
    const uv = g.attributes.uv, pos = g.attributes.position; for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i) / 8, pos.getZ(i) / 8);
    const t = new THREE.Mesh(g, ground); t.receiveShadow = true; group.add(t);
    const water = new THREE.MeshStandardMaterial({ color: night ? 0x06121c : 0x1d4a63, roughness: 0.12, metalness: 0.6, envMapIntensity: 1.4 });
    const wg = []; // bay north + inlet under the bridge
    const w1 = new THREE.PlaneGeometry(9000, 3000); w1.rotateX(-Math.PI / 2); w1.translate(1600, 0.05, -3550); wg.push(w1);
    const w2 = new THREE.PlaneGeometry(1700, 300); w2.rotateX(-Math.PI / 2); w2.translate(1750, 0.05, -1910); wg.push(w2);
    group.add(new THREE.Mesh(mergeGeometries(wg), water));
  }

  // cable-stayed bridge towers over the inlet
  {
    const towerMat = new THREE.MeshStandardMaterial({ color: 0xdfe3e8, roughness: 0.5, metalness: 0.2 });
    const cableMat = new THREE.LineBasicMaterial({ color: 0xe8ecf0 });
    const tg = [], cables = [];
    for (const sx of [1450, 2050]) {
      const q = track.query(sx, -1800, -1, {}); const i = q.i, y = track.py[i];
      for (const lat of [-hw - 1.8, oc + oh + 1.2]) {
        const p = track.pointAt(i, lat);
        const t = new THREE.BoxGeometry(2, 70, 2.4); t.translate(p.x, 35, p.z); tg.push(t.toNonIndexed());
        for (let k = 1; k <= 10; k++) for (const dir of [-1, 1]) {
          const a = track.pointAt(i + dir * k * 11, lat); cables.push(p.x, 66 - k * 2.5, p.z, a.x, track.py[(i + dir * k * 11 + N) % N] + 0.5, a.z);
        }
      }
      const pa = track.pointAt(i, -hw - 1.8), pb = track.pointAt(i, oc + oh + 1.2);
      const beam = new THREE.BoxGeometry(Math.hypot(pa.x - pb.x, pa.z - pb.z), 2, 2); beam.rotateY(Math.atan2(pb.x - pa.x, pb.z - pa.z) + Math.PI / 2);
      beam.translate((pa.x + pb.x) / 2, 62, (pa.z + pb.z) / 2); tg.push(beam.toNonIndexed());
    }
    group.add(mesh(mergeGeometries(tg), towerMat, { cast: Q.level >= 1 }));
    const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(cables, 3));
    group.add(new THREE.LineSegments(cg, cableMat));
  }

  // city around the expressway
  onProgress('Город');
  await placeCity(group, Q, night, {
    R, clearOf: (x, z, r) => { if (inWater(x, z)) return false; const q = track.query(x, z, -1, {}); return q.d < -hw - 6 - r || q.d > oc + oh + 6 + r; },
    area: track.bounds, pad: 380, counts: [[70, 110, 170], [90, 150, 230], [70, 120, 200]][Q.level], cull: track.cullables,
    sets: [BUILDINGS_TALL, BUILDINGS_MID, BUILDINGS_LOW],
  });

  // trees on the ground along the road
  const veg = await fetchJSON('assets/veg/veg.json');
  const list = vegList(veg, ['island_tree_01', 'tree_small_02', 'jacaranda_tree']);
  if (list.length) {
    const pos = [];
    for (let k = 0; k < [250, 450, 800][Q.level]; k++) {
      const i = Math.floor(R() * N), side = R() < 0.5 ? -1 : 1;
      const lat = side < 0 ? -hw - 8 - R() * 40 : oc + oh + 8 + R() * 40;
      const p = track.pointAt(i, lat); if (inWater(p.x, p.z)) continue;
      pos.push({ x: p.x, y: 0, z: p.z, s: 0.8 + R() * 0.6, v: Math.floor(R() * list.length) });
    }
    await scatterVeg(group, Q, list, pos, Q.level >= 2);
  }
  // life: gulls over the bay near the bridge, a news helicopter over the city, boats in the bay
  const { addGulls, addHelicopter, addBoats } = await import('./life.js');
  await addGulls(track, [[1750, -1800, 30], [1300, -1500, 26]], [4, 6, 9][Q.level]);
  await addHelicopter(track, 2400, -600, 500, 160);
  await addBoats(track, [[1150, -1900, 2450, -2300, 0.05, [2, 4, 6][Q.level]], [800, -2600, 2600, -2700, 0.05, 3]]);
}

function mesh(geo, mat, { cast = false, receive = false } = {}) { const m = new THREE.Mesh(geo, mat); m.castShadow = cast; m.receiveShadow = receive; return m; }

// jersey barrier profile along the track
function jersey(track, lat) {
  const cols = [[lat - 0.3, 0, 0], [lat - 0.22, 0.25, 0.2], [lat - 0.1, 0.85, 0.5], [lat + 0.1, 0.85, 0.6], [lat + 0.22, 0.25, 0.8], [lat + 0.3, 0, 1]];
  return stripGeometry(track, () => cols, 2, 3);
}
