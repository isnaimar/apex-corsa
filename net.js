// P2P multiplayer over PeerJS (WebRTC data channels). Host relays between guests. Up to 4 players.
const PREFIX = 'apexcorsa-v2-';

async function ensurePeer() {
  if (window.Peer) return window.Peer;
  if (window.__PEERJS_SRC) { // embedded copy in single-file build
    const s = document.createElement('script'); s.textContent = window.__PEERJS_SRC; document.head.appendChild(s);
    if (window.Peer) return window.Peer;
  }
  await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'vendor/peerjs.min.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  return window.Peer;
}

export class Net {
  constructor(cb) {
    this.cb = cb; this.peer = null; this.conns = new Map(); this.host = false; this.myId = '';
    this.players = new Map(); // id -> {name, car, color, ready}
  }
  get active() { return !!this.peer; }
  code() { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 5; i++) s += a[Math.floor(Math.random() * a.length)]; return s; }

  async hostRoom(me) {
    const Peer = await ensurePeer();
    this.host = true; this.roomCode = this.code();
    await new Promise((res, rej) => {
      this.peer = new Peer(PREFIX + this.roomCode, { debug: 0 });
      this.peer.on('open', (id) => { this.myId = id; res(); });
      this.peer.on('error', (e) => { this.cb.onError?.(e.type === 'unavailable-id' ? 'Код занят, попробуйте ещё раз' : 'Сеть: ' + e.type); rej(e); });
    });
    this.players.set(this.myId, { ...me, ready: true, host: true });
    this.peer.on('connection', (c) => this._setup(c));
    this.peer.on('disconnected', () => this.peer && !this.peer.destroyed && this.peer.reconnect());
    this.cb.onLobby?.();
    return this.roomCode;
  }

  async joinRoom(code, me) {
    const Peer = await ensurePeer();
    this.host = false; this.roomCode = code.toUpperCase().trim();
    await new Promise((res, rej) => {
      this.peer = new Peer({ debug: 0 });
      this.peer.on('open', (id) => { this.myId = id; res(); });
      this.peer.on('error', (e) => { this.cb.onError?.(e.type === 'peer-unavailable' ? 'Комната не найдена' : 'Сеть: ' + e.type); rej(e); });
    });
    const c = this.peer.connect(PREFIX + this.roomCode, { reliable: true });
    this._setup(c);
    await new Promise((res, rej) => { c.on('open', res); setTimeout(() => rej(new Error('timeout')), 12000); });
    c.send({ t: 'hello', p: me });
  }

  _setup(c) {
    c.on('open', () => { this.conns.set(c.peer, c); });
    c.on('data', (m) => this._onData(c, m));
    c.on('close', () => {
      this.conns.delete(c.peer);
      if (this.host) { this.players.delete(c.peer); this.broadcastLobby(); this.cb.onLeave?.(c.peer); }
      else this.cb.onError?.('Хост отключился');
    });
  }

  _onData(c, m) {
    if (this.host) {
      if (m.t === 'hello') { this.players.set(c.peer, { ...m.p, ready: false }); this.broadcastLobby(); return; }
      if (m.t === 'upd') { const p = this.players.get(c.peer); if (p) Object.assign(p, m.p); this.broadcastLobby(); return; }
      if (m.t === 's' || m.t === 'fin') { m.id = c.peer; for (const [id, o] of this.conns) if (id !== c.peer && o.open) o.send(m); }
    }
    if (m.t === 'lobby') { this.players = new Map(m.players); this.settings = m.settings; this.cb.onLobby?.(); return; }
    this.cb.onMessage?.(m, c.peer);
  }

  broadcastLobby() {
    const msg = { t: 'lobby', players: [...this.players], settings: this.settings };
    for (const c of this.conns.values()) if (c.open) c.send(msg);
    this.cb.onLobby?.();
  }
  updateMe(p) {
    if (this.host) { Object.assign(this.players.get(this.myId), p); this.broadcastLobby(); }
    else for (const c of this.conns.values()) if (c.open) c.send({ t: 'upd', p });
  }
  setSettings(s) { this.settings = s; if (this.host) this.broadcastLobby(); }
  send(m) { for (const c of this.conns.values()) if (c.open) c.send(m); }
  close() { try { this.peer && this.peer.destroy(); } catch {} this.peer = null; this.conns.clear(); this.players.clear(); this.host = false; }
}
