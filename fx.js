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
