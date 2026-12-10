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
      const ab = await (await fetch(await assetURLAsync(`assets/audio/${name}.${ext}`))).arrayBuffer();
      return await this.ctx.decodeAudioData(ab);
    })();
    this.buffers.set(name, p); return p;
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
    const b = await this.buf(sample);
    const src = this.ctx.createBufferSource(); src.buffer = b; src.loop = true;
    const g = this.ctx.createGain(); g.gain.value = 0;
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 6000;
    src.connect(f); f.connect(g); g.connect(this.sfx); src.start();
    Object.assign(e, { src, g, f, base: gain, ready: true });
  }
  updateEngine(id, rpm, redline, throttle, dist = 0) {
    const e = this.engines.get(id); if (!e || !e.ready) return;
    const x = rpm / redline;
    const t = this.ctx.currentTime;
    e.src.playbackRate.setTargetAtTime(0.55 + x * 1.35, t, 0.03);
    const vol = e.base * (0.25 + throttle * 0.45 + x * 0.3) / (1 + dist * dist * 0.004);
    e.g.gain.setTargetAtTime(vol, t, 0.05);
    e.f.frequency.setTargetAtTime(1500 + throttle * 6000 + x * 3000, t, 0.05);
  }
  stopEngines() { for (const e of this.engines.values()) { try { e.src.stop(); } catch {} } this.engines.clear(); }

  async skid(level) {
    if (!this.ctx) return;
    if (!this.skidSrc) {
      const b = await this.buf('skid_tyres'); if (this.skidSrc) return;
      const s = this.ctx.createBufferSource(); s.buffer = b; s.loop = true; const g = this.ctx.createGain(); g.gain.value = 0;
      s.connect(g); g.connect(this.sfx); s.start(); this.skidSrc = s; this.skidG = g;
    }
    this.skidG.gain.setTargetAtTime(Math.min(0.8, level), this.ctx.currentTime, 0.06);
  }
  async road(level) {
    if (!this.ctx) return;
    if (!this.roadSrc) {
      this.roadSrc = 1;
      const b = await this.buf('road_ride');
      const s = this.ctx.createBufferSource(); s.buffer = b; s.loop = true; const g = this.ctx.createGain(); g.gain.value = 0;
      s.connect(g); g.connect(this.sfx); s.start(); this.roadSrc = s; this.roadG = g;
    }
    if (this.roadG) this.roadG.gain.setTargetAtTime(level, this.ctx.currentTime, 0.1);
  }
  stopLoops() {
    for (const k of ['skidSrc', 'roadSrc']) { if (this[k] && this[k].stop) { try { this[k].stop(); } catch {} } this[k] = null; }
  }
  async oneShot(name, vol = 1) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime; if (this._last && now - this._last < 0.12) return; this._last = now;
    const b = await this.buf(name); const s = this.ctx.createBufferSource(); s.buffer = b; const g = this.ctx.createGain(); g.gain.value = vol;
    s.connect(g); g.connect(this.sfx); s.start();
  }
  beep(freq = 660, dur = 0.18, vol = 0.25) {
    if (!this.ctx) return;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain(); o.frequency.value = freq; o.type = 'square';
    g.gain.value = vol; g.gain.setTargetAtTime(0, this.ctx.currentTime + dur * 0.6, 0.03);
    o.connect(g); g.connect(this.sfx); o.start(); o.stop(this.ctx.currentTime + dur);
  }
}
