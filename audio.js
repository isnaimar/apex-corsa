// Web Audio: looping engine samples pitched by RPM, tyre squeal, impacts, music.
import { assetURLAsync } from './assets.js';

export class AudioSys {
  constructor() {
    this.ctx = null; this.buffers = new Map(); this.muted = false; this.musicOn = true;
    this.engines = new Map();
    this.musicEl = null; this.musicName = null; this.musicUrl = null;
  }
  async init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      if (this.musicEl && this.musicName && this.musicOn && this.musicEl.paused) this.musicEl.play().catch(() => {});
      return;
    }
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = this.ctx.createGain(); this.master.gain.value = this.muted ? 0 : 0.9; this.master.connect(this.ctx.destination);
    this.sfx = this.ctx.createGain(); this.sfx.gain.value = 1; this.sfx.connect(this.master);
    this.skidSrc = null;
  }
  async buf(name) {
    if (!this.ctx) return null;
    if (this.buffers.has(name)) return this.buffers.get(name);
    const p = (async () => {
      const ext = ['menu', 'race'].includes(name) ? (globalThis.__APEX_MUSIC || 'mp3') : 'wav'; // phone build: opus/webm
      const res = await fetch(await assetURLAsync(`assets/audio/${name}.${ext}`));
      if (!res.ok) throw new Error('audio ' + name + ' ' + res.status);
      return await this.ctx.decodeAudioData(await res.arrayBuffer());
    })();
    this.buffers.set(name, p);
    p.catch(() => { if (this.buffers.get(name) === p) this.buffers.delete(name); }); // a failed download can be retried
    return p;
  }
  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 0.9;
    if (this.musicEl) this.musicEl.volume = m ? 0 : 0.29;
  }

  // Stream music via HTMLAudioElement instead of decodeAudioData: saves ~120 MB of uncompressed PCM RAM on iPhone.
  async music(name) {
    if (this.musicName === name && (!name || (this.musicEl && !this.musicEl.paused))) return;
    this.musicName = name;
    if (!name || !this.musicOn) {
      if (this.musicEl) { try { this.musicEl.pause(); } catch {} }
      return;
    }
    const ext = globalThis.__APEX_MUSIC || 'mp3';
    const url = await assetURLAsync(`assets/audio/${name}.${ext}`);
    if (this.musicName !== name || !this.musicOn) return;
    if (!this.musicEl) {
      this.musicEl = new Audio();
      this.musicEl.loop = true;
      this.musicEl.preload = 'auto';
      this.musicEl.playsInline = true;
    }
    if (this.musicUrl !== url) { this.musicEl.src = url; this.musicUrl = url; }
    this.musicEl.volume = this.muted ? 0 : 0.29;
    this.musicEl.play().catch(() => {});
  }
  setMusicOn(on) { this.musicOn = on; const n = this.musicName; this.musicName = null; this.music(on ? n : null); }

  // engine voice per car id
  async engine(id, sample, gain = 1) {
    if (!this.ctx || this.engines.has(id)) return;
    const e = { ready: false }; this.engines.set(id, e);
    let b;
    try { b = await this.buf(sample); } catch { if (this.engines.get(id) === e) this.engines.delete(id); return; }
    if (this.engines.get(id) !== e || !b) return; // session was closed while the sample was loading: do not start an orphan loop
    const src = this.ctx.createBufferSource(); src.buffer = b; src.loop = true;
    const g = this.ctx.createGain(); g.gain.value = 0;
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 6000;
    let pan = null;
    if (this.ctx.createStereoPanner) { pan = this.ctx.createStereoPanner(); src.connect(f); f.connect(g); g.connect(pan); pan.connect(this.sfx); }
    else { src.connect(f); f.connect(g); g.connect(this.sfx); }
    src.start();
    Object.assign(e, { src, g, f, pan, base: gain, ready: true, muted: false });
  }
  // pan: -1 (left) .. 1 (right) relative to the camera; closing: m/s the car approaches the camera (Doppler)
  updateEngine(id, rpm, redline, throttle, dist = 0, pan = 0, closing = 0) {
    const e = this.engines.get(id); if (!e || !e.ready) return;
    const x = rpm / redline;
    const t = this.ctx.currentTime;
    const dop = dist > 0 ? Math.max(0.88, Math.min(1.12, 343 / (343 - Math.max(-60, Math.min(60, closing))))) : 1;
    e.src.playbackRate.setTargetAtTime((0.55 + x * 1.35) * dop, t, 0.03);
    const vol = e.base * (0.25 + throttle * 0.45 + x * 0.3) / (1 + dist * dist * 0.004);
    e.g.gain.setTargetAtTime(vol, t, 0.05);
    e.f.frequency.setTargetAtTime((1500 + throttle * 6000 + x * 3000) / (1 + dist * 0.012), t, 0.05); // distant cars sound duller
    if (e.pan) e.pan.pan.setTargetAtTime(dist > 0 ? Math.max(-0.85, Math.min(0.85, pan)) : 0, t, 0.06);
    e.muted = false;
  }
  // far-away cars: silence the voice once instead of leaving it droning at its last pitch
  muteEngine(id) { const e = this.engines.get(id); if (!e || !e.ready || e.muted) return; e.muted = true; e.g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08); }
  stopEngines() { for (const e of this.engines.values()) { try { e.src.stop(); } catch {} } this.engines.clear(); }

  async skid(level) {
    if (!this.ctx) return;
    if (!this.skidSrc) {
      let b; try { b = await this.buf('skid_tyres'); } catch { return; } if (this.skidSrc) return;
      const s = this.ctx.createBufferSource(); s.buffer = b; s.loop = true; const g = this.ctx.createGain(); g.gain.value = 0;
      s.connect(g); g.connect(this.sfx); s.start(); this.skidSrc = s; this.skidG = g;
    }
    this.skidG.gain.setTargetAtTime(Math.min(0.8, level), this.ctx.currentTime, 0.06);
  }
  async road(level) {
    if (!this.ctx) return;
    if (!this.roadSrc) {
      this.roadSrc = 1;
      let b; try { b = await this.buf('road_ride'); } catch { this.roadSrc = null; return; }
      if (this.roadSrc !== 1) return; // loops were stopped while the sample loaded
      const s = this.ctx.createBufferSource(); s.buffer = b; s.loop = true; const g = this.ctx.createGain(); g.gain.value = 0;
      s.connect(g); g.connect(this.sfx); s.start(); this.roadSrc = s; this.roadG = g;
    }
    if (this.roadG) this.roadG.gain.setTargetAtTime(level, this.ctx.currentTime, 0.1);
  }
  stopLoops() {
    for (const k of ['skidSrc', 'roadSrc', 'windSrc', 'rainSrc']) { if (this[k] && this[k].stop) { try { this[k].stop(); } catch {} } this[k] = null; }
  }
  async oneShot(name, vol = 1) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime; if (this._last && now - this._last < 0.12) return; this._last = now;
    let b; try { b = await this.buf(name); } catch { return; } const s = this.ctx.createBufferSource(); s.buffer = b; const g = this.ctx.createGain(); g.gain.value = vol;
    s.connect(g); g.connect(this.sfx); s.start();
  }
  // pause: everything except the menu music goes silent (engines/skid/wind would otherwise keep droning)
  setPaused(p) {
    if (!this.ctx) return;
    this.sfx.gain.cancelScheduledValues(this.ctx.currentTime);
    this.sfx.gain.setTargetAtTime(p ? 0 : 1, this.ctx.currentTime, 0.03);
  }
  // 2 s of white noise, built once; used for wind and for exhaust pops (no extra asset files)
  noise() {
    if (this._noise) return this._noise;
    const n = this.ctx.sampleRate * 2, b = this.ctx.createBuffer(1, n, this.ctx.sampleRate), d = b.getChannelData(0);
    let last = 0; for (let i = 0; i < n; i++) { const w = Math.random() * 2 - 1; last = (last + 0.02 * w) / 1.02; d[i] = w * 0.6 + last * 6; }
    return (this._noise = b);
  }
  wind(level) {
    if (!this.ctx) return;
    if (!this.windSrc) {
      const s = this.ctx.createBufferSource(); s.buffer = this.noise(); s.loop = true;
      const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 600; f.Q.value = 0.6;
      const g = this.ctx.createGain(); g.gain.value = 0; s.connect(f); f.connect(g); g.connect(this.sfx); s.start();
      this.windSrc = s; this.windG = g; this.windF = f;
    }
    const t = this.ctx.currentTime;
    this.windG.gain.setTargetAtTime(Math.min(0.5, level), t, 0.15);
    this.windF.frequency.setTargetAtTime(350 + level * 1800, t, 0.15);
  }
  rain(level) {
    if (!this.ctx) return;
    if (!this.rainSrc) {
      const s = this.ctx.createBufferSource(); s.buffer = this.noise(); s.loop = true;
      const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 5200; f.Q.value = 0.5;
      const g = this.ctx.createGain(); g.gain.value = 0; s.connect(f); f.connect(g); g.connect(this.sfx); s.start();
      this.rainSrc = s; this.rainG = g;
    }
    this.rainG.gain.setTargetAtTime(level, this.ctx.currentTime, 0.4);
  }
  // short filtered noise burst: type 'highpass' = turbo blow-off "pshh", 'lowpass' = exhaust pop / thump
  burst(type = 'lowpass', freq = 900, dur = 0.12, vol = 0.3) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime; if (this._lastBurst && t - this._lastBurst < 0.06) return; this._lastBurst = t;
    const s = this.ctx.createBufferSource(); s.buffer = this.noise();
    const f = this.ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq;
    const g = this.ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(this.sfx); s.start(t, Math.random() * 1.5, dur + 0.05);
  }
  beep(freq = 660, dur = 0.18, vol = 0.25) {
    if (!this.ctx) return;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain(); o.frequency.value = freq; o.type = 'square';
    g.gain.value = vol; g.gain.setTargetAtTime(0, this.ctx.currentTime + dur * 0.6, 0.03);
    o.connect(g); g.connect(this.sfx); o.start(); o.stop(this.ctx.currentTime + dur);
  }
}
