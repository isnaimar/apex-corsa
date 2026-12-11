// Metro City: open-world island with a street grid, river + 2 bridges, Times Square, central park with lake,
// downtown towers, suburbs, waterfront with Ferris wheel. Cars collide with blocks (no track walls here).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { pbrMaterial, fetchJSON } from './assets.js';
import { scatterVeg, vegList, instanceProto, rng } from './track.js';
import { loadSet, placeProps, emitBuildingLists, BUILDINGS_TALL, BUILDINGS_MID, BUILDINGS_LOW } from './cityprops.js';
import { FACADE_STYLE, facadeMaterial } from './facade.js';
import { addPedestrians, addGulls, addPigeons, addHelicopter, addBoats, addFerris, addFountainJets } from './life.js';

// ------------------------------------------------------------------ layout
export const M = {
  XW: [-520, -390, -260, -130, 0],          // avenues west of the river
  XE: [210, 340, 470],                      // avenues east of the river
  Z: [-520, -390, -260, -130, 0, 130, 260, 390, 520],
  RIVER: [60, 150],                         // river x-range
  BRIDGES: [-260, 260],                     // streets that cross the river
  HALF: 8,                                  // road half width
  SIDEWALK: 5,
  EDGE: 535,                                // island edge (sea beyond)
  PARK: [-390, 130, -130, 390],             // x0,z0,x1,z1 (roads inside removed)
  TIMES: [-260, -130, -130, 0],
};
const X_ALL = [...M.XW, ...M.XE];

// road segments: [x0,z0,x1,z1]
export function metroRoads() {
  const segs = [];
  const inPark = (x, z) => x > M.PARK[0] + 1 && x < M.PARK[2] - 1 && z > M.PARK[1] + 1 && z < M.PARK[3] - 1;
  for (const x of X_ALL) for (let k = 0; k < M.Z.length - 1; k++) {
    const z0 = M.Z[k], z1 = M.Z[k + 1];
    if (inPark(x, (z0 + z1) / 2)) continue;
    segs.push([x, z0, x, z1]);
  }
  for (const z of M.Z) {
    const runs = [[M.XW[0], M.XW[M.XW.length - 1]], [M.XE[0], M.XE[M.XE.length - 1]]];
    if (M.BRIDGES.includes(z)) runs.push([M.XW[M.XW.length - 1], M.XE[0]]);
    for (const [a, b] of runs) {
      const xs = [...X_ALL.filter((x) => x >= a && x <= b)];
      for (let k = 0; k < xs.length - 1; k++) { if (inPark((xs[k] + xs[k + 1]) / 2, z)) continue; segs.push([xs[k], z, xs[k + 1], z]); }
    }
  }
  return segs;
}

// blocks between roads: [x0,z0,x1,z1, kind]
export function metroBlocks() {
  const out = [];
  const cols = [];
  for (let k = 0; k < M.XW.length - 1; k++) cols.push([M.XW[k], M.XW[k + 1], 'w']);
  for (let k = 0; k < M.XE.length - 1; k++) cols.push([M.XE[k], M.XE[k + 1], 'e']);
  for (const [x0, x1, side] of cols) for (let k = 0; k < M.Z.length - 1; k++) {
    const z0 = M.Z[k], z1 = M.Z[k + 1], cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    let kind;
    if (cx > M.PARK[0] && cx < M.PARK[2] && cz > M.PARK[1] && cz < M.PARK[3]) kind = 'park';
    else if (cx > M.TIMES[0] && cx < M.TIMES[2] && cz > M.TIMES[1] && cz < M.TIMES[3]) kind = 'times';
    else if (side === 'w') kind = cz < 0 ? 'downtown' : 'mid';
    else kind = cz < 130 ? 'mid' : 'suburb';
    out.push([x0, z0, x1, z1, kind]);
  }
  return out;
}

// race route over the grid (Metro GP)
export const METRO_ROUTE = [[-390, 390], [-390, -390], [-130, -390], [-130, -260], [470, -260], [470, 260], [0, 260], [0, 390]];

// loops that ambient traffic drives (every edge lies on a road)
export const METRO_TRAFFIC_LOOPS = [
  [[-520, -520], [-130, -520], [-130, -130], [-520, -130]],
  [[-260, -260], [0, -260], [0, 130], [-260, 130]],
  [[210, -520], [470, -520], [470, 520], [210, 520]],
  [[-130, -260], [470, -260], [470, 260], [0, 260], [0, -130], [-130, -130]],
  [[-520, 390], [0, 390], [0, 520], [-520, 520]],
  [[-520, -130], [-390, -130], [-390, 520], [-520, 520]],
  [[340, -390], [470, -390], [470, 0], [340, 0]],
  METRO_ROUTE,
];

// ------------------------------------------------------------------ colliders
export class Colliders {
  constructor() { this.rects = []; this.circles = []; this.cell = 60; this.grid = new Map(); }
  addRect(x0, z0, x1, z1) { this.rects.push([Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1)]); }
  addCircle(x, z, r) { this.circles.push([x, z, r]); }
  build() {
    this.grid.clear();
    const put = (o, x0, z0, x1, z1) => {
      for (let i = Math.floor(x0 / this.cell); i <= Math.floor(x1 / this.cell); i++) for (let j = Math.floor(z0 / this.cell); j <= Math.floor(z1 / this.cell); j++) {
        const k = i * 7919 + j; if (!this.grid.has(k)) this.grid.set(k, []); this.grid.get(k).push(o);
      }
    };
    // resolve() only reads the cell under a car's circle centre, so every solid is also registered in the cells within
    // the car's reach (1 m radius): otherwise a car brushing a wall just across a cell border clipped straight through it
    const M = 1.5;
    for (const r of this.rects) put(r, r[0] - M, r[1] - M, r[2] + M, r[3] + M);
    for (const c of this.circles) put(c, c[0] - c[2] - M, c[1] - c[2] - M, c[0] + c[2] + M, c[1] + c[2] + M);
  }
  // push the car (two circles along its length) out of solids; returns impact speed
  resolve(v) {
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw), la = (v.dims.length || 4.4) * 0.28, rad = 1.0;
    for (const k of [-1, 1]) {
      const cx = v.x + fx * la * k, cz = v.z + fz * la * k;
      const list = this.grid.get(Math.floor(cx / this.cell) * 7919 + Math.floor(cz / this.cell)); if (!list) continue;
      for (const o of list) {
        let nx, nz, pen;
        if (o.length === 4) {
          const px = Math.max(o[0], Math.min(cx, o[2])), pz = Math.max(o[1], Math.min(cz, o[3]));
          let dx = cx - px, dz = cz - pz; const d = Math.hypot(dx, dz);
          if (d >= rad) continue;
          if (d < 1e-4) { // centre inside: push along the shallowest axis
            const l = cx - o[0], r = o[2] - cx, t = cz - o[1], b = o[3] - cz, m = Math.min(l, r, t, b);
            nx = m === l ? -1 : m === r ? 1 : 0; nz = m === t ? -1 : m === b ? 1 : 0; pen = m + rad;
          } else { nx = dx / d; nz = dz / d; pen = rad - d; }
        } else {
          let dx = cx - o[0], dz = cz - o[1]; const d = Math.hypot(dx, dz);
          if (d >= o[2] + rad || d < 1e-4) continue;
          nx = dx / d; nz = dz / d; pen = o[2] + rad - d;
        }
        v.x += nx * pen; v.z += nz * pen;
        const sy = Math.sin(v.yaw), cy = Math.cos(v.yaw);
        let wx = v.u * sy + v.w * cy, wz = v.u * cy - v.w * sy;
        const vn = wx * nx + wz * nz;
        if (vn < 0) {
          wx -= nx * vn * 1.3; wz -= nz * vn * 1.3; wx *= 0.97; wz *= 0.97;
          v.u = wx * sy + wz * cy; v.w = wx * cy - wz * sy; v.r *= 0.75;
          v.impact = Math.max(v.impact, -vn);
        }
      }
    }
  }
}

export function metroColliders() {
  const C = new Colliders();
  // Buildings get their own footprint rects in buildMetro (no more whole-block boxes that stopped cars on the
  // empty sidewalk / plazas); trees, lamps and props get circles there too.
  // park: lake + monuments
  const P = M.PARK, pcx = (P[0] + P[2]) / 2, pcz = (P[1] + P[3]) / 2;
  for (let a = 0; a < Math.PI * 2; a += Math.PI / 6) C.addCircle(pcx - 40 + Math.cos(a) * 34, pcz + 50 + Math.sin(a) * 20, 18);
  C.addCircle(pcx + 40, pcz - 40, 9); // fountain
  // waterfront strips between the river and the outer avenues are open promenades; river banks are solid
  for (const [z0, z1] of [[-M.EDGE - 40, M.BRIDGES[0] - M.HALF - 1], [M.BRIDGES[0] + M.HALF + 1, M.BRIDGES[1] - M.HALF - 1], [M.BRIDGES[1] + M.HALF + 1, M.EDGE + 40]])
    C.addRect(M.RIVER[0], z0, M.RIVER[1], z1);
  // bridge railings
  for (const z of M.BRIDGES) {
    C.addRect(M.RIVER[0] - 2, z - M.HALF - 1.6, M.RIVER[1] + 2, z - M.HALF - 0.8); C.addRect(M.RIVER[0] - 2, z + M.HALF + 0.8, M.RIVER[1] + 2, z + M.HALF + 1.6);
    for (const ex of [M.RIVER[0] - 4.2, M.RIVER[1] + 4.2]) for (const sd of [-1, 1]) C.addRect(ex - 1.2, z + sd * (M.HALF + 2.1) - 1.2, ex + 1.2, z + sd * (M.HALF + 2.1) + 1.2); // stone portals
  }
  // island edge
  const E = M.EDGE, T = 60;
  C.addRect(-E - T, -E - T, E + T, -E); C.addRect(-E - T, E, E + T, E + T); C.addRect(-E - T, -E, -E, E); C.addRect(E, -E, E + T, E);
  // promenade ends between waterfront and edge are open; Ferris wheel + Liberty pedestal
  C.addCircle(30, -60, 7); C.addCircle(-60, 470, 9);
  C.build();
  return C;
}

// ------------------------------------------------------------------ world
export async function buildMetro(track, group, Q, L, onProgress) {
  const night = L.night, R = rng(777);
  const road = pbrMaterial('asphalt_02', { normalScale: 0.5 }); road.roughness = 1; if (night) road.color.set(0x8e8e8e);
  const walk = pbrMaterial('concrete_pavement', { normal: Q.level > 0 });
  const lawn = pbrMaterial('lawn', { normal: false });
  const concrete = pbrMaterial('concrete_wall_008', { normal: false });
  const segs = metroRoads(), blocks = metroBlocks();

  onProgress('Улицы');
  // ground slab (sidewalk level) for the whole island, roads on top
  {
    const gw = new THREE.PlaneGeometry(M.RIVER[0] + M.EDGE, M.EDGE * 2); gw.rotateX(-Math.PI / 2); gw.translate((M.RIVER[0] - M.EDGE) / 2, 0, 0); uvWorld(gw, 4);
    const ge = new THREE.PlaneGeometry(M.EDGE - M.RIVER[1], M.EDGE * 2); ge.rotateX(-Math.PI / 2); ge.translate((M.EDGE + M.RIVER[1]) / 2, 0, 0); uvWorld(ge, 4);
    const m = new THREE.Mesh(mergeGeometries([gw, ge]), walk); m.receiveShadow = true; group.add(m);
  }
  const roadGeos = [], lineGeos = [], dashGeos = [];
  for (const [x0, z0, x1, z1] of segs) {
    const vert = x0 === x1, len = vert ? Math.abs(z1 - z0) : Math.abs(x1 - x0);
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const g = new THREE.PlaneGeometry(vert ? M.HALF * 2 : len + M.HALF * 2, vert ? len + M.HALF * 2 : M.HALF * 2); g.rotateX(-Math.PI / 2); g.translate(cx, 0.02, cz); uvWorld(g, 6, vert); roadGeos.push(g);
    // centre double line + lane dashes
    for (const o of [-0.2, 0.2]) { const l = new THREE.PlaneGeometry(vert ? 0.14 : len - 20, vert ? len - 20 : 0.14); l.rotateX(-Math.PI / 2); l.translate(cx + (vert ? o : 0), 0.035, cz + (vert ? 0 : o)); lineGeos.push(l); }
    for (const o of [-M.HALF / 2, M.HALF / 2]) for (let t = -len / 2 + 12; t < len / 2 - 12; t += 9) {
      const d = new THREE.PlaneGeometry(vert ? 0.12 : 3, vert ? 3 : 0.12); d.rotateX(-Math.PI / 2); d.translate(cx + (vert ? o : t), 0.035, cz + (vert ? t : o)); dashGeos.push(d);
    }
  }
  // intersections: zebra crossings
  const zebra = [];
  const inter = new Set(); for (const [x0, z0, x1, z1] of segs) { inter.add(x0 + ',' + z0); inter.add(x1 + ',' + z1); }
  for (const k of inter) {
    const [x, z] = k.split(',').map(Number);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (let s = -M.HALF + 1; s < M.HALF - 0.5; s += 1.4) {
        const b = new THREE.PlaneGeometry(dx ? 3 : 0.7, dx ? 0.7 : 3); b.rotateX(-Math.PI / 2);
        b.translate(x + dx * (M.HALF + 2.5) + (dx ? 0 : s), 0.035, z + dz * (M.HALF + 2.5) + (dz ? 0 : s)); zebra.push(b);
      }
    }
  }
  group.add(Object.assign(new THREE.Mesh(mergeGeometries(roadGeos), road), { receiveShadow: true }));
  const lineMat = new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const yel = lineMat.clone(); yel.color.set(0xe8b000);
  group.add(new THREE.Mesh(mergeGeometries(lineGeos), yel), new THREE.Mesh(mergeGeometries([...dashGeos, ...zebra]), lineMat));

  // river, sea, bridges, embankments
  onProgress('Река и мосты');
  const water = new THREE.MeshStandardMaterial({ color: night ? 0x07131d : 0x245a73, roughness: 0.1, metalness: 0.65, envMapIntensity: 1.5 });
  {
    const wg = [];
    const r = new THREE.PlaneGeometry(M.RIVER[1] - M.RIVER[0], M.EDGE * 2 + 200); r.rotateX(-Math.PI / 2); r.translate((M.RIVER[0] + M.RIVER[1]) / 2, -2.2, 0); wg.push(r);
    const sea = new THREE.PlaneGeometry(9000, 9000); sea.rotateX(-Math.PI / 2); sea.translate(0, -2.2, 0); wg.push(sea);
    const wm = new THREE.Mesh(mergeGeometries(wg), water); wm.renderOrder = -1; group.add(wm);
    const walls = [];
    for (const x of M.RIVER) { const w = new THREE.BoxGeometry(1.2, 3, M.EDGE * 2); w.translate(x, -0.9, 0); walls.push(w); }
    const edge = []; for (const [w, d, x, z] of [[M.EDGE * 2 + 2, 1.2, 0, -M.EDGE], [M.EDGE * 2 + 2, 1.2, 0, M.EDGE], [1.2, M.EDGE * 2, -M.EDGE, 0], [1.2, M.EDGE * 2, M.EDGE, 0]]) { const b = new THREE.BoxGeometry(w, 3.2, d); b.translate(x, -0.9, z); edge.push(b); }
    group.add(new THREE.Mesh(mergeGeometries([...walls, ...edge]), concrete));
    // bridges: tied steel arch over the river — smooth tube arches with a slight inward lean, braced at the crown,
    // thin hangers down to the deck edge girders, open railings, stone portals at both ends
    const deckG = [], archG = [], railG = [], stoneG = [];
    const span = M.RIVER[1] - M.RIVER[0], cx = (M.RIVER[0] + M.RIVER[1]) / 2, len = span + 8, rise = 17;
    const zEdge = M.HALF + 1.2;                         // railing line (matches the railing colliders)
    for (const z of M.BRIDGES) {
      const d = new THREE.BoxGeometry(len, 1.4, M.HALF * 2 + 3.2); d.translate(cx, -0.69, z); deckG.push(d);
      for (const side of [-1, 1]) {
        // edge girder under the arch feet
        const gd = new THREE.BoxGeometry(len - 2, 0.9, 0.7); gd.translate(cx, 0.1, z + side * (zEdge + 0.75)); archG.push(gd);
        // arch: from bank to bank, leaning 1.6 m inward at the crown
        const pts = [];
        for (let k = 0; k <= 24; k++) {
          const t = k / 24, x = M.RIVER[0] - 1 + t * (span + 2), s = Math.sin(t * Math.PI);
          pts.push(new THREE.Vector3(x, 0.4 + s * rise, z + side * (zEdge + 0.75 - s * 1.6)));
        }
        const curve = new THREE.CatmullRomCurve3(pts);
        archG.push(new THREE.TubeGeometry(curve, 40, 0.6, 8, false));
        // hangers every ~7.5 m (thin, slightly converging with the arch)
        for (let k = 2; k <= 22; k += 2) {
          const p = curve.getPoint(k / 24), hb = new THREE.Vector3(p.x, 0.5, z + side * (zEdge + 0.75));
          const dir = p.clone().sub(hb), h = dir.length(); if (h < 1.5) continue;
          const c = new THREE.CylinderGeometry(0.07, 0.07, h, 5);
          c.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
          c.translate((hb.x + p.x) / 2, (hb.y + p.y) / 2, (hb.z + p.z) / 2); archG.push(c);
        }
        // open railing: top + mid rail on posts every 2.5 m
        for (const y of [1.1, 0.6]) { const r = new THREE.BoxGeometry(len - 2, 0.09, 0.09); r.translate(cx, y, z + side * zEdge); railG.push(r); }
        for (let x = M.RIVER[0] - 3; x <= M.RIVER[1] + 3; x += 2.5) { const p = new THREE.BoxGeometry(0.1, 1.15, 0.1); p.translate(x, 0.58, z + side * zEdge); railG.push(p); }
        // stone portals at the four corners
        for (const ex of [M.RIVER[0] - 4.2, M.RIVER[1] + 4.2]) {
          const b = new THREE.BoxGeometry(2.4, 3.2, 2.4); b.translate(ex, 1.6, z + side * (zEdge + 0.9)); stoneG.push(b);
          const cap = new THREE.BoxGeometry(2.9, 0.4, 2.9); cap.translate(ex, 3.4, z + side * (zEdge + 0.9)); stoneG.push(cap);
        }
      }
      // cross braces between the two arches near the crown (well above traffic)
      for (const t of [0.32, 0.41, 0.5, 0.59, 0.68]) {
        const s = Math.sin(t * Math.PI), y = 0.4 + s * rise, w = 2 * (zEdge + 0.75 - s * 1.6);
        const b = new THREE.BoxGeometry(0.45, 0.45, w); b.translate(M.RIVER[0] - 1 + t * (span + 2), y, z); archG.push(b);
      }
    }
    group.add(new THREE.Mesh(mergeGeometries(deckG), concrete));
    group.add(new THREE.Mesh(mergeGeometries(stoneG), concrete));
    const steel = new THREE.MeshStandardMaterial({ color: 0xe9edf1, metalness: 0.45, roughness: 0.38 });
    const railMat = new THREE.MeshStandardMaterial({ color: 0x3a4048, metalness: 0.6, roughness: 0.45 });
    const ng = (gs) => mergeGeometries(gs.map((g) => (g.index ? g.toNonIndexed() : g)));
    group.add(Object.assign(new THREE.Mesh(ng(archG), steel), { castShadow: Q.level >= 1 }));
    group.add(new THREE.Mesh(ng(railG), railMat));
  }

  // park
  onProgress('Парк');
  {
    const P = M.PARK, w = P[2] - P[0] - 2 * (M.HALF + M.SIDEWALK), d = P[3] - P[1] - 2 * (M.HALF + M.SIDEWALK);
    const g = new THREE.PlaneGeometry(w, d); g.rotateX(-Math.PI / 2); g.translate((P[0] + P[2]) / 2, 0.03, (P[1] + P[3]) / 2); uvWorld(g, 4);
    group.add(Object.assign(new THREE.Mesh(g, lawn), { receiveShadow: true }));
    const pcx = (P[0] + P[2]) / 2, pcz = (P[1] + P[3]) / 2;
    const lake = new THREE.Mesh(ellipseGeo(pcx - 40, pcz + 50, 52, 36, 0.06), water); group.add(lake);
    const rim = new THREE.Mesh(ellipseRing(pcx - 40, pcz + 50, 52, 36, 1.4, 0.07), concrete); group.add(rim);
    // footpaths: cross + ring
    const pathMat = walk.clone(); pathMat.color.set(0xcbbfa8);
    const pg = [];
    for (const [w2, d2] of [[w, 5], [5, d]]) { const p = new THREE.PlaneGeometry(w2, d2); p.rotateX(-Math.PI / 2); p.translate(pcx + (w2 === 5 ? 40 : 0), 0.045, pcz + (d2 === 5 ? -40 : 0)); uvWorld(p, 4); pg.push(p); }
    pg.push(ellipseRing(pcx + 40, pcz - 40, 22, 22, 4, 0.046));
    group.add(Object.assign(new THREE.Mesh(mergeGeometries(pg), pathMat), { receiveShadow: true }));
    // the old east-bank suburb (lone houses) is now open green: one lawn mesh for all its blocks
    const sg = [];
    for (const [x0, z0, x1, z1, kind] of blocks) {
      if (kind !== 'suburb') continue;
      const o = M.HALF + M.SIDEWALK, b = new THREE.PlaneGeometry(x1 - x0 - 2 * o, z1 - z0 - 2 * o); b.rotateX(-Math.PI / 2); b.translate((x0 + x1) / 2, 0.03, (z0 + z1) / 2); uvWorld(b, 4); sg.push(b);
    }
    if (sg.length) group.add(Object.assign(new THREE.Mesh(mergeGeometries(sg), lawn), { receiveShadow: true }));
  }

  // trees: sidewalks + park + suburbs
  onProgress('Деревья');
  const veg = await fetchJSON('assets/veg/veg.json');
  const tlist = vegList(veg, ['tree_small_02', 'island_tree_01', 'jacaranda_tree']);
  const treePos = [];
  const step = [26, 18, 13][Q.level];
  for (const [x0, z0, x1, z1] of segs) {
    const vert = x0 === x1, len = vert ? Math.abs(z1 - z0) : Math.abs(x1 - x0);
    for (let t = 16; t < len - 16; t += step) for (const side of [-1, 1]) {
      const x = vert ? x0 + side * (M.HALF + 3.6) : Math.min(x0, x1) + t, z = vert ? Math.min(z0, z1) + t : z0 + side * (M.HALF + 3.6);
      if (x > M.RIVER[0] - 3 && x < M.RIVER[1] + 3) continue;
      treePos.push({ x, y: 0, z, s: 0.55 + R() * 0.25, v: Math.floor(R() * tlist.length) });
    }
  }
  const P = M.PARK, pcx = (P[0] + P[2]) / 2, pcz = (P[1] + P[3]) / 2;
  for (let k = 0; k < [120, 220, 380][Q.level]; k++) {
    const x = P[0] + 16 + R() * (P[2] - P[0] - 32), z = P[1] + 16 + R() * (P[3] - P[1] - 32);
    if (((x - pcx + 40) / 60) ** 2 + ((z - pcz - 50) / 44) ** 2 < 1) continue; // lake
    if (Math.abs(x - pcx - 40) < 6 || Math.abs(z - pcz + 40) < 6 || Math.hypot(x - pcx - 40, z - pcz + 40) < 30) continue; // paths + fountain
    treePos.push({ x, y: 0, z, s: 0.8 + R() * 0.5, v: Math.floor(R() * tlist.length) });
  }
  // a few loose trees on the green east-bank blocks
  for (const [x0, z0, x1, z1, kind] of blocks) {
    if (kind !== 'suburb') continue;
    for (let k = 0; k < [4, 6, 9][Q.level]; k++) treePos.push({ x: x0 + 24 + R() * (x1 - x0 - 48), y: 0, z: z0 + 24 + R() * (z1 - z0 - 48), s: 0.8 + R() * 0.5, v: Math.floor(R() * tlist.length) });
  }
  if (tlist.length) await scatterVeg(group, Q, tlist, treePos, Q.level >= 2);
  track.treePos = treePos;
  if (track.colliders) for (const t of treePos) track.colliders.addCircle(t.x, t.z, 0.35); // trunks

  // buildings by district
  onProgress('Здания');
  const pool = [...await loadSet(BUILDINGS_TALL), ...await loadSet(BUILDINGS_MID), ...await loadSet(BUILDINGS_LOW)].filter((p) => p.w > 4 && p.d > 4 && p.w < 120 && p.d < 120);
  const byH = (lo, hi) => pool.filter((p) => p.h >= lo && p.h <= hi);
  const sets = { downtown: byH(38, 220), times: byH(30, 220), mid: byH(12, 60), suburb: byH(5, 14) };
  if (!sets.suburb.length) sets.suburb = sets.mid;
  const lists = new Map();
  const put = (p, x, z, ry, s) => {
    if (!lists.has(p)) lists.set(p, []); lists.get(p).push({ x, y: 0, z, ry, s });
    // footprint hitbox (yaw is always a multiple of 90 degrees here); 0.3 m shrink so cars don't snag on facades
    if (track.colliders) { const side = Math.abs(Math.sin(ry)) > 0.5, hx = ((side ? p.d : p.w) * s) / 2 - 0.3, hz = ((side ? p.w : p.d) * s) / 2 - 0.3; track.colliders.addRect(x - hx, z - hz, x + hx, z + hz); }
  };
  const lots = []; // open corners → plazas / cafes
  for (const [x0, z0, x1, z1, kind] of blocks) {
    if (kind === 'park' || kind === 'suburb') continue; // suburb = open green now (see the park section)
    const set = sets[kind]; if (!set || !set.length) continue;
    const inset = M.HALF + M.SIDEWALK + 1;
    const bx0 = x0 + inset, bz0 = z0 + inset, bx1 = x1 - inset, bz1 = z1 - inset;
    const maxDep = Math.min(bx1 - bx0, bz1 - bz0) / 2 - 1;
    const edges = [[bx0, bz0, bx1, bz0, Math.PI], [bx1, bz0, bx1, bz1, Math.PI / 2], [bx1, bz1, bx0, bz1, 0], [bx0, bz1, bx0, bz0, -Math.PI / 2]];
    const occ = [];
    for (const [ax, az, cx2, cz2, yaw] of edges) {
      const len = Math.hypot(cx2 - ax, cz2 - az), ux = (cx2 - ax) / len, uz = (cz2 - az) / len;
      const nx = Math.sin(yaw), nz = Math.cos(yaw);
      let t = kind === 'suburb' ? 4 : 0;
      while (t < len - 6) {
        let p = null, sc = 1;
        for (let tries = 0; tries < 8 && !p; tries++) {
          const c = set[Math.floor(R() * set.length)]; const s = 0.88 + R() * 0.24;
          if (c.d * s <= maxDep && t + c.w * s <= len + 2) { p = c; sc = s; }
        }
        if (!p) {
          // open corner -> plaza, unless a building of the previous edge already stands there; reserve it for the next edges
          const lx = ax + ux * (t + 7) - nx * 7, lz = az + uz * (t + 7) - nz * 7;
          if (len - t > 14 && !occ.some((o) => Math.hypot(o.x - lx, o.z - lz) < o.r + 6.5)) { lots.push([lx, lz, yaw]); occ.push({ x: lx, z: lz, r: 9 }); }
          break;
        }
        const wid = p.w * sc, dep = p.d * sc;
        const cxp = ax + ux * (t + wid / 2) - nx * (dep / 2), czp = az + uz * (t + wid / 2) - nz * (dep / 2);
        const r = Math.max(wid, dep) / 2;
        if (!occ.some((o) => Math.hypot(o.x - cxp, o.z - czp) < (o.r + r) * 0.72)) { put(p, cxp, czp, yaw, sc); occ.push({ x: cxp, z: czp, r }); }
        t += wid + (kind === 'suburb' ? 6 + R() * 8 : 0.5 + R() * 2);
      }
    }
  }
  track.metroLots = lots;
  const lit = new Map();
  const matFor = (m) => {
    if (!night || !m.map) return m;
    if (!lit.has(m)) { const n = m.clone(); n.emissiveMap = m.map; n.emissive = new THREE.Color(0xffd7a0); n.emissiveIntensity = 0.5; lit.set(m, n); }
    return lit.get(m);
  };
  emitBuildingLists(group, lists, { Q, night, cell: 260, cull: track.cullables, matFor });
  onProgress('Улицы оживают');
  await dressMetro(track, group, Q, night, R, segs, blocks, matFor);
}

// ------------------------------------------------------------------ street furniture, cafes, landmarks, life
async function dressMetro(track, group, Q, night, R, segs, blocks, matFor) {
  const lvl = Q.level, cull = track.cullables;
  const items = new Map(); // name -> at[]
  const add = (name, x, z, ry = 0, s = 1, piece = undefined, y = 0) => { if (!items.has(name)) items.set(name, []); items.get(name).push({ x, y, z, ry, s, piece }); };
  const inRiver = (x) => x > M.RIVER[0] - 2 && x < M.RIVER[1] + 2;
  const P = M.PARK, pcx = (P[0] + P[2]) / 2, pcz = (P[1] + P[3]) / 2;
  const nearPark = (x, z) => x > P[0] + 9 && x < P[2] - 9 && z > P[1] + 9 && z < P[3] - 9;

  // --- along every street: lamps (procedural 48-tri instanced instead of 7.8k-tri p_lamp.glb!), plus street furniture
  const lampStep = [42, 34, 28][lvl];
  const lamps = [];
  const furn = [[0, 'l_cityitems'], [11, 'l_cityitems'], [8, 'l_cityitems'], [2, 'l_cityitems'], [12, 'l_cityitems'], [9, 'p_props2'], [3, 'p_props2'], [6, 'p_props2'], [15, 'l_cityitems'], [20, 'l_cityitems']];
  let fk = 0, stopK = 0;
  for (const [x0, z0, x1, z1] of segs) {
    const vert = x0 === x1, len = vert ? Math.abs(z1 - z0) : Math.abs(x1 - x0);
    for (const side of [-1, 1]) {
      for (let t = 16; t < len - 14; t += lampStep) {
        const x = vert ? x0 + side * (M.HALF + 1.3) : Math.min(x0, x1) + t, z = vert ? Math.min(z0, z1) + t : z0 + side * (M.HALF + 1.3);
        if (inRiver(x)) continue;
        // lamp arm (-X in model) points at the road
        const ry = vert ? (side > 0 ? Math.PI : 0) : (side > 0 ? Math.PI / 2 : -Math.PI / 2);
        lamps.push({ x, z, ry });
        if (track.colliders) track.colliders.addCircle(x, z, 0.35);
        // furniture half-way to the next lamp, a little further from the kerb
        const t2 = t + lampStep / 2; if (t2 > len - 14) continue;
        const fx = vert ? x0 + side * (M.HALF + 2.6) : Math.min(x0, x1) + t2, fz = vert ? Math.min(z0, z1) + t2 : z0 + side * (M.HALF + 2.6);
        if (inRiver(fx)) continue;
        if ((stopK++ % 9) === 4) { add('p_props2', fx + (vert ? side * 1.2 : 0), fz + (vert ? 0 : side * 1.2), ry + Math.PI / 2, 1, 0); continue; } // bus stop
        if (lvl === 0 && (fk & 1)) { fk++; continue; }
        const [pc, nm] = furn[fk++ % furn.length]; add(nm, fx, fz, ry + Math.PI / 2, 1, pc);
      }
    }
  }
  if (lamps.length) {
    const pole = new THREE.CylinderGeometry(0.08, 0.13, 8.3, 6); pole.translate(0, 4.15, 0);
    const arm = new THREE.BoxGeometry(1.5, 0.12, 0.12); arm.translate(-0.75, 8.28, 0);
    const poleGeo = mergeGeometries([pole.toNonIndexed(), arm.toNonIndexed()]);
    const headGeo = new THREE.BoxGeometry(0.65, 0.14, 0.32); headGeo.translate(-1.35, 8.2, 0);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x343940, metalness: 0.65, roughness: 0.4 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: night ? 0xffe2b0 : 0x000000, emissiveIntensity: 3 });
    const ip = new THREE.InstancedMesh(poleGeo, poleMat, lamps.length);
    const ih = new THREE.InstancedMesh(headGeo, headMat, lamps.length);
    const m4 = new THREE.Matrix4(), qq = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), ps = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    lamps.forEach((l, i) => { qq.setFromAxisAngle(up, l.ry); m4.compose(ps.set(l.x, 0, l.z), qq, one); ip.setMatrixAt(i, m4); ih.setMatrixAt(i, m4); });
    ip.computeBoundingSphere(); ih.computeBoundingSphere();
    group.add(ip, ih);
    // --- night: warm light pools under every lamp (1 instanced draw for the whole city)
    if (night) {
      const cv = document.createElement('canvas'); cv.width = cv.height = 64; const c2 = cv.getContext('2d');
      const gr = c2.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,200,130,0.9)'); gr.addColorStop(0.5, 'rgba(255,170,90,0.35)'); gr.addColorStop(1, 'rgba(255,150,80,0)');
      c2.fillStyle = gr; c2.fillRect(0, 0, 64, 64);
      const poolMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
      const pg = new THREE.PlaneGeometry(16, 16); pg.rotateX(-Math.PI / 2);
      const pools = new THREE.InstancedMesh(pg, poolMat, lamps.length);
      lamps.forEach((l, i) => {
        const ax = -Math.cos(l.ry), az = Math.sin(l.ry);
        m4.makeTranslation(l.x + ax * 2.2, 0.06, l.z + az * 2.2); pools.setMatrixAt(i, m4);
      });
      pools.renderOrder = 2; pools.computeBoundingSphere(); group.add(pools);
    }
  }
  // --- traffic lights on intersection corners
  const inter = new Map(); for (const [x0, z0, x1, z1] of segs) { for (const k of [x0 + ',' + z0, x1 + ',' + z1]) inter.set(k, (inter.get(k) || 0) + 1); }
  for (const [k, n] of inter) {
    if (n < 3) continue; const [x, z] = k.split(',').map(Number); if (inRiver(x)) continue;
    const o = M.HALF + 1.2;
    add('l_cityitems', x - o, z - o, Math.PI, 1, 6); add('l_cityitems', x + o, z + o, 0, 1, 6);
  }

  // --- cafes / food stalls / plazas on the open lots, with tents, tables (benches), planters and pigeons
  const pigeonSpots = [];
  const lots = track.metroLots || [];
  lots.forEach(([x, z, yaw], i) => {
    const f = [Math.sin(yaw), Math.cos(yaw)], r = [Math.cos(yaw), -Math.sin(yaw)];
    const at = (a, b) => [x + r[0] * a + f[0] * b, z + r[1] * a + f[1] * b];
    const k = i % 4;
    if (k === 0) { const [a, b] = at(0, -1); add('p_kiosk', a, b, yaw); }
    if (k === 1) { const [a, b] = at(-2, 0); add('p_foodcart', a, b, yaw); const [c, d] = at(3, 1); add('p_banhmi', c, d, yaw); }
    if (k === 2) { const [a, b] = at(0, -1); add('p_tent', a, b, yaw, 0.8); }
    if (k === 3) { const [a, b] = at(0, 0); add('l_fountain2', a, b, yaw); }
    for (const [a, b] of [[-4, 3], [4, 3]]) { const [c, d] = at(a, b); add('l_bench', c, d, yaw); }
    if (k === 0 || k === 1) for (const a of [-6.4, 6.4]) { const [c, d] = at(a, 0.6); add('p_parasol_table', c, d, yaw + a); } // cafe tables
    for (const [a, b] of [[-5.5, -3], [5.5, -3]]) { const [c, d] = at(a, b); add('p_props2', c, d, yaw, 1, 7); }
    if (i % 2 === 0) pigeonSpots.push(at(0, 2));
  });

  // --- park: fountain + jets, statues, playground, benches along the paths, lamps
  add('l_fountain', pcx + 40, pcz - 40, 0, 1.3);
  const jets = [[pcx + 40, 1.6, pcz - 40, 6, 0.9]];
  add('l_angel', pcx - 40, pcz - 105, 0, 1.2); add('l_angel', pcx + 105, pcz + 90, Math.PI, 1.2);
  { const g = new THREE.BoxGeometry(14, 4, 18); g.translate(P[0] + 26, 2, P[3] - 30); const m = new THREE.Mesh(g, pbrMaterial('concrete_wall_008', { normal: false })); group.add(m); add('l_napoleon', P[0] + 26, P[3] - 30, Math.PI * 0.75, 0.5, undefined, 4); }
  const play = [[0, -8, 0], [1, 6, 0], [2, 0, 9], [3, 2, 9], [4, 4, 9], [6, -8, 12], [7, 8, 12]];
  for (const [pc, dx, dz] of play) add('l_park', pcx + 70 + dx, pcz + 70 + dz, 0, 1, pc);
  for (let t = -110; t <= 110; t += 22) { if (Math.abs(t + 40) < 26) continue; add('l_bench', pcx + 43.5, pcz + t, -Math.PI / 2); add('l_bench', pcx + t, pcz - 36.5, Math.PI); }
  for (let a = 0; a < 6.28; a += 6.28 / 10) { add('l_bench', pcx + 40 + Math.cos(a) * 25, pcz - 40 + Math.sin(a) * 25, -a - Math.PI / 2); add('l_park', pcx + 40 + Math.cos(a + 0.3) * 27, pcz - 40 + Math.sin(a + 0.3) * 27, 0, 1, 5); }
  pigeonSpots.push([pcx + 40, pcz - 18], [pcx + 18, pcz - 40]);

  // --- Times Square: billboards ring + fountain plaza in the middle of the block edges
  const T = M.TIMES;
  for (const [x, z, ry] of [[T[0] + 18, T[1] + 12, Math.PI * 0.75], [T[2] - 18, T[1] + 12, -Math.PI * 0.75], [T[0] + 18, T[3] - 12, Math.PI * 0.25], [T[2] - 18, T[3] - 12, -Math.PI * 0.25]]) add('p_billboard', x, z, ry, 1.6);

  // --- waterfront promenades: palms, benches, Ferris wheel, Liberty, food carts
  for (let z = -510; z <= 510; z += 22) {
    if (M.BRIDGES.some((b) => Math.abs(z - b) < 16)) continue;
    add('p_palms', M.RIVER[0] - 6, z, R() * 6.28, 0.9 + R() * 0.3, Math.floor(R() * 4));
    add('p_palms', M.RIVER[1] + 6, z + 11, R() * 6.28, 0.9 + R() * 0.3, Math.floor(R() * 4));
    if (Math.abs(z + 60) > 30) add('l_bench', M.RIVER[0] - 3, z + 11, Math.PI / 2);
  }
  add('p_foodcart', 36, -20, Math.PI / 2); add('p_kiosk', 38, -100, Math.PI / 2); add('p_banhmi', 180, 80, -Math.PI / 2);
  pigeonSpots.push([40, -30]);
  { const g = new THREE.CylinderGeometry(10, 12, 6, 8); g.translate(-60, 3, 470); group.add(new THREE.Mesh(g, pbrMaterial('concrete_wall_008', { normal: false }))); add('l_liberty', -60, 470, Math.PI, 0.6, undefined, 6); }
  for (let k = 0; k < 6; k++) add('p_palms', -60 + Math.cos(k) * 16, 470 + Math.sin(k) * 16, k, 1, k % 4);

  // (the ring of skyline towers standing in the sea around the island was removed: it floated on the water)

  for (const [name, at] of items) {
    const big = /^b_|l_liberty|l_napoleon|p_billboard|l_ferris/.test(name);
    const c0 = cull.length;
    await placeProps(group, Q, night, [{ name, at }], { cull, cast: lvl >= 2 && /l_|p_kiosk|p_tent/.test(name), cell: big ? 260 : 120, matFor: /^b_/.test(name) ? matFor : null });
    const small = /l_cityitems|p_props2|l_bench|p_banhmi|p_foodcart|l_park|p_cones/.test(name);
    for (let i = c0; i < cull.length; i++) cull[i].userData.cullR = big ? undefined : small ? [75, 110, 180][lvl] : [150, 220, 360][lvl];
    const rad = { p_lamp: 0.35, p_parasol_table: 0.75, p_kiosk: 3, p_foodcart: 2, p_banhmi: 1.4, l_fountain2: 1.3, p_palms: 0.45, l_angel: 1.5, p_billboard: 0.8, b_gas_petronas: 0 }[name];
    if (rad && track.colliders) for (const a of at) track.colliders.addCircle(a.x, a.z, rad * (a.s || 1));
    if (name === 'l_cityitems' && track.colliders) for (const a of at) if (a.piece === 6 || a.piece === 1 || a.piece === 15) track.colliders.addCircle(a.x, a.z, 0.6);
  }

  track.colliders.addRect(P[0] + 19, P[3] - 39, P[0] + 33, P[3] - 21);
  track.colliders.build();
  // --- life
  const walkLoops = [];
  for (const [x0, z0, x1, z1, kind] of blocks) {
    if (kind === 'park') continue; const o = M.HALF + 3.6;
    walkLoops.push([[x0 + o, z0 + o], [x1 - o, z0 + o], [x1 - o, z1 - o], [x0 + o, z1 - o]]);
  }
  walkLoops.push([[pcx + 40 - 3, P[1] + 20], [pcx + 40 - 3, P[3] - 20], [pcx + 40 + 3, P[3] - 20], [pcx + 40 + 3, P[1] + 20]]);
  walkLoops.push([[M.RIVER[0] - 9, -500], [M.RIVER[0] - 9, 500], [M.RIVER[0] - 12, 500], [M.RIVER[0] - 12, -500]]);
  await addPedestrians(track, walkLoops, [14, 24, 56][lvl]);
  await addGulls(track, [[105, -200, 28], [105, 250, 32], [pcx - 40, pcz + 50, 24]], [2, 3, 6][lvl]);
  await addPigeons(track, pigeonSpots.slice(0, [2, 4, 12][lvl]), [2, 3, 5][lvl]);
  await addHelicopter(track, -260, -260, 260, 140);
  await addBoats(track, [[105, -480, 105, 480, -2.15, [3, 5, 8][lvl]], [-700, 620, 700, 640, -2.15, 3], [620, -600, 640, 600, -2.15, 3]]);
  await addFerris(track, 30, -60, Math.PI / 2, night);
  addFountainJets(track, jets, night);
}

function uvWorld(g, scale, swap = false) {
  const p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) swap ? uv.setXY(i, p.getZ(i) / scale, p.getX(i) / scale) : uv.setXY(i, p.getX(i) / scale, p.getZ(i) / scale);
}
function ellipseGeo(cx, cz, rx, rz, y) { const g = new THREE.CircleGeometry(1, 48); g.rotateX(-Math.PI / 2); g.scale(rx, 1, rz); g.translate(cx, y, cz); return g; }
function ellipseRing(cx, cz, rx, rz, w, y) { const g = new THREE.RingGeometry(1, 1 + w / Math.min(rx, rz), 48); g.rotateX(-Math.PI / 2); g.scale(rx, 1, rz); g.translate(cx, y, cz); uvWorld(g, 3); return g; }
