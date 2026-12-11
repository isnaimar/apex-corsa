// Apex Corsa — main: renderer, menus, garage, sessions (race / time attack / drift / free / online).
import * as THREE from 'three';
import { CARS, PAINTS } from './cardefs.js';
import { TRACKS, LIGHTING, rounded } from './trackdefs.js';
import { Track, buildWorld, rng } from './track.js';
import { Car, loadCarTemplate, pinCarTemplates } from './car.js';
import { AIDriver } from './ai.js';
import { collideCars } from './vehicle.js';
import { CamRig } from './camera.js';
import { Input } from './input.js';
import { AudioSys } from './audio.js';
import { Skids, Smoke, Sparks, Rain } from './fx.js';
import { Net } from './net.js';
import { Traffic, TrackPath, loadTrafficKinds } from './traffic.js';
import { loadHDR, setAniso, clearWorldGLTFs, disposeTexture } from './assets.js';
import { clearProtoCache } from './cityprops.js';
import { clearLifeCache } from './life.js';
import { FACADE_OPTS } from './facade.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const store = {
  get(k, d) { try { const v = localStorage.getItem('apex2.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('apex2.' + k, JSON.stringify(v)); } catch {} },
};
const isMobile = matchMedia('(pointer:coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
const S = {
  quality: store.get('quality', 'auto'), steer: store.get('steer', 'buttons'), assist: store.get('assist', 0.4),
  gear: store.get('gear', 'auto'), sound: store.get('sound', 1), music: store.get('music', 1),
  car: store.get('car', 'r34'), colors: store.get('colors', {}), name: store.get('name', 'Игрок'),
};
const saveS = () => { for (const k in S) store.set(k, S[k]); };
// safe mode: set once this device lost the WebGL context (phone GPU out of memory / driver reset).
// Auto-clears after 15s of stable racing; key bumped to safe2 so devices fixed by the optimizer recover automatically.
const SAFE = !!store.get('safe2', 0);
const qLevel = () => (SAFE ? 0 : S.quality === 'auto' ? (isMobile ? 1 : 2) : +S.quality);
const fmt = (t) => { if (!t || t <= 0 || !isFinite(t)) return '--:--.---'; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s < 10 ? '0' : ''}${s.toFixed(3)}`; };
const specOf = (id) => CARS.find((c) => c.id === id) || CARS[0];

// ---------------------------------------------------------------- renderer
const canvas = $('#c');
// Apple/modern mobile GPUs handle on-chip MSAA cheaply; disabling it made edges look jagged at lower pixel ratios.
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !SAFE, powerPreference: 'high-performance', stencil: false });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
setAniso(Math.min(renderer.capabilities.getMaxAnisotropy(), isMobile ? 4 : 8));
const maxPR = Math.min(devicePixelRatio || 1, isMobile ? 1.75 : 2);
const minPR = SAFE ? 0.9 : 1.0;
const basePR = SAFE ? 1.0 : isMobile ? Math.min(1.45, maxPR) : maxPR;
let pr = basePR;
if (SAFE) FACADE_OPTS.simple = true;
// GPU trouble is shown on screen (a phone has no console): shader errors and context loss
const gpuMsg = (t, sticky) => {
  let el = $('#gpuMsg'); if (!el) { el = document.createElement('div'); el.id = 'gpuMsg'; document.body.appendChild(el); }
  el.textContent = t; el.style.display = 'block'; if (!sticky) setTimeout(() => (el.style.display = 'none'), 9000);
};
renderer.debug.onShaderError = (gl, program, vs, fs) => {
  const log = (gl.getProgramInfoLog(program) || '') + ' ' + (gl.getShaderInfoLog(vs) || '') + ' ' + (gl.getShaderInfoLog(fs) || '');
  gpuMsg('Ошибка шейдера: ' + log.replace(/\s+/g, ' ').trim().slice(0, 220));
};
let gpuLost = false;
const onGpuLost = () => {
  if (gpuLost) return; gpuLost = true;
  if (!SAFE) {
    store.set('safe2', 1);
    gpuMsg('Видеопамяти телефона не хватило — перезапускаю игру в облегчённом режиме…', true);
    setTimeout(() => location.reload(), 1800);
  } else gpuMsg('Графика телефона сбросилась даже в облегчённом режиме. Закройте другие вкладки и приложения и откройте игру снова.', true);
};
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); onGpuLost(); });
setInterval(() => { const gl = renderer.getContext(); if (gl && gl.isContextLost && gl.isContextLost()) onGpuLost(); }, 2000);
const camera = new THREE.PerspectiveCamera(60, 1, 0.25, 2600);
function resize() {
  // visualViewport follows the browser bars sliding in/out (Yandex/Chrome on phones), innerWidth may lag
  const vv = window.visualViewport, w = Math.round(vv ? vv.width : innerWidth) || innerWidth, h = Math.round(vv ? vv.height : innerHeight) || innerHeight;
  renderer.setPixelRatio(pr);
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
const resizeSoon = () => { resize(); for (const t of [60, 180, 400, 900]) setTimeout(resize, t); };
addEventListener('resize', resizeSoon); addEventListener('orientationchange', resizeSoon);
if (window.visualViewport) visualViewport.addEventListener('resize', resizeSoon);
document.addEventListener('fullscreenchange', resizeSoon); document.addEventListener('webkitfullscreenchange', resizeSoon);
resize();
const pmrem = new THREE.PMREMGenerator(renderer);

const input = new Input();
const audio = new AudioSys(); audio.setMuted(!S.sound); audio.musicOn = !!S.music;
input.bindTouch($('#touch'));
const jmpBtn = $('#touch .jmp');
// no browser text-selection / copy / search popups or double-tap zoom while playing
{
  const isField = (t) => t && t.closest && t.closest('input,textarea,select');
  for (const ev of ['selectstart', 'contextmenu', 'dblclick', 'gesturestart']) document.addEventListener(ev, (e) => { if (!isField(e.target)) e.preventDefault(); }, { passive: false });
  document.addEventListener('touchstart', (e) => { if (e.target.closest && e.target.closest('#touch')) e.preventDefault(); }, { passive: false });
  let lastEnd = 0;
  document.addEventListener('touchend', (e) => { const n = performance.now(); if (n - lastEnd < 350 && !isField(e.target) && !e.target.closest('button')) e.preventDefault(); lastEnd = n; }, { passive: false });
  setInterval(() => { const s = getSelection && getSelection(); if (s && s.rangeCount && !isField(document.activeElement)) s.removeAllRanges(); }, 500);
}

// ---------------------------------------------------------------- loading UI
function loading(on, pct = 0, text = '') {
  $('#loading').classList.toggle('show', on);
  $('#ldbar').style.width = Math.round(pct * 100) + '%';
  if (text) $('#ldst').textContent = text;
}
function show(id) {
  if (!(Array.isArray(id) && id.includes('hud'))) { const vg = $('#vig'); if (vg) vg.style.opacity = 0; }
  for (const s of ['menu', 'garage', 'setup', 'online', 'settings', 'hud', 'touch', 'pause', 'results']) $('#' + s).classList.toggle('show', s === id || (Array.isArray(id) && id.includes(s)));
}
let toastT = 0;
function toast(msg, dur = 1.8) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); toastT = dur; }

// ---------------------------------------------------------------- environments (keep showroom + at most 1 active race HDRI)
const envCache = new Map();
const SHOWROOM_HDR = 'qwantani_dusk_2_puresky';
async function getEnv(name) {
  if (envCache.has(name)) return envCache.get(name);
  // free previous race HDRI so GPU memory doesn't accumulate across lighting modes
  for (const [k, old] of [...envCache.entries()]) {
    if (k === SHOWROOM_HDR || k === name) continue;
    envCache.delete(k);
    old.hdr?.dispose(); old.rt?.dispose();
  }
  const hdr = await loadHDR(`assets/hdri/${name}.hdr`);
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  const rt = pmrem.fromEquirectangular(hdr);
  const r = { hdr, env: rt.texture, rt }; envCache.set(name, r); return r;
}

// ---------------------------------------------------------------- showroom (menu / garage)
const show3d = { scene: new THREE.Scene(), car: null, carId: null, angle: 0.8, drag: false, dist: 7.2, target: new THREE.Vector3(0, 0.6, 0) };
{
  const sc = show3d.scene;
  sc.background = new THREE.Color(0x0a0d12);
  sc.fog = new THREE.Fog(0x0a0d12, 14, 40);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(5.2, 64), new THREE.MeshStandardMaterial({ color: 0x15191f, roughness: 0.32, metalness: 0.4 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; sc.add(floor);
  const ring = new THREE.Mesh(new THREE.RingGeometry(5.15, 5.3, 96), new THREE.MeshBasicMaterial({ color: 0xff3b2f }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.005; sc.add(ring);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshStandardMaterial({ color: 0x0c0f14, roughness: 0.9 }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -0.01; sc.add(ground);
  const key = new THREE.DirectionalLight(0xffffff, 2.4); key.position.set(4, 8, 3); key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024); Object.assign(key.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 1, far: 20 }); key.shadow.bias = -0.0005;  sc.add(key); sc.add(new THREE.HemisphereLight(0xbfd4ff, 0x202020, 0.6));
  const rim = new THREE.DirectionalLight(0xff8a6a, 1.4); rim.position.set(-5, 3, -6); sc.add(rim);
  canvas.addEventListener('pointerdown', (e) => { if (state === 'menu' || state === 'garage') { show3d.drag = true; show3d.lx = e.clientX; } });
  addEventListener('pointerup', () => (show3d.drag = false));
  addEventListener('pointermove', (e) => { if (show3d.drag) { show3d.angle -= (e.clientX - show3d.lx) * 0.008; show3d.lx = e.clientX; } });
}
async function showroomCar(id) {
  const spec = specOf(id);
  pinCarTemplates([id]);
  const tpl = await loadCarTemplate(spec);
  if (show3d.car) { show3d.car.dispose(); show3d.car = null; }
  const car = new Car(spec, tpl, { isPlayer: true, color: S.colors[id] || spec.defaultColor, quality: 2 });
  car.root.position.set(0, 0, 0); show3d.scene.add(car.root);
  show3d.car = car; show3d.carId = id;
  return car;
}

// ---------------------------------------------------------------- menu wiring
let state = 'boot';
let returnTo = 'menu';
let session = null;
const setup = { mode: 'race', track: 'circuit', laps: 3, ai: 5, diff: 'medium', light: 'auto', dist: 5000, dens: 1 };
let setupKind = 'track'; let lastTrackSetup = { mode: 'race', track: 'circuit' };
const OPEN_ENVS = ['highway', 'metro']; // these maps belong to the ТРАФИК / ГОРОД modes, not to circuit racing

function chipGroup(sel, val, onPick) {
  const el = $(sel);
  el.querySelectorAll('.chip').forEach((c) => {
    c.classList.toggle('on', c.dataset.v === String(val));
    c.onclick = () => { el.querySelectorAll('.chip').forEach((x) => x.classList.remove('on')); c.classList.add('on'); onPick(c.dataset.v); };
  });
}
function drawTrackThumb(cv, def) {
  const tr = new Track(def); const g = cv.getContext('2d'); const W = cv.width = 240, H = cv.height = 100;
  const b = tr.bounds; const s = Math.min((W - 20) / (b.maxX - b.minX), (H - 16) / (b.maxZ - b.minZ));
  g.fillStyle = '#0c1016'; g.fillRect(0, 0, W, H);
  g.lineWidth = 4; g.strokeStyle = '#e8ecf2'; g.lineJoin = 'round'; g.beginPath();
  for (let i = 0; i <= tr.N; i++) { const k = i % tr.N; const x = (tr.px[k] - b.minX) * s + (W - (b.maxX - b.minX) * s) / 2, y = (tr.pz[k] - b.minZ) * s + (H - (b.maxZ - b.minZ) * s) / 2; i ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.stroke();
  const x0 = (tr.px[0] - b.minX) * s + (W - (b.maxX - b.minX) * s) / 2, y0 = (tr.pz[0] - b.minZ) * s + (H - (b.maxZ - b.minZ) * s) / 2;
  g.fillStyle = '#ff3b2f'; g.beginPath(); g.arc(x0, y0, 5, 0, 7); g.fill();
}
const MODE_DESC = {
  race: 'Гонка против ИИ по кругам. Обгоняйте, тормозите позже, приходите первым.',
  time: 'Один на трассе. Лучший круг + «призрак» вашего лучшего круга.',
  drift: 'Очки за угол заноса × скорость. Связки увеличивают множитель. 2 минуты.',
  free: 'Просто катайтесь по трассе без таймера.',
  traffic: 'Шоссе с плотным трафиком. Шашкуйте между машинами: близкий обгон на скорости — очки, серия обгонов — множитель, авария — серия сгорает. Доедьте дистанцию как можно быстрее.',
  city: 'Свободная езда по большому городу: небоскрёбы, парк, набережная, мосты, колесо обозрения, люди и машины на улицах. Без таймера.',
};
function buildSetup(kind = 'track') {
  setupKind = kind;
  if (kind === 'track') { if (setup.mode === 'traffic' || setup.mode === 'city') Object.assign(setup, lastTrackSetup); }
  else { if (setup.mode !== 'traffic' && setup.mode !== 'city') lastTrackSetup = { mode: setup.mode, track: setup.track }; setup.mode = kind; setup.track = kind === 'traffic' ? 'highway' : 'metro'; }
  $('#sTitle').textContent = kind === 'traffic' ? 'ТРАФИК' : kind === 'city' ? 'ГОРОД' : 'ЗАЕЗД';
  $('#sModeWrap').classList.toggle('hidden', kind !== 'track');
  $('#sTrackWrap').classList.toggle('hidden', kind !== 'track');
  $('#sTrafOpts').classList.toggle('hidden', kind !== 'traffic');
  $('#sDensWrap').classList.toggle('hidden', kind === 'track');
  const wrap = $('#sTracks'); wrap.innerHTML = '';
  if (kind === 'track' && OPEN_ENVS.includes(TRACKS[setup.track]?.env)) setup.track = 'circuit';
  for (const def of Object.values(TRACKS)) {
    if (OPEN_ENVS.includes(def.env)) continue;
    const b = document.createElement('button'); b.className = 'tcard' + (setup.track === def.id ? ' on' : '');
    const cv = document.createElement('canvas'); drawTrackThumb(cv, def);
    const d = document.createElement('div'); d.innerHTML = `<b>${def.name}</b><small>${def.subtitle}</small>`;
    b.append(cv, d); b.onclick = () => { setup.track = def.id; wrap.querySelectorAll('.tcard').forEach((x) => x.classList.remove('on')); b.classList.add('on'); };
    wrap.appendChild(b);
  }
  const sync = () => { $('#sDesc').textContent = MODE_DESC[setup.mode]; $('#sRaceOpts').classList.toggle('hidden', setup.mode !== 'race'); };
  chipGroup('#sDist', setup.dist, (v) => (setup.dist = +v));
  chipGroup('#sDens', setup.dens, (v) => (setup.dens = +v));
  chipGroup('#sMode', setup.mode, (v) => { setup.mode = v; sync(); });
  chipGroup('#sLaps', setup.laps, (v) => (setup.laps = +v));
  chipGroup('#sAi', setup.ai, (v) => (setup.ai = +v));
  chipGroup('#sDiff', setup.diff, (v) => (setup.diff = v));
  chipGroup('#sLight', setup.light, (v) => (setup.light = v));
  sync();
}
function buildSettings() {
  chipGroup('#qQ', S.quality, (v) => { S.quality = v; saveS(); store.set('safe2', 0); toast('Применится в следующем заезде'); });
  chipGroup('#qSteer', S.steer, async (v) => { S.steer = v; saveS(); if (v === 'tilt') { const ok = await input.enableTilt(true); if (!ok) toast('Нет доступа к датчику'); } else input.enableTilt(false); applyTouchMode(); });
  chipGroup('#qAssist', S.assist, (v) => { S.assist = +v; saveS(); if (session) session.player.veh.assist = session.mode === 'drift' ? Math.min(S.assist, 0.3) : S.assist; });
  chipGroup('#qGear', S.gear, (v) => { S.gear = v; saveS(); if (session) session.player.veh.auto = v === 'auto'; });
  chipGroup('#qSnd', S.sound, (v) => { S.sound = +v; saveS(); audio.setMuted(!S.sound); });
  chipGroup('#qMus', S.music, (v) => { S.music = +v; saveS(); audio.setMusicOn(!!S.music); });
}
// ---------------------------------------------------------------- website version: offline cache (sw.js)
const isSite = location.protocol === 'https:' && !document.querySelector('script[type="application/x-apex"]');
if (isSite && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  $('#offBox').style.display = '';
  const info = $('#offInfo'), btn = $('#offAll');
  btn.addEventListener('click', async () => {
    if (btn.disabled) return; btn.disabled = true;
    try {
      const list = await (await fetch('files.json', { cache: 'no-store' })).json();
      const files = [...list.shell, ...list.assets]; const total = list.bytes; let done = 0, n = 0, fail = 0;
      const c = await caches.open(list.cache);
      const one = async (f) => {
        const url = new URL(f, location.href).href;
        if (!(await c.match(url))) { try { const r = await fetch(url); if (r.ok) await c.put(url, r); else fail++; } catch { fail++; } }
        done += list.size[f] || 0; n++;
        info.textContent = `Скачано ${Math.round(done / 1048576)} из ${Math.round(total / 1048576)} МБ (${n}/${files.length})`;
      };
      for (let i = 0; i < files.length; i += 4) await Promise.all(files.slice(i, i + 4).map(one));
      info.textContent = fail ? `Готово, но ${fail} файлов не скачались — нажмите ещё раз при хорошем интернете.` : 'Готово: игра целиком работает без интернета.';
    } catch { info.textContent = 'Не получилось — проверьте интернет и нажмите ещё раз.'; }
    btn.disabled = false;
  });
}
function applyTouchMode() { $('#touch').classList.toggle('tilt', S.steer === 'tilt'); $('#touch').classList.toggle('slider', S.steer === 'slider'); }

function goMenu() {
  state = 'menu'; show('menu');
  if (pr !== basePR) { pr = basePR; resize(); }
  $('#menuCar').innerHTML = `${specOf(S.car).name}<small>${specOf(S.car).cls}-КЛАСС · ${specOf(S.car).drive}</small>`;
  if (show3d.carId !== S.car) showroomCar(S.car);
  audio.music('menu');
}
function statBars(spec) {
  const pw = spec.power / spec.mass * 1000; // W/kg
  const vals = [['МОЩНОСТЬ', Math.min(1, Math.sqrt(spec.power / 1500))], ['РАЗГОН', Math.min(1, Math.sqrt(pw / 900))], ['СЦЕПЛЕНИЕ', Math.min(1, (spec.grip - 0.85) / 0.45)], ['МАССА', Math.min(1, 1 - (spec.mass - 900) / 900)]];
  return vals.map(([k, v]) => `<div class="stat"><span>${k}</span><i><b style="width:${Math.round(Math.max(0.06, v) * 100)}%"></b></i></div>`).join('');
}
async function goGarage() {
  const prev = state; state = 'garage'; show('garage');
  if (prev !== 'garage') returnTo = prev === 'online' ? 'online' : prev === 'setup' ? 'setup' : 'menu';
  const render = async () => {
    const spec = specOf(S.car);
    $('#gName').textContent = spec.name;
    $('#gSpec').textContent = `${Math.round(spec.power * 1.36)} л.с. · ${spec.torque} Нм · ${spec.mass} кг · ${spec.drive}${spec.vtop ? ' · ' + spec.vtop + ' км/ч' : ''}`;
    $('#gStats').innerHTML = statBars(spec);
    const cur = S.colors[spec.id] || spec.defaultColor;
    $('#gSw').innerHTML = spec.noPaint ? '<span style="font-size:12px;color:#8a93a0">Заводская ливрея</span>' : PAINTS.map(([n, h]) => `<button class="sw${h === cur ? ' on' : ''}" title="${n}" style="background:${h}" data-h="${h}"></button>`).join('');
    $('#gSw').querySelectorAll('.sw').forEach((b) => (b.onclick = () => { S.colors[spec.id] = b.dataset.h; saveS(); show3d.car && show3d.car.setColor(b.dataset.h); render(); }));
    if (show3d.carId !== spec.id) await showroomCar(spec.id);
  };
  // class tabs + scrollable list (fastest first inside a class)
  const CLS = [['X', 'ГИПЕРКАРЫ'], ['S', 'СУПЕРКАРЫ'], ['A', 'A'], ['B', 'B'], ['C', 'C'], ['*', 'ВСЕ']];
  let cls = S.gcls || specOf(S.car).cls;
  const inCls = () => CARS.filter((c) => cls === '*' || c.cls === cls).sort((a, b) => (b.vtop || b.power) - (a.vtop || a.power));
  const pick = (id) => { S.car = id; saveS(); render(); list(); if (net.active) net.updateMe({ car: S.car, color: S.colors[S.car] || specOf(S.car).defaultColor }); };
  const list = () => {
    $('#gCls').innerHTML = CLS.filter(([k]) => k === '*' || CARS.some((c) => c.cls === k)).map(([k, n]) => `<button data-c="${k}" class="${k === cls ? 'on' : ''}">${n}</button>`).join('');
    $('#gCls').querySelectorAll('button').forEach((b) => (b.onclick = () => { cls = S.gcls = b.dataset.c; saveS(); const l = inCls(); if (l.length && !l.some((c) => c.id === S.car)) pick(l[0].id); else list(); }));
    $('#gList').innerHTML = inCls().map((c) => `<button data-id="${c.id}" class="${c.id === S.car ? 'on' : ''}">${c.name}<small>${Math.round(c.power * 1.36)} л.с.</small></button>`).join('');
    $('#gList').querySelectorAll('button').forEach((b) => (b.onclick = () => pick(b.dataset.id)));
    const on = $('#gList').querySelector('.on'); if (on) on.scrollIntoView({ block: 'nearest' });
  };
  const step = (d) => { const l = inCls().length ? inCls() : CARS; const i = l.findIndex((c) => c.id === S.car); pick(l[(i + d + l.length) % l.length].id); };
  $('#gPrev').onclick = () => step(-1); $('#gNext').onclick = () => step(1);
  list();
  await render();
}

document.addEventListener('click', async (e) => {
  const a = e.target.closest('[data-act]'); if (!a) return;
  await audio.init();
  const act = a.dataset.act;
  if (act === 'play') { state = 'setup'; show('setup'); buildSetup('track'); }
  else if (act === 'traffic' || act === 'city') { state = 'setup'; show('setup'); buildSetup(act); }
  else if (act === 'online') { state = 'online'; show('online'); buildOnline(); }
  else if (act === 'garage') goGarage();
  else if (act === 'settings') { if (state === 'paused') returnTo = 'paused'; else returnTo = 'menu'; state = 'settings'; show('settings'); buildSettings(); }
  else if (act === 'back') {
    if (state === 'garage' && returnTo === 'setup') { state = 'setup'; show('setup'); }
    else if (state === 'garage' && returnTo === 'online') { state = 'online'; show('online'); renderLobby(); }
    else if (state === 'settings' && returnTo === 'paused') { state = 'paused'; show(['hud', 'pause']); }
    else if (state === 'online') { net.close(); goMenu(); }
    else goMenu();
  }
  else if (act === 'resume') resume();
  else if (act === 'restart') { if (session && !session.online) startSession(session.cfg); }
  else if (act === 'quit') quitSession();
});
$('#sGo').onclick = async () => { goFullscreen(false); await audio.init(); startSession({ ...setup, car: S.car, color: S.colors[S.car] }); };
$('#hPause').onclick = () => pause();
$('#hCam').onclick = () => { camRig.next(); };
const isFull = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
let wakeLock = null;
async function keepAwake() { try { if (!wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => (wakeLock = null)); } } catch {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && wakeLock === null && started) keepAwake(); });
let started = false;
function goFullscreen(explain) {
  const d = document.documentElement;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  keepAwake();
  if (standalone || isFull()) return;
  const req = d.requestFullscreen || d.webkitRequestFullscreen || d.webkitRequestFullScreen;
  if (req) {
    const locked = () => { try { screen.orientation.lock('landscape').catch(() => {}); } catch {} resizeSoon(); };
    try {
      const p = req.call(d, { navigationUI: 'hide' });
      if (p && p.then) p.then(locked).catch(() => { try { const p2 = req.call(d); if (p2 && p2.then) p2.then(locked).catch(() => {}); } catch {} });
      else setTimeout(() => { if (isFull()) locked(); }, 300);
    } catch { try { req.call(d); } catch {} }
  } else if (explain) {
    toastLong('iPhone не даёт сайтам полный экран. Чтобы убрать панели браузера: откройте игру по ссылке в Safari → «Поделиться» → «На экран Домой» и запускайте с иконки.');
  }
}
function toastLong(text) {
  let el = document.getElementById('fsHint');
  if (!el) { el = document.createElement('div'); el.id = 'fsHint'; el.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);max-width:min(520px,86vw);padding:18px 20px;background:rgba(10,12,16,.94);border:1px solid rgba(255,255,255,.15);border-radius:14px;z-index:99;font-size:15px;line-height:1.45;text-align:center'; el.onclick = () => el.remove(); document.body.appendChild(el); }
  el.textContent = text; clearTimeout(el._t); el._t = setTimeout(() => el.remove(), 9000);
}
$('#fsBtn').onclick = () => goFullscreen(true);
// Browsers only allow fullscreen from a user gesture, so the first tap after loading ("tap to start")
// switches it on. On phones it is re-requested on the next tap if the user (or the OS) left fullscreen.
function tapToStart() {
  return new Promise((done) => {
    $('#ldbar').parentElement.style.visibility = 'hidden';
    $('#ldst').innerHTML = '<span style="display:inline-block;margin-top:6px;padding:14px 26px;border-radius:12px;background:linear-gradient(90deg,#ff3b2f,#c2180f);color:#fff;font-weight:900;letter-spacing:.14em;font-size:15px;animation:apxPulse 1.4s ease-in-out infinite">НАЖМИТЕ, ЧТОБЫ ИГРАТЬ</span>';
    const st = document.createElement('style'); st.textContent = '@keyframes apxPulse{50%{transform:scale(1.06);opacity:.85}}'; document.head.appendChild(st);
    $('#loading').style.cursor = 'pointer';
    const go = (e) => {
      if (e.type === 'keydown' && /^(Shift|Control|Alt|Meta|Tab)/.test(e.key)) return;
      removeEventListener('pointerup', go, true); removeEventListener('keydown', go, true);
      started = true; goFullscreen(false); audio.init();
      $('#ldbar').parentElement.style.visibility = ''; $('#loading').style.cursor = '';
      done();
    };
    addEventListener('pointerup', go, true); addEventListener('keydown', go, true);
  });
}
// Phones: every tap outside text inputs re-enters fullscreen (only gestures may request it; touchend / click / pointerup
// all carry the activation, and different browsers honour different ones). After turning the phone to landscape a
// hint says one tap switches fullscreen on - a rotation by itself is not a gesture, so no browser allows it.
if (isMobile) {
  const tap = (e) => { started = true; if (!(e.target && e.target.closest && e.target.closest('input,textarea'))) { goFullscreen(false); fsTapUpd(); } };
  for (const ev of ['pointerup', 'touchend', 'click']) document.addEventListener(ev, tap, true);
  const hint = document.createElement('div'); hint.id = 'fsTap'; hint.innerHTML = '<span>КОСНИТЕСЬ ЭКРАНА — ПОЛНЫЙ ЭКРАН</span>'; document.body.appendChild(hint);
  const landscape = () => (screen.orientation ? /landscape/.test(screen.orientation.type) : innerWidth > innerHeight);
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const canFull = !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen);
  var fsTapUpd = () => hint.classList.toggle('show', canFull && started && landscape() && !isFull() && !standalone());
  addEventListener('orientationchange', () => setTimeout(fsTapUpd, 250)); addEventListener('resize', () => setTimeout(fsTapUpd, 250));
  document.addEventListener('fullscreenchange', fsTapUpd); document.addEventListener('webkitfullscreenchange', fsTapUpd);
} else var fsTapUpd = () => {};
document.addEventListener('pointerdown', () => audio.init(), { once: true });
// reset-to-track button
{ const b = document.createElement('button'); b.className = 'ib'; b.textContent = '↺'; b.onclick = () => session && session.player.respawn(); $('#hud .tr').prepend(b); }

// ---------------------------------------------------------------- online
const net = new Net({
  onLobby: () => renderLobby(),
  onError: (m) => { $('#oErr').textContent = m; $('#oErr2').textContent = m; if (session && session.online) toast(m, 3); },
  onLeave: (id) => { if (session) { const c = session.cars.find((x) => x.id === id); if (c) { session.scene.remove(c.root); session.cars.splice(session.cars.indexOf(c), 1); toast(`${c.name} вышел`); } } },
  onMessage: (m, from) => onNetMessage(m, from),
});
function buildOnline() {
  $('#oName').value = S.name;
  $('#oStart').classList.toggle('hidden', net.active); $('#oLobby').classList.toggle('hidden', !net.active);
  $('#oErr').textContent = '';
  const meP = () => ({ name: ($('#oName').value || 'Игрок').slice(0, 12), car: S.car, color: S.colors[S.car] || specOf(S.car).defaultColor });
  $('#oHost').onclick = async () => {
    S.name = meP().name; saveS(); $('#oErr').textContent = 'Создаю комнату…';
    try { await net.hostRoom(meP()); net.setSettings({ track: 'circuit', mode: 'race', laps: 3, ai: 0 }); buildOnline(); } catch (e) { console.warn(e); }
  };
  $('#oJoin').onclick = async () => {
    S.name = meP().name; saveS(); const code = $('#oCode').value; if (code.length < 5) { $('#oErr').textContent = 'Введите код из 5 символов'; return; }
    $('#oErr').textContent = 'Подключаюсь…';
    try { await net.joinRoom(code, meP()); buildOnline(); } catch (e) { if (!$('#oErr').textContent.startsWith('Комната')) $('#oErr').textContent = 'Не удалось подключиться'; }
  };
  if (net.active) renderLobby();
}
function renderLobby() {
  if (!net.active || state !== 'online') return;
  $('#oStart').classList.add('hidden'); $('#oLobby').classList.remove('hidden');
  $('#oCodeShow').textContent = net.roomCode;
  $('#oPlayers').innerHTML = [...net.players].map(([id, p]) => `<div><span>${p.host ? '★ ' : ''}${escapeHtml(p.name)}${id === net.myId ? ' (вы)' : ''}</span><span style="color:#8a93a0">${specOf(p.car).name}</span></div>`).join('');
  const st = net.settings || { track: 'circuit', mode: 'race', laps: 3, ai: 0 };
  $('#oHostOpts').classList.toggle('hidden', !net.host);
  $('#oGo').classList.toggle('hidden', !net.host);
  $('#oInfo').textContent = `${TRACKS[st.track].name} · ${st.mode === 'race' ? `гонка ${st.laps} кр.` : 'свободная езда'} · ботов: ${st.ai}` + (net.host ? '' : ' — ждём старта от хоста');
  if (net.host) {
    const ot = $('#oTrack'); if (!ot.children.length) ot.innerHTML = Object.values(TRACKS).map((t) => `<button class="chip" data-v="${t.id}">${t.name.toUpperCase()}</button>`).join('');
    chipGroup('#oTrack', st.track, (v) => net.setSettings({ ...net.settings, track: v }));
    chipGroup('#oMode', st.mode, (v) => net.setSettings({ ...net.settings, mode: v }));
    chipGroup('#oLaps', st.laps, (v) => net.setSettings({ ...net.settings, laps: +v }));
    chipGroup('#oAi', st.ai, (v) => net.setSettings({ ...net.settings, ai: +v }));
    $('#oGo').onclick = () => {
      const st2 = net.settings;
      const players = [...net.players].map(([id, p]) => ({ id, name: p.name, car: p.car, color: p.color }));
      const R = rng(Date.now() & 0xffff);
      const aiList = [];
      for (let k = 0; k < st2.ai; k++) { const sp = CARS[Math.floor(R() * CARS.length)]; aiList.push({ id: 'ai' + k, name: AI_NAMES[k % AI_NAMES.length], car: sp.id, color: PAINTS[Math.floor(R() * PAINTS.length)][1] }); }
      const cfg = { online: true, mode: st2.mode, track: st2.track, laps: st2.laps, diff: 'medium', light: 'auto', players, aiList, hostId: net.myId };
      net.send({ t: 'start', cfg });
      startSession(cfg);
    };
  }
}
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function onNetMessage(m, from) {
  if (m.t === 'start') { startSession(m.cfg); return; }
  if (m.t === 'lobbyback') { if (session && session.online) { quitSession(true); state = 'online'; show('online'); buildOnline(); } return; }
  if (!session || !session.online) return;
  if (m.t === 's') {
    const c = session.cars.find((x) => x.id === (m.id || from)); if (!c || !c.remote) return;
    pushSnap(c, m);
  } else if (m.t === 'ai') {
    for (const a of m.a) { const c = session.cars.find((x) => x.id === a.id); if (c && c.remote) pushSnap(c, a); }
  }
}
function pushSnap(c, m) {
  c.snaps = c.snaps || [];
  c.snaps.push({ t: performance.now(), x: m.x, y: m.y, z: m.z, yaw: m.yaw, u: m.u, w: m.w, st: m.st, rpm: m.rpm, b: m.b, j: m.j ? 1 : 0 });
  if (c.snaps.length > 12) c.snaps.shift();
  c.lap = m.lap; c.progress = m.prog; if (m.fin && !c.finished) { c.finished = true; c.finishTime = m.ft; }
}
const AI_NAMES = ['K. Takahashi', 'R. Sato', 'T. Nakazato', 'S. Kobayashi', 'M. Hayashi', 'D. Mori', 'Y. Ito', 'H. Kato', 'J. Ono'];

// ---------------------------------------------------------------- session
const camRig = new CamRig(camera);
function disposeTree(o) {
  if (!o || o.userData.shared) return;
  for (const ch of o.children) disposeTree(ch);
  if (o.geometry) o.geometry.dispose();
  if (o.material) for (const m of Array.isArray(o.material) ? o.material : [o.material]) { if (m && !m.userData.keep) { for (const k in m) if (m[k] && m[k].isTexture && !m[k].userData.keep && k !== 'envMap') disposeTexture(m[k]); m.dispose(); } }
}
function disposeSession(s) {
  if (!s) return;
  disposeTree(s.world);
  if (s.cars) for (const c of s.cars) c.dispose();
  if (s.ghost) s.ghost.dispose();
  if (s.traffic) s.traffic.dispose();
  if (s.skids) s.skids.dispose();
  if (s.smoke) s.smoke.dispose();
  if (s.dust) s.dust.dispose();
  if (s.sparks) s.sparks.dispose();
  if (s.rain) s.rain.dispose();
  if (s.sun) s.sun.dispose(); // frees the 1-2k shadow map render target (leaked on every restart before)
  if (s.scene) s.scene.clear();
  clearProtoCache();
  clearLifeCache();
  clearWorldGLTFs();
  renderer.renderLists?.dispose?.();
}

async function startSession(cfg) {
  state = 'loading'; show([]); loading(true, 0.05, 'Подготовка…');
  audio.music(null); audio.stopEngines(); audio.stopLoops(); audio.setPaused(false);
  if (session) { disposeSession(session); session = null; }
  if (pr !== basePR) { pr = basePR; resize(); }
  fpsAvg = 60; slowT = fastT = 0;
  const Q = { level: qLevel() };
  const def = TRACKS[cfg.track];
  const lightName = cfg.light === 'auto' || !cfg.light ? def.lighting : cfg.light;
  const L = LIGHTING[lightName];
  const scene = new THREE.Scene();
  try {
    loading(true, 0.12, 'Небо и освещение…');
    const env = await getEnv(L.hdri);
    scene.environment = env.env; scene.background = env.hdr;
    scene.environmentIntensity = L.envInt; scene.backgroundIntensity = L.night ? 0.5 : 1;
    if (L.rain) scene.background = new THREE.Color(L.fog); // overcast: flat grey sky that melts into the fog
    scene.fog = new THREE.FogExp2(L.fog, L.fogDen);
    renderer.toneMappingExposure = L.exposure;
    const sun = new THREE.DirectionalLight(L.sun, L.sunInt);
    sun.castShadow = Q.level >= 1;
    const sm = Q.level >= 2 ? 2048 : 1024; sun.shadow.mapSize.set(sm, sm);
    const shR = Q.level >= 2 ? 45 : 30;
    Object.assign(sun.shadow.camera, { left: -shR, right: shR, top: shR, bottom: -shR, near: 1, far: 260 });
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.04;    scene.add(sun, sun.target);
    scene.add(new THREE.HemisphereLight(L.night ? 0x334466 : 0xcfe0ff, 0x3a3226, L.night ? 0.25 : 0.35));
    renderer.shadowMap.type = Q.level >= 2 ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;

    loading(true, 0.2, 'Трасса…');
    const track = new Track(def);
    const world = await buildWorld(track, scene, Q, L, (t) => loading(true, 0.2 + Math.random() * 0.25, t + '…'));
    if (L.rain) world.traverse((o) => { // wet look: darker, glossy asphalt that reflects the sky
      const mt = o.material; if (!mt || Array.isArray(mt) || !mt.userData.pbr || !/asphalt/.test(mt.userData.pbr)) return;
      mt.roughness = 0.34; mt.envMapIntensity = 1.7; mt.color.multiplyScalar(0.72);
    });

    loading(true, 0.55, 'Машины…');
    const cars = [];
    const ghostNeeded = cfg.mode === 'time';
    const entries = [];
    if (cfg.online) {
      for (const p of cfg.players) entries.push({ ...p, remote: p.id !== net.myId, isPlayer: p.id === net.myId });
      for (const a of cfg.aiList) entries.push({ ...a, ai: true, remote: !net.host });
    } else {
      entries.push({ id: 'me', name: S.name, car: cfg.car, color: cfg.color, isPlayer: true });
      if (cfg.mode === 'race') {
        const me = specOf(cfg.car); const R = rng((Date.now() & 0xffff) + 7);
        const pool = CARS.filter((c) => c.cls === me.cls || (me.cls === 'S' && c.cls === 'A') || (me.cls === 'X' && c.cls === 'S')); const pool2 = pool.length >= 2 ? pool : CARS;
        for (let k = 0; k < cfg.ai; k++) {
          const sp = pool2[Math.floor(R() * pool2.length)];
          entries.push({ id: 'ai' + k, name: AI_NAMES[k % AI_NAMES.length], car: sp.id, color: PAINTS[Math.floor(R() * PAINTS.length)][1], ai: true });
        }
      }
    }
    pinCarTemplates([...new Set(entries.map((e) => e.car))]);
    let k = 0;
    for (const e of entries) {
      const spec = specOf(e.car);
      const tpl = await loadCarTemplate(spec);
      loading(true, 0.55 + (0.35 * ++k) / entries.length, 'Машины…');
      const car = new Car(spec, tpl, { id: e.id, name: e.name, color: e.color, isPlayer: e.isPlayer, remote: e.remote, ai: e.ai && !e.remote, quality: Q.level, assist: e.isPlayer ? (cfg.mode === 'drift' ? Math.min(S.assist, 0.3) : S.assist) : 0.7, auto: e.isPlayer ? S.gear === 'auto' : true, grip: e.isPlayer && cfg.mode !== 'drift' });
      car.setNight(L.night);
      if (L.rain) car.veh.mu *= 0.8; // wet asphalt (set before the AI builds its speed profile, so it slows down for corners too)
      scene.add(car.root); cars.push(car);
      if (e.ai && !e.remote) car.ai = new AIDriver(car, track, cfg.diff || 'medium', k);
      if (e.ai) car.isAI = true;
    }
    // grid order: player at back in offline race (more fun), AI ahead; online: in list order
    const player = cars.find((c) => c.isPlayer);
    let order = cars.slice();
    if (!cfg.online && cfg.mode === 'race') order = [...cars.filter((c) => !c.isPlayer), player];
    order.forEach((c, i) => c.placeOnGrid(track, i));
    let ghost = null;
    if (ghostNeeded) {
      ghost = new Car(player.spec, await loadCarTemplate(player.spec), { ghost: true, color: '#7fd0ff', quality: 0 });
      ghost.root.visible = false; scene.add(ghost.root);
    }
    // ambient traffic
    let traffic = null;
    // traffic lives only in its own modes (ТРАФИК on the highway, ГОРОД in Arman City) and in online rides on those maps
    const dens = cfg.dens || 1;
    const wantTraffic = cfg.mode === 'traffic' || cfg.mode === 'city' || (cfg.online && OPEN_ENVS.includes(def.env));
    if (wantTraffic && OPEN_ENVS.includes(def.env)) {
      loading(true, 0.93, 'Трафик…');
      const kinds = await loadTrafficKinds(L.night, Q.level);
      const tCull = [200, 280, 480][Q.level];
      if (kinds.length && def.env === 'metro') {
        const { METRO_TRAFFIC_LOOPS } = await import('./metro.js');
        const lanes = [];
        for (const loop of METRO_TRAFFIC_LOOPS) {
          const p = new TrackPath(new Track({ points: rounded(loop, 12), width: 16, limit: 5 }));
          lanes.push({ path: p, lat: -2.1, dir: 1, vmin: 35, vmax: 55 }, { path: p, lat: 2.1, dir: -1, vmin: 35, vmax: 55 });
        }
        traffic = new Traffic(scene, kinds, lanes[0].path, lanes, { perLane: Math.max(1, Math.round([2, 3, 4][Q.level] * dens)), seed: 5, night: L.night, cullRange: tCull });
      } else if (kinds.length) {
        const per = Math.max(2, Math.round([5, 7, 10][Q.level] * dens));
        const lanes = def.env === 'highway'
          ? [...[-5.4, -1.8, 1.8, 5.4].map((lat, k) => ({ lat, dir: 1, vmin: 75 + k * 8, vmax: 105 + k * 12 })), ...[11.6, 15.2, 18.8, 22.4].map((lat) => ({ lat, dir: -1, vmin: 80, vmax: 120 }))]
          : [{ lat: -5.4, dir: 1, vmin: 35, vmax: 55 }, { lat: -1.9, dir: 1, vmin: 40, vmax: 60 }, { lat: 1.9, dir: -1, vmin: 40, vmax: 60 }, { lat: 5.4, dir: -1, vmin: 35, vmax: 55 }];
        traffic = new Traffic(scene, kinds, new TrackPath(track), lanes, { perLane: def.env === 'highway' ? per : Math.ceil(per / 2), seed: 99, night: L.night, keepClear: [track.length - 160, 40], cullRange: tCull });
      }
    }
    // player headlight at night
    if (L.night) {
      const hl = new THREE.SpotLight(0xfff2dc, 60, 70, 0.55, 0.5, 1.4); hl.position.set(0, 0.8, player.dims.length / 2);
      const tg = new THREE.Object3D(); tg.position.set(0, 0, 25); player.body.add(hl, tg); hl.target = tg;
    }
    const skids = new Skids(scene, Q.level >= 1 ? 2000 : 800);
    const smoke = new Smoke(scene, Q.level >= 1 ? 140 : 60);
    if (L.night) smoke.setTint(0x777777); else if (L.rain) smoke.setTint(0xaab2bd);
    const rain = L.rain ? new Rain(scene, Q.level >= 1 ? 1500 : 800) : null;
    const dust = new Smoke(scene, Q.level >= 1 ? 70 : 30); dust.setTint(L.night ? 0x5a4d3b : 0x9c8662);
    const sparks = new Sparks(scene, Q.level >= 1 ? 96 : 48);
    session = {
      cfg, mode: cfg.mode, online: !!cfg.online, scene, track, world, cars, player, sun, L, Q, ghost, traffic,
      skids, smoke, dust, sparks, rain, time: -3.6, elapsed: 0, phase: 'countdown', acc: 0, laps: cfg.mode === 'race' ? cfg.laps : Infinity,
      drift: { score: 0, chain: 0, mult: 1, timer: 120, best: store.get('drift.' + cfg.track, 0), idle: 0 },
      ghostRec: [], ghostBest: store.get(`ghost.${cfg.track}.${player.spec.id}`, null), bestLap: store.get(`best.${cfg.track}`, 0),
      lastBeep: 4, finishedAt: 0, netT: 0, hudT: 0,
      tr: { goal: cfg.dist || 0, run: 0, score: 0, combo: 0, mult: 1, comboT: 0, misses: 0, crashes: 0, top: 0, rel: new Map(), best: store.get(`traffic.${cfg.dist || 0}`, null) },
    };
    // engine voices
    for (const c of cars) audio.engine(c.id, c.spec.sample, c.isPlayer ? 0.9 : 0.55);
    audio.road(0);
    buildMinimap(track);
    camRig.reset();
    loading(true, 1, 'Старт!');
    // double-sided transparent materials would cost two draw calls each (back + front pass)
    scene.traverse((o) => { if (!o.material) return; for (const m of [].concat(o.material)) if (m.transparent && m.side === THREE.DoubleSide) m.forceSinglePass = true; });
    // warm-up compile to avoid first-frame hitch
    camRig.update(0.016, player);
    await renderer.compileAsync?.(scene, camera);
    state = 'race';
    loading(false);
    show(['hud', 'touch']);
    $('#touch').classList.toggle('hidden', !isMobile && !('ontouchstart' in window));
    $('#touch').classList.toggle('canjump', !!specOf(S.car).jump);
    applyTouchMode();
    $('#hPos').classList.toggle('hidden', cfg.mode !== 'race');
    $('#hLap').classList.toggle('hidden', cfg.mode !== 'race' && cfg.mode !== 'time');
    $('#drift').classList.toggle('hidden', cfg.mode !== 'drift' && cfg.mode !== 'traffic');
    $('#pRestart').classList.toggle('hidden', !!cfg.online);
    $('#rAgain').classList.toggle('hidden', !!cfg.online);
    if (cfg.mode === 'free' || cfg.mode === 'city') { session.time = 0; session.phase = 'race'; cars.forEach((c) => (c.raceActive = true)); }
    audio.music(S.music ? 'race' : null);
  } catch (err) {
    console.error(err); loading(true, 1, 'Ошибка: ' + err.message);
    setTimeout(() => { loading(false); goMenu(); }, 3500);
  }
}

function pause() { if (state !== 'race') return; state = 'paused'; show(['hud', 'pause']); audio.setPaused(true); }
function resume() { if (state !== 'paused') return; state = 'race'; show(['hud', 'touch']); audio.setPaused(false); }
function quitSession(silent) {
  if (session && session.online && net.host && !silent) net.send({ t: 'lobbyback' });
  if (session) { disposeSession(session); session = null; }
  pinCarTemplates([S.car]);
  audio.stopEngines(); audio.stopLoops(); audio.setPaused(false);
  if (net.active && !silent) { state = 'online'; show('online'); buildOnline(); audio.music('menu'); return; }
  if (!silent) goMenu();
}

// ---------------------------------------------------------------- minimap
let mm = null;
function buildMinimap(track) {
  const cv = $('#minimap'), W = cv.width, H = cv.height;
  const off = document.createElement('canvas'); off.width = W; off.height = H; const g = off.getContext('2d');
  const b = track.bounds, s = Math.min((W - 30) / (b.maxX - b.minX), (H - 30) / (b.maxZ - b.minZ));
  const ox = (W - (b.maxX - b.minX) * s) / 2, oz = (H - (b.maxZ - b.minZ) * s) / 2;
  const P = (x, z) => [(x - b.minX) * s + ox, (z - b.minZ) * s + oz];
  g.lineJoin = 'round';
  for (const [w, c] of [[9, 'rgba(0,0,0,0.6)'], [5, '#d9dee6']]) {
    g.lineWidth = w; g.strokeStyle = c; g.beginPath();
    for (let i = 0; i <= track.N; i += 2) { const [x, y] = P(track.px[i % track.N], track.pz[i % track.N]); i ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.closePath(); g.stroke();
  }
  const [sx, sy] = P(track.px[0], track.pz[0]); g.fillStyle = '#fff'; g.fillRect(sx - 4, sy - 4, 8, 8);
  mm = { cv, ctx: cv.getContext('2d'), off, P };
}
function drawMinimap() {
  if (!mm || !session) return;
  const g = mm.ctx; g.clearRect(0, 0, mm.cv.width, mm.cv.height); g.drawImage(mm.off, 0, 0);
  for (const c of session.cars) {
    const [x, y] = mm.P(c.veh.x, c.veh.z);
    g.fillStyle = c.isPlayer ? '#ff3b2f' : c.isAI ? '#ffd24a' : '#4ab3ff';
    g.beginPath(); g.arc(x, y, c.isPlayer ? 7 : 5.5, 0, 7); g.fill();
    if (c.isPlayer) { g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); }
  }
}

// ---------------------------------------------------------------- simulation step
const H = 1 / 120;
function step(dt) {
  const s = session; const { track, cars, player } = s;
  // controls
  const pc = player.veh.ctrl;
  pc.steer = input.steer; pc.throttle = input.throttle; pc.brake = input.brake; pc.handbrake = input.handbrake; pc.jump = input.jump;
  if (player.veh.canJump) jmpBtn.classList.toggle('active', !!player.veh.bounceOn);
  if (!player.veh.auto) { if (input.wasPressed('KeyE')) pc.shiftUp = true; if (input.wasPressed('KeyQ')) pc.shiftDown = true; } else pc.shiftUp = pc.shiftDown = false;
  if (input.wasPressed('KeyR')) player.respawn();
  if (input.wasPressed('KeyC')) camRig.next();
  if (input.wasPressed('Escape') || input.wasPressed('KeyP')) { pause(); return; }

  // countdown
  if (s.phase === 'countdown') {
    s.time += dt;
    const n = Math.ceil(-s.time);
    if (n < s.lastBeep && n >= 1 && n <= 3) { audio.beep(520, 0.2); s.lastBeep = n; }
    center(n >= 1 && n <= 3 ? String(n) : '');
    for (const c of cars) { c.veh.ctrl.brake = 1; c.veh.ctrl.handbrake = true; if (!c.isPlayer) c.veh.ctrl.throttle = 0.2; }
    if (s.time >= 0) {
      s.phase = 'race'; audio.beep(1040, 0.45, 0.3); center('GO!', 0.9);
      for (const c of cars) { c.raceActive = true; c.veh.ctrl.handbrake = false; c.lapStart = 0; }
    }
  } else s.time += dt;
  if (track.startLights) track.startLights.update(s.time);

  // AI
  if (s.phase === 'race') {
    const humanLead = cars.filter((c) => !c.isAI && !c.remote).reduce((a, c) => Math.max(a, c.progress), -Infinity);
    const aiSee = s.traffic ? cars.concat(s.traffic.aiBodies()) : cars;
    for (const c of cars) if (c.ai) { c.ai.update(dt, aiSee, player); c.ai.setPace(c.progress - humanLead); if (c.finished) { c.veh.ctrl.throttle = Math.min(c.veh.ctrl.throttle, 0.35); } }
  }

  // slipstream: a car that sits 3-30 m straight behind another (or a traffic car) pushes through less air
  if (s.phase === 'race') {
    const others = s.traffic ? cars.concat(s.traffic.bodies()) : cars;
    for (const c of cars) {
      if (c.remote || c.ghost) continue;
      const v = c.veh, sy = Math.sin(v.yaw), cy = Math.cos(v.yaw); let dr = 0;
      if (v.u > 18) for (const o of others) {
        if (o === c || o.ghost) continue;
        const ov = o.veh, dx = ov.x - v.x, dz = ov.z - v.z;
        if (dx > 32 || dx < -32 || dz > 32 || dz < -32) continue;
        const fwd = dx * sy + dz * cy, lat = dx * cy - dz * sy;
        if (fwd > 3 && fwd < 30 && Math.abs(lat) < 2.2 && ov.u > 15) dr = Math.max(dr, (1 - fwd / 30) * (1 - Math.abs(lat) / 2.2));
      }
      v.draft += (dr - v.draft) * Math.min(1, dt * 4);
    }
  }

  // physics
  s.acc += dt; let n = 0;
  while (s.acc >= H && n < 8) {
    for (const c of cars) if (!c.remote) c.veh.step(H, track);
    if (s.traffic) { collideCars(cars.concat(s.traffic.bodies())); s.traffic.afterCollisions(); } else collideCars(cars);
    s.acc -= H; n++;
  }
  if (n === 8) s.acc = 0;
  camera.getWorldDirection(_camFwd);
  if (s.traffic && s.phase !== 'countdown') s.traffic.update(dt, cars, camera.position, _camFwd);
  // remote interpolation (render 110ms behind)
  const now = performance.now() - 110;
  for (const c of cars) if (c.remote && c.snaps && c.snaps.length) interpRemote(c, now, track);

  // progress, laps, positions
  for (const c of cars) {
    if (c.remote) continue;
    const ev = c.updateProgress(s.time, dt);
    if (s.phase !== 'race') continue;
    if (ev === 'lap') onLap(c);
  }
  if (s.mode === 'race') {
    const ordered = cars.slice().sort((a, b) => (a.finished && b.finished ? a.finishTime - b.finishTime : a.finished ? -1 : b.finished ? 1 : b.progress - a.progress));
    ordered.forEach((c, i) => (c.position = i + 1));
    s.ordered = ordered;
    if (s.phase === 'race' && !player.finished) {
      if (s.lastPos && player.position < s.lastPos && s.time - (s.posT || -9) > 1.5) { toast(`ОБГОН · ${player.position}-е место`, 1.4); s.posT = s.time; }
      s.lastPos = player.position;
    }
  }

  // wrong way (closed circuits only: open city / highway have lanes in both directions)
  if (s.phase === 'race' && player.wrongWay > 1.0 && !player.finished && (s.mode === 'race' || s.mode === 'time' || s.mode === 'drift' || s.mode === 'free')) center('НЕ ТУДА!', 0.3, '#ff6a5a');

  // drift scoring
  if (s.mode === 'drift' && s.phase === 'race') driftScore(dt);
  // ghost (time attack)
  if (s.mode === 'time') ghostUpdate();
  // traffic weaving score
  if (s.mode === 'traffic' && s.phase === 'race' && !s.finishedAt) trafficScore(dt);

  // impacts
  if (player.veh.impact > 3) { if (isMobile && navigator.vibrate && performance.now() - (s.vibT || 0) > 250) { s.vibT = performance.now(); try { navigator.vibrate(Math.min(90, Math.round(player.veh.impact * 7))); } catch {} }
    audio.oneShot(player.veh.impact > 9 ? 'crash1' : 'crash3', Math.min(1, player.veh.impact / 14)); camRig.shake = Math.min(0.3, player.veh.impact * 0.022); if (s.mode === 'drift') { s.drift.chain = 0; s.drift.mult = 1; toast('Касание! Связка сброшена'); }
    if (s.mode === 'traffic' && s.tr.comboT > -1) { const t = s.tr; if (t.combo > 0) toast(`АВАРИЯ! Серия сгорела (−${Math.round(t.combo)})`); else toast('АВАРИЯ!'); t.combo = 0; t.mult = 1; t.comboT = -1.5; t.crashes++; } }
  for (const c of cars) {
    const v = c.veh;
    if (v.impact > 2.5 && !c.ghost) emitSparks(s, c);
    v.impact = 0;
  }

  // finish (race)
  if (s.mode === 'race' && player.finished && !s.finishedAt) { s.finishedAt = performance.now(); }
  if (s.finishedAt && performance.now() - s.finishedAt > 3500 && state === 'race') showResults();
  if (s.mode === 'drift' && s.phase === 'race' && s.drift.timer <= 0 && state === 'race') showResults();
  if (s.mode === 'traffic' && s.tr.goal && s.tr.run >= s.tr.goal && !s.finishedAt) { s.finishedAt = performance.now(); s.tr.time = s.time; s.tr.score += Math.round(s.tr.combo); s.tr.combo = 0; center('ФИНИШ', 3, '#ffd24a'); }

  // net
  if (s.online) {
    s.netT -= dt;
    if (s.netT <= 0) {
      s.netT = 1 / 15;
      const v = player.veh;
      net.send({ t: 's', x: +v.x.toFixed(2), y: +v.y.toFixed(2), z: +v.z.toFixed(2), yaw: +v.yaw.toFixed(3), u: +v.u.toFixed(2), w: +v.w.toFixed(2), st: +v.steer.toFixed(2), rpm: Math.round(v.rpm), b: v.ctrl.brake > 0.2 ? 1 : 0, lap: player.lap, prog: +player.progress.toFixed(1), fin: player.finished ? 1 : 0, ft: player.finishTime, j: v.bounceOn ? 1 : 0 });
      if (net.host) {
        const a = cars.filter((c) => c.ai).map((c) => { const v2 = c.veh; return { id: c.id, x: +v2.x.toFixed(2), y: +v2.y.toFixed(2), z: +v2.z.toFixed(2), yaw: +v2.yaw.toFixed(3), u: +v2.u.toFixed(2), w: 0, st: +v2.steer.toFixed(2), rpm: Math.round(v2.rpm), b: v2.ctrl.brake > 0.2 ? 1 : 0, lap: c.lap, prog: +c.progress.toFixed(1), fin: c.finished ? 1 : 0, ft: c.finishTime }; });
        if (a.length) net.send({ t: 'ai', a });
      }
    }
  }
}

// sparks at the contact point: a wall scrape throws them along the car's travel direction, a car-car hit at its nose/tail
function emitSparks(s, c) {
  const v = c.veh, cp = camera.position;
  if ((v.x - cp.x) ** 2 + (v.z - cp.z) ** 2 > 90 * 90) return;
  const dir = v.u >= 0 ? 1 : -1, sy = Math.sin(v.yaw) * dir, cy = Math.cos(v.yaw) * dir, tr = s.track;
  let x = v.x + sy * c.dims.length * 0.42, z = v.z + cy * c.dims.length * 0.42;
  if (!tr.def.open && Math.abs(v.q.d) > tr.limit - 1.5) {
    const side = Math.sign(v.q.d), nx = v.q.tz * side, nz = -v.q.tx * side;
    x = v.x + nx * c.dims.width * 0.5; z = v.z + nz * c.dims.width * 0.5;
  }
  s.sparks.burst(x, v.y, z, sy, cy, Math.min(22, 6 + Math.round(v.impact * 1.4)), 6 + Math.min(10, Math.abs(v.u) * 0.25));
}

function interpRemote(c, t, track) {
  const sn = c.snaps; let a = sn[0], b = sn[sn.length - 1];
  for (let i = 0; i < sn.length - 1; i++) if (sn[i].t <= t && sn[i + 1].t >= t) { a = sn[i]; b = sn[i + 1]; break; }
  const v = c.veh;
  let k = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t);
  if (t > b.t) { // extrapolate a little
    const ex = Math.min(0.25, (t - b.t) / 1000);
    v.x = b.x + (b.u * Math.sin(b.yaw) + b.w * Math.cos(b.yaw)) * ex; v.z = b.z + (b.u * Math.cos(b.yaw) - b.w * Math.sin(b.yaw)) * ex; v.y = b.y; v.yaw = b.yaw;
  } else {
    k = Math.max(0, Math.min(1, k));
    v.x = a.x + (b.x - a.x) * k; v.y = a.y + (b.y - a.y) * k; v.z = a.z + (b.z - a.z) * k;
    let dy = b.yaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); v.yaw = a.yaw + dy * k;
  }
  v.u = b.u; v.w = b.w; v.steer = b.st; v.rpm = b.rpm; v.ctrl.brake = b.b;
  // suspension bounce (Maybach GLS): the sender only says on/off, the hop itself is animated here like on its side
  const bdt = Math.min(0.1, Math.max(0, (t - (c.bounceClock ?? t)) / 1000)); c.bounceClock = t;
  v.bounceOn = !!b.j;
  v.bounceAmp += ((v.bounceOn ? 1 : 0) - v.bounceAmp) * Math.min(1, bdt * 4);
  if (v.bounceAmp > 0.001) v.bounceT += bdt; else v.bounceT = 0;
  track.query(v.x, v.z, v.hint, v.q); v.hint = v.q.i;
}

function onLap(c) {
  const s = session;
  if (c.isPlayer) {
    const isBest = !s.bestLap || c.lastLap < s.bestLap;
    if (isBest && (s.mode === 'race' || s.mode === 'time')) { s.bestLap = c.lastLap; store.set(`best.${s.cfg.track}`, c.lastLap); }
    if (s.mode === 'race' || s.mode === 'time') toast(`КРУГ ${fmt(c.lastLap)}${isBest ? ' · РЕКОРД!' : ''}`, 2.5);
    if (s.mode === 'race' && s.laps > 1 && c.lap === s.laps) center('ПОСЛЕДНИЙ КРУГ', 2.2, '#ffd24a');
    if (s.mode === 'time') {
      if (!s.ghostBest || c.lastLap < s.ghostBest.time) { s.ghostBest = { time: c.lastLap, rec: s.ghostRec }; store.set(`ghost.${s.cfg.track}.${c.spec.id}`, s.ghostBest); }
      s.ghostRec = [];
    }
  }
  if (s.mode === 'race' && c.lap > s.laps && !c.finished) {
    c.finished = true; c.finishTime = s.time;
    if (c.isPlayer) center(`${c.position} МЕСТО`, 3, '#ffd24a');
  }
}

function driftScore(dt) {
  const s = session, d = s.drift, v = s.player.veh;
  d.timer -= dt;
  const spd = Math.hypot(v.u, v.w);
  const ang = spd > 6 ? Math.abs(Math.atan2(v.w, Math.abs(v.u))) * 57.3 : 0;
  if (ang > 10 && spd > 8 && !v.onGrass && v.u > 0) {
    d.chain += dt * ang * spd * 0.12 * d.mult;
    d.idle = 0; d.active = true;
    d.mult = Math.min(5, 1 + Math.floor(d.chain / 1500) * 0.5);
  } else if (d.active) {
    d.idle += dt;
    if (d.idle > 1.1) { d.score += Math.round(d.chain); if (d.chain > 300) toast(`+${Math.round(d.chain)}`); d.chain = 0; d.mult = 1; d.active = false; }
  }
}

// ТРАФИК: points for passing traffic close at speed. Each pass is detected when a traffic car crosses from
// ahead of the player to behind (in the player's frame) with a small lateral gap and no contact.
function trafficScore(dt) {
  const s = session, t = s.tr, v = s.player.veh, kmh = Math.abs(v.u) * 3.6;
  t.run += Math.max(0, v.u) * dt; t.top = Math.max(t.top, kmh);
  if (t.comboT < 0) t.comboT = Math.min(0, t.comboT + dt);
  const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
  for (const c of s.traffic ? s.traffic.cars : []) {
    const dx = c.x - v.x, dz = c.z - v.z; if (dx * dx + dz * dz > 900) { t.rel.delete(c); continue; }
    const lon = dx * fx + dz * fz, lat = dx * fz - dz * fx; const prev = t.rel.get(c); t.rel.set(c, lon);
    if (prev === undefined || !(prev > 0 && lon <= 0)) continue;
    const gap = Math.abs(lat), oncoming = c.dir < 0;
    if (gap > 3.6 || gap < 1.2 || kmh < 70 || c.hit > 0 || t.comboT < 0) continue;
    const close = gap < 2.3, base = (close ? 250 : 100) * (kmh / 100) * (oncoming ? 2 : 1);
    const pts = base * t.mult; t.combo += pts; t.misses++; t.mult = Math.min(8, t.mult + 0.5); t.comboT = 4;
    toast(`${oncoming ? 'ВСТРЕЧКА' : close ? 'ВПРИТИРКУ' : 'ОБГОН'} +${Math.round(pts)}`, 1);
  }
  if (t.comboT > 0) { t.comboT -= dt; if (t.comboT <= 0) { t.score += Math.round(t.combo); t.combo = 0; t.mult = 1; t.comboT = 0; } }
}

function ghostUpdate() {
  const s = session, p = s.player, v = p.veh;
  if (p.lap >= 1) {
    const lt = s.time - p.lapStart;
    if (!s.ghostRec.length || lt - s.ghostRec[s.ghostRec.length - 1][0] >= 0.1) s.ghostRec.push([+lt.toFixed(2), +v.x.toFixed(2), +v.y.toFixed(2), +v.z.toFixed(2), +v.yaw.toFixed(3)]);
    const gb = s.ghostBest;
    if (gb && gb.rec && gb.rec.length > 2) {
      const r = gb.rec; let i = Math.min(r.length - 2, Math.max(0, Math.floor(lt / 0.1)));
      while (i > 0 && r[i][0] > lt) i--; while (i < r.length - 2 && r[i + 1][0] < lt) i++;
      const a = r[i], b = r[i + 1], k = Math.max(0, Math.min(1, (lt - a[0]) / (b[0] - a[0] || 1)));
      const g = s.ghost; g.root.visible = lt < gb.time + 0.5;
      g.veh.x = a[1] + (b[1] - a[1]) * k; g.veh.y = a[2] + (b[2] - a[2]) * k; g.veh.z = a[3] + (b[3] - a[3]) * k;
      let dy = b[4] - a[4]; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); g.veh.yaw = a[4] + dy * k;
      g.veh.u = Math.hypot(b[1] - a[1], b[3] - a[3]) / 0.1;
      g.track = s.track; s.track.query(g.veh.x, g.veh.z, g.veh.hint, g.veh.q); g.veh.hint = g.veh.q.i;
    }
  }
}

let centerT = 0;
function center(text, dur = 0, color = '#fff') { const c = $('#center'); if (c.textContent !== text) c.textContent = text; c.style.color = color; if (dur) centerT = dur; }

// ---------------------------------------------------------------- results
function showResults() {
  const s = session; state = 'results'; show(['hud', 'results']);
  let html = '';
  if (s.mode === 'race') {
    const lead = s.ordered[0];
    html = '<table class="res">' + s.ordered.map((c, i) => {
      const t = c.finished ? (i === 0 ? fmt(c.finishTime) : '+' + (c.finishTime - lead.finishTime).toFixed(3)) : 'не финишировал';
      return `<tr class="${c.isPlayer ? 'me' : ''}"><td>${i + 1}</td><td>${escapeHtml(c.name)}</td><td style="color:#8a93a0">${c.spec.name}</td><td style="text-align:right">${t}</td></tr>`;
    }).join('') + '</table>';
    html += `<div class="desc">Лучший круг: ${fmt(s.player.bestLap)} · Рекорд трассы: ${fmt(s.bestLap)}</div>`;
    $('#rTitle').textContent = `${s.player.position} МЕСТО`;
  } else if (s.mode === 'drift') {
    const d = s.drift; d.score += Math.round(d.chain); const rec = d.score > d.best; if (rec) store.set('drift.' + s.cfg.track, d.score);
    $('#rTitle').textContent = rec ? 'НОВЫЙ РЕКОРД!' : 'ДРИФТ';
    html = `<div class="code">${d.score.toLocaleString('ru')}</div><div class="desc" style="text-align:center">Рекорд: ${Math.max(d.best, d.score).toLocaleString('ru')}</div>`;
  } else if (s.mode === 'traffic') {
    const t = s.tr, perM = t.score / Math.max(1, t.goal);
    const medal = perM >= 4 ? ['ЗОЛОТО', '#ffd24a'] : perM >= 2 ? ['СЕРЕБРО', '#cfd6e0'] : perM >= 0.8 ? ['БРОНЗА', '#d08a4a'] : ['БЕЗ МЕДАЛИ', '#8a93a0'];
    const rec = !t.best || t.score > t.best.score; if (rec) store.set(`traffic.${t.goal}`, { score: t.score, time: t.time });
    $('#rTitle').textContent = rec ? 'НОВЫЙ РЕКОРД!' : 'ТРАФИК';
    html = `<div class="code" style="color:${medal[1]}">${medal[0]}</div><table class="res">
      <tr><td>Очки</td><td style="text-align:right"><b>${t.score.toLocaleString('ru')}</b></td></tr>
      <tr><td>Время на ${(t.goal / 1000).toFixed(1)} км</td><td style="text-align:right">${fmt(t.time)}</td></tr>
      <tr><td>Опасных обгонов</td><td style="text-align:right">${t.misses}</td></tr>
      <tr><td>Аварий</td><td style="text-align:right">${t.crashes}</td></tr>
      <tr><td>Макс. скорость</td><td style="text-align:right">${Math.round(t.top)} км/ч</td></tr></table>
      <div class="desc">Рекорд: ${Math.max(t.score, t.best ? t.best.score : 0).toLocaleString('ru')}</div>`;
  }
  $('#rBody').innerHTML = html;
}

// ---------------------------------------------------------------- HUD
function hud(dt) {
  const s = session, p = s.player, v = p.veh;
  s.hudT -= dt; if (s.hudT > 0) return; s.hudT = 1 / 15;
  $('#hSpd').textContent = Math.round(Math.abs(v.u) * 3.6);
  { const vg = $('#vig'); if (vg) vg.style.opacity = Math.max(0, Math.min(0.9, (Math.abs(v.u) * 3.6 - 110) / 190)).toFixed(2); }
  $('#hGear').textContent = v.reverse ? 'R' : Math.abs(v.u) < 0.5 && v.ctrl.throttle < 0.1 ? 'N' : v.gear;
  $('#hRpm').style.width = Math.min(100, (v.rpm / v.redline) * 100).toFixed(1) + '%';
  if (s.mode === 'race') { $('#hPosV').innerHTML = `${p.position}<small>/${s.cars.length}</small>`; }
  if (s.mode === 'race' || s.mode === 'time') $('#hLapV').innerHTML = `${Math.max(1, Math.min(p.lap, s.laps))}<small>${isFinite(s.laps) ? '/' + s.laps : ''}</small>`;
  const cur = p.lap >= 1 && s.phase === 'race' ? s.time - p.lapStart : 0;
  if (s.mode === 'drift') $('#hTimes').innerHTML = `ВРЕМЯ <b>${Math.max(0, s.drift.timer).toFixed(1)}</b><br>РЕКОРД ${s.drift.best.toLocaleString('ru')}`;
  else if (s.mode === 'free') $('#hTimes').innerHTML = `КРУГ <b>${fmt(cur)}</b><br>ЛУЧШИЙ ${fmt(p.bestLap)}`;
  else if (s.mode === 'city') $('#hTimes').innerHTML = `ARMAN CITY<br>${fmt(Math.max(0, s.time))}`;
  else if (s.mode === 'traffic') { const t = s.tr; $('#hTimes').innerHTML = `${t.goal ? 'ОСТАЛОСЬ <b>' + Math.max(0, (t.goal - t.run) / 1000).toFixed(2) + ' км</b>' : 'ПРОЕХАНО <b>' + (t.run / 1000).toFixed(2) + ' км</b>'}<br>ВРЕМЯ ${fmt(Math.max(0, s.finishedAt ? t.time : s.time))}`;
    $('#dPts').textContent = Math.round(t.score + t.combo).toLocaleString('ru');
    $('#dCmb').textContent = t.combo > 0 ? `+${Math.round(t.combo)}  ×${t.mult.toFixed(1)}` : t.comboT < 0 ? 'АВАРИЯ' : ''; }
  else {
    let delta = '';
    if (s.mode === 'time' && s.ghostBest && p.lap >= 1) {
      // compare with ghost at same track position
      const r = s.ghostBest.rec; let best = 1e9, gt = 0;
      for (let i = 0; i < r.length; i += 2) { const dd = (r[i][1] - v.x) ** 2 + (r[i][3] - v.z) ** 2; if (dd < best) { best = dd; gt = r[i][0]; } }
      const dl = cur - gt; delta = `<br><span style="color:${dl > 0 ? '#ff6a5a' : '#2fd27a'}">${dl > 0 ? '+' : ''}${dl.toFixed(2)}</span>`;
    }
    $('#hTimes').innerHTML = `ТЕКУЩИЙ <b>${fmt(cur)}</b><br>ЛУЧШИЙ ${fmt(p.bestLap || s.bestLap)}${delta}`;
  }
  if (s.mode === 'drift') {
    $('#dPts').textContent = Math.round(s.drift.score + s.drift.chain).toLocaleString('ru');
    $('#dCmb').textContent = s.drift.chain > 0 ? `+${Math.round(s.drift.chain)}  ×${s.drift.mult.toFixed(1)}` : '';
  }
  if (s.mode === 'race' && s.ordered) {
    const me = s.ordered.indexOf(p); const from = Math.max(0, Math.min(me - 2, s.ordered.length - 5));
    $('#board').innerHTML = s.ordered.slice(from, from + 5).map((c) => `<div class="${c.isPlayer ? 'me' : ''}"><span>${c.position}. ${escapeHtml(c.name)}</span><span>${c.finished ? '🏁' : ''}</span></div>`).join('');
  } else $('#board').innerHTML = '';
  drawMinimap();
  const info = renderer.info.render;
  $('#fps').textContent = `${Math.round(fpsAvg)} FPS · ${info.calls} dc · ${(info.triangles / 1000).toFixed(0)}k tri · ${pr.toFixed(2)}x`;
}

const _camFwd = new THREE.Vector3();
// ---------------------------------------------------------------- effects + audio per frame
function effects(dt) {
  const s = session, camPos = camera.position;
  camera.getWorldDirection(_camFwd);
  for (const c of s.cars) {
    const v = c.veh;
    const near = (v.x - camPos.x) ** 2 + (v.z - camPos.z) ** 2 < 90 * 90;
    c.syncVisual(dt, v.ctrl.brake > 0.15 && !v.reverse);
    const lodD = [18, 30, 60][s.Q.level]; // full-detail originals are heavy; the 5 cm stand-in is indistinguishable this far
    c.setLOD(!c.isPlayer && (v.x - camPos.x) ** 2 + (v.z - camPos.z) ** 2 > lodD * lodD);
    if (c.ghost) continue;
    if (!near) { if (!c.isPlayer) audio.muteEngine(c.id); continue; }
    const slip = Math.max(0, v.slipR - 0.14) * 3.2 + v.wheelspin * 0.8 + (v.ctrl.handbrake && Math.abs(v.u) > 3 ? 0.8 : 0) + (v.ctrl.brake > 0.9 && Math.abs(v.u) > 12 && v.slipF > 0.12 ? 0.5 : 0);
    const sy = Math.sin(v.yaw), cy = Math.cos(v.yaw);
    const rx = cy, rz = -sy;
    for (const side of [-1, 1]) {
      const off = c.dims.track ? c.dims.track / 2 : c.dims.width * 0.4;
      const wx = v.x + rx * side * c.dims.width * 0.4 - sy * (v.b), wz = v.z + rz * side * c.dims.width * 0.4 - cy * (v.b);
      s.skids.add(c.id + side, wx, v.y, wz, rx, rz, v.onGrass ? 0 : slip);
      if (slip > 0.45 && Math.random() < 0.55 && !v.onGrass) s.smoke.emit(wx, v.y, wz, v.u * sy, v.u * cy, slip);
      else if (s.rain && !v.onGrass && Math.abs(v.u) > 14 && Math.random() < 0.3) s.smoke.emit(wx, v.y, wz, v.u * sy * 0.35, v.u * cy * 0.35, 0.3); // tyre spray on wet asphalt
      else if (v.onGrass && Math.abs(v.u) > 5 && Math.random() < 0.5) s.dust.emit(wx, v.y, wz, v.u * sy * 0.7, v.u * cy * 0.7, Math.min(1, Math.abs(v.u) / 24)); // dust kicked up on grass
      // continuous scrape sparks while grinding along a wall
      if (side === 1 && !s.track.def.open && Math.abs(v.q.d) > s.track.limit - 0.3 && Math.abs(v.u) > 12 && Math.random() < 0.6) {
        const sd = Math.sign(v.q.d); s.sparks.burst(v.x + v.q.tz * sd * c.dims.width * 0.5, v.y, v.z - v.q.tx * sd * c.dims.width * 0.5, sy * Math.sign(v.u), cy * Math.sign(v.u), 2, 7);
      }
    }
    if (c.isPlayer) {
      audio.skid(v.onGrass ? 0 : Math.max(0, slip - 0.2) * 0.6);
      audio.road(v.onGrass ? Math.min(0.7, Math.abs(v.u) / 30) : Math.min(0.35, Math.abs(v.u) / 80)); // grass rumbles louder
      const kmh = Math.abs(v.u) * 3.6; audio.wind(Math.pow(kmh / 260, 2) * 0.5); // wind noise grows with speed
      // gearbox / turbo character: pop on upshift under power, blip on downshift, blow-off when lifting at high revs
      if (c._g !== undefined && !v.reverse) {
        if (v.gear > c._g && v.ctrl.throttle > 0.5) audio.burst('highpass', 4200, 0.16, 0.13);
        else if (v.gear < c._g) audio.burst('lowpass', 700, 0.1, 0.2);
      }
      if (c._thr > 0.8 && v.ctrl.throttle < 0.1 && v.rpm > v.redline * 0.7 && Math.abs(v.u) > 8) audio.burst('highpass', 2600, 0.28, 0.15);
      c._g = v.gear; c._thr = v.ctrl.throttle;
    }
    const dx = v.x - camPos.x, dz = v.z - camPos.z, d = Math.hypot(dx, dz);
    let pan = 0, closing = 0;
    if (!c.isPlayer && d > 0.5) {
      pan = (dx * -_camFwd.z + dz * _camFwd.x) / d; // + = right of the camera
      const pv = s.player.veh, ps = Math.sin(pv.yaw), pc = Math.cos(pv.yaw);
      const rvx = v.u * sy + v.w * cy - (pv.u * ps + pv.w * pc), rvz = v.u * cy - v.w * sy - (pv.u * pc - pv.w * ps);
      closing = -((rvx * dx + rvz * dz) / d); // + = getting closer
    }
    audio.updateEngine(c.id, v.rpm, v.redline, c.remote ? 0.6 : v.ctrl.throttle, c.isPlayer ? 0 : d, pan, closing);
  }
  s.smoke.update(dt); s.dust.update(dt); s.sparks.update(dt, pr);
  if (s.rain) {
    const pv = s.player.veh, ps = Math.sin(pv.yaw), pc = Math.cos(pv.yaw);
    s.rain.update(dt, camPos, pv.u * ps + pv.w * pc, pv.u * pc - pv.w * ps);
    audio.rain(0.17);
  }
  // distance culling of scenery chunks (instanced cells)
  const T = s.track;
  if (T && T.animators) for (const a of T.animators) a(dt, camPos, s.cars, _camFwd);
  if (T && T.cullables && T.cullables.length) {
    s.cullT = (s.cullT || 0) - dt;
    if (s.cullT <= 0) {
      s.cullT = 0.25;
      const R = T.cullRange;
      for (const o of T.cullables) {
        const bs = o.boundingSphere; if (!bs) continue;
        const dx = bs.center.x - camPos.x, dz = bs.center.z - camPos.z, r = (o.userData.cullR || R) + bs.radius;
        let vis = dx * dx + dz * dz < r * r;
        const u = o.userData;
        if (vis && u.lodC) {
          const lx = u.lodC[0] - camPos.x, lz = u.lodC[1] - camPos.z, d2 = lx * lx + lz * lz;
          if (u.lodNear) vis = d2 < u.lodNear * u.lodNear; else vis = d2 >= u.lodFar * u.lodFar;
        }
        o.visible = vis;
      }
    }
  }
  // sun follows player for crisp shadows
  const p = s.player.veh, L = s.L;
  s.sun.position.set(p.x + L.sunDir[0] * 120, p.y + L.sunDir[1] * 120, p.z + L.sunDir[2] * 120);
  s.sun.target.position.set(p.x, p.y, p.z); s.sun.target.updateMatrixWorld();
}

// ---------------------------------------------------------------- dynamic resolution
// Never crushes resolution to 0.60x pixel soup: stays >= 1.0x (CSS native) with MSAA on.
let fpsAvg = 60, slowT = 0, fastT = 0, safeCleared = false;
function adapt(dt) {
  fpsAvg += (1 / Math.max(dt, 1e-3) - fpsAvg) * 0.05;
  if (state !== 'race' || !session) return;
  session.elapsed = (session.elapsed || 0) + dt;
  if (SAFE && !safeCleared && session.elapsed > 15) { safeCleared = true; store.set('safe2', 0); }
  if (S.quality !== 'auto' || session.elapsed < 2.5) return;
  if (fpsAvg < 38) { slowT += dt; fastT = 0; } else if (fpsAvg > 52) { fastT += dt; slowT = 0; } else { slowT = fastT = 0; }
  if (slowT > 2.0 && pr > minPR) { pr = Math.max(minPR, +(pr - 0.1).toFixed(2)); resize(); slowT = 0; }
  if (fastT > 2.5 && pr < maxPR) { pr = Math.min(maxPR, +(pr + 0.1).toFixed(2)); resize(); fastT = 0; }
}

// ---------------------------------------------------------------- main loop
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  tick(dt);
}
function tick(dt) {
  input.update(dt);
  adapt(dt);
  if (toastT > 0) { toastT -= dt; if (toastT <= 0) $('#toast').classList.remove('show'); }
  if (centerT > 0) { centerT -= dt; if (centerT <= 0) center(''); }
  if (state === 'race' && session) {
    step(dt);
    if (state === 'race' || state === 'results') { effects(dt); camRig.update(dt, session.player); hud(dt); }
    if (!noRender) renderer.render(session.scene, camera);
  } else if ((state === 'paused' || state === 'results' || state === 'settings') && session) {
    if (state === 'results') { step(dt); effects(dt); camRig.update(dt, session.player); }
    if (!noRender) renderer.render(session.scene, camera);
  } else if (state === 'menu' || state === 'garage' || state === 'setup' || state === 'online' || state === 'settings') {
    if (!show3d.drag) show3d.angle += dt * 0.18;
    const g = state === 'garage';
    const r = g ? 6.2 : 7.4;
    const cx = g ? 0 : (innerWidth > innerHeight ? -1.6 : 0);
    camera.position.set(Math.sin(show3d.angle) * r + cx * Math.cos(show3d.angle), 1.9, Math.cos(show3d.angle) * r - cx * Math.sin(show3d.angle));
    camera.lookAt(cx * Math.cos(show3d.angle), 0.55, -cx * Math.sin(show3d.angle));
    if (camera.fov !== 40) { camera.fov = 40; camera.updateProjectionMatrix(); }
    if (show3d.car) { show3d.car.root.rotation.y = 0; }
    renderer.toneMappingExposure = 1.0;
    renderer.render(show3d.scene, camera);
  }
  input.endFrame();
}

// ---------------------------------------------------------------- boot
(async function boot() {
  try {
    loading(true, 0.2, 'Загрузка студии…');
    const env = await getEnv('qwantani_dusk_2_puresky');
    show3d.scene.environment = env.env; show3d.scene.environmentIntensity = 0.9;
    loading(true, 0.5, 'Загрузка машины…');
    await showroomCar(S.car);
    loading(true, 1);
    requestAnimationFrame(frame);
    await tapToStart();
    loading(false);
    goMenu();
    // Do NOT preload all 49 cars at boot — that caused iPhone Safari Jetsam OOM crashes! Cars load on-demand.
  } catch (e) {
    console.error(e); loading(true, 1, 'Ошибка загрузки: ' + e.message);
  }
})();
document.addEventListener('visibilitychange', () => { if (document.hidden && state === 'race' && !(session && session.online)) pause(); });
window.__apex = { get session() { return session; }, renderer, S, input, camRig, tick: (n = 1, dt = 1 / 60) => { for (let i = 0; i < n; i++) { noRender = i < n - 1; tick(dt); } noRender = false; } };
let noRender = false;
