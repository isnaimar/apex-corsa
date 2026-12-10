// Asset access. In the single-file build every asset is a <script type="application/x-apex" data-p="path" data-k="kind">
// tag holding base64 (kind: raw | gz = gzip | gzs = gzip of a 4-plane byte-shuffled GLB, see tools/Pack.cs).
// Those tags are never parsed as JS, and each one is decoded lazily the first time the asset is needed.
// Without the build (dev server) files are simply fetched.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';

const blobCache = new Map();
const pending = new Map();
const MIME = { glb: 'model/gltf-binary', jpg: 'image/jpeg', webp: 'image/webp', png: 'image/png', hdr: 'application/octet-stream', wav: 'audio/wav', mp3: 'audio/mpeg', json: 'application/json' };

let tags = null;
function embedTag(path) {
  if (!tags) { tags = new Map(); for (const el of document.querySelectorAll('script[type="application/x-apex"]')) tags.set(el.dataset.p, el); }
  return tags.get(path);
}
const mimeOf = (path) => MIME[path.split('.').pop()] || 'application/octet-stream';
function finish(path, el, bytes) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeOf(path) }));
  blobCache.set(path, url); tags.delete(path); el.remove(); // free the base64 text
  return url;
}
// The page is UTF-16LE: each code unit of a tag's text carries two bytes (inverse of Enc16 in tools/Pack.cs).
function u16decode(s, n) {
  const out = new Uint8Array(n + 1); let k = 0;
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c === 61) c = s.charCodeAt(++i) ^ 0x8000;
    out[k++] = c & 255; out[k++] = c >> 8;
  }
  return out.subarray(0, n);
}
function tagBytes(el) {
  const t = el.textContent;
  if (el.dataset.e === 'u16') return u16decode(t, +el.dataset.n);
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(t);
  const bin = atob(t), u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}
function unshuffle(a) {
  const n = a.length >> 2, o = new Uint8Array(a.length);
  for (let i = 0, j = 0; i < n; i++, j += 4) { o[j] = a[i]; o[j + 1] = a[n + i]; o[j + 2] = a[2 * n + i]; o[j + 3] = a[3 * n + i]; }
  o.set(a.subarray(n * 4), n * 4);
  return o;
}
async function gunzip(u8) {
  const s = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

// Synchronous URL: works for uncompressed embeds (images) and in dev mode.
export function assetURL(path) {
  if (blobCache.has(path)) return blobCache.get(path);
  const el = embedTag(path);
  if (!el) return path;
  if (el.dataset.k !== 'raw') throw new Error('compressed asset needs assetURLAsync: ' + path);
  return finish(path, el, tagBytes(el));
}

// Async URL: decompresses packed embeds.
export function assetURLAsync(path) {
  if (blobCache.has(path)) return Promise.resolve(blobCache.get(path));
  const el = embedTag(path);
  if (!el) return Promise.resolve(path);
  if (el.dataset.k === 'raw') return Promise.resolve(assetURL(path));
  if (!pending.has(path)) {
    pending.set(path, (async () => {
      let u8 = await gunzip(tagBytes(el));
      if (el.dataset.k === 'gzs') u8 = unshuffle(u8);
      return finish(path, el, u8);
    })());
  }
  return pending.get(path);
}

export async function fetchJSON(path) { return (await fetch(await assetURLAsync(path))).json(); }
export async function fetchBuffer(path) { return (await fetch(await assetURLAsync(path))).arrayBuffer(); }

const gltfLoader = new GLTFLoader();
const gltfCache = new Map();
export function loadGLTF(path) {
  if (!gltfCache.has(path)) gltfCache.set(path, assetURLAsync(path).then((u) => gltfLoader.loadAsync(u)));
  return gltfCache.get(path);
}
// drop a parsed model so its meshes/textures can be reclaimed; it is parsed again when needed.
// (The file itself stays: in the single-file build its embed tag is gone once decoded, the blob is the only copy.)
export function forgetGLTF(path) { gltfCache.delete(path); }

const texLoader = new THREE.TextureLoader();
const texCache = new Map();
export let maxAniso = 4;
export function setAniso(a) { maxAniso = a; }
export function loadTex(path, { srgb = true, repeat = 1 } = {}) {
  const key = path + srgb;
  if (texCache.has(key)) return texCache.get(key);
  const t = texLoader.load(assetURL(path));
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = maxAniso;
  t.repeat.set(repeat, repeat);
  texCache.set(key, t);
  return t;
}

// PBR set from Poly Haven: <name>_diff.jpg, _nor.jpg, _arm.jpg (AO/Rough/Metal)
export function pbrMaterial(name, opts = {}) {
  const base = `assets/tex/${name}`;
  const m = new THREE.MeshStandardMaterial({
    map: loadTex(`${base}_diff.jpg`),
    roughness: 1, metalness: 0,
    ...opts.mat,
  });
  if (opts.normal !== false) { m.normalMap = loadTex(`${base}_nor.jpg`, { srgb: false }); m.normalScale.setScalar(opts.normalScale ?? 1); }
  if (opts.arm !== false) { const arm = loadTex(`${base}_arm.jpg`, { srgb: false }); m.roughnessMap = arm; m.aoMap = opts.ao ? arm : null; }
  if (opts.color) m.color.set(opts.color);
  return m;
}

export async function loadHDR(path) {
  return new RGBELoader().loadAsync(await assetURLAsync(path));
}
