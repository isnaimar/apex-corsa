// Procedural facades for the big city boxes (glass towers, plain office blocks). The Sketchfab towers carry one
// photo stretched over 100+ m, which reads as "a picture glued on a box" at street level. This material draws
// real-scale storeys and windows from world position (sharp at any distance, no texture memory): recessed glass with
// reflections, frames with contact shading, floor slabs, storefronts on the ground floor and random lit windows at night.
// Works with InstancedMesh (each instance gets its own palette / window rhythm).
import * as THREE from 'three';

export const FACADE_STYLE = {
  // glass curtain walls
  b_singapore: 'glass', b_ny: 'glass', b_atlanta: 'glass', tower_a: 'glass', tower_b: 'glass',
  // plain office / apartment blocks
  b_jp_apts: 'office', b_nyc_dwell: 'office', b_brooklyn: 'office', b_jp_bld: 'office',
};

const cache = new Map();
export const FACADE_OPTS = { simple: false }; // safe mode (phones that lost the GPU): flat colour, no custom shader
export function facadeMaterial(style, night, merged = false) {
  const key = style + (night ? ':n' : ':d') + (merged ? ':m' : '') + (FACADE_OPTS.simple ? ':s' : '');
  if (cache.has(key)) return cache.get(key);
  if (FACADE_OPTS.simple) {
    const m = new THREE.MeshStandardMaterial({ color: style === 'glass' ? 0x6f7d8c : 0xb3aa9c, roughness: style === 'glass' ? 0.35 : 0.85, metalness: style === 'glass' ? 0.4 : 0 });
    m.userData.keep = true;
    cache.set(key, m); return m;
  }
  const glass = style === 'glass';
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0.0, envMapIntensity: 1.0 });
  m.name = 'FACADE_' + style;
  m.userData.keep = true;
  m.customProgramCacheKey = () => key;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = { value: night ? 1 : 0 };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${merged ? 'attribute float aSeed;\n' : ''}varying vec3 vWP; varying vec3 vWN; varying float vSeed;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 fwp = vec4(transformed, 1.0); vec3 fwn = objectNormal;
        ${merged
          ? 'vSeed = aSeed;'
          : `#ifdef USE_INSTANCING
          fwp = instanceMatrix * fwp; fwn = mat3(instanceMatrix) * fwn;
          vSeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
        #else
          vSeed = fract(sin(dot(modelMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
        #endif`}
        fwp = modelMatrix * fwp; vWP = fwp.xyz; vWN = normalize(mat3(modelMatrix) * fwn);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWP; varying vec3 vWN; varying float vSeed; uniform float uNight;
        float fh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        vec3 pal(float s, vec3 a, vec3 b, vec3 c) { return s < 0.34 ? a : s < 0.67 ? b : c; }
        float fWin; vec3 fLit;`)
      .replace('#include <map_fragment>', `
        {
          vec3 n = normalize(vWN); fWin = 0.0; fLit = vec3(0.0);
          float s = vSeed;
          ${glass
            ? `vec3 wall = pal(s, vec3(0.36,0.39,0.43), vec3(0.62,0.63,0.62), vec3(0.20,0.22,0.25));
               vec3 gl = pal(fract(s * 7.1), vec3(0.10,0.17,0.24), vec3(0.08,0.12,0.13), vec3(0.16,0.20,0.26));
               float colW = mix(1.5, 2.2, fract(s * 3.7)), flH = 3.6; vec2 wmin = vec2(0.06, 0.20), wmax = vec2(0.94, 0.94);`
            : `vec3 wall = pal(s, vec3(0.70,0.66,0.58), vec3(0.55,0.53,0.50), vec3(0.78,0.76,0.72));
               vec3 gl = pal(fract(s * 7.1), vec3(0.10,0.13,0.16), vec3(0.14,0.15,0.17), vec3(0.09,0.11,0.12));
               float colW = mix(2.6, 3.4, fract(s * 3.7)), flH = 3.3; vec2 wmin = vec2(0.22, 0.28), wmax = vec2(0.78, 0.86);`}
          // derivatives are taken outside any branch (fwidth in non-uniform control flow is undefined on phone GPUs)
          float u = abs(n.x) > abs(n.z) ? vWP.z * sign(n.x) : -vWP.x * sign(n.z);
          float v = vWP.y - 0.2;
          bool ground = v < 4.4;
          vec2 cell = ground ? vec2(u / (colW * 2.0), 0.0) : vec2(u / colW, (v - 4.4) / flH);
          vec2 aa = max(fwidth(cell), vec2(1e-4));
          if (abs(n.y) < 0.55) {
            vec2 id = floor(cell), f = fract(cell);
            vec2 lo = ground ? vec2(0.05, 0.0) : wmin, hi = ground ? vec2(0.95, 1.0) : wmax;
            vec2 inW = smoothstep(lo - aa, lo + aa, f) * (1.0 - smoothstep(hi - aa, hi + aa, f));
            float w = inW.x * (ground ? smoothstep(0.35, 0.45, v) * (1.0 - smoothstep(3.3, 3.45, v)) : inW.y);
            // far away the pattern is smaller than a pixel: fade to the average
            float far = smoothstep(0.35, 0.9, max(aa.x, aa.y));
            float avgW = (hi.x - lo.x) * (ground ? 0.7 : (hi.y - lo.y));
            w = mix(w, avgW, far);
            // contact shading around the opening (recess) + slab line
            vec2 d = min(f - lo, hi - f);
            float rim = (1.0 - w) * (1.0 - smoothstep(0.0, 0.10, min(abs(d.x), ground ? 1.0 : abs(d.y)))) * (1.0 - far);
            float slab = ground ? 0.0 : (1.0 - smoothstep(0.0, 0.035 + aa.y, f.y)) * (1.0 - far);
            vec3 wc = wall * (1.0 - 0.35 * rim) * (1.0 - 0.25 * slab) * (0.92 + 0.08 * fh(id + 3.1));
            // glass: slightly different shade per pane, interior hint (blinds) on the lower half
            float pane = fh(id + floor(s * 100.0));
            vec3 gc = gl * (0.8 + 0.4 * pane) + vec3(0.03) * step(f.y, 0.45) * (1.0 - far);
            if (ground) gc = vec3(0.10, 0.11, 0.12);
            diffuseColor.rgb = mix(wc, gc, w);
            fWin = w;
            if (uNight > 0.5) {
              float on = step(ground ? 0.25 : 0.62, pane);
              vec3 warm = mix(vec3(1.0, 0.78, 0.45), vec3(0.75, 0.85, 1.0), step(0.85, fh(id + 7.7)));
              fLit = warm * on * w * (ground ? 1.6 : 1.1) * mix(1.0, 0.45, far);
            }
          } else {
            diffuseColor.rgb = n.y > 0.0 ? vec3(0.30, 0.31, 0.32) : wall * 0.5; // roofs / soffits
          }
        }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, 0.06, fWin);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = mix(metalness, 0.65, fWin);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += fLit;');
  };
  cache.set(key, m);
  return m;
}
