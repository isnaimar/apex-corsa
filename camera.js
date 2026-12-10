// Chase / hood / bumper / TV cameras with smoothing.
import * as THREE from 'three';

export const CAM_MODES = ['chase', 'far', 'hood', 'bumper'];

export class CamRig {
  constructor(camera) {
    this.cam = camera; this.mode = 0;
    this.pos = new THREE.Vector3(); this.look = new THREE.Vector3(); this.yaw = 0; this.init = false;
    this.shake = 0;
  }
  next() { this.mode = (this.mode + 1) % CAM_MODES.length; this.init = false; }
  reset() { this.init = false; }
  update(dt, car) {
    const v = car.veh, cam = this.cam, m = CAM_MODES[this.mode];
    const spd = Math.abs(v.u);
    // camera yaw follows velocity direction a bit (shows drift angle) but lags the car
    const velYaw = spd > 4 ? Math.atan2(v.u * Math.sin(v.yaw) + v.w * Math.cos(v.yaw), v.u * Math.cos(v.yaw) - v.w * Math.sin(v.yaw)) : v.yaw;
    const want = v.u < -1 ? v.yaw : lerpAngle(v.yaw, velYaw, 0.35);
    if (!this.init) { this.yaw = want; }
    this.yaw = lerpAngle(this.yaw, want, Math.min(1, dt * (m === 'chase' || m === 'far' ? 5 : 30)));
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    const L = car.dims.length;
    let dist, h, lookH, fov;
    // static framing: distance, height and FOV do not change with speed (the camera never drifts back when accelerating)
    if (m === 'chase') { dist = L * 0.78 + 1.6; h = 1.5; lookH = 0.9; fov = 62; }
    else if (m === 'far') { dist = L * 1.15 + 2.9; h = 2.0; lookH = 1.0; fov = 58; }
    else if (m === 'hood') { dist = -0.15; h = car.dims.height * 0.98; lookH = car.dims.height * 0.9; fov = 70; }
    else { dist = -L * 0.5 - 0.1; h = 0.55; lookH = 0.55; fov = 72; }
    const vy = v.y;
    const target = new THREE.Vector3(v.x - fx * dist, vy + h, v.z - fz * dist);
    if (m === 'hood' || m === 'bumper') {
      const s = Math.sin(v.yaw), c = Math.cos(v.yaw);
      target.set(v.x + s * -dist, v.y + h, v.z + c * -dist);
      this.pos.copy(target);
      this.look.set(v.x + s * 30, v.y + lookH + 0.3, v.z + c * 30);
      cam.position.copy(this.pos);
      cam.up.set(0, 1, 0); cam.lookAt(this.look);
      cam.rotateZ(-v.roll * 0.8); cam.rotateX(v.pitch * 0.6);
    } else {
      if (!this.init) this.pos.copy(target);
      this.pos.x = target.x; this.pos.z = target.z; // locked to the car (only the yaw is smoothed)
      this.pos.y += (target.y - this.pos.y) * Math.min(1, dt * 6);
      // keep camera above road
      this.look.set(v.x + fx * 4, vy + lookH, v.z + fz * 4);
      cam.position.copy(this.pos);
      if (this.shake > 0) { cam.position.x += (Math.random() - 0.5) * this.shake; cam.position.y += (Math.random() - 0.5) * this.shake; this.shake *= 0.9; }
      cam.lookAt(this.look);
    }
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 3); cam.updateProjectionMatrix(); }
    this.init = true;
  }
}
function lerpAngle(a, b, t) { let d = b - a; d = Math.atan2(Math.sin(d), Math.cos(d)); return a + d * t; }
