/**
 * Ridgerunners client — visual effects.
 *
 * A pooled GPU particle system (additive "glow" and alpha-blended "smoke"
 * layers), projectile visuals, explosions with light flashes and shockwaves,
 * scorch decals, lance and mender beams, jet flames, ski spray and weather.
 */
import * as THREE from 'three';
import { glowTexture, smokeTexture } from './models.js';

const VERT = `
attribute float size;
attribute float alpha;
attribute vec3 pcolor;
varying float vAlpha;
varying vec3 vColor;
uniform float scale;
void main() {
  vAlpha = alpha;
  vColor = pcolor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = size * scale / max(0.1, -mv.z);
  gl_Position = projectionMatrix * mv;
}`;
const FRAG = `
uniform sampler2D map;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec4 t = texture2D(map, gl_PointCoord);
  gl_FragColor = vec4(vColor * t.rgb, t.a * vAlpha);
  if (gl_FragColor.a < 0.004) discard;
}`;

class ParticleLayer {
  constructor(scene, max, texture, blending) {
    this.max = max;
    this.count = 0;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    // simulation data
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.s0 = new Float32Array(max);
    this.s1 = new Float32Array(max);
    this.a0 = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.c0 = new Float32Array(max * 3);
    this.c1 = new Float32Array(max * 3);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('pcolor', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    this.geo = geo;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: texture }, scale: { value: 600 } },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      blending,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = blending === THREE.AdditiveBlending ? 3 : 2;
    scene.add(this.points);
  }

  emit(x, y, z, vx, vy, vz, life, s0, s1, a0, c0, c1, grav = 0, drag = 0) {
    let i;
    if (this.count < this.max) i = this.count++;
    else i = Math.floor(Math.random() * this.max);
    const i3 = i * 3;
    this.pos[i3] = x; this.pos[i3 + 1] = y; this.pos[i3 + 2] = z;
    this.vel[i3] = vx; this.vel[i3 + 1] = vy; this.vel[i3 + 2] = vz;
    this.life[i] = 0;
    this.maxLife[i] = life;
    this.s0[i] = s0;
    this.s1[i] = s1;
    this.a0[i] = a0;
    this.grav[i] = grav;
    this.drag[i] = drag;
    this.c0[i3] = c0.r; this.c0[i3 + 1] = c0.g; this.c0[i3 + 2] = c0.b;
    const e = c1 || c0;
    this.c1[i3] = e.r; this.c1[i3 + 1] = e.g; this.c1[i3 + 2] = e.b;
    this.size[i] = s0;
    this.alpha[i] = a0;
    this.col[i3] = c0.r; this.col[i3 + 1] = c0.g; this.col[i3 + 2] = c0.b;
  }

  update(dt) {
    let n = this.count;
    for (let i = 0; i < n; i++) {
      this.life[i] += dt;
      if (this.life[i] >= this.maxLife[i]) {
        // swap-remove
        n--;
        this.copy(n, i);
        i--;
        continue;
      }
      const i3 = i * 3;
      const d = 1 - this.drag[i] * dt;
      this.vel[i3] *= d;
      this.vel[i3 + 1] = this.vel[i3 + 1] * d - this.grav[i] * dt;
      this.vel[i3 + 2] *= d;
      this.pos[i3] += this.vel[i3] * dt;
      this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
      this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
      const t = this.life[i] / this.maxLife[i];
      this.size[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * t;
      this.alpha[i] = this.a0[i] * (1 - t) * Math.min(1, this.life[i] * 20);
      this.col[i3] = this.c0[i3] + (this.c1[i3] - this.c0[i3]) * t;
      this.col[i3 + 1] = this.c0[i3 + 1] + (this.c1[i3 + 1] - this.c0[i3 + 1]) * t;
      this.col[i3 + 2] = this.c0[i3 + 2] + (this.c1[i3 + 2] - this.c0[i3 + 2]) * t;
    }
    this.count = n;
    this.geo.setDrawRange(0, n);
    const a = this.geo.attributes;
    a.position.needsUpdate = a.pcolor.needsUpdate = a.size.needsUpdate = a.alpha.needsUpdate = true;
  }

  copy(from, to) {
    const f3 = from * 3, t3 = to * 3;
    for (let k = 0; k < 3; k++) {
      this.pos[t3 + k] = this.pos[f3 + k];
      this.vel[t3 + k] = this.vel[f3 + k];
      this.col[t3 + k] = this.col[f3 + k];
      this.c0[t3 + k] = this.c0[f3 + k];
      this.c1[t3 + k] = this.c1[f3 + k];
    }
    this.life[to] = this.life[from];
    this.maxLife[to] = this.maxLife[from];
    this.s0[to] = this.s0[from];
    this.s1[to] = this.s1[from];
    this.a0[to] = this.a0[from];
    this.grav[to] = this.grav[from];
    this.drag[to] = this.drag[from];
    this.size[to] = this.size[from];
    this.alpha[to] = this.alpha[from];
  }
}

const C = (hex) => new THREE.Color(hex);
const weaponDef = (wid) => window.RR.projectile.weaponDef(wid);
const WHITE = C(0xffffff);

export class FX {
  constructor(scene, quality) {
    this.scene = scene;
    this.quality = quality;
    const mul = quality === 'low' ? 0.4 : quality === 'medium' ? 0.7 : 1;
    this.mul = mul;
    this.glowTex = glowTexture();
    this.smokeTex = smokeTexture();
    this.glow = new ParticleLayer(scene, Math.floor(6000 * mul), this.glowTex, THREE.AdditiveBlending);
    this.smoke = new ParticleLayer(scene, Math.floor(3000 * mul), this.smokeTex, THREE.NormalBlending);
    this.flashes = [];
    this.lights = [];
    for (let i = 0; i < 6; i++) {
      const l = new THREE.PointLight(0xffaa66, 0, 40, 2);
      l.userData.t = 0;
      scene.add(l);
      this.lights.push(l);
    }
    this.beams = [];
    this.rings = [];
    this.decals = [];
    this.decalMat = new THREE.MeshBasicMaterial({ map: this.makeScorch(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, opacity: 0.85 });
    this.ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    this.ringGeo = new THREE.RingGeometry(0.85, 1, 48);
    this.ringGeo.rotateX(-Math.PI / 2);
    this.flashMat = new THREE.SpriteMaterial({ map: this.glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
    this.projMeshes = new Map();
    this.weather = null;
    this.shake = 0;
  }

  makeScorch() {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grd = g.createRadialGradient(64, 64, 4, 64, 64, 64);
    grd.addColorStop(0, 'rgba(10,8,6,.95)');
    grd.addColorStop(0.5, 'rgba(25,20,15,.6)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 40; i++) {
      g.strokeStyle = 'rgba(0,0,0,.3)';
      g.beginPath();
      const a = Math.random() * Math.PI * 2;
      g.moveTo(64, 64);
      g.lineTo(64 + Math.cos(a) * (30 + Math.random() * 30), 64 + Math.sin(a) * (30 + Math.random() * 30));
      g.stroke();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  setScale(px) {
    this.glow.mat.uniforms.scale.value = px;
    this.smoke.mat.uniforms.scale.value = px;
    if (this.weather) this.weather.mat.uniforms.scale.value = px;
  }

  // ------------------------------------------------------------ emitters
  spark(x, y, z, color, n = 8, speed = 8, life = 0.5) {
    const c = C(color);
    for (let i = 0; i < n * this.mul; i++) {
      this.glow.emit(x, y, z, (Math.random() - 0.5) * speed, Math.random() * speed * 0.8, (Math.random() - 0.5) * speed, life * (0.5 + Math.random()), 0.25, 0.05, 1, c, null, 12, 1);
    }
  }

  muzzleFlash(pos, color, size = 0.6) {
    const c = C(color);
    this.glow.emit(pos.x, pos.y, pos.z, 0, 0, 0, 0.06, size, size * 1.5, 1, c, WHITE);
  }

  jet(pos, vel, strong = 1) {
    const hot = C(0xbfe6ff);
    const warm = C(0xff8a30);
    const n = Math.max(1, Math.round(2 * this.mul));
    for (let i = 0; i < n; i++) {
      this.glow.emit(
        pos.x + (Math.random() - 0.5) * 0.08, pos.y, pos.z + (Math.random() - 0.5) * 0.08,
        vel.x * 0.6 + (Math.random() - 0.5) * 1.5, vel.y * 0.6 - 9 - Math.random() * 4, vel.z * 0.6 + (Math.random() - 0.5) * 1.5,
        0.16 + Math.random() * 0.08, 0.32 * strong, 0.08, 0.9, hot, warm, 0, 2,
      );
    }
    if (Math.random() < 0.3 * this.mul) {
      this.smoke.emit(pos.x, pos.y - 0.3, pos.z, vel.x * 0.3, vel.y * 0.3 - 3, vel.z * 0.3, 0.8, 0.4, 1.6, 0.18, C(0xcccccc), C(0x888888), -0.5, 1.5);
    }
  }

  skiSpray(pos, vel, color) {
    if (Math.random() > 0.6 * this.mul) return;
    const c = C(color);
    const sp = Math.hypot(vel.x, vel.z);
    this.smoke.emit(
      pos.x + (Math.random() - 0.5) * 0.6, pos.y + 0.05, pos.z + (Math.random() - 0.5) * 0.6,
      -vel.x * 0.15 + (Math.random() - 0.5) * 2, 1 + Math.random() * 2 + sp * 0.04, -vel.z * 0.15 + (Math.random() - 0.5) * 2,
      0.7, 0.3, 1.4, 0.45, c, c, 3, 2,
    );
  }

  dust(pos, color, n = 6) {
    const c = C(color);
    for (let i = 0; i < n * this.mul; i++) {
      this.smoke.emit(pos.x, pos.y + 0.1, pos.z, (Math.random() - 0.5) * 5, Math.random() * 2, (Math.random() - 0.5) * 5, 0.9, 0.4, 1.8, 0.4, c, c, 1, 2);
    }
  }

  trail(wid, x, y, z) {
    switch (wid) {
      case 'ripper':
        this.glow.emit(x, y, z, 0, 0, 0, 0.25, 0.35, 0.05, 0.6, C(0x9fdcff), C(0x3060ff));
        break;
      case 'plasma':
        this.glow.emit(x + (Math.random() - 0.5) * 0.2, y + (Math.random() - 0.5) * 0.2, z + (Math.random() - 0.5) * 0.2, 0, 0.5, 0, 0.3, 0.7, 0.1, 0.8, C(0xffb040), C(0xff3000));
        break;
      case 'mortar':
        this.glow.emit(x, y, z, 0, 0, 0, 0.4, 0.6, 0.1, 0.7, C(0x6affd4), C(0x206040));
        if (Math.random() < 0.5) this.smoke.emit(x, y, z, 0, 0.5, 0, 1.2, 0.4, 1.4, 0.25, C(0x99aaa0), null, -0.3, 0.5);
        break;
      case 'lobber':
      case 'grenade':
        if (Math.random() < 0.6) this.smoke.emit(x, y, z, 0, 0.4, 0, 0.9, 0.2, 0.9, 0.3, C(0xbbbbbb), null, -0.2, 0.5);
        break;
      case 'blaster':
        this.glow.emit(x, y, z, 0, 0, 0, 0.12, 0.3, 0.05, 0.7, C(0xff6af0));
        break;
      case 'turret':
      case 'sentry':
        this.glow.emit(x, y, z, 0, 0, 0, 0.18, 0.4, 0.05, 0.7, C(0xd0e8ff), C(0x4080ff));
        break;
      case 'flamer':
        this.glow.emit(x + (Math.random() - 0.5) * 0.4, y + (Math.random() - 0.5) * 0.4, z + (Math.random() - 0.5) * 0.4, 0, 1.5, 0, 0.35, 0.4, 1.4, 0.8, C(0xffd060), C(0xff3000), -2, 1);
        if (Math.random() < 0.3) this.smoke.emit(x, y, z, 0, 1.2, 0, 0.8, 0.4, 1.2, 0.2, C(0x404040), null, -0.5, 0.5);
        break;
      case 'seeker':
      case 'nest':
      case 'breacher':
        this.glow.emit(x, y, z, 0, 0, 0, 0.2, 0.5, 0.1, 0.9, C(0xffe0a0), C(0xff6000));
        if (Math.random() < 0.8) this.smoke.emit(x, y, z, (Math.random() - 0.5) * 0.3, 0.3, (Math.random() - 0.5) * 0.3, 1.4, 0.25, 1.1, 0.35, C(0xb0b0b0), null, -0.2, 0.6);
        break;
      case 'needle':
        this.glow.emit(x, y, z, 0, 0, 0, 0.3, 0.18, 0.02, 0.9, C(0xccf6ff), C(0x40a0ff));
        break;
      case 'static':
      case 'empgren':
        this.glow.emit(x + (Math.random() - 0.5) * 0.5, y + (Math.random() - 0.5) * 0.5, z + (Math.random() - 0.5) * 0.5, 0, 0, 0, 0.12, 0.35, 0.05, 1, C(0xb0e0ff), C(0x3060ff));
        break;
      case 'sunhammer':
        this.glow.emit(x + (Math.random() - 0.5) * 0.8, y + (Math.random() - 0.5) * 0.8, z + (Math.random() - 0.5) * 0.8, 0, 0.5, 0, 0.5, 1.6, 0.3, 0.8, C(0xfff4c0), C(0xff8a20));
        break;
      case 'flare':
        this.glow.emit(x, y, z, (Math.random() - 0.5) * 3, Math.random() * 3, (Math.random() - 0.5) * 3, 0.4, 0.4, 0.05, 1, C(0xfff0c0), C(0xff6020), 8);
        if (Math.random() < 0.4) this.smoke.emit(x, y, z, 0, 1, 0, 1.6, 0.3, 1.5, 0.3, C(0xdddddd), null, -0.4, 0.5);
        break;
      case 'hailstorm':
      case 'bomblet':
      case 'concussion':
      case 'incendiary':
      case 'smoke':
        if (Math.random() < 0.6) this.smoke.emit(x, y, z, 0, 0.4, 0, 0.9, 0.2, 0.9, 0.3, C(0xbbbbbb), null, -0.2, 0.5);
        break;
      case 'vbolt':
        this.glow.emit(x, y, z, 0, 0, 0, 0.15, 0.4, 0.05, 0.8, C(0x7affd0));
        break;
      case 'vshell':
      case 'vbomb':
        if (Math.random() < 0.7) this.smoke.emit(x, y, z, 0, 0.3, 0, 1, 0.3, 1.2, 0.3, C(0xaaaaaa), null, -0.2, 0.5);
        break;
      default: {
        const w = weaponDef(wid);
        if (w && w.color && w.kind !== 'mine' && Math.random() < 0.6) this.glow.emit(x, y, z, 0, 0, 0, 0.15, 0.3, 0.05, 0.7, C(w.color));
        break;
      }
    }
  }

  /**
   * Explosion. size ~ blast radius in metres.
   */
  explosion(x, y, z, wid, normal, onGround) {
    const cfg = {
      ripper: { r: 7.5, core: 0x9fdcff, fire: 0x4aa8ff, smoke: 0x9aa4b0 },
      lobber: { r: 7.5, core: 0xfff0a0, fire: 0xff9a30, smoke: 0x777060 },
      grenade: { r: 7, core: 0xfff0a0, fire: 0xff9a30, smoke: 0x777060 },
      plasma: { r: 4.5, core: 0xffd080, fire: 0xff5a10, smoke: 0x605040 },
      mortar: { r: 15, core: 0xd0fff0, fire: 0x30ffb0, smoke: 0x607068 },
      turret: { r: 4, core: 0xe0f0ff, fire: 0x60a0ff, smoke: 0x808890 },
      mine: { r: 6, core: 0xffe080, fire: 0xffa020, smoke: 0x6a6050 },
      rotary: { r: 0.6, core: 0xffe08a, fire: 0xffa040, smoke: 0x888888 },
      blaster: { r: 0.8, core: 0xff9af8, fire: 0xff40e0, smoke: 0x886688 },
    }[wid] || this.explosionCfg(wid);
    const r = cfg.r;
    const m = this.mul;
    if (cfg.emp) {
      // static burst: blue shell and crackle, no fireball
      this.glow.emit(x, y, z, 0, 0, 0, 0.25, r * 0.5, r * 2.2, 0.9, C(0xc0e8ff), C(0x2050ff));
      for (let i = 0; i < 40 * m; i++) {
        const a = Math.random() * Math.PI * 2;
        const b = Math.random() * Math.PI - Math.PI / 2;
        const sp = r * (1 + Math.random());
        this.glow.emit(x, y, z, Math.cos(a) * Math.cos(b) * sp, Math.sin(b) * sp, Math.sin(a) * Math.cos(b) * sp, 0.4, 0.3, 0.05, 1, WHITE, C(0x3070ff), 0, 3);
      }
      this.ring(x, y + 0.2, z, r * 1.3, 0x6ab8ff);
      return;
    }
    if (cfg.puff) {
      for (let i = 0; i < 14 * m; i++) this.smoke.emit(x, y, z, (Math.random() - 0.5) * 4, Math.random() * 2, (Math.random() - 0.5) * 4, 2, 0.5, 2.5, 0.5, C(cfg.smoke), null, -0.3, 1);
      return;
    }
    if (r < 1.5) {
      // small bullet / bolt impact
      this.spark(x, y, z, cfg.fire, 5, 6, 0.3);
      this.glow.emit(x, y, z, 0, 0, 0, 0.08, 0.6, 1.0, 1, C(cfg.core));
      if (Math.random() < 0.5) this.smoke.emit(x, y, z, 0, 0.8, 0, 0.6, 0.2, 0.8, 0.3, C(cfg.smoke));
      return;
    }
    const core = C(cfg.core);
    const fire = C(cfg.fire);
    const smoke = C(cfg.smoke);
    // flash
    this.glow.emit(x, y, z, 0, 0, 0, 0.15, r * 0.8, r * 2.4, 1, core, fire);
    // fireball
    for (let i = 0; i < 26 * m; i++) {
      const a = Math.random() * Math.PI * 2;
      const b = Math.random() * Math.PI - Math.PI / 2;
      const s = (0.4 + Math.random()) * r * 1.6;
      this.glow.emit(x, y, z, Math.cos(a) * Math.cos(b) * s, Math.abs(Math.sin(b)) * s * 0.8 + 1, Math.sin(a) * Math.cos(b) * s, 0.35 + Math.random() * 0.3, r * 0.35, r * 0.12, 0.9, core, fire, 0, 5);
    }
    // sparks / debris
    for (let i = 0; i < 18 * m; i++) {
      const s = r * (1 + Math.random() * 2.5);
      this.glow.emit(x, y, z, (Math.random() - 0.5) * s, Math.random() * s, (Math.random() - 0.5) * s, 0.6 + Math.random() * 0.8, 0.18, 0.05, 1, WHITE, fire, 22, 0.5);
    }
    // smoke
    for (let i = 0; i < 12 * m; i++) {
      this.smoke.emit(x + (Math.random() - 0.5) * r * 0.5, y + Math.random() * r * 0.3, z + (Math.random() - 0.5) * r * 0.5,
        (Math.random() - 0.5) * r * 0.6, Math.random() * r * 0.4 + 1, (Math.random() - 0.5) * r * 0.6,
        1.8 + Math.random() * 1.5, r * 0.3, r * 0.9, 0.5, smoke, C(0x404040), -0.6, 1.2);
    }
    // dirt kicked up on ground hits
    if (onGround) {
      for (let i = 0; i < 10 * m; i++) {
        this.smoke.emit(x, y, z, (Math.random() - 0.5) * r * 1.5, Math.random() * r * 1.6, (Math.random() - 0.5) * r * 1.5, 1.0, 0.3, 0.8, 0.7, C(0x5a4a3a), null, 20, 0.6);
      }
      this.ring(x, y + 0.2, z, r * 1.4, cfg.fire);
      this.scorch(x, y, z, normal, r * 0.55);
    }
    // light
    const l = this.lights.find((q) => q.userData.t <= 0) || this.lights[0];
    l.position.set(x, y + 1, z);
    l.color.set(cfg.fire);
    l.distance = r * 6;
    l.userData.t = 0.25;
    l.userData.peak = (3 + r * 0.6) * 60;
    l.intensity = l.userData.peak;
  }

  /** Explosion colours / size for weapons without a hand-tuned entry. */
  explosionCfg(wid) {
    const w = weaponDef(wid) || {};
    if (w.emp) return { r: w.radius || 6, emp: true };
    if (w.field && w.field.kind === 'smoke') return { r: 1, puff: true, smoke: 0xb0b0b0 };
    if (w.decoy) return { r: 1, puff: true, smoke: 0xdddddd };
    const col = C(w.color || 0xffa040);
    const core = col.clone().lerp(WHITE, 0.6).getHex();
    return { r: w.radius || 0.8, core, fire: col.getHex(), smoke: w.burn ? 0x504030 : 0x7a7570 };
  }

  /** Jagged lightning through a list of points [[x,y,z],...]. */
  arc(points, color = 0x9ad8ff) {
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      const seg = [];
      const n = 8;
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const j = k === 0 || k === n ? 0 : 0.6;
        seg.push(new THREE.Vector3(a[0] + (b[0] - a[0]) * t + (Math.random() - 0.5) * j, a[1] + (b[1] - a[1]) * t + (Math.random() - 0.5) * j, a[2] + (b[2] - a[2]) * t + (Math.random() - 0.5) * j));
      }
      for (let k = 0; k < n; k++) this.beam(seg[k], seg[k + 1], color, 0.035, 0.22);
      this.spark(b[0], b[1], b[2], color, 8, 6, 0.35);
    }
  }

  /** Continuous siphon stream (called each frame while active). */
  stream(a, b, color = 0xc27aff) {
    const c = C(color);
    const d = new THREE.Vector3().subVectors(b, a);
    const n = Math.max(3, Math.floor(d.length() * 1.5));
    const t = performance.now() / 1000;
    for (let i = 0; i < n * this.mul; i++) {
      const k = Math.random();
      const w = Math.sin(k * 14 - t * 20) * 0.12;
      this.glow.emit(a.x + d.x * k + w, a.y + d.y * k + w, a.z + d.z * k, -d.x * 0.3, -d.y * 0.3, -d.z * 0.3, 0.1, 0.22, 0.05, 0.9, c);
    }
  }

  /** Translucent dome bubble. Returns a handle for removal. */
  dome(x, y, z, r, color) {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, 32, 20), mat);
    mesh.position.set(x, y, z);
    this.scene.add(mesh);
    const wire = new THREE.Mesh(new THREE.IcosahedronGeometry(r * 1.002, 2), new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.25, depthWrite: false }));
    mesh.add(wire);
    return { mesh, mat, wire };
  }

  removeMesh(mesh) {
    this.scene.remove(mesh);
    mesh.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
  }

  /** Emit one frame's worth of particles for a fire pool or smoke cloud. */
  fieldTick(f, dt) {
    const m = this.mul;
    if (f.kind === 'fire') {
      for (let i = 0; i < 6 * m; i++) {
        const a = Math.random() * Math.PI * 2;
        const rr = Math.sqrt(Math.random()) * f.r;
        const x = f.x + Math.cos(a) * rr;
        const z = f.z + Math.sin(a) * rr;
        this.glow.emit(x, f.ground(x, z) + 0.2, z, 0, 2 + Math.random() * 2, 0, 0.5 + Math.random() * 0.4, 0.6, 1.4, 0.8, C(0xffd060), C(0xff3000), -1, 0.5);
      }
      if (Math.random() < 0.4) this.smoke.emit(f.x + (Math.random() - 0.5) * f.r, f.y + 1.5, f.z + (Math.random() - 0.5) * f.r, 0, 2, 0, 2.5, 1, 3, 0.35, C(0x302820), null, -0.4, 0.4);
    } else if (f.kind === 'smoke') {
      const n = Math.random() < dt * 12 * m ? 2 : 0;
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const rr = Math.sqrt(Math.random()) * f.r * 0.8;
        this.smoke.emit(f.x + Math.cos(a) * rr, f.y + Math.random() * 3, f.z + Math.sin(a) * rr, (Math.random() - 0.5) * 0.6, 0.2, (Math.random() - 0.5) * 0.6, 4, f.r * 0.45, f.r * 0.7, 0.75, C(0xb8bcc0), C(0x9a9ea2), 0, 0.2);
      }
    }
  }

  /** Burning player. */
  burn(x, y, z) {
    for (let i = 0; i < 2 * this.mul; i++) {
      this.glow.emit(x + (Math.random() - 0.5) * 0.6, y + Math.random() * 1.6, z + (Math.random() - 0.5) * 0.6, 0, 2, 0, 0.35, 0.4, 0.9, 0.8, C(0xffc040), C(0xff3000), -1, 0.5);
    }
  }

  /** Static crackle on a player or device. */
  crackle(x, y, z, h = 1.8) {
    if (Math.random() < 0.5) this.spark(x + (Math.random() - 0.5) * 0.8, y + Math.random() * h, z + (Math.random() - 0.5) * 0.8, 0x8ac8ff, 2, 5, 0.25);
  }

  ring(x, y, z, radius, color) {
    const mat = this.ringMat.clone();
    mat.color.set(color);
    const mesh = new THREE.Mesh(this.ringGeo, mat);
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(0.5);
    this.scene.add(mesh);
    this.rings.push({ mesh, t: 0, max: 0.4, radius });
  }

  scorch(x, y, z, normal, size) {
    const geo = new THREE.PlaneGeometry(size * 2, size * 2);
    const mesh = new THREE.Mesh(geo, this.decalMat.clone());
    mesh.position.set(x, y + 0.05, z);
    const n = new THREE.Vector3(normal ? normal[0] : 0, normal ? normal[1] : 1, normal ? normal[2] : 0);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    mesh.rotateZ(Math.random() * Math.PI * 2);
    mesh.renderOrder = 1;
    this.scene.add(mesh);
    this.decals.push({ mesh, t: 0 });
    if (this.decals.length > 50) {
      const d = this.decals.shift();
      this.scene.remove(d.mesh);
      d.mesh.geometry.dispose();
      d.mesh.material.dispose();
    }
  }

  /** Lance beam: a bright line that fades out. */
  beam(a, b, color, width = 0.08, life = 0.4) {
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    const geo = new THREE.CylinderGeometry(width, width, len, 6, 1, true);
    geo.translate(0, len / 2, 0);
    geo.rotateX(Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(a);
    mesh.lookAt(b);
    this.scene.add(mesh);
    const core = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false }));
    core.scale.set(0.35, 0.35, 1);
    mesh.add(core);
    this.beams.push({ mesh, core, t: 0, life });
    // particles along the beam
    const c = C(color);
    const steps = Math.min(60, Math.floor(len / 3));
    for (let i = 0; i < steps * this.mul; i++) {
      const k = Math.random();
      this.glow.emit(a.x + dir.x * k, a.y + dir.y * k, a.z + dir.z * k, (Math.random() - 0.5) * 0.6, Math.random() * 0.6, (Math.random() - 0.5) * 0.6, 0.5, 0.25, 0.05, 0.7, c);
    }
  }

  // ---------------------------------------------------------- projectiles
  projectileMesh(wid, team) {
    const g = new THREE.Group();
    const addGlow = (color, size) => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      s.scale.setScalar(size);
      g.add(s);
      return s;
    };
    switch (wid) {
      case 'ripper': {
        const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.07, 18), new THREE.MeshStandardMaterial({ color: 0x9aa8b8, metalness: 0.9, roughness: 0.2, emissive: 0x3070ff, emissiveIntensity: 0.6 }));
        g.add(disc);
        g.userData.spin = disc;
        addGlow(0x9fdcff, 1.6);
        break;
      }
      case 'rotary': {
        const m = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 2.4), new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
        m.position.z = -1.2; // trails behind: lookAt() points +Z along the velocity
        g.add(m);
        g.userData.stretch = true;
        break;
      }
      case 'blaster':
        addGlow(0xff6af0, 0.9);
        addGlow(0xffffff, 0.35);
        break;
      case 'plasma':
        addGlow(0xff8a2a, 1.8);
        addGlow(0xffe0a0, 0.7);
        break;
      case 'turret':
        addGlow(0xa0c8ff, 1.3);
        addGlow(0xffffff, 0.5);
        break;
      case 'mortar': {
        g.add(new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), new THREE.MeshStandardMaterial({ color: 0x203028, emissive: 0x6affd4, emissiveIntensity: 1.5 })));
        addGlow(0x6affd4, 2.0);
        break;
      }
      case 'lobber':
      case 'grenade': {
        const m = new THREE.Mesh(new THREE.SphereGeometry(wid === 'grenade' ? 0.14 : 0.18, 10, 8), new THREE.MeshStandardMaterial({ color: wid === 'grenade' ? 0x5a5a40 : 0x304a28, metalness: 0.6, roughness: 0.4 }));
        g.add(m);
        const blink = addGlow(wid === 'grenade' ? 0xffd060 : 0x9cff6a, 0.4);
        g.userData.blink = blink;
        break;
      }
      case 'mine': {
        const m = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.32, 0.12, 12), new THREE.MeshStandardMaterial({ color: 0x3a3a30, metalness: 0.7, roughness: 0.5 }));
        g.add(m);
        const tc = team === 0 ? 0xff6a2a : 0x3ab8ff;
        const blink = addGlow(tc, 0.5);
        blink.position.y = 0.1;
        g.userData.blink = blink;
        break;
      }
      case 'scatter':
      case 'vchain': {
        const m = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 1.2), new THREE.MeshBasicMaterial({ color: 0xffe0a0, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
        m.position.z = -0.6;
        g.add(m);
        g.userData.stretch = true;
        break;
      }
      case 'needle': {
        const m = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 3.2), new THREE.MeshBasicMaterial({ color: 0xccf6ff, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
        m.position.z = -1.6;
        g.add(m);
        g.userData.stretch = true;
        break;
      }
      case 'seeker':
      case 'nest':
      case 'breacher': {
        const m = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.7, 8), new THREE.MeshStandardMaterial({ color: 0xd0d4d8, metalness: 0.6, roughness: 0.4 }));
        m.rotation.x = Math.PI / 2;
        g.add(m);
        const fl = addGlow(0xffa040, 0.9);
        fl.position.z = -0.4;
        g.userData.stretch = true;
        break;
      }
      case 'flamer':
        addGlow(0xff7020, 1.1);
        addGlow(0xffd080, 0.5);
        break;
      case 'static':
        addGlow(0x6ab8ff, 1.4);
        addGlow(0xffffff, 0.5);
        break;
      case 'sunhammer':
        g.add(new THREE.Mesh(new THREE.SphereGeometry(0.45, 16, 12), new THREE.MeshBasicMaterial({ color: 0xfff4d0 })));
        addGlow(0xffc040, 4.5);
        addGlow(0xffffff, 1.6);
        break;
      case 'vbolt':
        addGlow(0x7affd0, 1.1);
        addGlow(0xffffff, 0.4);
        break;
      default: {
        const w = weaponDef(wid) || {};
        const col = w.color || 0xffffff;
        if (w.kind === 'mine') {
          const m = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.3, 0.12, 12), new THREE.MeshStandardMaterial({ color: 0x3a3a30, metalness: 0.7, roughness: 0.5, emissive: col, emissiveIntensity: 0.15 }));
          g.add(m);
          const blink = addGlow(team === 0 ? 0xff6a2a : 0x3ab8ff, 0.5);
          blink.position.y = 0.1;
          g.userData.blink = blink;
        } else if (w.kind === 'bounce' || w.kind === 'sticky') {
          const m = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.12, (w.size || 0.2) * 0.75), 10, 8), new THREE.MeshStandardMaterial({ color: 0x4a4a40, metalness: 0.6, roughness: 0.4, emissive: col, emissiveIntensity: 0.2 }));
          g.add(m);
          g.userData.blink = addGlow(col, w.decoy ? 2.4 : 0.5);
          if (w.decoy) g.userData.blink.userData.steady = true;
        } else {
          addGlow(col, Math.max(0.8, (w.size || 0.2) * 4));
          addGlow(0xffffff, 0.35);
        }
      }
    }
    this.scene.add(g);
    return g;
  }

  removeProjectileMesh(mesh) {
    this.scene.remove(mesh);
    mesh.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
  }

  // ----------------------------------------------------------- weather
  setWeather(kind, color) {
    if (this.weather) {
      this.scene.remove(this.weather.points);
      this.weather = null;
    }
    if (kind === 'none' || !kind) return;
    const n = Math.floor((kind === 'snow' ? 5000 : kind === 'embers' ? 1600 : 900) * this.mul);
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const alpha = new Float32Array(n);
    const c = C(color);
    const R = 90;
    for (let i = 0; i < n; i++) {
      pos[i * 3] = (Math.random() - 0.5) * R * 2;
      pos[i * 3 + 1] = (Math.random() - 0.5) * R;
      pos[i * 3 + 2] = (Math.random() - 0.5) * R * 2;
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
      size[i] = kind === 'snow' ? 0.12 + Math.random() * 0.12 : kind === 'embers' ? 0.12 + Math.random() * 0.1 : 6 + Math.random() * 6;
      alpha[i] = kind === 'mist' ? 0.05 : 0.8;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('pcolor', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('size', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('alpha', new THREE.BufferAttribute(alpha, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: kind === 'mist' ? this.smokeTex : this.glowTex }, scale: { value: this.glow.mat.uniforms.scale.value } },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      blending: kind === 'embers' ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    this.scene.add(points);
    this.weather = { kind, points, pos, n, R, mat, phase: new Float32Array(n).map(() => Math.random() * 10) };
  }

  updateWeather(dt, cam, time) {
    const w = this.weather;
    if (!w) return;
    const { pos, n, R } = w;
    const fall = w.kind === 'snow' ? -2.2 : w.kind === 'embers' ? 1.4 : 0;
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      const ph = w.phase[i];
      pos[i3] += Math.sin(time * 0.7 + ph) * dt * (w.kind === 'mist' ? 0.6 : 0.8) + (w.kind === 'mist' ? 0.5 * dt : 0);
      pos[i3 + 1] += fall * dt * (0.7 + (ph % 1) * 0.6);
      pos[i3 + 2] += Math.cos(time * 0.5 + ph) * dt * 0.6;
      // wrap around the camera
      let dx = pos[i3] - cam.x;
      let dy = pos[i3 + 1] - cam.y;
      let dz = pos[i3 + 2] - cam.z;
      if (dx > R) pos[i3] -= R * 2; else if (dx < -R) pos[i3] += R * 2;
      if (dz > R) pos[i3 + 2] -= R * 2; else if (dz < -R) pos[i3 + 2] += R * 2;
      if (dy > R * 0.5) pos[i3 + 1] -= R; else if (dy < -R * 0.5) pos[i3 + 1] += R;
    }
    w.points.geometry.attributes.position.needsUpdate = true;
  }

  // ------------------------------------------------------------- update
  update(dt, camPos, time) {
    this.glow.update(dt);
    this.smoke.update(dt);
    for (const l of this.lights) {
      if (l.userData.t > 0) {
        l.userData.t -= dt;
        l.intensity = Math.max(0, (l.userData.t / 0.25) * l.userData.peak);
      } else l.intensity = 0;
    }
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const b = this.beams[i];
      b.t += dt;
      const k = 1 - b.t / b.life;
      b.mesh.material.opacity = k;
      b.core.material.opacity = k;
      b.mesh.scale.x = b.mesh.scale.y = 1 + b.t * 3;
      if (b.t >= b.life) {
        this.scene.remove(b.mesh);
        b.mesh.geometry.dispose();
        b.mesh.material.dispose();
        b.core.material.dispose();
        this.beams.splice(i, 1);
      }
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.t += dt;
      const k = r.t / r.max;
      r.mesh.scale.setScalar(0.5 + k * r.radius);
      r.mesh.material.opacity = 0.6 * (1 - k);
      if (r.t >= r.max) {
        this.scene.remove(r.mesh);
        r.mesh.material.dispose();
        this.rings.splice(i, 1);
      }
    }
    for (const d of this.decals) {
      d.t += dt;
      if (d.t > 25) d.mesh.material.opacity = Math.max(0, 0.85 * (1 - (d.t - 25) / 10));
    }
    if (camPos) this.updateWeather(dt, camPos, time);
    this.shake = Math.max(0, this.shake - dt * 2.5);
  }
}
