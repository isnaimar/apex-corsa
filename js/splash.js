// Boot splash "APEX CORSA 2027": a video (assets/video/intro.mp4) with the loading bar and the start button.
//
// The video is made by tools/vidpack.html from the generated clip (assets_src/video/intro_src.mp4):
// 1280x720 H.264, no audio, ~3 MB, 10 s. It plays once (the cars drive in while the game loads), then only its
// tail from LOOP_FROM (the cars already standing) repeats, so they never jump back into the distance.
// Decoding runs on the phone's video hardware: the main thread only moves a bar.
// assets/tex/intro_poster.jpg (the first frame) is shown at once, before the video has arrived.
// Phones in landscape are wider than 16:9: the frame is pinned to the top, so the crop eats road, never the logo.
// The previous canvas splash is kept in assets_src/backup_splash_canvas/.
//
// API (used by main.js):
//   const splash = createSplash();
//   splash.progress(0.5, 'Загрузка машины…');   // real loading progress 0..1 + status line
//   await splash.ready();                         // the bar has visibly reached 100%
//   splash.showStart();                           // bar → "НАЧАТЬ ИГРУ / PRESS START" (main.js listens for the tap)
//   splash.close();                               // fade out, stop the video and free its decoder
import { assetURLAsync } from './assets.js';

const VIDEO = 'assets/video/intro.mp4';
const POSTER = 'assets/tex/intro_poster.jpg';
const LOOP_FROM = 8.0; // seconds: from here on the cars stand; this tail is what repeats

const CSS = `
#splash{position:fixed;inset:0;z-index:80;background:#05070b 50% 0%/cover no-repeat;overflow:hidden;opacity:1;transition:opacity .6s ease;touch-action:none;user-select:none;-webkit-user-select:none}
#splash.out{opacity:0;pointer-events:none}
#splash video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:50% 0%;opacity:0;transition:opacity .5s ease;pointer-events:none}
#splash video.on{opacity:1}
#splash::after{content:'';position:absolute;left:0;right:0;bottom:0;height:34%;background:linear-gradient(transparent,rgba(3,4,8,.72));pointer-events:none}
#splash .sp-ui{position:absolute;z-index:1;left:50%;bottom:max(4.5vh,calc(env(safe-area-inset-bottom) + 14px));transform:translateX(-50%);width:min(560px,74vw);display:flex;flex-direction:column;align-items:center;gap:10px;font-family:inherit}
#splash .sp-bar{position:relative;width:100%;height:8px;border-radius:5px;background:rgba(14,16,22,.72);box-shadow:inset 0 0 0 1px rgba(255,90,40,.35),0 0 18px rgba(255,50,20,.25)}
#splash .sp-bar i{position:absolute;left:0;top:0;bottom:0;width:0;border-radius:5px;background:linear-gradient(90deg,#ff7a1a,#ff2b1f 60%,#ff1747);box-shadow:0 0 10px #ff4a1a,0 0 26px rgba(255,40,20,.7)}
#splash .sp-bar i::after{content:'';position:absolute;right:-3px;top:-4px;width:6px;height:16px;border-radius:3px;background:#fff3e0;box-shadow:0 0 12px #ffb070,0 0 24px #ff5a1a}
#splash .sp-row{width:100%;display:flex;justify-content:space-between;color:#e9edf3;font-size:clamp(11px,1.5vw,14px);letter-spacing:.12em;text-transform:uppercase;text-shadow:0 1px 6px #000}
#splash .sp-row b{color:#ff6a3a;font-weight:800}
#splash .sp-start{display:none;margin-top:4px;padding:clamp(10px,1.6vh,15px) clamp(24px,4vw,40px);border:0;border-radius:12px;cursor:pointer;color:#fff;font:900 clamp(14px,2vw,19px)/1 inherit;letter-spacing:.16em;background:linear-gradient(90deg,#ff5a1a,#e8141f);box-shadow:0 0 0 1px rgba(255,200,160,.35) inset,0 0 24px rgba(255,50,20,.65);animation:spPulse 1.5s ease-in-out infinite}
#splash .sp-start small{display:block;margin-top:5px;font-size:.55em;letter-spacing:.3em;opacity:.8;font-weight:700}
#splash.go .sp-start{display:block}#splash.go .sp-bar,#splash.go .sp-row{display:none}
@keyframes spPulse{50%{transform:scale(1.06);box-shadow:0 0 0 1px rgba(255,220,190,.5) inset,0 0 40px rgba(255,70,30,.9)}}
@media (prefers-reduced-motion:reduce){#splash .sp-start{animation:none}}`;

export function createSplash() {
  const style = document.createElement('style'); style.textContent = CSS;
  document.head.appendChild(style);
  const root = document.createElement('div'); root.id = 'splash';
  root.innerHTML = '<video muted playsinline preload="auto" disablepictureinpicture></video><div class="sp-ui"><div class="sp-row"><span class="sp-st">Загрузка…</span><b class="sp-pc">0%</b></div><div class="sp-bar"><i></i></div><button class="sp-start" type="button">НАЧАТЬ ИГРУ<small>PRESS START</small></button></div>';
  document.body.appendChild(root);
  const video = root.querySelector('video');
  const barEl = root.querySelector('.sp-bar i'), pcEl = root.querySelector('.sp-pc'), stEl = root.querySelector('.sp-st');
  video.muted = true; // the property, not only the attribute: required for autoplay on iOS

  // poster first (shown as the background at once), then the video fades in over it once frames are playing
  assetURLAsync(POSTER).then((u) => { root.style.backgroundImage = `url("${u}")`; }).catch(() => {});
  const tryPlay = () => { const p = video.play(); if (p) p.catch(() => {}); };
  video.addEventListener('playing', () => video.classList.add('on'), { once: true });
  video.addEventListener('ended', () => { video.currentTime = Math.min(LOOP_FROM, video.duration - 0.5); tryPlay(); });
  // the whole file is fetched into a blob: a blob: URL can always seek (the jump back to LOOP_FROM), while a plain
  // URL needs HTTP range support all the way down — the offline service-worker cache and simple servers lack it,
  // and iOS Safari refuses to play video without it
  let blobURL = '';
  assetURLAsync(VIDEO).then((u) => fetch(u)).then((r) => { if (!r.ok) throw new Error(r.status); return r.blob(); })
    .then((b) => { if (!alive) return; blobURL = URL.createObjectURL(b.type === 'video/mp4' ? b : new Blob([b], { type: 'video/mp4' })); video.src = blobURL; tryPlay(); })
    .catch((e) => console.warn('splash: no video, poster only', e));
  // autoplay can be refused (iOS low-power mode, data saver): the first touch starts it
  const kick = () => { if (video.paused && video.src) tryPlay(); };
  addEventListener('pointerdown', kick, true);
  // a hidden tab pauses the loop; resume when it comes back
  const onVis = () => { if (!document.hidden) kick(); };
  document.addEventListener('visibilitychange', onVis);

  // displayed progress: follows the real one quickly and creeps on between milestones, so the bar never looks stuck
  let goal = 0, goalT = 0, shown = 0, readyWait = null, alive = true, raf = 0, last = performance.now(), doneText = '';
  function frame(now) {
    if (!alive) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.5, (now - last) / 1000); last = now; // real time: a stalled frame must not slow the bar down
    goalT += dt;
    const soft = goal >= 1 ? 1 : Math.min(0.97, goal + (1 - goal) * 0.18 * (1 - Math.exp(-goalT / 2.5)));
    if (shown < soft) shown = Math.min(soft, shown + dt * 0.9);
    barEl.style.width = (shown * 100).toFixed(1) + '%';
    pcEl.textContent = Math.round(shown * 100) + '%';
    if (shown >= 1 && doneText) { stEl.textContent = doneText; doneText = ''; }
    if (shown >= 1 && readyWait) { readyWait(); readyWait = null; }
  }
  raf = requestAnimationFrame(frame);

  return {
    /** real loading progress 0..1 and an optional status line */
    progress(v, text) {
      if (v > goal) { goal = Math.min(1, v); goalT = 0; }
      if (text) { if (v >= 1 && shown < 1) doneText = text; else stEl.textContent = text; } // "Готово" only once the bar is full
    },
    /** resolves when the bar has reached 100% (call after progress(1)) */
    ready() { return new Promise((r) => { if (shown >= 1) r(); else readyWait = r; }); },
    /** show the "НАЧАТЬ ИГРУ / PRESS START" button (the bar hides) */
    showStart() { root.classList.add('go'); },
    /** fade out, then stop the video, release its decoder and remove everything */
    close() {
      root.classList.add('out');
      removeEventListener('pointerdown', kick, true); document.removeEventListener('visibilitychange', onVis);
      setTimeout(() => {
        alive = false; cancelAnimationFrame(raf);
        video.pause(); video.removeAttribute('src'); video.load(); // frees the hardware decoder before the game starts
        if (blobURL) URL.revokeObjectURL(blobURL);
        root.remove(); style.remove();
      }, 650);
    },
    get shown() { return shown; },
  };
}
