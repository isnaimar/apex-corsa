// Shared library of prepared city props (assets/p2/*.glb, normalized: metres, base centred at origin, front = +Z).
import * as THREE from 'three';
import { loadGLTF } from './assets.js';
import { instanceProto, batchProtos } from './track.js';
import { FACADE_STYLE, facadeMaterial } from './facade.js';

// building sets: [file, piece index or -1 for whole, footprint radius]  (radius filled from bbox at load)
export const BUILDINGS_TALL = ['b_downtown', 'b_singapore', 'b_atlanta', 'b_ny', 'b_chicago', 'b_nyc_homes', 'tower_a', 'tower_b'];
export const BUILDINGS_MID = ['b_brooklyn', 'b_nyc_dwell', 'b_jp_bld', 'b_jp_apts', 'b_brick_old', 'b_firestation', 'bg_buildings'];
export const BUILDINGS_LOW = ['b_suburb', 'b_shabby', 'b_motel', 'jp_house'];

const protoCache = new Map();
export function clearProtoCache() { protoCache.clear(); }
function piecesOf(scene) {
  let n = scene; while (n.children.length === 1 && !n.children[0].isMesh && !/^piece_/.test(n.name)) n = n.children[0];
  // a prepared piece (piece_k, one mesh per material) is a whole model: never split it into its meshes
  return n.children.length > 1 && !/^piece_/.test(n.name) ? n.children.slice() : [n];
}
// returns [{proto, r, h}] for every piece of every file in names (missing files are skipped)
export async function loadSet(names) {
  const out = [];
  for (const name of names) {
    if (!protoCache.has(name)) {
      protoCache.set(name, (async () => {
        const path = name.startsWith('b_') || name.startsWith('l_') || name.startsWith('p_') || name.startsWith('tr_') || name.startsWith('a_') ? `assets/p2/${name}.glb` : `assets/props/${name}.glb`;
        let g; try { g = await loadGLTF(path); } catch { return []; }
        return piecesOf(g.scene).map((proto) => {
          proto.updateMatrixWorld(true);
          const bb = new THREE.Box3().setFromObject(proto); const s = bb.getSize(new THREE.Vector3());
          return { name, proto, r: Math.max(s.x, s.z) / 2, h: s.y, w: s.x, d: s.z };
        }).filter((p) => p.h > 0.5);
      })());
    }
    out.push(...(await protoCache.get(name)));
  }
  return out;
}

// Helper: splits building lists into facade-batched (glass/office), bg_buildings-batched, and instanced unique buildings
export function emitBuildingLists(group, lists, { Q, night, cell = 240, cull = null, matFor = (m) => m } = {}) {
  const glass = [], office = [], bg = [], rest = [];
  for (const [p, list] of lists) {
    const st = FACADE_STYLE[p.name];
    if (st === 'glass') glass.push({ proto: p.proto, list });
    else if (st === 'office') office.push({ proto: p.proto, list });
    else if (p.name === 'bg_buildings') bg.push({ proto: p.proto, list });
    else rest.push([p, list]);
  }
  if (glass.length) {
    const gm = facadeMaterial('glass', night, true);
    batchProtos(group, glass, { cell, cull, matFor: () => gm, cast: false, seed: true, needUv: false });
  }
  if (office.length) {
    const om = facadeMaterial('office', night, true);
    batchProtos(group, office, { cell, cull, matFor: () => om, cast: Q.level >= 2, seed: true, needUv: false });
  }
  if (bg.length) {
    batchProtos(group, bg, { cell, cull, matFor, cast: Q.level >= 2 });
  }
  for (const [p, list] of rest) {
    instanceProto(group, p.proto, list, { cast: Q.level >= 2 && p.h < 40, matFor, cell, cull });
  }
}

// scatter buildings around: opts.clearOf(x,z,r) -> allowed;  sets = [tall, mid, low] (far .. near)
export async function placeCity(group, Q, night, opts) {
  const { R, clearOf, area, pad, counts, sets, cull } = opts;
  const loaded = [];
  for (const s of sets) loaded.push(await loadSet(s));
  const placed = []; const cellSz = 40; const grid = new Map();
  const free = (x, z, r) => {
    const gx = Math.floor(x / cellSz), gz = Math.floor(z / cellSz);
    for (let i = gx - 3; i <= gx + 3; i++) for (let j = gz - 3; j <= gz + 3; j++) {
      for (const p of grid.get(i + ',' + j) || []) if (Math.hypot(p.x - x, p.z - z) < p.r + r + 4) return false;
    }
    return true;
  };
  const add = (x, z, r) => { const k = Math.floor(x / cellSz) + ',' + Math.floor(z / cellSz); if (!grid.has(k)) grid.set(k, []); grid.get(k).push({ x, z, r }); };
  const lists = new Map();
  loaded.forEach((protos, si) => {
    if (!protos.length) return;
    let n = 0;
    for (let tries = 0; tries < counts[si] * 25 && n < counts[si]; tries++) {
      const p = protos[Math.floor(R() * protos.length)];
      const scale = p.h > 120 ? 120 / p.h * (0.8 + R() * 0.4) : 0.85 + R() * 0.3;
      const r = p.r * scale;
      const x = area.minX - pad + R() * (area.maxX - area.minX + pad * 2), z = area.minZ - pad + R() * (area.maxZ - area.minZ + pad * 2);
      if (!clearOf(x, z, r, si) || !free(x, z, r)) continue;
      add(x, z, r); n++;
      if (!lists.has(p)) lists.set(p, []);
      lists.get(p).push({ x, y: 0, z, ry: Math.floor(R() * 4) * Math.PI / 2 + (opts.yawFor ? opts.yawFor(x, z) : 0), s: scale });
      placed.push({ x, z, r });
    }
  });
  const lit = new Map();
  const matFor = (m) => {
    if (!night || !m.map) return m;
    if (!lit.has(m)) { const n = m.clone(); n.emissiveMap = m.map; n.emissive = new THREE.Color(0xffd7a0); n.emissiveIntensity = 0.45; lit.set(m, n); }
    return lit.get(m);
  };
  emitBuildingLists(group, lists, { Q, night, cell: 260, cull, matFor });
  return placed;
}

// generic prop scatter: items [{name, at:[{x,y,z,ry,s}]}]
// Small multi-piece packs (l_cityitems, p_props2, p_cones, l_park) are batched per cell with untextured materials
// baked into vertex colors, collapsing dozens of tiny InstancedMesh draw calls into 1-2 meshes per cell.
const BATCH_PACKS = new Set(['l_cityitems', 'p_props2', 'p_cones', 'l_park', 'p_road_signs', 'p_stadium_seats']);
export async function placeProps(group, Q, night, items, { cull = null, cast = false, cell = 160, matFor = null } = {}) {
  for (const it of items) {
    const protos = await loadSet([it.name]); if (!protos.length || !it.at.length) continue;
    const byP = new Map();
    for (const a of it.at) { const p = protos[a.piece != null ? a.piece % protos.length : Math.floor(Math.abs(Math.sin(a.x * 12.9898 + a.z * 78.233)) * protos.length) % protos.length]; if (!byP.has(p)) byP.set(p, []); byP.get(p).push(a); }
    if (BATCH_PACKS.has(it.name)) {
      const entries = [...byP.entries()].map(([p, list]) => ({ proto: p.proto, list }));
      batchProtos(group, entries, { cell, cull, cast, matFor: matFor || ((m) => m), vertexColor: true });
    } else {
      for (const [p, list] of byP) instanceProto(group, p.proto, list, { cast, cell, cull, matFor: matFor || ((m) => m) });
    }
  }
}
