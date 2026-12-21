/**
 * Ridgerunners client — procedural models.
 *
 * Everything is built from primitives at load time: three armor silhouettes
 * (lean Skimmer, angular Vanguard, hulking Bastion), the weapon family,
 * base structures (generator, turret, station, sensor) and the flag.
 * Original designs; no external assets.
 */
import * as THREE from 'three';

const { TEAMS } = window.RR.defs;

// ---------------------------------------------------------------- textures
function canvasTex(w, h, draw, repeat = true) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

let _panelTex = null;
export function panelTexture() {
  if (_panelTex) return _panelTex;
  _panelTex = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#8a9098';
    g.fillRect(0, 0, w, h);
    // noise
    const img = g.getImageData(0, 0, w, h);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = (Math.random() - 0.5) * 18;
      img.data[i] += n;
      img.data[i + 1] += n;
      img.data[i + 2] += n;
    }
    g.putImageData(img, 0, 0);
    // panel seams
    g.strokeStyle = 'rgba(30,34,40,.75)';
    g.lineWidth = 3;
    for (let i = 0; i <= 4; i++) {
      g.beginPath();
      g.moveTo(0, (i * h) / 4);
      g.lineTo(w, (i * h) / 4);
      g.stroke();
    }
    for (let j = 0; j < 4; j++) {
      for (let i = 0; i <= 2; i++) {
        const x = ((i + (j % 2) * 0.5) * w) / 2;
        g.beginPath();
        g.moveTo(x, (j * h) / 4);
        g.lineTo(x, ((j + 1) * h) / 4);
        g.stroke();
      }
    }
    // rivets
    g.fillStyle = 'rgba(40,44,50,.8)';
    for (let j = 0; j < 4; j++) for (let i = 0; i < 8; i++) {
      g.beginPath();
      g.arc(8 + (i * w) / 8, 8 + (j * h) / 4, 2, 0, Math.PI * 2);
      g.fill();
    }
    // grime
    const grd = g.createLinearGradient(0, 0, 0, h);
    grd.addColorStop(0, 'rgba(0,0,0,0)');
    grd.addColorStop(1, 'rgba(20,16,10,.25)');
    g.fillStyle = grd;
    g.fillRect(0, 0, w, h);
  });
  return _panelTex;
}

let _floorTex = null;
export function floorTexture() {
  if (_floorTex) return _floorTex;
  _floorTex = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#5a5f66';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = '#3e4248';
    g.lineWidth = 2;
    for (let y = 0; y < h; y += 16) {
      for (let x = (y / 16) % 2 ? 0 : 8; x < w; x += 16) {
        g.beginPath();
        g.moveTo(x, y + 3);
        g.lineTo(x + 6, y + 9);
        g.stroke();
      }
    }
    g.strokeStyle = 'rgba(20,20,20,.6)';
    g.lineWidth = 4;
    g.strokeRect(0, 0, w, h);
  });
  return _floorTex;
}

let _hazardTex = null;
export function hazardTexture() {
  if (_hazardTex) return _hazardTex;
  _hazardTex = canvasTex(128, 32, (g, w, h) => {
    g.fillStyle = '#1c1c1c';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#e0b030';
    for (let x = -h; x < w + h; x += 24) {
      g.beginPath();
      g.moveTo(x, h);
      g.lineTo(x + 12, h);
      g.lineTo(x + 12 + h, 0);
      g.lineTo(x + h, 0);
      g.fill();
    }
  });
  return _hazardTex;
}

export function glowTexture() {
  return canvasTex(64, 64, (g, w, h) => {
    const grd = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.25, 'rgba(255,255,255,.7)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, w, h);
  }, false);
}

export function smokeTexture() {
  return canvasTex(64, 64, (g, w, h) => {
    for (let i = 0; i < 14; i++) {
      const x = w / 2 + (Math.random() - 0.5) * w * 0.4;
      const y = h / 2 + (Math.random() - 0.5) * h * 0.4;
      const r = w * (0.15 + Math.random() * 0.2);
      const grd = g.createRadialGradient(x, y, 0, x, y, r);
      grd.addColorStop(0, 'rgba(255,255,255,.35)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, w, h);
    }
  }, false);
}

// ---------------------------------------------------------------- helpers
function box(w, h, d, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}
function cyl(rt, rb, h, seg, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  return m;
}

export function teamColor(team) {
  return new THREE.Color(TEAMS[team] ? TEAMS[team].color : 0xffffff);
}

// ---------------------------------------------------------------- armor
/**
 * Build a player model. Returns { root, parts } where parts gives handles for
 * animation: hips, torso, head, armL, armR, legL, legR, gun, nozzles[], flagMount.
 */
export function buildArmor(armorId, team) {
  const tc = teamColor(team);
  const dark = new THREE.MeshStandardMaterial({ color: 0x2a2f36, roughness: 0.6, metalness: 0.5 });
  const plate = new THREE.MeshStandardMaterial({ color: tc.clone().lerp(new THREE.Color(0x9098a0), 0.55), roughness: 0.45, metalness: 0.6 });
  const accent = new THREE.MeshStandardMaterial({ color: tc, roughness: 0.4, metalness: 0.3, emissive: tc, emissiveIntensity: 0.25 });
  const visor = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: tc.clone().lerp(new THREE.Color(0xffffff), 0.4), emissiveIntensity: 1.4, roughness: 0.2 });

  // proportions per armor
  const P = {
    light: { s: 0.9, chest: [0.62, 0.55, 0.36], hip: [0.48, 0.22, 0.3], leg: 0.82, legW: 0.17, arm: 0.66, armW: 0.14, head: 0.26, pack: [0.42, 0.5, 0.2], shoulder: 0.12 },
    medium: { s: 1.0, chest: [0.78, 0.6, 0.44], hip: [0.56, 0.24, 0.36], leg: 0.88, legW: 0.21, arm: 0.7, armW: 0.18, head: 0.27, pack: [0.55, 0.62, 0.28], shoulder: 0.2 },
    heavy: { s: 1.1, chest: [1.05, 0.72, 0.62], hip: [0.74, 0.28, 0.46], leg: 0.94, legW: 0.28, arm: 0.74, armW: 0.25, head: 0.28, pack: [0.75, 0.75, 0.38], shoulder: 0.32 },
  }[armorId];

  const root = new THREE.Group();
  const hips = new THREE.Group();
  hips.position.y = P.leg + 0.05;
  root.add(hips);
  hips.add(box(P.hip[0], P.hip[1], P.hip[2], dark));

  const torso = new THREE.Group();
  torso.position.y = P.hip[1] * 0.5;
  hips.add(torso);
  const chest = box(P.chest[0], P.chest[1], P.chest[2], plate, 0, P.chest[1] * 0.5 + 0.05, 0);
  torso.add(chest);
  // chest stripe in team colour
  torso.add(box(P.chest[0] * 0.3, P.chest[1] * 0.7, 0.02, accent, 0, P.chest[1] * 0.55, -P.chest[2] * 0.5 - 0.01));
  // abdomen
  torso.add(box(P.chest[0] * 0.7, 0.16, P.chest[2] * 0.85, dark, 0, 0.02, 0));
  // shoulders
  for (const sx of [-1, 1]) {
    const sh = box(P.shoulder + 0.18, 0.18 + P.shoulder * 0.4, P.chest[2] * 0.9, plate, sx * (P.chest[0] * 0.5 + 0.06), P.chest[1] + 0.02, 0);
    sh.rotation.z = sx * -0.18;
    torso.add(sh);
    torso.add(box(0.04, 0.06, P.chest[2] * 0.6, accent, sx * (P.chest[0] * 0.5 + 0.06 + (P.shoulder + 0.18) * 0.5), P.chest[1] + 0.02, 0));
  }

  // head
  const head = new THREE.Group();
  head.position.y = P.chest[1] + 0.12;
  torso.add(head);
  if (armorId === 'heavy') {
    head.add(box(P.head * 1.3, P.head * 1.0, P.head * 1.2, plate, 0, P.head * 0.45, 0));
    head.add(box(P.head * 1.1, P.head * 0.18, 0.05, visor, 0, P.head * 0.55, -P.head * 0.62));
  } else if (armorId === 'medium') {
    head.add(box(P.head, P.head * 1.15, P.head * 1.1, plate, 0, P.head * 0.55, 0));
    head.add(box(P.head * 0.9, P.head * 0.28, 0.05, visor, 0, P.head * 0.65, -P.head * 0.57));
    head.add(box(0.04, P.head * 0.6, P.head * 0.9, accent, 0, P.head * 1.15, 0));
  } else {
    const helm = new THREE.Mesh(new THREE.SphereGeometry(P.head * 0.6, 12, 10), plate);
    helm.scale.set(1, 1.15, 1.15);
    helm.position.y = P.head * 0.6;
    helm.castShadow = true;
    head.add(helm);
    const v = new THREE.Mesh(new THREE.SphereGeometry(P.head * 0.5, 12, 8, Math.PI * 0.15, Math.PI * 0.7, Math.PI * 0.3, Math.PI * 0.35), visor);
    v.rotation.y = Math.PI;
    v.position.set(0, P.head * 0.62, -0.03);
    v.scale.set(1.1, 1.1, 1.25);
    head.add(v);
    // antenna fin
    head.add(box(0.02, P.head * 0.7, 0.1, accent, P.head * 0.35, P.head * 1.1, 0.08));
  }

  // jetpack
  const pack = new THREE.Group();
  pack.position.set(0, P.chest[1] * 0.55, P.chest[2] * 0.5 + P.pack[2] * 0.5);
  torso.add(pack);
  pack.add(box(P.pack[0], P.pack[1], P.pack[2], dark));
  pack.add(box(P.pack[0] * 0.9, 0.05, P.pack[2] * 1.05, accent, 0, P.pack[1] * 0.35, 0));
  const nozzles = [];
  for (const sx of [-1, 1]) {
    const n = cyl(0.07 * P.s, 0.11 * P.s, 0.2, 10, dark, sx * P.pack[0] * 0.28, -P.pack[1] * 0.5 - 0.06, P.pack[2] * 0.1);
    pack.add(n);
    const nozzleTip = new THREE.Object3D();
    nozzleTip.position.set(sx * P.pack[0] * 0.28, -P.pack[1] * 0.5 - 0.18, P.pack[2] * 0.1);
    pack.add(nozzleTip);
    nozzles.push(nozzleTip);
  }
  const flagMount = new THREE.Object3D();
  flagMount.position.set(0, P.pack[1] * 0.4, P.pack[2] * 0.6);
  pack.add(flagMount);

  // arms
  function arm(sx) {
    const g = new THREE.Group();
    g.position.set(sx * (P.chest[0] * 0.5 + P.armW * 0.5 + 0.02), P.chest[1] - 0.06, 0);
    const upper = box(P.armW, P.arm * 0.5, P.armW, plate, 0, -P.arm * 0.25, 0);
    g.add(upper);
    const elbow = new THREE.Group();
    elbow.position.y = -P.arm * 0.5;
    g.add(elbow);
    elbow.add(box(P.armW * 0.95, P.arm * 0.5, P.armW * 1.05, dark, 0, -P.arm * 0.25, 0));
    elbow.add(box(P.armW * 1.2, 0.1, P.armW * 1.2, accent, 0, -P.arm * 0.05, 0));
    g.userData.elbow = elbow;
    return g;
  }
  const armL = arm(-1);
  const armR = arm(1);
  torso.add(armL, armR);

  // legs
  function leg(sx) {
    const g = new THREE.Group();
    g.position.set(sx * P.hip[0] * 0.3, 0, 0);
    g.add(box(P.legW, P.leg * 0.5, P.legW * 1.1, plate, 0, -P.leg * 0.25, 0));
    const knee = new THREE.Group();
    knee.position.y = -P.leg * 0.5;
    g.add(knee);
    knee.add(box(P.legW * 0.95, P.leg * 0.5, P.legW, dark, 0, -P.leg * 0.25, 0));
    knee.add(box(P.legW * 1.1, 0.12, P.legW * 1.2, plate, 0, -0.02, -0.03));
    const foot = box(P.legW * 1.15, 0.1, P.legW * 2.0, dark, 0, -P.leg * 0.5 + 0.02, -P.legW * 0.4);
    knee.add(foot);
    g.userData.knee = knee;
    return g;
  }
  const legL = leg(-1);
  const legR = leg(1);
  hips.add(legL, legR);

  // gun attachment in the right hand
  const gun = new THREE.Group();
  armR.userData.elbow.add(gun);
  gun.position.set(-P.armW * 0.2, -P.arm * 0.5, -0.12);

  root.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = false;
    }
  });
  const scale = { light: 0.98, medium: 1.0, heavy: 1.0 }[armorId];
  root.scale.setScalar(scale);
  return { root, parts: { hips, torso, head, armL, armR, legL, legR, gun, nozzles, flagMount, pack }, mats: { plate, accent, visor } };
}

// ---------------------------------------------------------------- weapons
const gunMetal = () => new THREE.MeshStandardMaterial({ color: 0x3a4048, roughness: 0.4, metalness: 0.8 });
const gunDark = () => new THREE.MeshStandardMaterial({ color: 0x1c1f24, roughness: 0.6, metalness: 0.5 });
const glowMat = (c) => new THREE.MeshStandardMaterial({ color: 0x000000, emissive: new THREE.Color(c), emissiveIntensity: 2.2 });

/**
 * Weapon model pointing down -Z, origin at the grip. Returns { root, muzzle, spinner }.
 */
export function buildWeapon(id) {
  const root = new THREE.Group();
  const metal = gunMetal();
  const dark = gunDark();
  const muzzle = new THREE.Object3D();
  let spinner = null;
  const add = (m) => {
    root.add(m);
    return m;
  };
  switch (id) {
    case 'ripper': {
      add(box(0.12, 0.14, 0.5, dark, 0, 0.04, -0.15));
      const drum = add(cyl(0.16, 0.16, 0.1, 20, metal, 0, 0.09, -0.32));
      drum.rotation.x = Math.PI / 2;
      drum.rotation.z = Math.PI / 2;
      add(cyl(0.11, 0.11, 0.11, 20, glowMat(0x9fdcff), 0, 0.09, -0.32)).rotation.z = Math.PI / 2;
      add(box(0.05, 0.05, 0.38, metal, 0.09, 0.0, -0.4));
      add(box(0.05, 0.05, 0.38, metal, -0.09, 0.0, -0.4));
      add(box(0.06, 0.16, 0.08, dark, 0, -0.08, 0.02));
      muzzle.position.set(0, 0.09, -0.62);
      break;
    }
    case 'rotary': {
      add(box(0.14, 0.14, 0.34, dark, 0, 0.03, -0.08));
      spinner = new THREE.Group();
      spinner.position.set(0, 0.04, -0.3);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const b = cyl(0.018, 0.018, 0.5, 6, metal, Math.cos(a) * 0.045, Math.sin(a) * 0.045, -0.2);
        b.rotation.x = Math.PI / 2;
        spinner.add(b);
      }
      const collar = cyl(0.07, 0.07, 0.05, 12, dark, 0, 0, -0.42);
      collar.rotation.x = Math.PI / 2;
      spinner.add(collar);
      add(spinner);
      add(box(0.05, 0.12, 0.12, metal, 0.1, 0.04, -0.05));
      add(box(0.06, 0.16, 0.08, dark, 0, -0.08, 0.03));
      muzzle.position.set(0, 0.04, -0.75);
      break;
    }
    case 'blaster': {
      add(box(0.09, 0.12, 0.3, dark, 0, 0.03, -0.1));
      add(box(0.06, 0.06, 0.2, metal, 0, 0.06, -0.3));
      add(box(0.11, 0.03, 0.12, glowMat(0xff6af0), 0, 0.1, -0.12));
      add(box(0.06, 0.14, 0.07, dark, 0, -0.07, 0.02));
      muzzle.position.set(0, 0.06, -0.42);
      break;
    }
    case 'lobber': {
      add(box(0.14, 0.12, 0.3, dark, 0, 0.02, -0.08));
      const tube = add(cyl(0.08, 0.08, 0.42, 14, metal, 0, 0.06, -0.3));
      tube.rotation.x = Math.PI / 2;
      add(cyl(0.085, 0.085, 0.04, 14, glowMat(0x9cff6a), 0, 0.06, -0.48)).rotation.x = Math.PI / 2;
      add(box(0.06, 0.16, 0.08, dark, 0, -0.08, 0.02));
      muzzle.position.set(0, 0.06, -0.52);
      break;
    }
    case 'plasma': {
      add(box(0.13, 0.15, 0.36, dark, 0, 0.03, -0.1));
      const coil = add(cyl(0.07, 0.09, 0.28, 12, metal, 0, 0.05, -0.36));
      coil.rotation.x = Math.PI / 2;
      for (let i = 0; i < 3; i++) {
        const r = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.015, 6, 16), glowMat(0xff8a2a));
        r.position.set(0, 0.05, -0.27 - i * 0.08);
        root.add(r);
      }
      add(box(0.06, 0.16, 0.08, dark, 0, -0.08, 0.03));
      muzzle.position.set(0, 0.05, -0.52);
      break;
    }
    case 'lance': {
      add(box(0.08, 0.12, 0.5, dark, 0, 0.03, -0.12));
      const barrel = add(cyl(0.025, 0.03, 0.7, 8, metal, 0, 0.06, -0.6));
      barrel.rotation.x = Math.PI / 2;
      add(box(0.04, 0.04, 0.6, glowMat(0xff3030), 0, 0.11, -0.4));
      add(cyl(0.04, 0.04, 0.18, 10, metal, 0, 0.15, -0.15)).rotation.x = Math.PI / 2; // scope
      add(box(0.06, 0.16, 0.08, dark, 0, -0.08, 0.06));
      add(box(0.07, 0.1, 0.25, dark, 0, 0.0, 0.2));
      muzzle.position.set(0, 0.06, -0.96);
      break;
    }
    case 'mortar': {
      add(box(0.2, 0.2, 0.4, dark, 0, 0.04, -0.06));
      const tube = add(cyl(0.13, 0.15, 0.55, 14, metal, 0, 0.1, -0.38));
      tube.rotation.x = Math.PI / 2;
      add(cyl(0.135, 0.135, 0.05, 14, glowMat(0x6affd4), 0, 0.1, -0.66)).rotation.x = Math.PI / 2;
      add(box(0.24, 0.06, 0.2, metal, 0, -0.08, -0.1));
      add(box(0.07, 0.18, 0.09, dark, 0, -0.1, 0.04));
      muzzle.position.set(0, 0.1, -0.7);
      break;
    }
    case 'mender': {
      add(box(0.1, 0.12, 0.28, dark, 0, 0.03, -0.08));
      const emitter = add(cyl(0.05, 0.08, 0.16, 10, metal, 0, 0.05, -0.3));
      emitter.rotation.x = Math.PI / 2;
      add(new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), glowMat(0x6aff9c))).position.set(0, 0.05, -0.4);
      add(box(0.06, 0.15, 0.08, dark, 0, -0.08, 0.02));
      muzzle.position.set(0, 0.05, -0.42);
      break;
    }
    default:
      add(box(0.1, 0.1, 0.4, dark, 0, 0, -0.1));
      muzzle.position.set(0, 0, -0.35);
  }
  root.add(muzzle);
  return { root, muzzle, spinner };
}

// -------------------------------------------------------------- structures
export function buildGenerator(team) {
  const tc = teamColor(team);
  const g = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({ color: 0x4a5058, roughness: 0.5, metalness: 0.7 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x202428, roughness: 0.7, metalness: 0.4 });
  const core = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: tc, emissiveIntensity: 2.5, transparent: true, opacity: 0.9 });
  g.add(box(2.4, 0.4, 3.2, dark, 0, 0.2, 0));
  g.add(box(2.0, 0.25, 2.8, metal, 0, 3.05, 0));
  for (const sx of [-0.85, 0.85]) for (const sz of [-1.2, 1.2]) g.add(box(0.25, 2.7, 0.25, metal, sx, 1.7, sz));
  const coreMesh = cyl(0.55, 0.55, 2.4, 20, core, 0, 1.7, 0);
  g.add(coreMesh);
  const rings = new THREE.Group();
  rings.position.y = 1.7;
  for (let i = 0; i < 3; i++) {
    const r = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.06, 6, 28), metal);
    r.rotation.x = Math.PI / 2;
    r.position.y = (i - 1) * 0.7;
    rings.add(r);
  }
  g.add(rings);
  // cable runs
  g.add(box(0.2, 0.1, 3.4, dark, 0.9, 0.05, 0));
  g.add(box(0.2, 0.1, 3.4, dark, -0.9, 0.05, 0));
  const light = new THREE.PointLight(tc, 60, 16, 2);
  light.position.y = 1.7;
  g.add(light);
  return { root: g, core: coreMesh, coreMat: core, rings, light };
}

export function buildTurret(team) {
  const tc = teamColor(team);
  const g = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({ color: 0x555b63, roughness: 0.45, metalness: 0.75 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x24282d, roughness: 0.6, metalness: 0.5 });
  const eye = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: tc, emissiveIntensity: 2 });
  g.add(cyl(0.7, 0.9, 0.5, 16, dark, 0, 0.25, 0));
  g.add(cyl(0.35, 0.45, 0.6, 12, metal, 0, 0.75, 0));
  const yawG = new THREE.Group();
  yawG.position.y = 1.15;
  g.add(yawG);
  yawG.add(box(1.1, 0.5, 0.9, metal, 0, 0.1, 0));
  const pitchG = new THREE.Group();
  pitchG.position.y = 0.15;
  yawG.add(pitchG);
  for (const sx of [-0.22, 0.22]) {
    const b = cyl(0.07, 0.09, 1.3, 8, dark, sx, 0, -0.75);
    b.rotation.x = Math.PI / 2;
    pitchG.add(b);
  }
  pitchG.add(box(0.5, 0.12, 0.1, eye, 0, 0.18, -0.46));
  return { root: g, yawG, pitchG, eyeMat: eye };
}

export function buildStation(team) {
  const tc = teamColor(team);
  const g = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({ color: 0x4d535b, roughness: 0.5, metalness: 0.7 });
  const pad = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: tc, emissiveIntensity: 1.2, transparent: true, opacity: 0.85 });
  g.add(cyl(1.25, 1.35, 0.12, 24, metal, 0, 0.06, 0));
  const padMesh = cyl(1.0, 1.0, 0.02, 24, pad, 0, 0.13, 0);
  g.add(padMesh);
  // arch
  g.add(box(0.2, 2.6, 0.3, metal, -1.2, 1.3, 0));
  g.add(box(0.2, 2.6, 0.3, metal, 1.2, 1.3, 0));
  g.add(box(2.6, 0.25, 0.4, metal, 0, 2.65, 0));
  const ringMat = new THREE.MeshBasicMaterial({ color: tc, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false });
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.0, 0.25, 24, 1, true), ringMat);
  ring.position.y = 1;
  g.add(ring);
  return { root: g, padMat: pad, ring, ringMat };
}

export function buildSensor(team) {
  const tc = teamColor(team);
  const g = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({ color: 0x5a6068, roughness: 0.5, metalness: 0.7 });
  const lightMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: tc, emissiveIntensity: 3 });
  g.add(cyl(0.5, 0.7, 0.4, 12, metal, 0, 0.2, 0));
  g.add(cyl(0.12, 0.18, 4.2, 8, metal, 0, 2.4, 0));
  const head = new THREE.Group();
  head.position.y = 4.6;
  g.add(head);
  const dish = new THREE.Mesh(new THREE.SphereGeometry(0.9, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.35), metal);
  dish.rotation.x = Math.PI / 2;
  dish.position.z = 0.2;
  dish.material.side = THREE.DoubleSide;
  head.add(dish);
  head.add(box(0.1, 0.1, 0.9, metal, 0, 0, -0.3));
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.15, 8, 6), lightMat);
  beacon.position.y = 5.3;
  g.add(beacon);
  return { root: g, head, beacon, lightMat };
}

/** Flag: pole + waving cloth. Cloth vertices animated in updateFlagCloth(). */
export function buildFlag(team) {
  const tc = teamColor(team);
  const g = new THREE.Group();
  const pole = cyl(0.04, 0.04, 2.6, 8, new THREE.MeshStandardMaterial({ color: 0xc8ccd0, metalness: 0.8, roughness: 0.3 }), 0, 1.3, 0);
  g.add(pole);
  g.add(new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 6), new THREE.MeshStandardMaterial({ color: tc, emissive: tc, emissiveIntensity: 1 }))).position.y = 2.65;
  const tex = canvasTex(128, 80, (ctx, w, h) => {
    ctx.fillStyle = '#' + tc.getHexString();
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(0,0,0,.35)';
    ctx.fillRect(0, h * 0.42, w, h * 0.16);
    // emblem: Ember = flame chevrons, Glacier = crystal
    ctx.fillStyle = 'rgba(255,255,255,.9)';
    ctx.beginPath();
    if (team === 0) {
      ctx.moveTo(w * 0.5, h * 0.12);
      ctx.lineTo(w * 0.66, h * 0.55);
      ctx.lineTo(w * 0.56, h * 0.48);
      ctx.lineTo(w * 0.5, h * 0.88);
      ctx.lineTo(w * 0.44, h * 0.48);
      ctx.lineTo(w * 0.34, h * 0.55);
    } else {
      ctx.moveTo(w * 0.5, h * 0.1);
      ctx.lineTo(w * 0.64, h * 0.5);
      ctx.lineTo(w * 0.5, h * 0.9);
      ctx.lineTo(w * 0.36, h * 0.5);
    }
    ctx.closePath();
    ctx.fill();
  }, false);
  const clothGeo = new THREE.PlaneGeometry(1.5, 0.95, 12, 6);
  clothGeo.translate(0.75, 0, 0);
  const cloth = new THREE.Mesh(clothGeo, new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.8, emissive: tc, emissiveIntensity: 0.25 }));
  cloth.position.set(0.04, 2.1, 0);
  cloth.castShadow = true;
  g.add(cloth);
  const base = clothGeo.attributes.position.array.slice();
  const light = new THREE.PointLight(tc, 40, 14, 2);
  light.position.y = 1.8;
  g.add(light);
  return { root: g, cloth, base, light };
}

export function updateFlagCloth(flag, t, speed = 0) {
  const pos = flag.cloth.geometry.attributes.position;
  const a = pos.array;
  const b = flag.base;
  const amp = 0.12 + Math.min(0.25, speed * 0.004);
  for (let i = 0; i < a.length; i += 3) {
    const x = b[i];
    const k = x / 1.5;
    a[i + 2] = Math.sin(t * 6 + x * 4.2) * amp * k + Math.sin(t * 3.3 + x * 2 + b[i + 1] * 3) * 0.05 * k;
    a[i + 1] = b[i + 1] - k * k * 0.08;
  }
  pos.needsUpdate = true;
  flag.cloth.geometry.computeVertexNormals();
}
