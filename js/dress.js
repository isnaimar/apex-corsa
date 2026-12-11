// Event dressing for the classic tracks: spectators, tents & food stalls, paddock cars, billboards, TV helicopter,
// birds; pedestrians + street stalls on the Shibuya loop. Runs after the base scenery of track.js.
import * as THREE from 'three';
import { placeProps } from './cityprops.js';
import { addSpectators, addPedestrians, addGulls, addPigeons, addHelicopter } from './life.js';

export async function dressTrack(track, group, Q, R, night) {
  const env = track.def.env, N = track.N, lvl = Q.level, hw = track.def.width / 2, lim = track.def.limit;
  const H = (x, z) => (track.terrainH ? track.terrainH(x, z) : 0);
  const yawAt = (i) => Math.atan2(track.tx[i], track.tz[i]);
  const items = new Map();
  const add = (name, x, z, ry = 0, s = 1, piece, y) => { if (!items.has(name)) items.set(name, []); items.get(name).push({ x, y: y ?? H(x, z), z, ry, s, piece }); };
  // corners = local maxima of |curvature|
  const corners = [];
  for (let i = 0; i < N; i++) {
    const c = Math.abs(track.curv[i]); if (c < 1 / 120) continue;
    let peak = true; for (let k = -15; k <= 15 && peak; k++) if (Math.abs(track.curv[(i + k + N) % N]) > c) peak = false;
    if (peak && corners.every((j) => Math.min(Math.abs(j - i), N - Math.abs(j - i)) > 40)) corners.push(i);
  }
  corners.sort((a, b) => Math.abs(track.curv[b]) - Math.abs(track.curv[a]));
  const spect = [];
  const fans = (i, side, n, lat0) => {
    for (let k = 0; k < n; k++) {
      const j = (i + Math.round((R() - 0.5) * 34) + N) % N;
      const lat = side * (lat0 + R() * 3.5), p = track.pointAt(j, lat);
      spect.push({ x: p.x, y: H(p.x, p.z), z: p.z, yaw: yawAt(j) + (side > 0 ? -Math.PI / 2 : Math.PI / 2) });
    }
  };
  const inner = (i) => (track.curv[i] > 0 ? 1 : -1) * (track.orient > 0 ? 1 : -1);

  if (env === 'circuit') {
    const gsSide = track.orient > 0 ? -1 : 1, pitSide = -gsSide;
    // fans on the outside of the main corners + on the grandstand side of the straight
    for (let k = -90; k < 30; k += 6) { const i = (k + N) % N, p = track.pointAt(i, gsSide * (lim + 5.2)); spect.push({ x: p.x, y: H(p.x, p.z), z: p.z, yaw: yawAt(i) + (gsSide > 0 ? -Math.PI / 2 : Math.PI / 2) }); if (lvl === 0) k += 6; }
    corners.slice(0, [4, 6, 8][lvl]).forEach((i) => fans(i, -inner(i), [4, 6, 9][lvl], lim + 4));
    // fans seated on the grandstand rows
    for (let n = 0; n < [12, 24, 36][lvl]; n++) {
      const k = -60 + 28 * Math.floor(R() * 3) + Math.round((R() - 0.5) * 11), r = Math.floor(R() * 8);
      const i = (k + N) % N, p = track.pointAt(i, gsSide * (lim + 14 + r * 0.9 - 0.2));
      spect.unshift({ x: p.x, y: H(p.x, p.z) + 0.5 + r * 0.55 + 0.42, z: p.z, yaw: yawAt(i) + (gsSide > 0 ? -Math.PI / 2 : Math.PI / 2) });
    }
    // fan village behind the grandstands: tents, food, benches
    for (let k = -70, n = 0; k <= 20; k += 15, n++) {
      const i = (k + N) % N, p = track.pointAt(i, gsSide * (lim + 34)), yaw = yawAt(i) + (gsSide > 0 ? Math.PI / 2 : -Math.PI / 2);
      if (n % 3 === 0) add('p_tent', p.x, p.z, yaw, 0.85);
      else if (n % 3 === 1) add('p_foodcart', p.x, p.z, yaw); else add('p_kiosk', p.x, p.z, yaw);
      const q = track.pointAt(i, gsSide * (lim + 27)); add('l_bench', q.x, q.z, yaw);
    }
    // paddock behind the pit building: parked race-weekend cars, cones, race props
    const pi0 = (N - 10) % N, pyaw = yawAt(pi0);
    for (let row = 0; row < 3; row++) for (let c = -6; c <= 6; c++) {
      if (R() < 0.2) continue;
      const i = (pi0 + c * 2 + N) % N, p = track.pointAt(i, pitSide * (lim + 31 + row * 7));
      add('tr_car' + (1 + Math.floor(R() * 10)), p.x, p.z, pyaw + Math.PI / 2 + (R() - 0.5) * 0.1, 1, 0);
    }
    { const p = track.pointAt((pi0 + 30) % N, pitSide * (lim + 22)); add('p_raceprops', p.x, p.z, pyaw); }
    for (let c = 0; c < 6; c++) { const p = track.pointAt((pi0 - 30 + c * 3 + N) % N, pitSide * (lim + 20)); add('p_cones', p.x, p.z, pyaw, 1, c); }
    // big billboards outside the long straights
    for (let i = 0; i < N; i += 75) {
      if (Math.abs(track.curv[i]) > 1 / 400) continue;
      const side = (i / 75) % 2 ? 1 : -1, p = track.pointAt(i, side * (lim + 16));
      add('p_billboard', p.x, p.z, yawAt(i) + (side > 0 ? Math.PI : 0), 1.4);
    }
    await addHelicopter(track, track.px[0], track.pz[0], 220, 75);
    await addGulls(track, [[track.px[Math.floor(N / 3)], track.pz[Math.floor(N / 3)], 35]], [3, 5, 7][lvl]);
  }

  if (env === 'touge') {
    // drift fans on the inside of hairpins, their cars parked behind them
    corners.slice(0, [4, 6, 9][lvl]).forEach((i, n) => {
      const side = inner(i);
      fans(i, side, [4, 6, 9][lvl], hw + 2.5);
      for (let k = 0; k < 2 + (n % 2); k++) {
        const j = (i + (k - 1) * 5 + N) % N, p = track.pointAt(j, side * (hw + 8 + R() * 2));
        add('tr_car' + (1 + Math.floor(R() * 10)), p.x, p.z, yawAt(j) + (R() - 0.5) * 0.5, 1, 0);
      }
      const c = track.pointAt(i, side * (hw + 1.2)); add('p_cones', c.x, c.z, yawAt(i), 1, 1);
    });
    // a few roadside lamps on the summit section + a kiosk near the gas station
    for (let i = Math.floor(N * 0.45); i < Math.floor(N * 0.58); i += 18) { const side = -track.orient, p = track.pointAt(i, side * (lim + 1.7)); if (track.inShed && track.inShed(i)) continue; add('p_lamp', p.x, p.z, yawAt(i) + (side > 0 ? Math.PI / 2 : -Math.PI / 2)); }
    { const i = Math.floor(N * 0.5) + 14, side = -track.orient, p = track.pointAt(i, side * (hw + 9)); add('p_kiosk', p.x, p.z, yawAt(i) + (side > 0 ? -Math.PI / 2 : Math.PI / 2)); }
    await addGulls(track, [[track.px[Math.floor(N / 2)], track.pz[Math.floor(N / 2)], track.py[Math.floor(N / 2)] + 40]], [3, 4, 6][lvl]);
  }

  if (env === 'city') {
    const sw = 5, clear = (x, z, need) => Math.abs(track.query(x, z, -1, {}).d) >= need;
    // sidewalk loops on both sides of the circuit
    const loops = [];
    for (const side of [-1, 1]) { const l = []; for (let i = 0; i < N; i += 6) { const p = track.pointAt(i, side * (hw + sw * 0.55)); l.push([p.x, p.z]); } loops.push(l); }
    await addPedestrians(track, loops, [12, 20, 40][lvl], { seed: 7 });
    // street stalls & furniture on the sidewalk, away from junctions
    const furn = [['p_foodcart'], ['p_banhmi'], ['l_cityitems', 0], ['l_cityitems', 11], ['l_cityitems', 8], ['p_phone'], ['l_cityitems', 12], ['l_cityitems', 15], ['p_props2', 9], ['l_bench']];
    const pig = []; let f = 0;
    for (let i = 20; i < N; i += [26, 18, 13][lvl]) for (const side of [-1, 1]) {
      const p = track.pointAt(i, side * (hw + sw - 1.1)); if (!clear(p.x, p.z, hw + sw - 1.5)) continue;
      const [name, piece] = furn[f++ % furn.length]; add(name, p.x, p.z, yawAt(i) + (side > 0 ? -Math.PI / 2 : Math.PI / 2), 1, piece, 0.16);
      if (f % 7 === 0) pig.push([p.x, p.z]);
    }
    await addPigeons(track, pig.slice(0, [2, 3, 10][lvl]), [2, 3, 5][lvl]);
    await addHelicopter(track, track.px[0], track.pz[0], 300, 120);
  }

  if (env === 'circuit' || env === 'touge') await addSpectators(track, spect.slice(0, [24, 50, 90][lvl]));

  for (const [name, at] of items) {
    const small = /l_cityitems|p_props2|l_bench|p_cones|p_banhmi|p_phone/.test(name);
    const c0 = track.cullables.length;
    await placeProps(group, Q, night, [{ name, at }], { cull: track.cullables, cast: lvl >= 2 && !small, cell: 140 });
    for (let i = c0; i < track.cullables.length; i++) track.cullables[i].userData.cullR = small ? [90, 130, 190][lvl] : [200, 300, 450][lvl];
  }
}
