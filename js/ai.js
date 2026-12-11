// AI driver: follows the racing line with a curvature-based speed profile, pure-pursuit steering,
// overtaking lanes, traffic awareness, recovery, and difficulty-scaled pace.
import * as THREE from 'three';

const DIFF = {
  easy: { mu: 0.78, vmul: 0.86, react: 0.5, mistakes: 0.004 },
  medium: { mu: 0.9, vmul: 0.95, react: 0.3, mistakes: 0.0015 },
  hard: { mu: 1.0, vmul: 1.0, react: 0.15, mistakes: 0 },
};

export class AIDriver {
  constructor(car, track, difficulty = 'medium', seed = 1) {
    this.car = car; this.track = track;
    this.d = DIFF[difficulty] || DIFF.medium;
    const v = car.veh;
    // speed profile scaled to this car's grip & power
    const vmax = Math.pow((v.maxP * 0.86) / (0.5 * 1.2 * v.cdA), 1 / 3) * 0.97;
    const acc = Math.min(9, (v.maxP / v.m) / 14 + 2.5);
    this.profile = track.speedProfile(v.mu * this.d.mu * 0.95, vmax * this.d.vmul, acc, 8.5 * this.d.mu + 0.5);
    this.lane = 0; this.laneTarget = 0; this.laneTimer = 0;
    this.stuck = 0; this.reverseT = 0;
    this.pace = 1; // rubber band
    this.seed = seed; this.wobble = 0;
    this.mistakeT = 0;
  }

  update(dt, cars, player) {
    const car = this.car, v = car.veh, tr = this.track, N = tr.N, c = v.ctrl;
    const q = v.q; const i = q.i;
    const spd = v.u;
    // ---- traffic: pick a lane offset to pass slower cars ahead ----
    this.laneTimer -= dt;
    let blocked = null, blockDist = 1e9;
    for (const o of cars) {
      if (o === car || o.ghost) continue;
      const ov = o.veh;
      let ds = (o.progress - car.progress);
      if (ds < -tr.length / 2) ds += tr.length; if (ds > tr.length / 2) ds -= tr.length;
      if (ds > 0 && ds < 28) {
        const lat = ov.q.d - (q.d);
        if (Math.abs(lat) < 2.6 && ds < blockDist && ov.u < spd + 2) { blocked = o; blockDist = ds; }
      }
    }
    if (blocked && this.laneTimer <= 0) {
      const bd = blocked.veh.q.d;
      const room = tr.limit - 1.4;
      // go to the side with more room
      this.laneTarget = bd > 0 ? Math.max(-room, bd - 3.2) - tr.rlOff[i] : Math.min(room, bd + 3.2) - tr.rlOff[i];
      this.laneTimer = 1.2;
    } else if (!blocked && this.laneTimer <= 0) this.laneTarget *= 0.98;
    this.lane += (this.laneTarget - this.lane) * Math.min(1, dt * 1.5);

    // ---- target point (pure pursuit) ----
    const look = 7 + Math.abs(spd) * 0.42;
    const ahead = Math.round(look / 2);
    const j = (i + ahead) % N;
    let lat = THREE.MathUtils.clamp(tr.rlOff[j] + this.lane, -tr.limit + 1.2, tr.limit - 1.2);
    // off the asphalt: aim back towards the middle of the road instead of following the (wide) racing line
    if (v.onGrass) { lat *= 0.35; this.lane *= 0.9; this.laneTarget *= 0.9; }
    const tx = tr.px[j] + tr.tz[j] * lat, tz = tr.pz[j] - tr.tx[j] * lat;
    const dx = tx - v.x, dz = tz - v.z;
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
    const localX = dx * Math.cos(v.yaw) - dz * Math.sin(v.yaw); // + = left
    const localZ = dx * fx + dz * fz;
    const ld2 = localX * localX + localZ * localZ;
    const curvature = (2 * localX) / Math.max(ld2, 1);
    const steerAngle = Math.atan(curvature * v.wb);
    const maxSteer = Math.max(0.09, 0.62 / (1 + (spd * spd) / (19 * 19)));
    c.steer = THREE.MathUtils.clamp(steerAngle / maxSteer, -1, 1);

    // ---- speed control ----
    const brakeLook = Math.ceil((spd * spd) / (2 * 8) / 2) + 4;
    let target = this.profile[(i + 2) % N];
    // look ahead for braking zones
    for (let k = 4; k < brakeLook; k += 3) {
      const vk = this.profile[(i + k) % N];
      const allowed = Math.sqrt(vk * vk + 2 * 8.2 * k * 2);
      target = Math.min(target, allowed);
    }
    target *= this.pace;
    if (v.onGrass) target = Math.min(target, Math.max(14, spd * 0.9)); // grip is ~40% lower on grass: don't keep charging
    if (blocked && blockDist < 9 && Math.abs(this.lane - this.laneTarget) > 1) target = Math.min(target, blocked.veh.u + 0.5);
    // mistakes (easy AI runs wide sometimes)
    if (this.mistakeT > 0) { this.mistakeT -= dt; target *= 1.08; }
    else if (Math.random() < this.d.mistakes) this.mistakeT = 1.5;
    const err = target - spd;
    if (err > 1) { c.throttle = Math.min(1, err * 0.35 + 0.35); c.brake = 0; }
    else if (err < -1.5) { c.throttle = 0; c.brake = Math.min(1, -err * 0.12); }
    else { c.throttle = 0.35 + err * 0.2; c.brake = 0; }
    // traction: ease throttle if sliding
    // (gradual: the old flat x0.5 let powerful RWD cars keep fishtailing at crawl speed)
    if (v.slipR > 0.1 && spd > 8) c.throttle *= THREE.MathUtils.clamp(1 - (v.slipR - 0.1) * 5, 0.12, 1);
    c.handbrake = false;

    // ---- recovery ----
    const heading = fx * q.tx + fz * q.tz;
    if (car.raceActive && Math.abs(spd) < 1.5 && c.throttle > 0.3) this.stuck += dt; else this.stuck = Math.max(0, this.stuck - dt);
    if (heading < -0.3 && car.raceActive) this.stuck += dt * 0.5;
    // far below the target pace for a long time (spun out, boxed in, fishtailing) -> put it back on the road
    if (car.raceActive && spd < Math.min(10, target * 0.3)) this.crawlT = (this.crawlT || 0) + dt; else this.crawlT = Math.max(0, (this.crawlT || 0) - dt * 2);
    if (this.crawlT > 7) { car.respawn(); this.crawlT = 0; this.stuck = 0; }
    // crawling around on the grass for a long time -> put the car back on the road
    if (car.raceActive && v.onGrass && Math.abs(spd) < 8) this.grassT = (this.grassT || 0) + dt; else this.grassT = Math.max(0, (this.grassT || 0) - dt * 2);
    if (this.grassT > 6) { car.respawn(); this.grassT = 0; this.stuck = 0; }
    if (this.stuck > 2.5) { car.respawn(); this.stuck = 0; }
  }

  // rubber band relative to the leading human player
  setPace(gapMeters) {
    // gap > 0: AI ahead of player
    const k = THREE.MathUtils.clamp(-gapMeters / 400, -0.06, 0.08);
    this.pace = 1 + k;
  }
}
