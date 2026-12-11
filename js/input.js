// Keyboard, gamepad, touch buttons and tilt steering -> normalized controls.
export class Input {
  constructor() {
    this.keys = new Set();
    this.touch = { left: false, right: false, gas: false, brake: false, hb: false, jump: false };
    this.steer = 0; this.throttle = 0; this.brake = 0; this.handbrake = false;
    this.tilt = false; this.tiltAngle = 0; this.tiltZero = 0;
    this.pressed = new Set();
    this.mode = 'buttons';
    // typing in a text field (player name, room code) must keep working: no game keys, no blocked space bar
    const inField = (e) => { const t = e.target; return !!(t && t.closest && t.closest('input,textarea,select,[contenteditable]')); };
    addEventListener('keydown', (e) => {
      if (inField(e)) return;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    // keys held while the tab loses focus would otherwise stay "pressed" forever (stuck throttle / steering)
    addEventListener('blur', () => { this.keys.clear(); this.pressed.clear(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) { this.keys.clear(); this.pressed.clear(); } });
    addEventListener('deviceorientation', (e) => {
      if (e.beta == null) return;
      const landscape = Math.abs(window.orientation || (screen.orientation && screen.orientation.angle) || 0) === 90;
      const ang = (landscape ? e.beta : e.gamma) * ((window.orientation || screen.orientation?.angle) === -90 || (screen.orientation?.angle === 270) ? -1 : 1);
      this.tiltAngle = ang;
    });
  }

  async enableTilt(on) {
    if (on && typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) {
      try { const r = await DeviceOrientationEvent.requestPermission(); if (r !== 'granted') return false; } catch { return false; }
    }
    this.tilt = on; this.tiltZero = this.tiltAngle; return true;
  }

  bindTouch(root) {
    const set = (el, key, v) => { this.touch[key] = v; el.classList.toggle('on', v); };
    root.querySelectorAll('[data-t]').forEach((el) => {
      const key = el.dataset.t;
      const down = (e) => { e.preventDefault(); set(el, key, true); };
      const up = (e) => { e.preventDefault(); set(el, key, false); };
      el.addEventListener('pointerdown', down); el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up); el.addEventListener('pointerleave', up);
    });
    // steering slider: knob follows the finger (pointer capture), proportional steering, springs back on release
    const sld = root.querySelector('#tSld');
    if (sld) {
      const knob = sld.querySelector('i'); let pid = null;
      const move = (e) => {
        const r = sld.getBoundingClientRect(), half = r.width / 2 - 34;
        const off = Math.max(-half, Math.min(half, e.clientX - (r.left + r.width / 2)));
        knob.style.transform = `translateX(${off}px)`; const v = off / half;
        this.slider = -Math.sign(v) * Math.pow(Math.abs(v), 1.25);
      };
      const end = (e) => { if (e.pointerId !== pid) return; pid = null; this.slider = null; knob.style.transition = 'transform .12s'; knob.style.transform = ''; };
      sld.addEventListener('pointerdown', (e) => { e.preventDefault(); pid = e.pointerId; sld.setPointerCapture(pid); knob.style.transition = 'none'; move(e); });
      sld.addEventListener('pointermove', (e) => { if (e.pointerId === pid) move(e); });
      sld.addEventListener('pointerup', end); sld.addEventListener('pointercancel', end);
    }
  }

  wasPressed(code) { const p = this.pressed.has(code); return p; }
  endFrame() { this.pressed.clear(); }

  update(dt) {
    const k = this.keys, t = this.touch;
    let steerT = 0, gas = 0, brk = 0, hb = false;
    if (k.has('ArrowLeft') || k.has('KeyA')) steerT += 1;
    if (k.has('ArrowRight') || k.has('KeyD')) steerT -= 1;
    if (k.has('ArrowUp') || k.has('KeyW')) gas = 1;
    if (k.has('ArrowDown') || k.has('KeyS')) brk = 1;
    if (k.has('Space')) hb = true;
    if (t.left) steerT += 1; if (t.right) steerT -= 1;
    if (t.gas) gas = 1; if (t.brake) brk = 1; if (t.hb) hb = true;
    let analog = null;
    // gamepad
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p) continue;
      const ax = p.axes[0] || 0;
      if (Math.abs(ax) > 0.12) analog = -Math.sign(ax) * Math.pow((Math.abs(ax) - 0.12) / 0.88, 1.4);
      else if (p.buttons[14]?.pressed) steerT += 1; else if (p.buttons[15]?.pressed) steerT -= 1; // d-pad
      const rt = p.buttons[7]?.value || 0, lt = p.buttons[6]?.value || 0;
      gas = Math.max(gas, rt, p.buttons[0]?.pressed ? 1 : 0); brk = Math.max(brk, lt, p.buttons[2]?.pressed ? 1 : 0);
      if (p.buttons[1]?.pressed || p.buttons[5]?.pressed) hb = true;
      if (p.buttons[3]?.pressed && !this._padY) this.pressed.add('KeyC'); this._padY = p.buttons[3]?.pressed;
      if (p.buttons[9]?.pressed && !this._padStart) this.pressed.add('Escape'); this._padStart = p.buttons[9]?.pressed;
    }
    if (this.tilt) {
      const a = this.tiltAngle - this.tiltZero;
      if (Math.abs(a) > 1.5) analog = -Math.max(-1, Math.min(1, a / 28));
      else if (analog == null) analog = 0;
    }
    if (this.slider != null && steerT === 0) {
      // finger position is the target; a light smoothing keeps it from twitching on small jitters
      this.steer += (this.slider - this.steer) * Math.min(1, dt * 18);
    } else if (analog != null && steerT === 0) this.steer = analog;
    else {
      // digital steering: ramp in, faster return to center
      const rate = steerT === 0 ? 6 : (Math.sign(steerT) !== Math.sign(this.steer) ? 9 : 3.2);
      const d = steerT - this.steer; this.steer += Math.max(-rate * dt, Math.min(rate * dt, d));
    }
    this.throttle += (gas - this.throttle) * Math.min(1, dt * 12);
    this.brake += (brk - this.brake) * Math.min(1, dt * 14);
    this.handbrake = hb;
    this.jump = k.has('KeyJ') || t.jump || Array.from(pads).some((p) => p && p.buttons[4]?.pressed);
  }
}
