/**
 * Ridgerunners — procedural map generator.
 *
 * Produces a World (heightmap + collision boxes) plus all the gameplay
 * metadata for a map definition from defs.MAPS: base layouts, flag stands,
 * generators, turrets, inventory stations, sensor pylons, spawn points and
 * bot waypoints. Deterministic for a given map definition.
 *
 * Layout: team 0's base sits on the -X side, team 1's on +X, point-mirrored
 * so the map is fair. Each base stands on a flattened hilltop plateau.
 */
const { World } = require('../../public/rr/shared/world.js');
const defs = require('../../public/rr/shared/defs.js');

// ---------- seeded noise ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSimplex(seed) {
  const rnd = mulberry32(seed);
  const perm = new Uint8Array(512);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = p[i];
    p[i] = p[j];
    p[j] = t;
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const grad = [
    [1, 1], [-1, 1], [1, -1], [-1, -1],
    [1, 0], [-1, 0], [0, 1], [0, -1],
  ];
  const F2 = 0.5 * (Math.sqrt(3) - 1);
  const G2 = (3 - Math.sqrt(3)) / 6;
  return function noise(xin, yin) {
    const s = (xin + yin) * F2;
    const i = Math.floor(xin + s);
    const j = Math.floor(yin + s);
    const t = (i + j) * G2;
    const x0 = xin - (i - t);
    const y0 = yin - (j - t);
    const i1 = x0 > y0 ? 1 : 0;
    const j1 = x0 > y0 ? 0 : 1;
    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;
    const ii = i & 255;
    const jj = j & 255;
    let n = 0;
    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 > 0) {
      const g = grad[perm[ii + perm[jj]] & 7];
      t0 *= t0;
      n += t0 * t0 * (g[0] * x0 + g[1] * y0);
    }
    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 > 0) {
      const g = grad[perm[ii + i1 + perm[jj + j1]] & 7];
      t1 *= t1;
      n += t1 * t1 * (g[0] * x1 + g[1] * y1);
    }
    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 > 0) {
      const g = grad[perm[ii + 1 + perm[jj + 1]] & 7];
      t2 *= t2;
      n += t2 * t2 * (g[0] * x2 + g[1] * y2);
    }
    return 70 * n; // ~[-1, 1]
  };
}

function smoothstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// ---------- base layout (local space, +X faces the enemy) ----------
// Each entry: [minX, minY, minZ, maxX, maxY, maxZ, material]
const BUNKER = [
  // floor slab
  [-14, -2, -11, 14, 0.3, 11, 'floor'],
  // side walls
  [-14, 0.3, -11, 14, 7, -10.2, 'wall'],
  [-14, 0.3, 10.2, 14, 7, 11, 'wall'],
  // front wall (+X) with a doorway |z| < 2.6, height 4.6
  [13.2, 0.3, -10.2, 14, 7, -2.6, 'wall'],
  [13.2, 0.3, 2.6, 14, 7, 10.2, 'wall'],
  [13.2, 4.6, -2.6, 14, 7, 2.6, 'wall'],
  // back wall (-X) with a doorway
  [-14, 0.3, -10.2, -13.2, 7, -2.6, 'wall'],
  [-14, 0.3, 2.6, -13.2, 7, 10.2, 'wall'],
  [-14, 4.6, -2.6, -13.2, 7, 2.6, 'wall'],
  // roof
  [-14.6, 7, -11.6, 14.6, 8, 11.6, 'roof'],
  // roof parapets
  [-14.6, 8, -11.6, 14.6, 9, -11.0, 'trim'],
  [-14.6, 8, 11.0, 14.6, 9, 11.6, 'trim'],
  [14.0, 8, -11.0, 14.6, 9, -4, 'trim'],
  [14.0, 8, 4, 14.6, 9, 11.0, 'trim'],
  // interior divider shielding the generator
  [-6.5, 0.3, -5, -5.7, 4.4, 5, 'wall'],
  // door awnings / cover blocks outside the front door
  [17, 0, -7, 19, 2.6, -3.5, 'cover'],
  [17, 0, 3.5, 19, 2.6, 7, 'cover'],
];

const FLAG_STAND = [
  [38, -3, -4, 46, 2.5, 4, 'pad'],
  [41, -3, -9, 43, 7, -7.5, 'pillar'],
  [41, -3, 7.5, 43, 7, 9, 'pillar'],
  [41, 7, -9, 43, 8, 9, 'trim'], // lintel arch over the flag
];

function generateMap(mapId) {
  const def = defs.MAPS[mapId] || defs.MAPS[defs.MAP_ROTATION[0]];
  const { size, grid } = def;
  const half = size / 2;
  const cell = size / grid;
  const stride = grid + 1;
  const heights = new Float32Array(stride * stride);
  const noise = makeSimplex(def.seed);
  const noise2 = makeSimplex(def.seed * 31 + 7);
  const rnd = mulberry32(def.seed ^ 0x9e3779b9);

  const d = def.baseDistance;
  const zOff = (rnd() - 0.5) * 160;
  const bases = [
    { team: 0, x: -d / 2, z: zOff, facing: 1 },
    { team: 1, x: d / 2, z: -zOff, facing: -1 },
  ];
  const missionHalf = Math.min(half - 160, Math.max(560, d / 2 + 300));
  const A = def.amplitude;

  // Point-symmetric terrain: both teams get the same hills, mirrored.
  function rawHeight(x, z) {
    return 0.5 * (halfHeight(x, z) + halfHeight(-x, -z));
  }

  function halfHeight(x, z) {
    // fractal noise
    let amp = 1;
    let freq = 1 / 520;
    let h = 0;
    let norm = 0;
    for (let o = 0; o < 6; o++) {
      h += noise(x * freq, z * freq) * amp;
      norm += amp;
      amp *= def.roughness;
      freq *= 2.03;
    }
    h /= norm;
    // ridged component for sharp crests (great for launching)
    let r = 1 - Math.abs(noise2(x / 380, z / 380));
    r = r * r;
    h = h * 0.75 + (r - 0.45) * 0.55;
    let y = h * A * 1.4; // compensate for symmetric averaging

    // central divide or basin
    const cx = Math.exp(-((x / 90) ** 2));
    y += def.ridge * A * 0.45 * cx * (0.55 + 0.45 * noise(z / 200, 11.3));
    const v = Math.exp(-((x / (d * 0.33)) ** 2)) * Math.exp(-((z / 500) ** 2));
    y -= def.valley * A * 0.5 * v;

    // hills under each base
    for (const b of bases) {
      const dist = Math.hypot(x - b.x, z - b.z);
      y += def.baseHeight * A * 0.65 * Math.exp(-((dist / 210) ** 2));
    }

    // boundary mountains beyond the mission area
    const m = Math.max(Math.abs(x), Math.abs(z));
    const e = smoothstep(missionHalf * 0.92, half * 0.97, m);
    y += e * e * A * 2.6 * (0.8 + 0.4 * noise(x / 160, z / 160));
    return y;
  }

  for (let j = 0; j <= grid; j++) {
    for (let i = 0; i <= grid; i++) {
      heights[j * stride + i] = rawHeight(i * cell - half, j * cell - half);
    }
  }

  // flatten plateaus around bases (bunker + flag stand)
  for (const b of bases) {
    const cxp = b.x + b.facing * 18;
    let plateau = 0;
    let cnt = 0;
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      plateau += rawHeight(cxp + Math.cos(ang) * 30, b.z + Math.sin(ang) * 30);
      cnt++;
    }
    plateau = plateau / cnt + 2;
    b.y = plateau;
    for (let j = 0; j <= grid; j++) {
      for (let i = 0; i <= grid; i++) {
        const x = i * cell - half;
        const z = j * cell - half;
        // elongated along X to cover bunker → flag
        const lx = (x - cxp) / 1.35;
        const lz = z - b.z;
        const dist = Math.hypot(lx, lz);
        const w = 1 - smoothstep(44, 92, dist);
        if (w > 0) {
          const k = j * stride + i;
          heights[k] = heights[k] * (1 - w) + plateau * w;
        }
      }
    }
  }

  // ---------- structures ----------
  const boxes = [];
  const structures = [];
  const flags = [];
  const spawns = [[], []];
  const waypoints = [{}, {}];
  let sid = 1;

  function toWorld(b, lx, ly, lz) {
    return [b.x + b.facing * lx, b.y + ly, b.z + b.facing * lz];
  }
  function addLocalBox(b, row, kind) {
    const p1 = toWorld(b, row[0], row[1], row[2]);
    const p2 = toWorld(b, row[3], row[4], row[5]);
    boxes.push({
      min: [Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.min(p1[2], p2[2])],
      max: [Math.max(p1[0], p2[0]), Math.max(p1[1], p2[1]), Math.max(p1[2], p2[2])],
      kind,
      team: b.team,
      mat: row[6],
    });
  }

  for (const b of bases) {
    BUNKER.forEach((row) => addLocalBox(b, row, 'bunker'));
    FLAG_STAND.forEach((row) => addLocalBox(b, row, 'stand'));

    // generator (solid core)
    addLocalBox(b, [-10.5, 0.3, -1.4, -8.5, 3.4, 1.4, 'gen'], 'gen');
    structures.push({
      id: sid++, type: 'generator', team: b.team,
      pos: toWorld(b, -9.5, 0.3, 0), facing: b.facing,
    });
    // inventory stations inside, against side walls
    for (const lz of [-8.4, 8.4]) {
      structures.push({
        id: sid++, type: 'station', team: b.team,
        pos: toWorld(b, 4, 0.3, lz), facing: b.facing,
      });
    }
    // an outdoor station near the back door
    structures.push({
      id: sid++, type: 'station', team: b.team,
      pos: toWorld(b, -20, 0, 0), facing: b.facing,
    });
    // turrets on the front roof corners
    for (const lz of [-8, 8]) {
      structures.push({
        id: sid++, type: 'turret', team: b.team,
        pos: toWorld(b, 11.5, 8, lz), facing: b.facing,
      });
    }
    // sensor pylon at the rear of the roof
    structures.push({
      id: sid++, type: 'sensor', team: b.team,
      pos: toWorld(b, -11, 8, 0), facing: b.facing,
    });
    // vehicle bay: terminal beside the bunker with a launch pad next to it
    addLocalBox(b, [-11, -0.4, -43, -1, 0.12, -33, 'pad'], 'vpad');
    structures.push({
      id: sid++, type: 'vbay', team: b.team,
      pos: toWorld(b, -6, 0, -30), facing: b.facing,
      pad: toWorld(b, -6, 0.12, -38),
    });

    flags.push({ team: b.team, pos: toWorld(b, 42, 2.5, 0) });

    // spawns: on the plateau around the bunker plus inside
    for (const [lx, lz] of [[-22, -16], [-22, 16], [0, -20], [0, 20], [22, -18], [22, 18], [6, -4], [6, 4], [-28, 0]]) {
      const p = toWorld(b, lx, 0, lz);
      p[1] = lx === 6 ? b.y + 0.3 : b.y + 0.05;
      spawns[b.team].push(p);
    }

    waypoints[b.team] = {
      frontOut: toWorld(b, 24, 0.5, 0),
      frontIn: toWorld(b, 9, 0.5, 0),
      gen: toWorld(b, -4, 0.5, 0),
      backOut: toWorld(b, -22, 0.5, 0),
      roof: toWorld(b, 0, 8.2, 0),
      flag: toWorld(b, 42, 2.5, 0),
      vbay: toWorld(b, -6, 0.3, -30),
      center: [b.x, b.y, b.z],
    };
  }

  const world = new World({
    size,
    grid,
    heights,
    boxes,
    missionHalf,
    meta: {
      mapId: def.id,
      name: def.name,
      palette: def.palette,
      weather: def.weather,
      time: def.time,
      bases: bases.map((b) => ({ team: b.team, x: b.x, y: b.y, z: b.z, facing: b.facing })),
    },
  });
  world.quantize();

  // make sure spawn points sit on top of whatever ground is there after quantising
  for (const list of spawns) {
    for (const p of list) {
      p[1] = Math.max(p[1], world.groundAt(p[0], p[2], p[1] + 1, 0.6, 1)) + 0.05;
    }
  }

  return { world, structures, flags, spawns, waypoints, def };
}

module.exports = { generateMap, makeSimplex, mulberry32 };
