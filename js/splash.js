// Boot splash "APEX CORSA 2027": a living 2.5D scene built at runtime from one flat picture (assets/tex/splash2027.jpg).
//
// How the flat JPG becomes layers (all done once, at start, in a few hundred ms):
//   * every car (and the Santa hat) is cut out with a hand-measured polygon mask -> its own sprite canvas;
//   * the parts of a car hidden behind a car in front are re-filled from the car's own pixels, so a car driving
//     alone does not show a bite out of its bumper;
//   * "inpainting" of the background: the holes left by the cars and the hat are filled row by row with the road /
//     city texture mirrored in from both sides of the hole (keeps the grain and reflections, no smeared gradient).
// Animation: the loading progress (0..1) drives a timeline. Cars come from the vanishing point with real perspective
// (size and offset scale together like a pinhole camera), brake into their spot with spring-damped body pitch / bob,
// wheel rims spin inside ellipse masks (perspective-correct rotation + motion blur copies), headlights flare, spray
// particles fly from the tyres; the hat does a 3D spin on the "A" and settles with a spring, its pompom swinging on
// inertia. Background: twinkling city lights, firework bursts, a sweeping helicopter searchlight, pulsing "2027",
// neon sweep on the logo bar, wet-road light streaks rushing at the camera. After 100%: idle loop, handheld camera,
// mouse / tilt parallax, "НАЧАТЬ ИГРУ / PRESS START".
// Canvas 2D only (no blur filters per frame, no DOM work per frame): runs at 60 FPS on phones.
//
// Use (see boot() in main.js):
//   const sp = createSplash();          // shows immediately
//   sp.progress(0.5, 'Загрузка машины…'); // real loading progress, any number of times
//   await sp.ready();                   // the drive-in reached 100% (after progress(1))
//   sp.showStart();                     // "PRESS START" button; the caller listens for the tap / key itself
//   sp.close();                         // fades out and frees all canvases
import { assetURLAsync } from './assets.js';

const SRC = 'assets/tex/splash2027.jpg';
const W = 1344, H = 756; // picture size: every coordinate below is in picture pixels
const VP = [680, 334]; // vanishing point of the road
const FOCUS = [672, 362]; // screen centre looks here
const KEY = [1290, 690]; // this much of the picture around FOCUS must stay visible on any screen shape

// Cars, front to back. poly: outline; wheels: visible rims (ellipse, tilt, spin direction on screen);
// lights: headlights; anchor: ground contact point (scaling origin); z0: start depth (distance factor);
// t: [start, end] of the drive-in on the progress timeline; sway: lane-change amplitude while driving in.
const CARS = [
  {
    id: 'red', z0: 10, t: [0.12, 0.96], sway: -60, anchor: [730, 664],
    poly: [[402, 640], [404, 600], [412, 548], [430, 505], [467, 469], [520, 452], [560, 432], [600, 420], [640, 395], [672, 386], [870, 380], [910, 382], [950, 398], [992, 420], [1027, 446], [1048, 470], [1058, 500], [1059, 560], [1048, 576], [992, 582], [945, 612], [900, 658], [860, 662], [800, 666], [600, 669], [470, 665], [425, 656]],
    wheels: [{ x: 880, y: 584, rx: 22, ry: 68, a: -0.04, dir: -1 }, { x: 1039, y: 510, rx: 13, ry: 52, a: 0, dir: -1 }],
    lights: [[430, 542, 1], [760, 550, 1.2]], tyres: [[872, 660], [1040, 572]],
  },
  {
    id: 'purple', z0: 8, t: [0.07, 0.9], sway: 70, anchor: [280, 512],
    poly: [[44, 500], [43, 488], [56, 436], [77, 410], [112, 390], [165, 382], [168, 370], [200, 353], [253, 343], [354, 339], [400, 338], [470, 346], [474, 368], [503, 383], [514, 400], [518, 447], [512, 476], [490, 490], [400, 505], [382, 518], [355, 524], [327, 520], [300, 510], [233, 507], [130, 503], [60, 503]],
    wheels: [{ x: 354, y: 470, rx: 24, ry: 45, a: 0, dir: -1 }, { x: 500, y: 431, rx: 12, ry: 31, a: 0, dir: -1 }],
    lights: [[64, 445, 0.8], [300, 432, 0.9], [235, 446, 0.6]], tyres: [[354, 520], [500, 464]],
  },
  {
    id: 'black', z0: 8, t: [0.04, 0.84], sway: 50, anchor: [1130, 474],
    poly: [[941, 339], [1042, 343], [1100, 343], [1158, 345], [1196, 364], [1222, 367], [1264, 384], [1292, 394], [1300, 421], [1318, 456], [1321, 472], [1238, 476], [1158, 476], [1095, 466], [1047, 470], [952, 440], [940, 405], [943, 381], [941, 358]],
    wheels: [{ x: 1068, y: 433, rx: 14, ry: 30, a: 0, dir: 1 }],
    lights: [[1115, 408, 0.8], [1288, 407, 0.8]], tyres: [[1068, 466], [962, 440]],
  },
  {
    id: 'suv', z0: 7, t: [0, 0.78], sway: -25, anchor: [640, 397],
    poly: [[505, 376], [504, 350], [510, 328], [530, 315], [560, 300], [590, 282], [607, 271], [700, 268], [745, 273], [758, 287], [772, 320], [776, 352], [774, 382], [740, 386], [700, 400], [663, 392], [620, 398], [522, 395]],
    wheels: [{ x: 685, y: 380, rx: 13, ry: 30, a: 0, dir: -1 }, { x: 766, y: 363, rx: 8, ry: 16, a: 0, dir: -1 }],
    lights: [[518, 333, 0.6], [645, 335, 0.7]], tyres: [[685, 410], [766, 381]],
  },
];
// dark contact shadows the cars cast on the wet road: erased from the background together with the cars
const SHADOWS = [
  [[36, 498], [330, 505], [380, 515], [400, 528], [300, 532], [40, 526]],
  [[410, 658], [900, 653], [945, 638], [952, 682], [420, 686]],
  [[1040, 466], [1322, 466], [1322, 488], [1040, 486]],
  [[505, 392], [776, 378], [776, 400], [700, 406], [505, 406]],
];
const HAT = [[272, 100], [268, 108], [273, 118], [285, 122], [298, 116], [302, 104], [312, 100], [340, 93], [370, 85], [384, 79], [384, 70], [377, 56], [360, 44], [340, 32], [320, 29], [305, 32], [293, 40], [287, 52], [284, 70], [280, 88], [276, 96]];
const HAT_PIVOT = [352, 88]; // where the brim sits on the "A"
const POMPOM = { x: 285, y: 109, r: 15, hang: [290, 95] };
const HELI = { x: 205, y: 124, ang: 0.71, len: 300 }; // searchlight origin and resting direction
const YEAR = [578, 156, 196, 84]; // "2027" box
const BAR = { x0: 262, x1: 1150, y: 150 }; // neon line under the logo
const LOGO_BOXES = [[255, 15, 1065, 165], [570, 150, 790, 242]];
const FIREWORK_SPOTS = [[452, 198], [863, 210], [1105, 62], [1250, 140], [985, 222], [95, 205], [520, 255], [1180, 230]];
const ROAD = [[0, 430], [520, 346], [840, 346], [1344, 430], [1344, 756], [0, 756]];

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const ease3 = (t) => 1 - Math.pow(1 - t, 3); // hard launch, long braking
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); return c; };
const tracePoly = (g, pts) => { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); };
const bbox = (pts, pad = 0) => { let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } return [Math.floor(x0 - pad), Math.floor(y0 - pad), Math.ceil(x1 + pad), Math.ceil(y1 + pad)]; };

// A binary mask of the given shapes at picture resolution. dilate grows them by that many pixels.
function maskOf(shapes, dilate = 0) {
  const c = canvas(W, H), g = c.getContext('2d');
  g.fillStyle = g.strokeStyle = '#fff'; g.lineJoin = 'round'; g.lineWidth = dilate * 2;
  for (const s of shapes) {
    if (s.circle) { g.beginPath(); g.arc(s.circle[0], s.circle[1], s.circle[2] + dilate, 0, Math.PI * 2); g.fill(); continue; }
    tracePoly(g, s); g.fill(); if (dilate) g.stroke();
  }
  const a = g.getImageData(0, 0, W, H).data, m = new Uint8Array(W * H);
  for (let i = 0; i < m.length; i++) m[i] = a[i * 4 + 3] > 127 ? 1 : 0;
  return m;
}

// Inpainting: for every horizontal run of hole pixels, take the valid texture on both sides of the run, mirror it into
// the hole (ping-pong so a short source run still covers a long hole) and cross-fade the two halves.
function fillHoles(px, hole, valid) {
  const pp = (d, L) => { if (L <= 1) return 0; const p = 2 * L - 2, m = d % p; return m < L ? m : p - m; };
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W;) {
      if (!hole[row + x]) { x++; continue; }
      const a = x; while (x < W && hole[row + x]) x++; const b = x;
      let La = 0; while (a - 1 - La >= 0 && valid[row + a - 1 - La] && La < 500) La++;
      let Lb = 0; while (b + Lb < W && valid[row + b + Lb] && Lb < 500) Lb++;
      if (!La && !Lb) continue;
      for (let xi = a; xi < b; xi++) {
        const dl = xi - a, dr = b - 1 - xi;
        let wl = La ? (Lb ? (dr + 1) / (dl + dr + 2) : 1) : 0;
        wl = wl * wl * (3 - 2 * wl); // smooth seam in the middle
        const sl = La ? (row + a - 1 - pp(dl, La)) * 4 : 0, sr = Lb ? (row + b + pp(dr, Lb)) * 4 : 0, o = (row + xi) * 4;
        for (let k = 0; k < 4; k++) px[o + k] = (La ? px[sl + k] * wl : 0) + (Lb ? px[sr + k] * (1 - wl) : 0);
      }
    }
  }
}

// Box blur restricted to the hole pixels (vertical radius ry, horizontal rx): melts the row-by-row fill into a smooth
// wet-road texture without touching the real picture around it.
function blurHole(px, hole, rx, ry, passes = 2) {
  const tmp = new Float32Array(W * H * 3);
  for (let n = 0; n < passes; n++) {
    for (const [r, horiz] of [[ry, false], [rx, true]]) {
      if (!r) continue;
      for (let i = 0; i < W * H; i++) { tmp[i * 3] = px[i * 4]; tmp[i * 3 + 1] = px[i * 4 + 1]; tmp[i * 3 + 2] = px[i * 4 + 2]; }
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = y * W + x; if (!hole[i]) continue;
        let R = 0, G = 0, B = 0, c = 0;
        for (let k = -r; k <= r; k++) {
          const xx = horiz ? x + k : x, yy = horiz ? y : y + k;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const j = (yy * W + xx) * 3; R += tmp[j]; G += tmp[j + 1]; B += tmp[j + 2]; c++;
        }
        px[i * 4] = R / c; px[i * 4 + 1] = G / c; px[i * 4 + 2] = B / c;
      }
    }
  }
}

function cutSprite(src, mask, box, feather = 1.2) {
  const [x0, y0, x1, y1] = box, w = x1 - x0, h = y1 - y0;
  const c = canvas(w, h), g = c.getContext('2d');
  const mc = canvas(w, h), mg = mc.getContext('2d'), md = mg.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const sx = x + x0, sy = y + y0; md.data[(y * w + x) * 4 + 3] = sx >= 0 && sy >= 0 && sx < W && sy < H && mask[sy * W + sx] ? 255 : 0; }
  mg.putImageData(md, 0, 0);
  g.drawImage(src, -x0, -y0);
  g.globalCompositeOperation = 'destination-in';
  if ('filter' in g) g.filter = `blur(${feather}px)`; // soft cut edge (one-off; browsers without ctx.filter get a hard edge)
  g.drawImage(mc, 0, 0);
  return { c, x: x0, y: y0, w, h };
}
function tinted(spr, color) { // same sprite, flat-tinted (fog silhouette / dark side of the hat)
  const c = canvas(spr.w, spr.h), g = c.getContext('2d');
  g.drawImage(spr.c, 0, 0); g.globalCompositeOperation = 'source-atop'; g.fillStyle = color; g.fillRect(0, 0, spr.w, spr.h);
  return c;
}
function glow(size, rgb, soft = 0.0) {
  const c = canvas(size, size), g = c.getContext('2d'), r = size / 2, gr = g.createRadialGradient(r, r, 0, r, r, r);
  gr.addColorStop(0, `rgba(${rgb},1)`); gr.addColorStop(0.2 + soft, `rgba(${rgb},0.55)`); gr.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = gr; g.fillRect(0, 0, size, size); return c;
}

// ------------------------------------------------------------------------------------------------ scene build
async function buildScene() {
  const img = new Image(); img.decoding = 'async';
  img.src = await assetURLAsync(SRC);
  await img.decode();
  const full = canvas(W, H), fg = full.getContext('2d', { willReadFrequently: true }); fg.drawImage(img, 0, 0);
  const orig = fg.getImageData(0, 0, W, H);

  // own visible area of every car: its outline minus every car in front of it
  const polyMask = CARS.map((c) => maskOf([c.poly]));
  const scene = { cars: [] };
  for (let i = 0; i < CARS.length; i++) {
    const def = CARS[i], own = polyMask[i], hidden = new Uint8Array(W * H), visible = new Uint8Array(W * H);
    for (let p = 0; p < own.length; p++) {
      if (!own[p]) continue;
      let occ = 0; for (let j = 0; j < i; j++) if (polyMask[j][p]) { occ = 1; break; }
      if (occ) hidden[p] = 1; else visible[p] = 1;
    }
    let src = full;
    if (i > 0) { // re-fill the hidden part from the car itself
      const d = new ImageData(new Uint8ClampedArray(orig.data), W, H); fillHoles(d.data, hidden, visible);
      src = canvas(W, H); src.getContext('2d').putImageData(d, 0, 0);
    }
    const spr = cutSprite(src, own, bbox(def.poly, 4));
    scene.cars.push({ def, spr, fog: tinted(spr, 'rgba(26,30,44,0.86)'), spin: 0, z: def.z0, zPrev: def.z0, v: 0, vPrev: 0, pitch: 0, pitchV: 0, bob: 0, bobV: 0, k: 1 / def.z0, phase: i * 1.7 });
  }

  // the hat: body (without the pompom) + pompom, each its own sprite
  const hatMask = maskOf([HAT]), pomMask = maskOf([{ circle: [POMPOM.x, POMPOM.y, POMPOM.r] }]);
  const bodyMask = hatMask.map((v, i) => (v && !pomMask[i] ? 1 : 0));
  scene.hat = cutSprite(full, bodyMask, bbox(HAT, 3), 0.8);
  scene.pom = cutSprite(full, pomMask, [POMPOM.x - POMPOM.r - 3, POMPOM.y - POMPOM.r - 3, POMPOM.x + POMPOM.r + 3, POMPOM.y + POMPOM.r + 3], 0.8);
  scene.hatDark = tinted(scene.hat, 'rgba(60,0,8,0.45)');
  scene.year = cutSprite(full, new Uint8Array(W * H).fill(1), [YEAR[0], YEAR[1], YEAR[0] + YEAR[2], YEAR[1] + YEAR[3]], 0);

  // clean plate: picture without cars and hat
  const hole = maskOf([...CARS.map((c) => c.poly), ...SHADOWS], 5);
  const valid = hole.map((v) => (v ? 0 : 1));
  fillHoles(orig.data, hole, valid);
  // behind the hat: night sky from its left only (the white "A" on the right would smear into the gap)
  const hatHole = maskOf([HAT], 4), hatSrc = hatHole.map((v, i) => (!v && i % W < HAT_PIVOT[0] - 20 ? 1 : 0));
  fillHoles(orig.data, hatHole, hatSrc);
  const roadHole = hole.map((v, i) => (v && i >= 300 * W ? 1 : 0)); // sky behind the hat stays sharp
  blurHole(orig.data, roadHole, 3, 7, 2);
  for (let i = 0; i < roadHole.length; i++) if (roadHole[i]) { const n = (Math.random() - 0.5) * 10; orig.data[i * 4] += n; orig.data[i * 4 + 1] += n; orig.data[i * 4 + 2] += n; } // film grain
  const plate = canvas(W, H); plate.getContext('2d').putImageData(orig, 0, 0);
  scene.plate = plate;
  // tiny blurred copy for letterbox fill on unusual screen shapes
  const bg = canvas(84, 48), bgg = bg.getContext('2d'); bgg.drawImage(plate, 0, 0, 84, 48); scene.bg = bg;

  // city lights that twinkle: bright pixels of the skyline (not the logo, not a car hole)
  const lights = [], d = orig.data;
  for (let n = 0; n < 9000 && lights.length < 150; n++) {
    const x = (Math.random() * W) | 0, y = 60 + ((Math.random() * 290) | 0), o = (y * W + x) * 4;
    if (hole[y * W + x] || LOGO_BOXES.some(([a, b, c, e]) => x > a && x < c && y > b && y < e)) continue;
    const r = d[o], g = d[o + 1], b = d[o + 2];
    if (r + g + b > 560) lights.push({ x, y, ph: Math.random() * 6.28, f: 0.6 + Math.random() * 2.2, s: 5 + Math.random() * 9, warm: r > b });
  }
  scene.lights = lights;
  scene.glowW = glow(64, '255,236,214'); scene.glowWarm = glow(64, '255,150,80'); scene.glowCool = glow(64, '190,220,255', 0.05);
  scene.puff = glow(64, '232,236,244', 0.25);
  return scene;
}

// ------------------------------------------------------------------------------------------------ splash
export function createSplash() {
  const mobile = matchMedia('(pointer: coarse)').matches;
  const lite = mobile || (navigator.hardwareConcurrency || 8) <= 4; // fewer particles on phones / weak CPUs
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const style = document.createElement('style');
  style.textContent = `
#splash{position:fixed;inset:0;z-index:80;background:#05070b;overflow:hidden;opacity:1;transition:opacity .6s ease;touch-action:none;user-select:none;-webkit-user-select:none}
#splash.out{opacity:0;pointer-events:none}
#splash canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
#splash .sp-ui{position:absolute;left:50%;bottom:max(4.5vh,calc(env(safe-area-inset-bottom) + 14px));transform:translateX(-50%);width:min(560px,74vw);display:flex;flex-direction:column;align-items:center;gap:10px;font-family:inherit}
#splash .sp-bar{position:relative;width:100%;height:8px;border-radius:5px;background:rgba(14,16,22,.72);box-shadow:inset 0 0 0 1px rgba(255,90,40,.35),0 0 18px rgba(255,50,20,.25)}
#splash .sp-bar i{position:absolute;left:0;top:0;bottom:0;width:0;border-radius:5px;background:linear-gradient(90deg,#ff7a1a,#ff2b1f 60%,#ff1747);box-shadow:0 0 10px #ff4a1a,0 0 26px rgba(255,40,20,.7)}
#splash .sp-bar i::after{content:'';position:absolute;right:-3px;top:-4px;width:6px;height:16px;border-radius:3px;background:#fff3e0;box-shadow:0 0 12px #ffb070,0 0 24px #ff5a1a}
#splash .sp-row{width:100%;display:flex;justify-content:space-between;color:#e9edf3;font-size:clamp(11px,1.5vw,14px);letter-spacing:.12em;text-transform:uppercase;text-shadow:0 1px 6px #000}
#splash .sp-row b{color:#ff6a3a;font-weight:800}
#splash .sp-start{display:none;margin-top:4px;padding:clamp(10px,1.6vh,15px) clamp(24px,4vw,40px);border:0;border-radius:12px;cursor:pointer;color:#fff;font:900 clamp(14px,2vw,19px)/1 inherit;letter-spacing:.16em;background:linear-gradient(90deg,#ff5a1a,#e8141f);box-shadow:0 0 0 1px rgba(255,200,160,.35) inset,0 0 24px rgba(255,50,20,.65);animation:spPulse 1.5s ease-in-out infinite}
#splash .sp-start small{display:block;margin-top:5px;font-size:.55em;letter-spacing:.3em;opacity:.8;font-weight:700}
#splash.go .sp-start{display:block}#splash.go .sp-bar,#splash.go .sp-row{display:none}
@keyframes spPulse{50%{transform:scale(1.06);box-shadow:0 0 0 1px rgba(255,220,190,.5) inset,0 0 40px rgba(255,70,30,.9)}}`;
  document.head.appendChild(style);
  const root = document.createElement('div'); root.id = 'splash';
  root.innerHTML = '<canvas></canvas><div class="sp-ui"><div class="sp-row"><span class="sp-st">Загрузка…</span><b class="sp-pc">0%</b></div><div class="sp-bar"><i></i></div><button class="sp-start" type="button">НАЧАТЬ ИГРУ<small>PRESS START</small></button></div>';
  document.body.appendChild(root);
  const cv = root.querySelector('canvas'), g = cv.getContext('2d', { alpha: false });
  const barEl = root.querySelector('.sp-bar i'), pcEl = root.querySelector('.sp-pc'), stEl = root.querySelector('.sp-st');

  let scene = null, alive = true, raf = 0, last = performance.now(), time = 0;
  let goal = 0, goalT = 0, shown = 0, readyWait = null, fadeIn = 0, frozen = false;
  const fx = { parts: [], sparks: [], bursts: [], nextBurst: 0.6, streaks: [], hatTurn: 0, hatZ: 0, hatZV: 0, pom: 0, pomV: 0, hatDone: false, hatPrevVel: 0 };
  const par = { x: 0, y: 0, tx: 0, ty: 0 };
  for (let i = 0; i < 34; i++) fx.streaks.push({ a: Math.random(), u: Math.random(), w: 0.6 + Math.random() * 1.6, hue: Math.random() });

  // screen fit
  let vw = 0, vh = 0, dpr = 1, S = 1;
  function resize() {
    vw = innerWidth; vh = innerHeight;
    const cover = Math.max(vw / W, vh / H), key = Math.min(vw / KEY[0], vh / KEY[1]);
    S = cover > key * 1.12 ? key : cover; // never crop the cars / logo away on narrow or very wide screens
    dpr = Math.min(devicePixelRatio || 1, 2, Math.max(1, 1.6 / S)); // no point rendering finer than the picture
    cv.width = Math.round(vw * dpr); cv.height = Math.round(vh * dpr);
  }
  resize(); addEventListener('resize', resize);
  const onMove = (e) => { par.tx = clamp((e.clientX / vw) * 2 - 1, -1, 1); par.ty = clamp((e.clientY / vh) * 2 - 1, -1, 1); };
  const onTilt = (e) => { if (e.gamma == null) return; par.tx = clamp(e.gamma / 25, -1, 1); par.ty = clamp((e.beta - 45) / 25, -1, 1); };
  addEventListener('pointermove', onMove); addEventListener('deviceorientation', onTilt);

  buildScene().then((s) => { scene = s; }).catch((e) => { console.warn('splash: picture failed, plain loading bar only', e); });

  // ---- per-frame
  function frame(now) {
    if (!alive) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000); last = now; time += dt;
    // displayed progress: follows the real one, creeps between milestones, but never faster than the drive-in allows
    goalT += dt;
    const soft = goal >= 1 ? 1 : Math.min(0.97, goal + (1 - goal) * 0.18 * (1 - Math.exp(-goalT / 2.5)));
    if (scene && !frozen) shown = Math.min(soft, shown + dt * 0.36);
    barEl.style.width = (shown * 100).toFixed(1) + '%';
    pcEl.textContent = Math.round(shown * 100) + '%';
    if (readyWait && shown >= 1 && time > 0.3) { readyWait(); readyWait = null; }
    draw(dt);
  }
  raf = requestAnimationFrame(frame);

  function draw(dt) {
    const cw = cv.width, ch = cv.height;
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
    if (!scene) { g.fillStyle = '#05070b'; g.fillRect(0, 0, cw, ch); return; }
    fadeIn = Math.min(1, fadeIn + dt * 2.2);
    const p = shown, idle = clamp((p - 0.97) / 0.03, 0, 1);

    // camera: parallax target + handheld drift (stronger once idle)
    par.x += (par.tx - par.x) * Math.min(1, dt * 3); par.y += (par.ty - par.y) * Math.min(1, dt * 3);
    const hand = calm ? 0 : 1, t = time;
    const hx = (Math.sin(t * 0.9) * 2.2 + Math.sin(t * 2.3 + 1) * 0.8) * hand, hy = (Math.sin(t * 1.1 + 2) * 1.6 + Math.sin(t * 2.9) * 0.6) * hand, hr = Math.sin(t * 0.7) * 0.0025 * hand;
    // everything is drawn 4% larger than the fit so parallax never shows an edge
    const Z = S * 1.04 * dpr, cx = cw / 2, cy = ch / 2;
    const cam = (depth) => { g.setTransform(Z, 0, 0, Z, cx, cy); g.rotate(hr); g.translate(-FOCUS[0] - par.x * 9 * depth + hx * depth, -FOCUS[1] - par.y * 6 * depth + hy * depth); };

    // letterbox fill (only visible on unusual screen shapes) + clean plate
    g.drawImage(scene.bg, 0, 0, cw, ch);
    cam(0.6); g.drawImage(scene.plate, 0, 0);

    // ---- additive background effects
    g.globalCompositeOperation = 'lighter';
    for (const L of scene.lights) { // twinkling skyline
      const a = Math.max(0, Math.sin(t * L.f + L.ph)) ** 3 * 0.55;
      if (a < 0.03) continue;
      g.globalAlpha = a; g.drawImage(L.warm ? scene.glowWarm : scene.glowCool, L.x - L.s / 2, L.y - L.s / 2, L.s, L.s);
    }
    // helicopter searchlight sweeping, blinking nav lights
    const ang = HELI.ang + Math.sin(t * 0.55) * 0.32 + Math.sin(t * 1.3) * 0.05;
    g.save(); g.translate(HELI.x, HELI.y); g.rotate(ang);
    const bg = g.createLinearGradient(0, 0, HELI.len, 0); bg.addColorStop(0, 'rgba(225,235,255,0.42)'); bg.addColorStop(1, 'rgba(225,235,255,0)');
    g.globalAlpha = 0.85; g.fillStyle = bg; g.beginPath(); g.moveTo(0, -3); g.lineTo(HELI.len, -HELI.len * 0.16); g.lineTo(HELI.len, HELI.len * 0.16); g.lineTo(0, 3); g.closePath(); g.fill();
    g.restore();
    g.globalAlpha = 0.9; g.drawImage(scene.glowCool, HELI.x - 14, HELI.y - 14, 28, 28);
    if ((t % 1.2) < 0.12) { g.globalAlpha = 1; g.drawImage(scene.glowWarm, HELI.x - 40, HELI.y - 30, 18, 18); }
    if (((t + 0.5) % 1.6) < 0.08) { g.globalAlpha = 1; g.drawImage(scene.glowW, HELI.x + 8, HELI.y - 26, 16, 16); }
    // fireworks
    fx.nextBurst -= dt;
    if (fx.nextBurst <= 0 && fx.bursts.length < 3) {
      fx.nextBurst = 0.7 + Math.random() * 1.6;
      const [sx, sy] = FIREWORK_SPOTS[(Math.random() * FIREWORK_SPOTS.length) | 0];
      const hue = [[255, 196, 90], [255, 80, 110], [255, 120, 200], [140, 190, 255], [255, 230, 160]][(Math.random() * 5) | 0];
      const n = lite ? 46 : 80, sp = [];
      for (let i = 0; i < n; i++) { const a = (i / n) * 6.283 + Math.random() * 0.2, v = 40 + Math.random() * 55; sp.push({ x: 0, y: 0, vx: Math.cos(a) * v, vy: Math.sin(a) * v }); }
      fx.bursts.push({ x: sx + (Math.random() - 0.5) * 40, y: sy + (Math.random() - 0.5) * 30, t: 0, life: 1.7 + Math.random() * 0.6, sp, c: hue });
    }
    for (let i = fx.bursts.length - 1; i >= 0; i--) {
      const B = fx.bursts[i]; B.t += dt; if (B.t > B.life) { fx.bursts.splice(i, 1); continue; }
      const f = 1 - B.t / B.life, drag = Math.pow(0.25, dt);
      if (B.t < 0.18) { g.globalAlpha = (1 - B.t / 0.18) * 0.8; g.drawImage(scene.glowW, B.x - 30, B.y - 30, 60, 60); }
      g.fillStyle = `rgb(${B.c[0]},${B.c[1]},${B.c[2]})`;
      for (const q of B.sp) {
        q.vx *= drag; q.vy = q.vy * drag + 22 * dt; q.x += q.vx * dt; q.y += q.vy * dt;
        g.globalAlpha = f * (0.55 + 0.45 * Math.sin(B.t * 30 + q.vx)); g.fillRect(B.x + q.x - 1, B.y + q.y - 1, 2.2, 2.2);
      }
    }
    // "2027" glowing pulse and a neon sweep along the logo line
    const pulse = 0.5 + 0.5 * Math.sin(t * 2.6);
    g.save(); g.translate(YEAR[0] + YEAR[2] / 2, YEAR[1] + YEAR[3] / 2); const ys = 1 + pulse * 0.025; g.scale(ys, ys);
    g.globalAlpha = 0.18 + 0.4 * pulse * (0.4 + 0.6 * p); g.drawImage(scene.year.c, -YEAR[2] / 2, -YEAR[3] / 2); g.restore();
    const sw = BAR.x0 + ((t * 0.32) % 1.4) * (BAR.x1 - BAR.x0);
    const ng = g.createLinearGradient(sw - 110, 0, sw + 110, 0); ng.addColorStop(0, 'rgba(255,120,60,0)'); ng.addColorStop(0.5, 'rgba(255,220,190,0.9)'); ng.addColorStop(1, 'rgba(255,120,60,0)');
    g.globalAlpha = 0.8; g.fillStyle = ng; g.fillRect(sw - 110, BAR.y - 3, 220, 6);

    // ---- wet road: light streaks rushing at the camera (faster while the cars drive in)
    let speedSum = 0; for (const c of scene.cars) speedSum += c.v;
    const roadSpeed = 0.32 + Math.min(1.4, speedSum * 0.45);
    g.save(); tracePoly(g, ROAD); g.clip();
    for (const s of fx.streaks) {
      s.u += dt * roadSpeed * (0.25 + s.u * 1.3); if (s.u > 1) { s.u = 0.02; s.a = Math.random(); s.hue = Math.random(); }
      const a = Math.PI * (0.06 + s.a * 0.88), dx = Math.cos(a), dy = Math.sin(a), r0 = s.u * s.u * 900, r1 = r0 + 20 + s.u * 160 * (0.4 + roadSpeed);
      g.globalAlpha = Math.min(1, s.u * 1.6) * 0.32;
      g.strokeStyle = s.hue > 0.55 ? 'rgb(255,120,70)' : s.hue > 0.2 ? 'rgb(255,190,150)' : 'rgb(170,200,255)';
      g.lineWidth = s.w * (0.4 + s.u * 2.4); g.beginPath(); g.moveTo(VP[0] + dx * r0, VP[1] + dy * r0 * 0.55); g.lineTo(VP[0] + dx * r1, VP[1] + dy * r1 * 0.55); g.stroke();
    }
    g.restore();
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;

    // ---- Santa hat: one full 3D turn on the "A" while the cars launch, then spring back with a wobble
    drawHat(dt, p);

    // ---- cars
    for (const c of scene.cars) stepCar(c, dt, p, idle);
    const order = scene.cars.slice().sort((a, b) => b.z - a.z); // far first
    for (const c of order) drawCar(c, cam, t);

    // ---- spray particles over everything on the road
    g.setTransform(1, 0, 0, 1, 0, 0);
    for (let i = fx.parts.length - 1; i >= 0; i--) {
      const q = fx.parts[i]; q.t += dt; if (q.t > q.life) { fx.parts.splice(i, 1); continue; }
      q.x += q.vx * dt; q.y += q.vy * dt; q.vy += 140 * dt * q.sc; q.vx *= Math.pow(0.4, dt);
      const f = q.t / q.life, sz = q.s * (0.5 + f * 1.8);
      g.globalAlpha = (1 - f) * q.a; g.drawImage(scene.puff, q.x - sz / 2, q.y - sz / 2, sz, sz);
    }
    g.globalAlpha = 1;

    // vignette + fade in from black
    const vg = g.createRadialGradient(cw / 2, ch * 0.55, Math.min(cw, ch) * 0.35, cw / 2, ch * 0.55, Math.max(cw, ch) * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.55)');
    g.fillStyle = vg; g.fillRect(0, 0, cw, ch);
    if (fadeIn < 1) { g.globalAlpha = 1 - fadeIn; g.fillStyle = '#05070b'; g.fillRect(0, 0, cw, ch); g.globalAlpha = 1; }

    function drawHat(dt, p) {
      // turn angle on the timeline (0.08 .. 0.5), angular velocity drives the pompom and the end-of-turn spring
      const turn = easeInOut(clamp((p - 0.08) / 0.42, 0, 1)) * Math.PI * 2;
      const vel = (turn - fx.hatTurn) / Math.max(dt, 1e-3); fx.hatTurn = turn;
      const acc = (vel - fx.hatPrevVel) / Math.max(dt, 1e-3); fx.hatPrevVel = vel;
      if (!fx.hatDone && turn >= Math.PI * 2 - 1e-4) { fx.hatDone = true; fx.hatZV += 2.6; } // settle: spring kick
      if (fx.hatDone && idle >= 1 && Math.random() < dt / 7) fx.hatZV += (Math.random() - 0.5) * 1.6; // idle sway
      fx.hatZV += (-fx.hatZ * 70 - fx.hatZV * 5.5) * dt; fx.hatZ += fx.hatZV * dt;
      fx.pomV += (-fx.pom * 90 - fx.pomV * 4 - acc * 0.004 - fx.hatZV * 2.5) * dt; fx.pom += fx.pomV * dt;
      const cs = Math.cos(turn), lift = Math.sin(Math.min(Math.PI, turn / 2)) * 7, z = fx.hatZ * 0.22 + Math.sin(turn) * 0.12;
      cam(0.6);
      g.save(); g.translate(HAT_PIVOT[0], HAT_PIVOT[1] - lift); g.rotate(z);
      // pompom hangs from the hat tip and swings on inertia (drawn first: it is behind the brim)
      const hx2 = (POMPOM.hang[0] - HAT_PIVOT[0]) * cs, hy2 = POMPOM.hang[1] - HAT_PIVOT[1];
      g.save(); g.translate(hx2, hy2); g.rotate(fx.pom); g.scale(Math.max(0.35, Math.abs(cs)) , 1);
      g.drawImage(scene.pom.c, scene.pom.x - POMPOM.hang[0], scene.pom.y - POMPOM.hang[1]); g.restore();
      // body: Y rotation = horizontal squash, slight shear for perspective, darker when we see the far side
      g.transform(cs, Math.sin(turn) * 0.12, 0, 1, 0, 0);
      g.drawImage(scene.hat.c, scene.hat.x - HAT_PIVOT[0], scene.hat.y - HAT_PIVOT[1]);
      const dark = cs < 0 ? 0.35 + 0.3 * -cs : (1 - cs) * 0.35;
      if (dark > 0.02) { g.globalAlpha = dark; g.drawImage(scene.hatDark, scene.hat.x - HAT_PIVOT[0], scene.hat.y - HAT_PIVOT[1]); g.globalAlpha = 1; }
      g.restore();
    }
  }

  // car kinematics on the timeline: depth z goes z0 -> 1 with a hard launch and long braking; perspective k = 1/z
  function stepCar(c, dt, p, idle) {
    const d = c.def, s = ease3(clamp((p - d.t[0]) / (d.t[1] - d.t[0]), 0, 1));
    c.zPrev = c.z; c.z = lerp(d.z0, 1, s); c.k = 1 / c.z; c.s = s;
    const vz = (c.zPrev - c.z) / Math.max(dt, 1e-3);
    c.vPrev = c.v; c.v = clamp(vz / 7, 0, 1.6); // normalised speed
    const accel = (c.v - c.vPrev) / Math.max(dt, 1e-3);
    // body: nose dives under braking, squats under acceleration; bob from road texture while moving / idling
    const target = clamp(-accel * 0.012, -0.03, 0.035);
    c.pitchV += ((target - c.pitch) * 60 - c.pitchV * 7) * dt; c.pitch += c.pitchV * dt;
    const rough = (c.v * 1.8 + 0.25 + idle * 0.15) * (Math.sin(time * 23 + c.phase) * 0.5 + Math.sin(time * 37.7 + c.phase * 2) * 0.5);
    c.bobV += ((rough - c.bob) * 90 - c.bobV * 6) * dt; c.bob += c.bobV * dt;
    // wheels: fast while driving in, then a slow roll so the idle scene stays alive ("in the traffic flow")
    const om = 2.2 + c.v * 34;
    c.spin += d.wheels[0] ? d.wheels[0].dir * om * dt : 0;
    c.om = om;
    // spray from the tyres
    const want = (c.v * (lite ? 55 : 110) + (s > 0.02 ? 5 + idle * 4 : 0)) * dt;
    c.emit = (c.emit || 0) + want;
    while (c.emit >= 1 && fx.parts.length < (lite ? 140 : 300)) { c.emit -= 1; spawnSpray(c); }
    if (c.emit >= 1) c.emit = 0;
  }

  // picture -> screen mapping of a car this frame (same camera as the plate, plus its own perspective & body motion)
  function carTransform(c, cam) {
    const d = c.def, k = c.k, A = d.anchor;
    const sway = d.sway * Math.sin(Math.PI * c.s) * (1 - c.s * 0.4);
    const ax = VP[0] + (A[0] + sway - VP[0]) * k, ay = VP[1] + (A[1] - VP[1]) * k;
    cam(1);
    g.translate(ax, ay + c.bob * k); g.scale(k, k);
    g.rotate(c.pitch * (A[0] > VP[0] ? 1 : -1) * 0.6 - Math.cos(Math.PI * c.s) * d.sway * 0.00018 * c.v);
    g.translate(-A[0], -A[1]);
    return { ax, ay };
  }

  function drawCar(c, cam, t) {
    const d = c.def, spr = c.spr, k = c.k;
    const near = clamp((k - 1 / d.z0) / (0.55 - 1 / d.z0), 0, 1); // 0 far in the haze .. 1 close
    g.globalCompositeOperation = 'source-over';
    // contact shadow when away from its painted-in spot
    carTransform(c, cam);
    if (c.s < 0.999) {
      g.globalAlpha = 0.45 * (1 - c.s * c.s); g.fillStyle = '#000';
      g.beginPath(); g.ellipse(d.anchor[0], d.anchor[1] - 6, spr.w * 0.46, 14, 0, 0, Math.PI * 2); g.fill();
    }
    // motion blur: ghosts a little further back along the path
    if (c.v > 0.12) {
      const cur = g.getTransform();
      for (let i = 1; i <= 2; i++) {
        const back = 1 / (1 + 0.05 * i * c.v * c.z);
        g.setTransform(cur); g.translate(d.anchor[0], d.anchor[1]); g.scale(back, back); g.translate(-d.anchor[0], -d.anchor[1] - 4 * i * c.v);
        g.globalAlpha = 0.22 / i; g.drawImage(spr.c, spr.x, spr.y);
      }
      g.setTransform(cur);
    }
    g.globalAlpha = 1; g.drawImage(spr.c, spr.x, spr.y);
    if (near < 1) { g.globalAlpha = 1 - near; g.drawImage(c.fog, spr.x, spr.y); g.globalAlpha = 1; }

    // wheel rims: rotate the disc inside its own ellipse (perspective-correct) + blur copies at speed
    for (const w of d.wheels) {
      g.save(); g.translate(w.x, w.y); g.rotate(w.a); g.scale(w.rx, w.ry);
      g.beginPath(); g.arc(0, 0, 1, 0, Math.PI * 2); g.clip();
      const copies = c.om > 14 ? 3 : 1;
      for (let i = 0; i < copies; i++) {
        g.save(); g.rotate(c.spin * (w.dir === d.wheels[0].dir ? 1 : -1) - i * 0.16 * w.dir);
        g.scale(1 / w.rx, 1 / w.ry); g.rotate(-w.a); g.translate(-w.x, -w.y);
        g.globalAlpha = i ? 0.3 / i : 1; g.drawImage(spr.c, spr.x, spr.y); g.restore();
      }
      g.restore();
    }
    if (near < 1) { // keep wheels in the same haze as the body
      g.save(); g.globalAlpha = (1 - near) * 0.9;
      for (const w of d.wheels) { g.fillStyle = 'rgb(26,30,44)'; g.beginPath(); g.ellipse(w.x, w.y, w.rx, w.ry, w.a, 0, Math.PI * 2); g.fill(); }
      g.restore();
    }

    // headlights: flare + streak + wet-road reflection under each lamp
    g.globalCompositeOperation = 'lighter';
    const flick = 0.85 + 0.15 * Math.sin(t * 17 + c.phase * 3) * Math.sin(t * 5.3 + c.phase);
    for (const [lx, ly, s] of d.lights) {
      const I = s * flick * (0.55 + 0.45 * near + c.v * 0.3);
      g.globalAlpha = Math.min(1, 0.75 * I); g.drawImage(scene.glowW, lx - 26 * s, ly - 26 * s, 52 * s, 52 * s);
      g.globalAlpha = 0.35 * I; g.drawImage(scene.glowCool, lx - 90 * s, ly - 7 * s, 180 * s, 14 * s);
      g.globalAlpha = 0.22 * I; g.drawImage(scene.glowW, lx - 10 * s, ly + 10, 20 * s, (d.anchor[1] - ly) + 70 * s);
    }
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
    // remember where the tyres are on screen for the spray
    const m = g.getTransform();
    c.tyreScreen = d.tyres.map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
    c.scr = m.a;
  }

  function spawnSpray(c) {
    if (!c.tyreScreen) return;
    const [x, y] = c.tyreScreen[(Math.random() * c.tyreScreen.length) | 0], sc = c.scr || 1, side = Math.random() < 0.5 ? -1 : 1;
    fx.parts.push({ x: x + (Math.random() - 0.5) * 20 * sc, y: y - 4 * sc, vx: side * (30 + Math.random() * 90) * sc * (0.4 + c.v), vy: -(40 + Math.random() * 110) * sc * (0.3 + c.v), t: 0, life: 0.5 + Math.random() * 0.8, s: (26 + Math.random() * 40) * sc, a: 0.16 + Math.random() * 0.14, sc });
  }

  // ---- API
  return {
    /** real loading progress 0..1 and an optional status line */
    progress(v, text) { if (v > goal) { goal = Math.min(1, v); goalT = 0; } if (text) stEl.textContent = text; },
    /** resolves when the drive-in animation reached 100% (call after progress(1)) */
    ready() { return new Promise((r) => { if (shown >= 1) r(); else readyWait = r; }); },
    /** show the "НАЧАТЬ ИГРУ / PRESS START" button (the bar hides) */
    showStart() { root.classList.add('go'); },
    /** fade out, then remove the element and free every canvas */
    close() {
      root.classList.add('out');
      removeEventListener('pointermove', onMove); removeEventListener('deviceorientation', onTilt); removeEventListener('resize', resize);
      setTimeout(() => {
        alive = false; cancelAnimationFrame(raf);
        if (scene) { for (const k of ['plate', 'bg']) scene[k].width = 0; for (const c of scene.cars) { c.spr.c.width = 0; c.fog.width = 0; } scene.hat.c.width = scene.pom.c.width = scene.hatDark.width = scene.year.c.width = 0; }
        scene = null; cv.width = cv.height = 0; root.remove(); style.remove();
      }, 650);
    },
    get shown() { return shown; },
    get __scene() { return scene; },
    /** dev: hold the timeline at v (e.g. __splash.__seek(0.4)); __seek(null) lets it run again */
    __seek(v) { frozen = v != null; if (frozen) shown = goal = v; },
  };
}
