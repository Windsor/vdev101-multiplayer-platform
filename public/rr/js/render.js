/**
 * Ridgerunners client — scene construction and rendering.
 *
 * Builds the sky dome, lighting, terrain (same triangulation as collision),
 * the outer horizon skirt, base buildings from the world's collision boxes,
 * structures (generator / turret / station / sensor), flags and the
 * first-person weapon view.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  panelTexture, floorTexture, hazardTexture, buildGenerator, buildTurret, buildStation,
  buildSensor, buildFlag, updateFlagCloth, buildWeapon, teamColor, buildDeployable, buildVehiclePad,
} from './models.js';

const PALETTES = {
  snow: {
    zenith: 0x3f6fae, horizon: 0xc4d6e6, fog: 0xc4d6e6, fogNear: 250, fogFar: 1350,
    sun: 0xfff4e0, sunI: 2.6, hemiSky: 0xbcd4ff, hemiGround: 0x8090a0, hemiI: 1.1,
    sunDir: [0.45, 0.55, 0.35], clouds: 0.55, weatherColor: 0xffffff, spray: 0xffffff,
  },
  ash: {
    zenith: 0x2a1622, horizon: 0xd8703c, fog: 0xa65638, fogNear: 180, fogFar: 1100,
    sun: 0xffb070, sunI: 2.3, hemiSky: 0xff9a70, hemiGround: 0x402018, hemiI: 0.9,
    sunDir: [-0.8, 0.18, 0.3], clouds: 0.75, weatherColor: 0xff8a3a, spray: 0x6a5048,
  },
  grass: {
    zenith: 0x2f6fc8, horizon: 0xb6d4ee, fog: 0xb6d4ee, fogNear: 300, fogFar: 1500,
    sun: 0xfff2d8, sunI: 2.8, hemiSky: 0xb8d8ff, hemiGround: 0x506a30, hemiI: 1.0,
    sunDir: [0.3, 0.7, -0.4], clouds: 0.45, weatherColor: 0xffffff, spray: 0x8a7a50,
  },
  moor: {
    zenith: 0x050a18, horizon: 0x2a3a56, fog: 0x24324a, fogNear: 110, fogFar: 820,
    sun: 0x9cb8ff, sunI: 1.7, hemiSky: 0x6a80b8, hemiGround: 0x22282e, hemiI: 1.15,
    sunDir: [-0.3, 0.6, 0.5], clouds: 0.35, weatherColor: 0xa0b0c0, spray: 0x4a5a48, night: true,
  },
};
export function paletteFor(name) {
  return PALETTES[name] || PALETTES.snow;
}

const SKY_VERT = `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}`;
const SKY_FRAG = `
uniform vec3 zenith;
uniform vec3 horizon;
uniform vec3 sunDir;
uniform vec3 sunColor;
uniform float clouds;
uniform float night;
uniform float time;
varying vec3 vDir;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.07; a *= 0.5; }
  return v;
}
void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.y, -0.2, 1.0);
  vec3 col = mix(horizon, zenith, pow(max(h, 0.0), 0.55));
  if (d.y < 0.0) col = mix(horizon, horizon * 0.7, clamp(-d.y * 5.0, 0.0, 1.0));
  float sd = max(dot(d, normalize(sunDir)), 0.0);
  col += sunColor * (pow(sd, 900.0) * 6.0 + pow(sd, 18.0) * 0.35 + pow(sd, 3.0) * 0.08);
  // clouds on a virtual plane
  if (d.y > 0.02) {
    vec2 uv = d.xz / (d.y + 0.12) * 1.6 + vec2(time * 0.004, time * 0.002);
    float c = smoothstep(1.0 - clouds, 1.0, fbm(uv)) * smoothstep(0.02, 0.25, d.y);
    vec3 cc = mix(horizon * 1.05, vec3(1.0), 0.5 - night * 0.45) + sunColor * pow(sd, 6.0) * 0.4;
    col = mix(col, cc, c * 0.85);
  }
  // stars
  if (night > 0.5 && d.y > 0.0) {
    vec2 sp = d.xz / (d.y + 0.3) * 120.0;
    float s = step(0.996, hash(floor(sp))) * (0.5 + 0.5 * sin(time * 2.0 + hash(floor(sp)) * 40.0));
    col += vec3(s) * smoothstep(0.0, 0.3, d.y) * 0.9;
    // moon
    col += vec3(0.85, 0.9, 1.0) * smoothstep(0.9993, 0.9996, sd) * 1.5;
  }
  gl_FragColor = vec4(col, 1.0);
}`;

export class Renderer {
  constructor(canvas, settings) {
    this.settings = settings;
    const q = settings.quality;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: q !== 'low', powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, q === 'high' ? 2 : q === 'medium' ? 1.25 : 0.85));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = q !== 'low';
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.autoClear = false;

    this.scene = new THREE.Scene();
    // image-based lighting so metal surfaces have something to reflect
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.envMap;
    this.scene.environmentIntensity = 0.55;
    this.camera = new THREE.PerspectiveCamera(settings.fov, 1, 0.1, 4000);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);

    // first-person weapon view
    this.vmScene = new THREE.Scene();
    this.vmScene.environment = this.envMap;
    this.vmScene.environmentIntensity = 0.9;
    this.vmCamera = new THREE.PerspectiveCamera(62, 1, 0.01, 10);
    this.vmScene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 1.6));
    this.vmLight = new THREE.DirectionalLight(0xffffff, 1.8);
    this.vmLight.position.set(1, 2, 1);
    this.vmScene.add(this.vmLight);
    this.viewModels = {};
    this.vm = null;

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.vmCamera.aspect = w / h;
    this.vmCamera.updateProjectionMatrix();
    this.pxScale = h / (2 * Math.tan((this.camera.fov * Math.PI) / 360)) * this.renderer.getPixelRatio();
  }

  setFov(f) {
    this.camera.fov = f;
    this.camera.updateProjectionMatrix();
    this.resize();
  }

  clearMap() {
    if (this.mapGroup) {
      this.scene.remove(this.mapGroup);
      this.mapGroup.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
      });
    }
    this.mapGroup = null;
  }

  /**
   * Build everything for a new map.
   */
  setMap(world, mapInfo, structures, flags) {
    this.clearMap();
    const pal = (this.pal = paletteFor(mapInfo.palette));
    const g = (this.mapGroup = new THREE.Group());
    this.scene.add(g);
    this.world = world;

    // sky
    const skyMat = new THREE.ShaderMaterial({
      uniforms: {
        zenith: { value: new THREE.Color(pal.zenith) },
        horizon: { value: new THREE.Color(pal.horizon) },
        sunDir: { value: new THREE.Vector3(...pal.sunDir).normalize() },
        sunColor: { value: new THREE.Color(pal.sun) },
        clouds: { value: pal.clouds },
        night: { value: pal.night ? 1 : 0 },
        time: { value: 0 },
      },
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(3000, 32, 16), skyMat);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    g.add(this.sky);
    this.skyMat = skyMat;

    this.scene.fog = new THREE.Fog(pal.fog, pal.fogNear, pal.fogFar);
    this.scene.environmentIntensity = pal.night ? 0.38 : 0.55;
    this.renderer.setClearColor(pal.fog);

    // lights
    const hemi = new THREE.HemisphereLight(pal.hemiSky, pal.hemiGround, pal.hemiI);
    g.add(hemi);
    const sun = (this.sun = new THREE.DirectionalLight(pal.sun, pal.sunI));
    const sd = new THREE.Vector3(...pal.sunDir).normalize();
    this.sunDir = sd;
    sun.castShadow = this.renderer.shadowMap.enabled;
    const S = this.settings.quality === 'high' ? 2048 : 1024;
    sun.shadow.mapSize.set(S, S);
    const sc = sun.shadow.camera;
    sc.left = -90; sc.right = 90; sc.top = 90; sc.bottom = -90; sc.near = 1; sc.far = 600;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.6;
    g.add(sun);
    g.add(sun.target);

    // terrain + horizon skirt
    g.add(this.buildTerrain(world, mapInfo.palette));
    g.add(this.buildSkirt(world, mapInfo.palette));

    // base geometry
    g.add(this.buildBoxes(world));

    // mission area boundary posts (subtle)
    g.add(this.buildBoundary(world));

    // structures
    this.structViews = new Map();
    for (const s of structures) this.addStructureView(s);

    // flags + beams
    this.flagViews = flags.map((f) => {
      const v = buildFlag(f.team);
      v.root.position.set(f.home[0], f.home[1], f.home[2]);
      g.add(v.root);
      const beamMat = new THREE.MeshBasicMaterial({ color: teamColor(f.team), transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.9, 160, 12, 1, true), beamMat);
      beam.position.y = 80;
      v.root.add(beam);
      v.beam = beam;
      v.beamMat = beamMat;
      v.team = f.team;
      return v;
    });

    // interior bunker lights
    for (const b of world.meta.bases) {
      for (const dx of [-7, 7]) {
        const l = new THREE.PointLight(teamColor(b.team).lerp(new THREE.Color(0xffffff), 0.65), 260, 34, 2);
        l.position.set(b.x + dx, b.y + 5.8, b.z);
        g.add(l);
      }
    }
    return pal;
  }

  /** Create the view for a base structure, the vehicle bay or a deployable. */
  addStructureView(s) {
    if (!this.mapGroup || this.structViews.has(s.id)) return;
    let v;
    const dep = !!s.deployable || s.type === 'vbay';
    if (s.type === 'generator') v = buildGenerator(s.team);
    else if (s.type === 'turret') v = buildTurret(s.team);
    else if (s.type === 'station') v = buildStation(s.team);
    else if (s.type === 'sensor') v = buildSensor(s.team);
    else v = buildDeployable(s);
    v.root.position.set(s.pos[0], s.pos[1], s.pos[2]);
    if (!dep) {
      v.root.rotation.y = s.facing > 0 ? -Math.PI / 2 : Math.PI / 2;
      if (s.type === 'station') v.root.rotation.y += Math.PI / 2;
    } else if (s.type === 'vbay') {
      v.root.rotation.y = s.facing > 0 ? -Math.PI / 2 : Math.PI / 2;
    } else if (s.type !== 'sentry' && s.type !== 'nest' && !s.wall) {
      v.root.rotation.y = s.yaw || 0;
    }
    v.root.traverse((o) => {
      if (o.isMesh && !(o.material && o.material.transparent)) o.castShadow = true;
    });
    if (s.type === 'vbay' && s.pad) {
      const pad = buildVehiclePad(s.team);
      pad.root.position.set(s.pad[0], s.pad[1] + 0.14, s.pad[2]);
      this.mapGroup.add(pad.root);
      v.padView = pad;
    }
    v.type = s.type;
    v.team = s.team;
    v.data = s;
    v.hp = 1;
    v.alive = true;
    v.powered = true;
    v.born = performance.now() / 1000;
    this.mapGroup.add(v.root);
    this.structViews.set(s.id, v);
    return v;
  }

  removeStructureView(id) {
    const v = this.structViews && this.structViews.get(id);
    if (!v) return null;
    this.structViews.delete(id);
    if (this.mapGroup) {
      this.mapGroup.remove(v.root);
      if (v.padView) this.mapGroup.remove(v.padView.root);
    }
    v.root.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
    return v;
  }

  buildTerrain(world, palette) {
    const n = world.grid + 1;
    const pos = new Float32Array(n * n * 3);
    const col = new Float32Array(n * n * 3);
    const uv = new Float32Array(n * n * 2);
    const nrm = new Float32Array(n * n * 3);
    const tmp = new THREE.Color();
    const c = world.cell;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const x = i * c - world.half;
        const z = j * c - world.half;
        const y = world.hAt(i, j);
        pos[k * 3] = x;
        pos[k * 3 + 1] = y;
        pos[k * 3 + 2] = z;
        // smooth normal from central differences
        const hx = (world.hAt(i + 1, j) - world.hAt(i - 1, j)) / (2 * c);
        const hz = (world.hAt(i, j + 1) - world.hAt(i, j - 1)) / (2 * c);
        const inv = 1 / Math.sqrt(hx * hx + 1 + hz * hz);
        nrm[k * 3] = -hx * inv;
        nrm[k * 3 + 1] = inv;
        nrm[k * 3 + 2] = -hz * inv;
        terrainColor(palette, y, inv, x, z, tmp);
        col[k * 3] = tmp.r;
        col[k * 3 + 1] = tmp.g;
        col[k * 3 + 2] = tmp.b;
        uv[k * 2] = x / 6;
        uv[k * 2 + 1] = z / 6;
      }
    }
    const idx = new Uint32Array(world.grid * world.grid * 6);
    let p = 0;
    for (let j = 0; j < world.grid; j++) {
      for (let i = 0; i < world.grid; i++) {
        const a = j * n + i;
        const b = a + 1;
        const cc = a + n + 1;
        const d = a + n;
        // split along (i,j)-(i+1,j+1) to match collision
        idx[p++] = a; idx[p++] = cc; idx[p++] = b;
        idx[p++] = a; idx[p++] = d; idx[p++] = cc;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingSphere();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, map: detailTexture(palette) });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    return mesh;
  }

  buildSkirt(world, palette) {
    const N = 72;
    const size = world.size * 4;
    const geo = new THREE.PlaneGeometry(size, size, N, N);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const tmp = new THREE.Color();
    const h = world.half;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const cx = Math.max(-h, Math.min(h, x));
      const cz = Math.max(-h, Math.min(h, z));
      const out = Math.max(Math.abs(x) - h, Math.abs(z) - h);
      let y = world.heightAt(cx, cz);
      if (out <= 0) y -= 40; // hidden under the real terrain
      else y += out * 0.12 + Math.sin(x * 0.004) * Math.cos(z * 0.005) * 60 * Math.min(1, out / 400);
      pos.setY(i, y);
      terrainColor(palette, y, 0.85, x, z, tmp);
      col[i * 3] = tmp.r * 0.9;
      col[i * 3 + 1] = tmp.g * 0.9;
      col[i * 3 + 2] = tmp.b * 0.9;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.computeVertexNormals();
    return new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
  }

  buildBoxes(world) {
    const g = new THREE.Group();
    const panel = panelTexture();
    const floor = floorTexture();
    const hazard = hazardTexture();
    const mats = {};
    const matFor = (mat, team) => {
      const key = mat + team;
      if (mats[key]) return mats[key];
      const tc = teamColor(team);
      let m;
      switch (mat) {
        case 'floor':
          m = new THREE.MeshStandardMaterial({ map: floor, roughness: 0.8, metalness: 0.3 });
          break;
        case 'trim':
          m = new THREE.MeshStandardMaterial({ map: panel, color: tc.clone().lerp(new THREE.Color(0x707070), 0.5), roughness: 0.5, metalness: 0.6, emissive: tc, emissiveIntensity: 0.12 });
          break;
        case 'pad':
          m = new THREE.MeshStandardMaterial({ map: hazard, roughness: 0.7, metalness: 0.2 });
          break;
        case 'pillar':
          m = new THREE.MeshStandardMaterial({ map: panel, color: 0x9aa0a8, roughness: 0.5, metalness: 0.6 });
          break;
        case 'cover':
          m = new THREE.MeshStandardMaterial({ map: panel, color: 0x8a8070, roughness: 0.7, metalness: 0.3 });
          break;
        case 'gen':
          m = new THREE.MeshStandardMaterial({ color: 0x303438, transparent: true, opacity: 0 });
          break;
        default:
          m = new THREE.MeshStandardMaterial({ map: panel, color: 0xb8bcc2, roughness: 0.55, metalness: 0.55 });
      }
      mats[key] = m;
      return m;
    };
    for (const b of world.boxes) {
      const w = b.max[0] - b.min[0];
      const h = b.max[1] - b.min[1];
      const d = b.max[2] - b.min[2];
      const geo = new THREE.BoxGeometry(w, h, d);
      scaleBoxUVs(geo, w, h, d, b.mat === 'pad' ? 2 : 4);
      const mesh = new THREE.Mesh(geo, matFor(b.mat, b.team));
      mesh.position.set((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
      mesh.castShadow = b.mat !== 'gen';
      mesh.receiveShadow = true;
      if (b.mat === 'gen') mesh.visible = false;
      g.add(mesh);
    }
    // glowing team strips on bunker walls (visual only)
    for (const base of world.meta.bases) {
      const tc = teamColor(base.team);
      const strip = new THREE.MeshBasicMaterial({ color: tc });
      for (const sz of [-1, 1]) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(27, 0.25, 0.05), strip);
        m.position.set(base.x, base.y + 6.2, base.z + sz * 11.03);
        g.add(m);
      }
      for (const sx of [-1, 1]) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.25, 6), strip);
        m.position.set(base.x + sx * 14.03, base.y + 5.2, base.z + 6.5);
        g.add(m);
        const m2 = m.clone();
        m2.position.z = base.z - 6.5;
        g.add(m2);
      }
      // door frame glow
      for (const sx of [-1, 1]) {
        const frame = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 5.4), strip);
        frame.position.set(base.x + sx * 14.05, base.y + 4.6, base.z);
        g.add(frame);
      }
    }
    return g;
  }

  buildBoundary(world) {
    const g = new THREE.Group();
    const m = world.missionHalf;
    const mat = new THREE.MeshBasicMaterial({ color: 0xff3030, transparent: true, opacity: 0.55 });
    const geo = new THREE.CylinderGeometry(0.25, 0.25, 6, 6);
    for (let t = -m; t <= m; t += 80) {
      for (const [x, z] of [[t, -m], [t, m], [-m, t], [m, t]]) {
        const post = new THREE.Mesh(geo, mat);
        post.position.set(x, world.heightAt(x, z) + 3, z);
        g.add(post);
      }
    }
    return g;
  }

  // --------------------------------------------------------- per frame
  updateStructures(snap, time, fx) {
    if (!this.structViews) return;
    for (const row of snap) {
      const v = this.structViews.get(row[0]);
      if (!v) continue;
      const hp = row[1];
      const alive = !!row[2];
      const powered = !!row[3];
      v.hp = hp;
      v.alive = alive;
      v.powered = powered;
      const on = alive && powered;
      if (v.type === 'turret') {
        v.yawG.rotation.y = row[4] - v.root.rotation.y;
        v.pitchG.rotation.x = row[5];
        v.eyeMat.emissiveIntensity = on ? 2 : 0;
        v.yawG.rotation.z = alive ? 0 : 0.35;
      } else if (v.yawG) {
        // sentry / nest: world yaw, model root unrotated
        v.yawG.rotation.y = row[4];
        v.pitchG.rotation.x = row[5];
        v.glowMat.emissiveIntensity = on ? 2 : 0.1;
      } else if (v.field) {
        v.field.visible = on;
      } else if (v.glowMat) {
        v.glowMat.emissiveIntensity = on ? 2 : 0.1;
      } else if (v.type === 'generator') {
        v.coreMat.emissiveIntensity = alive ? 2.5 : 0.05;
        v.light.intensity = alive ? 60 : 0;
      } else if (v.type === 'station') {
        v.padMat.emissiveIntensity = on ? 1.2 : 0.05;
        v.ring.visible = on;
      } else if (v.type === 'sensor') {
        v.lightMat.emissiveIntensity = on ? 3 * (0.5 + 0.5 * Math.sin(time * 4)) : 0;
      }
    }
  }

  animateStructures(time, dt, fx) {
    if (!this.structViews) return;
    for (const v of this.structViews.values()) {
      const on = v.alive && v.powered;
      if (v.type === 'generator') {
        if (v.alive) {
          v.rings.rotation.y += dt * 1.5;
          v.rings.children.forEach((r, i) => (r.position.y = Math.sin(time * 1.6 + i * 2) * 0.7));
          v.core.scale.setScalar(1 + Math.sin(time * 8) * 0.03);
        } else if (fx && Math.random() < 0.25) {
          const p = v.root.position;
          fx.smoke.emit(p.x + (Math.random() - 0.5), p.y + 2.5, p.z + (Math.random() - 0.5), 0, 1.5, 0, 2.5, 0.6, 2.2, 0.45, new THREE.Color(0x303030), null, -0.6, 0.5);
          if (Math.random() < 0.2) fx.spark(p.x, p.y + 1.7, p.z, 0xffa040, 4, 5, 0.4);
        }
      } else if (v.type === 'sensor') {
        if (on) v.head.rotation.y += dt * 1.2;
      } else if (v.type === 'station') {
        if (on) {
          v.ring.position.y = 0.6 + ((time * 0.8) % 1) * 1.8;
          v.ringMat.opacity = 0.5 * (1 - ((time * 0.8) % 1));
        }
      }
      if (v.spin && on) {
        v.spin.rotation.y += dt * (v.type === 'watcher' ? 1.6 : v.type === 'relay' ? 2.5 : 1.0);
        if (v.type === 'relay') v.spin.position.y = 0.4 + Math.sin(time * 3) * 0.25;
        if (v.type === 'rally') v.spin.position.y = 2.55 + Math.sin(time * 2) * 0.12;
      }
      if (v.fieldMat) v.fieldMat.opacity = 0.2 + Math.sin(time * 5 + v.root.position.x) * 0.06;
      if (v.data && v.data.deployable && !v.powered && fx && Math.random() < 0.15) {
        // scrambled by static
        const p = v.root.position;
        fx.spark(p.x + (Math.random() - 0.5), p.y + 1 + Math.random(), p.z + (Math.random() - 0.5), 0x6ab8ff, 3, 4, 0.3);
      }
      if (!v.alive && v.type !== 'generator' && fx && Math.random() < 0.08) {
        const p = v.root.position;
        fx.smoke.emit(p.x, p.y + 1, p.z, 0, 1.2, 0, 2, 0.4, 1.6, 0.35, new THREE.Color(0x303030), null, -0.5, 0.5);
      }
    }
  }

  updateFlags(flagSnap, time, carrierPos) {
    if (!this.flagViews) return;
    flagSnap.forEach((f, i) => {
      const v = this.flagViews[i];
      if (!v) return;
      const state = f[0];
      if (state === 1 && carrierPos[i]) {
        // carried: attach to carrier's back
        const c = carrierPos[i];
        v.root.position.set(c.x, c.y, c.z);
        v.root.rotation.y = c.yaw + Math.PI / 2;
        v.root.scale.setScalar(0.75);
        v.root.rotation.z = 0.25;
        v.beam.visible = false;
      } else {
        v.root.position.set(f[1], f[2], f[3]);
        v.root.scale.setScalar(1);
        v.root.rotation.z = 0;
        v.beam.visible = true;
        v.beamMat.opacity = state === 2 ? 0.35 + 0.15 * Math.sin(time * 6) : 0.14;
      }
      updateFlagCloth(v, time + i * 1.3, state === 1 ? 40 : 0);
    });
  }

  // ----------------------------------------------------- weapon viewmodel
  setViewWeapon(wid) {
    if (this.vmWeapon === wid) return;
    this.vmWeapon = wid;
    if (this.vm) this.vmScene.remove(this.vm.root);
    if (!wid) {
      this.vm = null;
      return;
    }
    if (!this.viewModels[wid]) {
      const m = buildWeapon(wid);
      // forearm/glove so the gun is visibly held
      const glove = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.11, 0.32), new THREE.MeshStandardMaterial({ color: 0x2a2f36, roughness: 0.7 }));
      glove.position.set(0.02, -0.11, 0.2);
      glove.rotation.x = 0.4;
      m.root.add(glove);
      this.viewModels[wid] = m;
    }
    this.vm = this.viewModels[wid];
    this.vm.root.scale.setScalar(0.62);
    this.vmScene.add(this.vm.root);
    this.vmSwitch = 0.25;
  }

  updateViewModel(dt, state) {
    if (!this.vm) return;
    const r = this.vm.root;
    const bob = state.bob || 0;
    const t = state.time;
    const sw = this.vmSwitch > 0 ? (this.vmSwitch -= dt) : 0;
    const k = state.recoil || 0;
    r.position.set(
      0.2 + Math.sin(t * 7) * 0.01 * bob + (state.swayX || 0),
      -0.19 + Math.abs(Math.cos(t * 7)) * 0.012 * bob - sw * 1.0 + (state.swayY || 0),
      -0.36 + k * 0.06,
    );
    r.rotation.set(k * 0.18 + (state.swayY || 0) * 0.8, Math.PI * 0 + (state.swayX || 0) * -0.6, 0);
    if (this.vm.spinner) this.vm.spinner.rotation.z += dt * (state.spin || 0) * 40;
  }

  muzzleWorld() {
    if (!this.vm) return null;
    const v = new THREE.Vector3();
    this.vm.muzzle.getWorldPosition(v);
    return v;
  }

  render(showViewModel) {
    const r = this.renderer;
    if (this.sky) this.sky.position.copy(this.camera.position);
    r.clear();
    r.render(this.scene, this.camera);
    if (showViewModel && this.vm) {
      r.clearDepth();
      r.render(this.vmScene, this.vmCamera);
    }
  }
}

function scaleBoxUVs(geo, w, h, d, tile) {
  const uv = geo.attributes.uv;
  // face order: +x, -x, +y, -y, +z, -z (4 verts each)
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    for (let v = 0; v < 4; v++) {
      const i = f * 4 + v;
      uv.setXY(i, uv.getX(i) * dims[f][0] / tile, uv.getY(i) * dims[f][1] / tile);
    }
  }
  uv.needsUpdate = true;
}

function hash2(x, z) {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
}
function vnoise(x, z) {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi), b = hash2(xi + 1, zi), c = hash2(xi, zi + 1), d = hash2(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function terrainColor(palette, h, ny, x, z, out) {
  const n = vnoise(x / 40, z / 40) * 0.6 + vnoise(x / 9, z / 9) * 0.4;
  const steep = 1 - Math.min(1, Math.max(0, (ny - 0.7) / 0.2));
  const set = (r, g, b) => out.setRGB(r, g, b, THREE.SRGBColorSpace);
  let r, g, b;
  switch (palette) {
    case 'ash': {
      const dune = [0.43 + n * 0.08, 0.3 + n * 0.05, 0.24];
      const rock = [0.14, 0.11, 0.1];
      const t = Math.max(steep, n > 0.75 ? 0.6 : 0);
      r = dune[0] + (rock[0] - dune[0]) * t; g = dune[1] + (rock[1] - dune[1]) * t; b = dune[2] + (rock[2] - dune[2]) * t;
      if (h < -20) { r += 0.12; g += 0.03; }
      break;
    }
    case 'grass': {
      const lush = [0.28 + n * 0.06, 0.46 + n * 0.08, 0.17];
      const dry = [0.55, 0.53, 0.28];
      const rock = [0.48, 0.46, 0.42];
      const hi = Math.min(1, Math.max(0, (h - 60) / 120));
      r = lush[0] + (dry[0] - lush[0]) * hi; g = lush[1] + (dry[1] - lush[1]) * hi; b = lush[2] + (dry[2] - lush[2]) * hi;
      r += (rock[0] - r) * steep; g += (rock[1] - g) * steep; b += (rock[2] - b) * steep;
      if (h > 220) { const s = Math.min(1, (h - 220) / 60); r += (0.92 - r) * s; g += (0.94 - g) * s; b += (0.96 - b) * s; }
      break;
    }
    case 'moor': {
      const heather = [0.25 + n * 0.05, 0.21, 0.26 + n * 0.04];
      const grass = [0.2, 0.28, 0.18];
      const rock = [0.3, 0.3, 0.33];
      const m = n;
      r = grass[0] + (heather[0] - grass[0]) * m; g = grass[1] + (heather[1] - grass[1]) * m; b = grass[2] + (heather[2] - grass[2]) * m;
      r += (rock[0] - r) * steep; g += (rock[1] - g) * steep; b += (rock[2] - b) * steep;
      if (h < 0) { r *= 0.65; g *= 0.75; b *= 0.7; }
      break;
    }
    case 'snow':
    default: {
      const snow = [0.9 + n * 0.06, 0.93 + n * 0.05, 0.98];
      const rock = [0.42, 0.44, 0.48];
      const ice = [0.72, 0.82, 0.92];
      r = snow[0]; g = snow[1]; b = snow[2];
      if (h < -10) { const t = Math.min(1, (-10 - h) / 40); r += (ice[0] - r) * t; g += (ice[1] - g) * t; b += (ice[2] - b) * t; }
      const t = Math.min(1, steep * 1.3);
      r += (rock[0] - r) * t; g += (rock[1] - g) * t; b += (rock[2] - b) * t;
      break;
    }
  }
  set(Math.min(1, r), Math.min(1, g), Math.min(1, b));
  return out;
}

const _detail = {};
function detailTexture(palette) {
  if (_detail[palette]) return _detail[palette];
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const img = g.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const n = vnoise(x / 8, y / 8) * 0.5 + vnoise(x / 3, y / 3) * 0.3 + Math.random() * 0.2;
      const v = Math.floor(200 + n * 55);
      const i = (y * 256 + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.colorSpace = THREE.SRGBColorSpace;
  _detail[palette] = t;
  return t;
}
