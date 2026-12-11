// Track layouts (meters). Points are [x, z, y]. Closed loops; driving direction = point order.

export function rounded(corners, radius, y = 0, steps = 5) {
  // turns a polygon into points with rounded corners (for city blocks)
  const out = [];
  const n = corners.length;
  for (let i = 0; i < n; i++) {
    const p0 = corners[(i - 1 + n) % n], p1 = corners[i], p2 = corners[(i + 1) % n];
    const d0 = norm([p0[0] - p1[0], p0[1] - p1[1]]), d2 = norm([p2[0] - p1[0], p2[1] - p1[1]]);
    const r = Math.min(radius, dist(p0, p1) * 0.45, dist(p1, p2) * 0.45);
    const a = [p1[0] + d0[0] * r, p1[1] + d0[1] * r], b = [p1[0] + d2[0] * r, p1[1] + d2[1] * r];
    for (let k = 0; k <= steps; k++) {
      const t = k / steps; // quadratic bezier a -> p1 -> b
      const x = (1 - t) * (1 - t) * a[0] + 2 * (1 - t) * t * p1[0] + t * t * b[0];
      const z = (1 - t) * (1 - t) * a[1] + 2 * (1 - t) * t * p1[1] + t * t * b[1];
      out.push([x, z, y]);
    }
    // midpoint of the following straight, so Catmull-Rom keeps it straight
    const nx = corners[(i + 1) % n];
    const len = dist(p1, nx);
    const segs = Math.max(1, Math.floor(len / 60));
    for (let k = 1; k < segs; k++) {
      const t = k / segs;
      out.push([p1[0] + (nx[0] - p1[0]) * t, p1[1] + (nx[1] - p1[1]) * t, y]);
    }
  }
  return out;
}
function norm(v) { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; }
function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

import { METRO_ROUTE } from './metro.js';

export const TRACKS = {
  circuit: {
    id: 'circuit', name: 'Kanto Circuit', subtitle: 'Гоночная трасса · 2.5 км', env: 'circuit', width: 14, limit: 12,
    lighting: 'day', laps: 3,
    points: [
      [0, 0, 0], [0, -120, 0], [0, -250, 0.5], [16, -325, 1], [80, -368, 1.5], [170, -364, 2], [226, -310, 2.5], [244, -228, 3],
      [292, -176, 3], [372, -178, 2.5], [428, -236, 2], [468, -316, 1.5], [536, -342, 1], [598, -296, 1], [606, -190, 1.5],
      [566, -104, 2], [486, -58, 2.5], [430, 6, 3], [432, 86, 3], [472, 152, 2.5], [462, 230, 2], [392, 262, 1.5],
      [302, 236, 1], [252, 166, 1], [182, 150, 0.5], [120, 196, 0.5], [58, 228, 0], [8, 190, 0], [0, 100, 0],
    ],
  },
  touge: {
    id: 'touge', name: 'Akagi Touge', subtitle: 'Горный серпантин · 2.4 км', env: 'touge', width: 9, limit: 5.6,
    lighting: 'sunset', laps: 2,
    points: [
      [0, 0, 120], [80, -40, 118], [160, -30, 113], [220, -80, 106], [200, -150, 99], [130, -170, 93], [70, -210, 87],
      [90, -270, 81], [170, -280, 75], [250, -250, 69], [320, -290, 61], [330, -360, 53], [260, -400, 47], [180, -390, 43],
      [120, -430, 38], [140, -500, 33], [230, -522, 29], [330, -502, 28], [420, -442, 32], [470, -352, 42], [482, -252, 56],
      [452, -150, 72], [400, -62, 88], [330, 18, 102], [240, 70, 112], [140, 72, 118], [60, 50, 120],
    ],
  },
  city: {
    id: 'city', name: 'Shibuya Loop', subtitle: 'Ночной город · 2.4 км', env: 'city', width: 15, limit: 7.8,
    lighting: 'night', laps: 3, traffic: true,
    points: rounded([[0, 0], [0, -320], [160, -320], [160, -180], [320, -180], [320, -420], [520, -420], [520, 40], [280, 40], [280, 160], [60, 160], [60, 0]], 26),
  },
  metro: {
    id: 'metro', name: 'Arman City', subtitle: 'Открытый город · река, мосты, парк', env: 'metro', open: true, width: 16, limit: 5.2,
    lighting: 'day', laps: 2, traffic: true,
    points: rounded(METRO_ROUTE, 30),
  },
  highway: {
    id: 'highway', name: 'Wangan Expressway', subtitle: 'Шоссе с трафиком · 10 км', env: 'highway', width: 16, limit: 7.3,
    lighting: 'night', laps: 1, traffic: true,
    points: [
      [0, 0, 8], [0, -600, 10], [0, -1150, 12], [50, -1450, 13], [230, -1660, 14], [600, -1770, 16], [1100, -1800, 22], [1750, -1805, 28],
      [2350, -1790, 25], [2800, -1710, 18], [3150, -1500, 12], [3300, -1150, 9], [3320, -700, 7], [3250, -250, 7], [3050, 100, 9],
      [2700, 330, 11], [2200, 430, 12], [1600, 455, 10], [1000, 435, 9], [520, 380, 8], [210, 260, 8], [40, 120, 8],
    ],
  },
};

export const LIGHTING = {
  day: { hdri: 'kloofendal_48d_partly_cloudy_puresky', envInt: 1.0, sun: 0xfff1de, sunInt: 3.2, sunDir: [0.45, 0.75, 0.35], fog: 0xb9c9d9, fogDen: 0.0016, exposure: 0.95, night: false },
  sunset: { hdri: 'belfast_sunset_puresky', envInt: 0.9, sun: 0xffb27a, sunInt: 2.6, sunDir: [-0.6, 0.28, 0.5], fog: 0xd8a98a, fogDen: 0.0019, exposure: 0.9, night: false },
  dusk: { hdri: 'qwantani_dusk_2_puresky', envInt: 0.7, sun: 0xffc4a0, sunInt: 1.2, sunDir: [0.5, 0.18, -0.6], fog: 0x6a6f85, fogDen: 0.002, exposure: 1.0, night: false },
  rain: { hdri: 'kloofendal_48d_partly_cloudy_puresky', envInt: 0.55, sun: 0xcfd8e6, sunInt: 0.9, sunDir: [0.3, 0.75, 0.3], fog: 0x808a96, fogDen: 0.0042, exposure: 0.92, night: false, rain: true },
  night: { hdri: 'moonless_golf', envInt: 0.35, sun: 0x9fb4ff, sunInt: 0.25, sunDir: [0.3, 0.8, 0.2], fog: 0x0b0e18, fogDen: 0.0024, exposure: 1.15, night: true },
};
