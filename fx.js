// Skid marks (ring buffer, 1 draw call) and tyre smoke (instanced billboards, 1 draw call).
import * as THREE from 'three';

export class Skids {
  constructor(scene, max = 1600) {
    this.max = max; this.n = 0;
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(max * 4 * 3); this.alpha = new Float32Array(max * 4);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    const idx = new Uint32Array(max * 6);
    for (let i = 0; i < max; i++) idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      vertexShader: 'attribute float alpha; varying float vA; void main(){ vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'varying float vA; void main(){ gl_FragColor = vec4(0.02,0.02,0.02, vA*0.55); }',
    });
    this.mesh = new THREE.Mesh(g, m); this.mesh.frustumCulled = false; scene.add(this.mesh);
    this.last = new Map();
  }
  // key: unique per wheel; p: world pos; right: lateral unit (x,z); on: emitting
  add(key, x, y, z, rx, rz, intensity) {
    const prev = this.last.get(key);
    if (intensity <= 0.05) { this.last.delete(key); return; }
    if (!prev) { this.last.set(key, { x, y, z, rx, rz }); return; }
    if ((x - prev.x) ** 2 + (z - prev.z) ** 2 < 0.25) return;
    const i = this.n % this.max, w = 0.12;
    const p = this.pos, o = i * 12;
    p[o] = prev.x - prev.rx * w; p[o + 1] = prev.y + 0.025; p[o + 2] = prev.z - prev.rz * w;
    p[o + 3] = prev.x + prev.rx * w; p[o + 4] = prev.y + 0.025; p[o + 5] = prev.z + prev.rz * w;
    p[o + 6] = x - rx * w; p[o + 7] = y + 0.025; p[o + 8] = z - rz * w;
    p[o + 9] = x + rx * w; p[o + 10] = y + 0.025; p[o + 11] = z + rz * w;
    const a = Math.min(1, intensity);
    this.alpha.fill(a, i * 4, i * 4 + 4);
    this.n++;
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.geometry.attributes.alpha.needsUpdate = true;
    this.last.set(key, { x, y, z, rx, rz });
  }
  clear() { this.alpha.fill(0); this.mesh.geometry.attributes.alpha.needsUpdate = true; this.last.clear(); }
  dispose() { this.mesh.parent?.remove(this.mesh); this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}

export class Smoke {
  constructor(scene, max = 120) {
    this.max = max; this.parts = [];
    const cv = document.createElement('canvas'); cv.width = cv.height = 64; const g = cv.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 2, 32, 32, 32); gr.addColorStop(0, 'rgba(235,235,235,0.9)'); gr.addColorStop(1, 'rgba(235,235,235,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(cv);
    const geo = new THREE.PlaneGeometry(1, 1);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { map: { value: tex }, tint: { value: new THREE.Color(1, 1, 1) } },
      vertexShader: `attribute float aAlpha; varying vec2 vUv; varying float vA;
        void main(){ vUv = uv; vA = aAlpha;
          vec4 mv = modelViewMatrix * instanceMatrix * vec4(0.,0.,0.,1.);
          float s = length(instanceMatrix[0].xyz);
          mv.xy += position.xy * s; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D map; uniform vec3 tint; varying vec2 vUv; varying float vA;
        void main(){ vec4 c = texture2D(map, vUv); gl_FragColor = vec4(tint * c.rgb, c.a * vA); }`,
    });
    this.alpha = new Float32Array(max);
    geo.setAttribute('aAlpha', new THREE.InstancedBufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.mesh = new THREE.InstancedMesh(geo, mat, max); this.mesh.frustumCulled = false; this.mesh.count = 0;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.mesh);
    this.m4 = new THREE.Matrix4();
    for (let i = 0; i < max; i++) this.parts.push({ life: 0 });
    this.k = 0;
  }
  setTint(c) { this.mesh.material.uniforms.tint.value.set(c); }
  emit(x, y, z, vx, vz, strength) {
    const p = this.parts[this.k++ % this.max];
    p.x = x; p.y = y + 0.3; p.z = z; p.vx = vx * 0.3 + (Math.random() - 0.5) * 1.5; p.vy = 0.8 + Math.random(); p.vz = vz * 0.3 + (Math.random() - 0.5) * 1.5;
    p.life = 1; p.max = 1.6 + Math.random(); p.size = 0.8; p.a = Math.min(1, strength) * 0.5;
  }
  update(dt) {
    let n = 0;
    for (const p of this.parts) {
      if (p.life <= 0) continue;
      p.life -= dt / p.max;
      if (p.life <= 0) continue;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.vx *= 0.97; p.vz *= 0.97; p.vy *= 0.98;
      p.size += dt * 3.2;
      this.m4.makeScale(p.size, p.size, p.size); this.m4.setPosition(p.x, p.y, p.z);
      this.mesh.setMatrixAt(n, this.m4); this.alpha[n] = p.a * p.life; n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true; this.mesh.geometry.attributes.aAlpha.needsUpdate = true;
  }
  dispose() {
    this.mesh.parent?.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.uniforms.map.value.dispose();
    this.mesh.material.dispose();
  }
}

// Sparks: additive point sprites for wall scrapes / crashes (1 draw call, CPU-updated ring buffer).
export class Sparks {
  constructor(scene, max = 96) {
    this.max = max; this.k = 0;
    this.pos = new Float32Array(max * 3); this.vel = new Float32Array(max * 3); this.life = new Float32Array(max);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('life', new THREE.BufferAttribute(this.life, 1).setUsage(THREE.DynamicDrawUsage));
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { pr: { value: 1 } },
      vertexShader: `attribute float life; uniform float pr; varying float vL;
        void main(){ vL = life; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
          gl_PointSize = life > 0.0 ? clamp(46.0 * pr / max(-mv.z, 0.5), 2.2 * pr, 10.0 * pr) : 0.0; }`,
      // note: smoothstep must have edge0 < edge1 (reversed edges are undefined behaviour in GLSL)
      fragmentShader: `varying float vL; void main(){ vec2 c = gl_PointCoord - 0.5; float d = length(c); if (d > 0.5 || vL <= 0.0) discard;
          float a = (1.0 - smoothstep(0.0, 0.5, d)) * min(1.0, vL * 2.5); gl_FragColor = vec4(1.0, 0.55 + 0.35 * vL, 0.15 + 0.45 * vL, a); }`,
    });
    this.mesh = new THREE.Points(g, m); this.mesh.frustumCulled = false; scene.add(this.mesh);
  }
  // (dx, dz): unit direction the sparks fly along (e.g. the car's travel direction); n particles
  burst(x, y, z, dx, dz, n = 10, spd = 9) {
    for (let i = 0; i < n; i++) {
      const j = this.k++ % this.max, o = j * 3, f = spd * (0.35 + Math.random());
      this.pos[o] = x + (Math.random() - 0.5) * 0.3; this.pos[o + 1] = y + 0.15 + Math.random() * 0.3; this.pos[o + 2] = z + (Math.random() - 0.5) * 0.3;
      this.vel[o] = dx * f + (Math.random() - 0.5) * 4; this.vel[o + 1] = 1.5 + Math.random() * 4; this.vel[o + 2] = dz * f + (Math.random() - 0.5) * 4;
      this.life[j] = 0.7 + Math.random() * 0.3;
    }
  }
  update(dt, pr = 1) {
    this.mesh.material.uniforms.pr.value = pr;
    let any = false;
    for (let j = 0; j < this.max; j++) {
      if (this.life[j] <= 0) continue;
      any = true; const o = j * 3;
      this.life[j] -= dt * 2.1;
      this.vel[o + 1] -= 16 * dt;
      this.pos[o] += this.vel[o] * dt; this.pos[o + 1] += this.vel[o + 1] * dt; this.pos[o + 2] += this.vel[o + 2] * dt;
      if (this.life[j] <= 0) this.life[j] = 0;
    }
    if (any || this._dirty) { this.mesh.geometry.attributes.position.needsUpdate = true; this.mesh.geometry.attributes.life.needsUpdate = true; }
    this._dirty = any; // one more upload after the last spark died so it disappears
  }
  dispose() { this.mesh.parent?.remove(this.mesh); this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}

// Rain: streaks wrapped around the camera, animated entirely in the vertex shader (1 draw call, no per-frame CPU work
// except two uniforms). Streaks lean against the direction of travel, so speed is visible in the rain.
export class Rain {
  constructor(scene, n = 1500) {
    const A = 44, H = 26;
    const pos = new Float32Array(n * 2 * 3), tip = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const x = Math.random() * A, y = Math.random() * H, z = Math.random() * A;
      for (let k = 0; k < 2; k++) { const o = (i * 2 + k) * 3; pos[o] = x; pos[o + 1] = y; pos[o + 2] = z; tip[i * 2 + k] = k; }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('tip', new THREE.BufferAttribute(tip, 1));
    this.u = { cam: { value: new THREE.Vector3() }, cvel: { value: new THREE.Vector3() }, t: { value: 0 } };
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: false, uniforms: this.u,
      vertexShader: `uniform vec3 cam; uniform vec3 cvel; uniform float t; attribute float tip; varying float vA;
        const float A = ${A.toFixed(1)}; const float H = ${H.toFixed(1)}; const float FALL = 17.0;
        void main(){
          vec3 p = position;
          p.y = mod(p.y - t * FALL, H);
          p.x = mod(p.x - cam.x, A) + cam.x - A * 0.5;
          p.z = mod(p.z - cam.z, A) + cam.z - A * 0.5;
          p.y += cam.y - 5.0;
          vec3 rel = vec3(-cvel.x, -FALL, -cvel.z);           // drop velocity as seen from the moving camera
          float sp = length(rel);
          p -= (rel / sp) * tip * clamp(sp * 0.03, 0.55, 2.2);  // the tail trails upwind
          vA = mix(0.5, 0.0, tip);
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: 'varying float vA; void main(){ gl_FragColor = vec4(0.82, 0.87, 0.95, vA); }',
    });
    this.mesh = new THREE.LineSegments(g, m); this.mesh.frustumCulled = false; this.mesh.renderOrder = 5; scene.add(this.mesh);
  }
  update(dt, camPos, vx, vz) {
    this.u.t.value += dt; this.u.cam.value.copy(camPos); this.u.cvel.value.set(vx, 0, vz);
  }
  dispose() { this.mesh.parent?.remove(this.mesh); this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}
