// Arcade-sim vehicle: bicycle model with load transfer, combined-slip tyres, engine + auto/manual gearbox.
// Conventions: forward = (sin yaw, 0, cos yaw); left = (cos yaw, 0, -sin yaw); positive steer/yaw-rate = left.
import * as THREE from 'three';

const G = 9.81;
const tyre = (a, B = 9.5) => Math.sin(1.4 * Math.atan(B * a)); // normalized lateral force vs slip angle (peak ~1)

// endless flat straight: used to calibrate every car against its official 0-100 km/h time and top speed
export const FLAT = {
  def: { width: 1e4, env: 'calib', open: true }, grade: [0], limit: 1e9, colliders: null,
  query(x, z, h, q) { q.i = 0; q.d = 0; q.y = 0; q.tx = 0; q.tz = 1; return q; },
};
const CALIB_DT = 1 / 120; // = physics step in main.js
// calibration results, kept across visits (a phone pays the ~0.1 s per car only once); bump the version when
// the physics or the official figures change
const CALIB_KEY = 'apx_calib_v1';
const calibCache = new Map((() => { try { return Object.entries(JSON.parse(localStorage.getItem(CALIB_KEY) || '{}')); } catch { return []; } })());
const saveCalib = () => { try { localStorage.setItem(CALIB_KEY, JSON.stringify(Object.fromEntries(calibCache))); } catch {} };
function t100Of(spec, dims, opts, pf, kT, cdA, final) {
  const v = new Vehicle(spec, dims, { ...opts, calib: false });
  v.pf = pf; v.kT = kT; v.cdA = cdA; v.final = final; v.ctrl.throttle = 1;
  for (let t = 0; t < 40; t += CALIB_DT) { v.step(CALIB_DT, FLAT); if (v.u >= 100 / 3.6) return t + CALIB_DT; }
  return 99;
}

export class Vehicle {
  constructor(spec, dims, opts = {}) {
    this.spec = spec;
    this.dims = dims;
    this.m = spec.mass;
    const wb = dims.wheelbase || 2.6;
    this.a = wb * (spec.drive === 'RWD' && spec.id === 'p930' ? 0.6 : 0.47); // CG -> front axle
    this.b = wb - this.a;
    this.wb = wb;
    this.h = 0.48;
    this.I = this.m * this.a * this.b * 1.05;
    this.R = dims.wheelR || 0.32;
    this.mu = 1.12 * (spec.grip || 1);
    this.Cf = 1; this.Cr = 1;
    this.cdA = 0.38 + 0.12 * (spec.cls === 'S' || spec.cls === 'X' ? 0 : 1);
    this.gears = spec.gears; this.final = spec.final;
    if (spec.vtop) {
      // real top speed: top gear reaches redline a little above vtop, drag sized so the power just reaches vtop
      const v = spec.vtop / 3.6;
      this.final = (spec.redline / 60) * 2 * Math.PI * this.R / (v * 1.05 * spec.gears[spec.gears.length - 1]);
      this.cdA = (spec.power * 1000 * 0.84) / (0.6 * v * v * v);
    }
    // pf: drive-force factor, kT: longitudinal (launch/brake) grip factor; set by calibrate() so the car
    // matches its official 0-100 km/h time and top speed. Cornering grip is not touched.
    this.pf = 1; this.kT = 1;
    this.redline = spec.redline; this.idle = 850;
    this.maxT = spec.torque; this.maxP = spec.power * 1000;
    // state
    this.x = 0; this.y = 0; this.z = 0; this.yaw = 0;
    this.u = 0; this.w = 0; this.r = 0; // body-frame long/lat velocity, yaw rate
    this.steer = 0; this.gear = 1; this.rpm = this.idle; this.shiftT = 0; this.reverse = false; this.revHold = 0;
    this.ax = 0; this.ay = 0; this.pitch = 0; this.roll = 0; this.pitchV = 0; this.rollV = 0;
    this.spin = 0; this.slipF = 0; this.slipR = 0; this.wheelspin = 0; this.lock = 0;
    this.onGrass = false; this.hint = -1; this.q = {};
    this.impact = 0; this.draft = 0;
    this.ctrl = { throttle: 0, brake: 0, steer: 0, handbrake: false, shiftUp: false, shiftDown: false };
    this.auto = opts.auto !== false;
    this.assist = opts.assist ?? 0.6; // 0..1 stability/traction help
    this.ai = !!opts.ai;
    this.gripMode = !!opts.grip; // true: car only slides while/just after handbrake
    this.hbT = 0;
    this.canJump = !!spec.jump; this.bounceOn = false; this.bounceAmp = 0; this.bounceT = 0;
    if (opts.calib !== false && spec.t100 && spec.vtop) this.calibrate(opts);
  }

  // Fit pf/kT (and drag) on a flat straight with full throttle, auto gearbox and these driver aids, so
  // 0-100 km/h takes spec.t100 seconds and the car tops out at spec.vtop. ~10k physics steps, cached per car.
  calibrate(opts) {
    const sp = this.spec, d = this.dims;
    const key = [sp.id, sp.t100, sp.vtop, this.R, this.wb, opts.assist ?? 0.6, !!opts.grip].join('|');
    let c = calibCache.get(key);
    if (!c) {
      const o = { assist: opts.assist ?? 0.6, grip: !!opts.grip };
      const vt = (sp.vtop / 3.6) * 1.004; // terminal speed just above vtop, so vtop is actually reached
      const dragFor = (pf) => {
        const ratio = this.gears[this.gears.length - 1] * this.final;
        const rpm = (vt / this.R) * 60 / (2 * Math.PI) * ratio;
        const F = Math.min(this.torque(rpm) * ratio * 0.86 / this.R, this.maxP * 0.86 / vt) * pf - 0.014 * this.m * G;
        return Math.max(0.15, F / (0.6 * vt * vt));
      };
      let f = 1, cdA = dragFor(1);
      for (let pass = 0; pass < 2; pass++) {
        let lo = Math.log(pass ? f * 0.9 : 0.2), hi = Math.log(pass ? f * 1.1 : 6);
        for (let k = 0; k < (pass ? 8 : 14); k++) {
          const mid = (lo + hi) / 2, g = Math.exp(mid);
          if (t100Of(sp, d, o, g, Math.max(1, g), cdA, this.final) > sp.t100) lo = mid; else hi = mid;
        }
        f = Math.exp((lo + hi) / 2);
        if (pass) { // a gear change landing right at 100 km/h makes t100(f) step-wise: scan around, keep the closest
          let best = Infinity, bf = f;
          for (let k = -8; k <= 8; k++) {
            const g = f * (1 + k * 0.015), e = Math.abs(t100Of(sp, d, o, g, Math.max(1, g), cdA, this.final) - sp.t100);
            if (e < best - 1e-4) { best = e; bf = g; }
          }
          f = bf;
        }
        cdA = dragFor(f);
      }
      c = { pf: f, kT: Math.max(1, f), cdA };
      calibCache.set(key, c); saveCalib();
    }
    this.pf = c.pf; this.kT = c.kT; this.cdA = c.cdA;
  }

  get speed() { return Math.hypot(this.u, this.w); }
  get kmh() { return Math.abs(this.u) * 3.6; }

  place(track, i, lateral = 0) {
    const p = track.pointAt(i, lateral);
    this.x = p.x; this.z = p.z; this.y = p.y;
    this.yaw = Math.atan2(track.tx[(i + track.N) % track.N], track.tz[(i + track.N) % track.N]);
    this.u = this.w = this.r = 0; this.steer = 0; this.gear = 1; this.reverse = false;
    this.hint = -1; track.query(this.x, this.z, -1, this.q); this.hint = this.q.i;
  }

  ratio() { return this.gears[this.gear - 1] * this.final; }

  torque(rpm) {
    const x = Math.min(rpm / this.redline, 1.05);
    return this.maxT * Math.max(0.35, (0.6 + x - 0.6 * x * x) / 1.0167);
  }

  step(dt, track) {
    const c = this.ctrl, sp = this.spec;
    let throttle = c.throttle, brake = c.brake;
    const fwdSpeed = this.u;

    // reverse logic: hold brake when (almost) stopped -> reverse
    if (!this.reverse && brake > 0.5 && fwdSpeed < 0.8 && throttle < 0.1) { this.revHold += dt; if (this.revHold > 0.35) this.reverse = true; }
    else if (!(brake > 0.5)) this.revHold = 0;
    if (this.reverse && (throttle > 0.1 || fwdSpeed > 1.5)) this.reverse = false;
    let driveIn = throttle, brakeIn = brake;
    if (this.reverse) { driveIn = brake; brakeIn = throttle; }

    // ----- gearbox -----
    const ratio = this.ratio();
    const wheelRpm = (Math.abs(this.u) / this.R) * 60 / (2 * Math.PI);
    let rpm = wheelRpm * ratio;
    const clutchRpm = this.idle + driveIn * 3200 * Math.max(0, 1 - Math.abs(this.u) / 7);
    rpm = Math.max(rpm, clutchRpm, this.idle);
    this.shiftT = Math.max(0, this.shiftT - dt);
    if (this.auto && !this.reverse && this.shiftT === 0) {
      if (rpm > this.redline * 0.94 && this.gear < this.gears.length && this.wheelspin < 0.5) { this.gear++; this.shiftT = 0.18; }
      else if (this.gear > 1) {
        const lower = wheelRpm * this.gears[this.gear - 2] * this.final;
        if (lower < this.redline * 0.78 && (rpm < this.redline * 0.5 || (brakeIn > 0.3 && lower < this.redline * 0.7))) { this.gear--; this.shiftT = 0.15; }
      }
    }
    if (!this.auto) {
      if (c.shiftUp && this.gear < this.gears.length && this.shiftT === 0) { this.gear++; this.shiftT = 0.12; }
      if (c.shiftDown && this.gear > 1 && this.shiftT === 0) { this.gear--; this.shiftT = 0.12; }
      c.shiftUp = c.shiftDown = false;
    }
    this.rpm += (Math.min(rpm, this.redline * 1.02) - this.rpm) * Math.min(1, dt * 18);

    // ----- surface -----
    track.query(this.x, this.z, this.hint, this.q);
    this.hint = this.q.i;
    const hwRoad = track.def.width / 2;
    this.onGrass = (track.def.env === 'circuit' || track.def.env === 'touge') && Math.abs(this.q.d) > hwRoad + 0.6;
    const mu = this.mu * (this.onGrass ? 0.62 : 1);

    // ----- loads -----
    const m = this.m, L = this.wb;
    let Fzf = (m * G * this.b) / L, Fzr = (m * G * this.a) / L;
    const dF = (m * this.ax * this.h) / L;
    Fzf = Math.max(Fzf - dF, m * G * 0.12); Fzr = Math.max(Fzr + dF, m * G * 0.12);

    // ----- engine force -----
    let Fdrive = 0;
    if (this.shiftT === 0 && rpm < this.redline * 1.01) {
      const T = this.torque(this.rpm) * ratio * 0.86 / this.R;
      const P = (this.maxP * 0.86) / Math.max(Math.abs(this.u), 2);
      Fdrive = Math.min(T, P) * driveIn * this.pf;
    }
    if (this.reverse) Fdrive = -Math.min(Fdrive, m * 3);
    // engine braking
    if (driveIn < 0.05 && !this.reverse) Fdrive -= Math.sign(this.u) * Math.min(Math.abs(this.u) * 18, 900) * (ratio / 12);

    // traction control (assist): limit drive to available grip
    const drv = this.spec.drive;
    const fr = drv === 'FWD' ? 0 : drv === 'AWD' ? 0.62 : 1;
    let FxR = Fdrive * fr, FxF = Fdrive * (1 - fr);
    const muX = mu * this.kT; // longitudinal grip (launch / braking), calibrated per car
    const maxR = muX * Fzr, maxF = muX * Fzf;
    this.hbT = c.handbrake ? 0.8 : Math.max(0, this.hbT - dt);
    const stable = this.gripMode && !c.handbrake;
    const esp = stable ? 1 - this.hbT / 0.8 : 0; // ESP fades back in after a handbrake slide
    if (stable) {
      const lim = 0.8;
      if (Math.abs(FxR) > maxR * lim) FxR = Math.sign(FxR) * maxR * lim;
      if (Math.abs(FxF) > maxF * lim) FxF = Math.sign(FxF) * maxF * lim;
    } else if (this.assist > 0 && !c.handbrake) {
      const lim = 0.85 + (1 - this.assist) * 0.6;
      if (Math.abs(FxR) > maxR * lim) FxR = Math.sign(FxR) * maxR * lim;
      if (Math.abs(FxF) > maxF * lim) FxF = Math.sign(FxF) * maxF * lim;
    }
    // brakes
    const sgnU = Math.abs(this.u) < 0.3 ? 0 : Math.sign(this.u);
    const Fb = brakeIn * m * G * 1.15;
    FxF -= sgnU * Fb * 0.62; FxR -= sgnU * Fb * 0.38;
    if (c.handbrake) FxR -= sgnU * maxR * 0.9;
    // stop creeping
    if (Math.abs(this.u) < 0.3 && driveIn < 0.05) { FxF = FxR = 0; this.u *= 0.9; }

    // ----- steering -----
    const spd = Math.abs(this.u);
    const maxSteer = Math.max(0.09, 0.62 / (1 + (spd * spd) / (19 * 19)));
    let target = c.steer * maxSteer;
    // countersteer assist when sliding (makes drifting controllable on touch screens)
    const beta = spd > 3 ? Math.atan2(this.w, spd) : 0;
    if (this.assist > 0 && !this.ai) target += beta * 0.55 * this.assist;
    target = THREE.MathUtils.clamp(target, -0.62, 0.62);
    const rate = this.ai ? 6 : 4.5;
    this.steer += THREE.MathUtils.clamp(target - this.steer, -rate * dt, rate * dt);

    // ----- tyre lateral forces -----
    const uEff = Math.max(Math.abs(this.u), 2.5);
    const sgnF = this.u >= 0 ? 1 : -1;
    const alphaF = Math.atan2(this.w + this.a * this.r, uEff) - this.steer * sgnF;
    const alphaR = Math.atan2(this.w - this.b * this.r, uEff);
    // combined slip: longitudinal use eats lateral capacity
    let latF = mu * Fzf, latR = mu * Fzr;
    const useF = Math.min(Math.abs(FxF) / maxF, 0.99), useR = Math.min(Math.abs(FxR) / maxR, stable ? 0.6 : 0.99);
    latF *= Math.sqrt(1 - useF * useF);
    latR *= Math.sqrt(1 - useR * useR);
    if (c.handbrake) latR *= 0.42;
    // wheelspin when drive force exceeds grip (no assist) -> rear steps out
    this.wheelspin = stable ? 0 : Math.max(0, Math.abs(Fdrive * fr) / maxR - 1);
    if (this.wheelspin > 0) latR *= 1 / (1 + this.wheelspin * 2.5);
    const FyF = -latF * tyre(alphaF) * this.Cf;
    // grip mode: rear tyre holds its peak force instead of falling off when it slides
    const aR = stable ? THREE.MathUtils.clamp(alphaR, -0.22, 0.22) : alphaR;
    const FyR = -latR * tyre(aR) * this.Cr * (stable ? 1.08 : 1);
    this.slipF = Math.abs(alphaF); this.slipR = Math.abs(alphaR);

    // longitudinal clamp to friction
    FxF = THREE.MathUtils.clamp(FxF, -maxF, maxF); FxR = THREE.MathUtils.clamp(FxR, -maxR * (1 + this.wheelspin * 0.0), maxR);

    // ----- resistances -----
    const drag = 0.5 * 1.2 * this.cdA * this.u * Math.abs(this.u) * (1 - 0.24 * (this.draft || 0)); // slipstream: less air resistance right behind another car
    const roll = (this.onGrass ? 0.09 : 0.014) * m * G * Math.tanh(this.u * 2);
    const gradeF = -m * G * Math.sin(Math.atan(track.grade[this.q.i] || 0)) * Math.cos(this.yaw - Math.atan2(this.q.tx, this.q.tz));

    // ----- equations of motion (body frame) -----
    const cosS = Math.cos(this.steer), sinS = Math.sin(this.steer);
    const Fx = FxF * cosS - FyF * sinS + FxR - drag - roll + gradeF;
    const Fy = FyF * cosS + FxF * sinS + FyR;
    const Mz = this.a * (FyF * cosS + FxF * sinS) - this.b * FyR;
    this.ax = Fx / m; this.ay = Fy / m;
    this.u += (this.ax + this.r * this.w) * dt;
    this.w += (this.ay - this.r * this.u) * dt;
    this.r += (Mz / this.I) * dt;
    // low-speed damping to keep the model stable
    if (spd < 3) { const k = Math.min(1, dt * (8 - spd * 2)); this.w -= this.w * k; this.r -= (this.r - (this.u * Math.tan(this.steer)) / L) * k; }
    // yaw stability assist (gentle) for human drivers / AI
    if (stable) {
      // ESP: pull yaw rate to what the steering asks for and bleed off sideways sliding
      const rKin = (this.u * Math.tan(this.steer)) / L;
      const kE = 0.35 + 0.65 * esp;
      this.r += (rKin - this.r) * Math.min(1, dt * 3.5 * kE * Math.min(1, Math.abs(beta) * 5 + 0.25));
      if (spd > 4) { const bMax = (0.07 + 0.5 * (1 - esp)) * spd, ex = Math.abs(this.w) - bMax; if (ex > 0) this.w -= Math.sign(this.w) * ex * Math.min(1, dt * 5 * kE); }
    } else if (this.assist > 0 && !c.handbrake) {
      const rKin = (this.u * Math.tan(this.steer)) / L;
      const k = this.assist * (this.ai ? 2.2 : 0.9) * dt;
      this.r += (rKin - this.r) * Math.min(1, k * Math.min(1, Math.abs(beta) * 4 + 0.1));
    }

    // ----- integrate world position -----
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    const vx = this.u * sy + this.w * cy, vz = this.u * cy - this.w * sy;
    this.x += vx * dt; this.z += vz * dt; this.yaw += this.r * dt;

    // ----- walls -----
    track.query(this.x, this.z, this.hint, this.q); this.hint = this.q.i;
    const lim = track.limit;
    if (track.colliders) track.colliders.resolve(this);
    if (!track.def.open && Math.abs(this.q.d) > lim) {
      const s = Math.sign(this.q.d), pen = Math.abs(this.q.d) - lim;
      const nx = this.q.tz * s, nz = -this.q.tx * s; // outward normal
      this.x -= nx * pen; this.z -= nz * pen;
      let wvx = this.u * sy + this.w * cy, wvz = this.u * cy - this.w * sy;
      const vn = wvx * nx + wvz * nz;
      if (vn > 0) {
        wvx -= nx * vn * 1.3; wvz -= nz * vn * 1.3;
        wvx *= 0.985; wvz *= 0.985;
        this.u = wvx * sy + wvz * cy; this.w = wvx * cy - wvz * sy;
        this.r *= 0.7;
        this.impact = Math.max(this.impact, vn);
        // align with wall a bit
        const wallYaw = Math.atan2(this.q.tx, this.q.tz);
        let dy = wallYaw - this.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        if (Math.abs(dy) < Math.PI / 2) this.yaw += dy * Math.min(1, vn * 0.02);
      }
    }
    // height + pitch from road
    const targetY = track.def.open ? 0 : this.q.y;
    this.y += (targetY - this.y) * Math.min(1, dt * 20);
    // active-suspension "bounce" mode (cars with def.jump, like the Maybach's E-Active Body Control):
    // the button toggles it; the body hops on its springs while the wheels stay on the road
    if (this.canJump && this.ctrl.jump && !this.jumpHeld) this.bounceOn = !this.bounceOn;
    this.jumpHeld = !!this.ctrl.jump;
    this.bounceAmp += ((this.bounceOn ? 1 : 0) - this.bounceAmp) * Math.min(1, dt * 4);
    if (this.bounceAmp > 0.001) this.bounceT += dt; else this.bounceT = 0;

    // numeric safety net: one NaN/Infinity (extreme collision, bad track data) would freeze the car for good.
    // Remember the last sane pose and fall back to it with zero velocity.
    if (Number.isFinite(this.x + this.y + this.z + this.yaw + this.u + this.w + this.r + this.steer) && Math.abs(this.u) < 150 && Math.abs(this.w) < 150) {
      this._gx = this.x; this._gy = this.y; this._gz = this.z; this._gyaw = this.yaw;
    } else if (this._gx !== undefined) {
      this.x = this._gx; this.y = this._gy; this.z = this._gz; this.yaw = this._gyaw;
      this.u = this.w = this.r = 0; this.steer = 0; this.ax = this.ay = 0; this.rpm = this.idle;
      track.query(this.x, this.z, -1, this.q); this.hint = this.q.i;
    }
  }

  // visual suspension (pitch / roll springs)
  updateVisual(dt) {
    // smooth the raw G-forces (they spike on bumps/contacts), small angles, critically damped springs = no rocking
    const f = Math.min(1, dt * 6);
    this.axF = (this.axF || 0) + (this.ax - (this.axF || 0)) * f; this.ayF = (this.ayF || 0) + (this.ay - (this.ayF || 0)) * f;
    const tp = THREE.MathUtils.clamp(-this.axF * 0.0038, -0.04, 0.034), tr = THREE.MathUtils.clamp(-this.ayF * 0.0046, -0.05, 0.05);
    const k = 42, d = 2 * Math.sqrt(k) * 0.9; // slightly under-damped: the body settles with a small, natural wobble
    this.pitchV += ((tp - this.pitch) * k - this.pitchV * d) * dt; this.pitch += this.pitchV * dt;
    this.rollV += ((tr - this.roll) * k - this.rollV * d) * dt; this.roll += this.rollV * dt;
    // fine road / engine vibration (visual only, not fed back into physics)
    this.visT = (this.visT || 0) + dt;
    const sp = Math.min(1, Math.abs(this.u) / 55), eng = this.ctrl.throttle > 0.05 || this.rpm > this.idle * 1.4 ? Math.min(1, this.rpm / this.redline) : 0, T = this.visT;
    const surf = this.onGrass ? 2.6 : 1;
    this.vibP = (Math.sin(T * 41) * 0.5 + Math.sin(T * 23.7 + 1.3) * 0.5) * 0.00055 * sp * surf + Math.sin(T * (28 + eng * 40)) * 0.00035 * (0.25 + eng);
    this.vibR = (Math.sin(T * 37 + 0.6) * 0.5 + Math.sin(T * 19.1) * 0.5) * 0.0006 * sp * surf;
    this.vibY = (Math.sin(T * 33) * 0.5 + Math.sin(T * 17.3 + 2) * 0.5) * 0.0016 * sp * surf;
    this.spin += (this.u / this.R) * dt * (this.ctrl.handbrake && Math.abs(this.u) > 1 ? 0 : 1);
  }
}

// circle-pair collision between cars
const tmpA = [0, 0], tmpB = [0, 0];
export function collideCars(cars) {
  for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
    const A = cars[i].veh, B = cars[j].veh;
    if (Math.abs(A.x - B.x) > 7 || Math.abs(A.z - B.z) > 7) continue;
    if (cars[i].ghost || cars[j].ghost) continue;
    const ra = 0.92, rb = 0.92, la = A.dims.length * 0.26, lb = B.dims.length * 0.26;
    for (const ka of [-1, 1]) for (const kb of [-1, 1]) {
      const ax = A.x + Math.sin(A.yaw) * la * ka, az = A.z + Math.cos(A.yaw) * la * ka;
      const bx = B.x + Math.sin(B.yaw) * lb * kb, bz = B.z + Math.cos(B.yaw) * lb * kb;
      let dx = bx - ax, dz = bz - az; const d = Math.hypot(dx, dz);
      if (d >= ra + rb || d < 1e-4) continue;
      dx /= d; dz /= d;
      const pen = ra + rb - d;
      const wa = cars[i].remote ? 0 : cars[j].remote ? 1 : B.m / (A.m + B.m), wb = 1 - wa;
      A.x -= dx * pen * wa; A.z -= dz * pen * wa; B.x += dx * pen * wb; B.z += dz * pen * wb;
      // world velocities
      const va = worldVel(A, tmpA), vb = worldVel(B, tmpB);
      const rel = (vb[0] - va[0]) * dx + (vb[1] - va[1]) * dz;
      if (rel < 0) {
        const e = 0.25, jimp = (-(1 + e) * rel) / (1 / A.m + 1 / B.m);
        if (!cars[i].remote) { va[0] -= (jimp / A.m) * dx; va[1] -= (jimp / A.m) * dz; setWorldVel(A, va); A.r += (ka * la * jimp * (Math.cos(A.yaw) * dx - Math.sin(A.yaw) * dz)) / A.I * 0.4; }
        if (!cars[j].remote) { vb[0] += (jimp / B.m) * dx; vb[1] += (jimp / B.m) * dz; setWorldVel(B, vb); B.r -= (kb * lb * jimp * (Math.cos(B.yaw) * dx - Math.sin(B.yaw) * dz)) / B.I * 0.4; }
        A.impact = Math.max(A.impact, -rel); B.impact = Math.max(B.impact, -rel);
      }
    }
  }
}
function worldVel(v, out) { const s = Math.sin(v.yaw), c = Math.cos(v.yaw); out[0] = v.u * s + v.w * c; out[1] = v.u * c - v.w * s; return out; }
function setWorldVel(v, a) { const s = Math.sin(v.yaw), c = Math.cos(v.yaw); v.u = a[0] * s + a[1] * c; v.w = a[0] * c - a[1] * s; }
