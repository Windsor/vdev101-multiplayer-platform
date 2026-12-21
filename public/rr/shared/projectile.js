/**
 * Ridgerunners — shared projectile flight.
 *
 * The server simulates projectiles authoritatively and additionally tests them
 * against players. Clients receive a spawn event (position + velocity) and
 * fly the same projectile locally with this code, so discs, grenades and
 * mortar shells follow identical arcs and bounces on every screen. Only
 * player hits and the final detonation come from the server.
 */
(function (root, factory) {
  const mod = factory(
    typeof module === 'object' && module.exports ? require('./defs.js') : root.RR.defs
  );
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else (root.RR = root.RR || {}).projectile = mod;
})(typeof self !== 'undefined' ? self : this, function (defs) {
  'use strict';

  function weaponDef(id) {
    return defs.WEAPONS[id] || defs.GRENADES[id] || defs.MINES[id];
  }

  function makeProjectile(id, wid, owner, team, pos, vel) {
    const w = weaponDef(wid);
    return {
      id,
      wid,
      w,
      owner,
      team,
      x: pos[0], y: pos[1], z: pos[2],
      px: pos[0], py: pos[1], pz: pos[2],
      vx: vel[0], vy: vel[1], vz: vel[2],
      age: 0,
      bounces: w.bounces || 0,
      resting: false,
      dead: false,
      stuck: false, // sticky charges: true once attached
      stuckAge: 0,
      stuckTo: null, // player / vehicle id when stuck to something that moves
      home: null, // homing target point [x,y,z], refreshed by the owner each tick
    };
  }

  /** Turn a homing projectile's velocity toward p.home by at most turn*dt radians. */
  function steer(p, turn, dt) {
    const sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);
    if (sp < 1e-3) return;
    let tx = p.home[0] - p.x;
    let ty = p.home[1] - p.y;
    let tz = p.home[2] - p.z;
    const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (tl < 1e-3) return;
    tx /= tl; ty /= tl; tz /= tl;
    const cx = p.vx / sp;
    const cy = p.vy / sp;
    const cz = p.vz / sp;
    const dot = Math.max(-1, Math.min(1, cx * tx + cy * ty + cz * tz));
    const ang = Math.acos(dot);
    const max = turn * dt;
    const k = ang <= max || ang < 1e-4 ? 1 : max / ang;
    let nx = cx + (tx - cx) * k;
    let ny = cy + (ty - cy) * k;
    let nz = cz + (tz - cz) * k;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    p.vx = (nx / nl) * sp;
    p.vy = (ny / nl) * sp;
    p.vz = (nz / nl) * sp;
  }

  /**
   * Advance one projectile by dt against the static world.
   * Returns null while flying, or { explode: true, point, normal } when it
   * should detonate, or { expire: true } when it simply disappears.
   * Sets p.bounced = true on ticks where it ricocheted (for sound effects).
   */
  function stepProjectile(p, world, dt) {
    const w = p.w;
    p.bounced = false;
    p.age += dt;
    p.px = p.x; p.py = p.y; p.pz = p.z;

    if (w.kind === 'bounce' && w.fuse && p.age >= w.fuse) {
      return { explode: true, point: [p.x, p.y, p.z], normal: [0, 1, 0] };
    }
    if (w.kind === 'sticky' && p.stuck) {
      p.stuckAge += dt;
      if (p.stuckAge >= w.fuse) return { explode: true, point: [p.x, p.y, p.z], normal: p.stuckN || [0, 1, 0] };
      return null;
    }
    if (p.age >= w.life) {
      if (w.kind === 'bounce' || w.kind === 'mine' || w.kind === 'sticky') {
        return { explode: true, point: [p.x, p.y, p.z], normal: [0, 1, 0] };
      }
      return { expire: true };
    }
    if (p.resting) return null;

    if (w.homing && p.home) steer(p, w.homing.turn, dt);
    p.vy -= (w.gravity || 0) * dt;
    const nx = p.x + p.vx * dt;
    const ny = p.y + p.vy * dt;
    const nz = p.z + p.vz * dt;
    const hit = world.raycast(p.x, p.y, p.z, nx, ny, nz, (w.size || 0) * 0.5, p.team);
    if (!hit) {
      p.x = nx; p.y = ny; p.z = nz;
      return null;
    }

    const n = hit.normal;
    const pt = hit.point;
    if (w.kind === 'proj') {
      if (p.bounces > 0) {
        p.bounces--;
        const vn = p.vx * n[0] + p.vy * n[1] + p.vz * n[2];
        p.vx -= 2 * vn * n[0];
        p.vy -= 2 * vn * n[1];
        p.vz -= 2 * vn * n[2];
        p.x = pt[0] + n[0] * 0.05;
        p.y = pt[1] + n[1] * 0.05;
        p.z = pt[2] + n[2] * 0.05;
        p.bounced = true;
        return null;
      }
      return { explode: true, point: pt, normal: n };
    }

    if (w.kind === 'bounce') {
      if (w.contact && p.age >= (w.armTime || 0)) {
        return { explode: true, point: pt, normal: n };
      }
      const vn = p.vx * n[0] + p.vy * n[1] + p.vz * n[2];
      const e = w.restitution || 0.4;
      p.vx -= (1 + e) * vn * n[0];
      p.vy -= (1 + e) * vn * n[1];
      p.vz -= (1 + e) * vn * n[2];
      // tangential friction
      p.vx *= 0.82; p.vy *= 0.82; p.vz *= 0.82;
      p.x = pt[0] + n[0] * 0.06;
      p.y = pt[1] + n[1] * 0.06;
      p.z = pt[2] + n[2] * 0.06;
      p.bounced = Math.abs(vn) > 2;
      const sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);
      if (sp < 2.5 && n[1] > 0.6) {
        p.resting = true;
        p.vx = p.vy = p.vz = 0;
      }
      return null;
    }

    if (w.kind === 'sticky') {
      p.x = pt[0] + n[0] * 0.08;
      p.y = pt[1] + n[1] * 0.08;
      p.z = pt[2] + n[2] * 0.08;
      p.vx = p.vy = p.vz = 0;
      p.stuck = true;
      p.resting = true;
      p.stuckN = n;
      return null;
    }

    if (w.kind === 'mine') {
      p.x = pt[0] + n[0] * 0.1;
      p.y = pt[1] + n[1] * 0.1;
      p.z = pt[2] + n[2] * 0.1;
      p.vx = p.vy = p.vz = 0;
      p.resting = true;
      return null;
    }
    return { explode: true, point: pt, normal: n };
  }

  /**
   * Segment (a→b) vs player AABB, inflated by r. Returns t in [0,1] or -1.
   * Player box: centre x/z, feet y, half-width rad, height h.
   */
  function segPlayer(ax, ay, az, bx, by, bz, px, py, pz, rad, h, r) {
    const minX = px - rad - r, maxX = px + rad + r;
    const minY = py - r, maxY = py + h + r;
    const minZ = pz - rad - r, maxZ = pz + rad + r;
    let tmin = 0;
    let tmax = 1;
    const o = [ax, ay, az];
    const d = [bx - ax, by - ay, bz - az];
    const mn = [minX, minY, minZ];
    const mx = [maxX, maxY, maxZ];
    for (let k = 0; k < 3; k++) {
      if (Math.abs(d[k]) < 1e-9) {
        if (o[k] < mn[k] || o[k] > mx[k]) return -1;
        continue;
      }
      const inv = 1 / d[k];
      let t1 = (mn[k] - o[k]) * inv;
      let t2 = (mx[k] - o[k]) * inv;
      if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return -1;
    }
    return tmin;
  }

  /** Initial velocity for a shot: aim direction × speed + inherited shooter velocity. */
  function launchVelocity(wid, dir, shooterVel) {
    const w = weaponDef(wid);
    const inh = w.inherit || 0;
    return [
      dir[0] * w.speed + shooterVel[0] * inh,
      dir[1] * w.speed + shooterVel[1] * inh,
      dir[2] * w.speed + shooterVel[2] * inh,
    ];
  }

  /** Apply a deterministic cone spread to a unit direction. */
  function applySpread(dir, spread, seq, salt) {
    if (!spread) return dir;
    const s = defs.spreadFor(seq, salt);
    // build a basis around dir
    let ux = 0, uy = 1, uz = 0;
    if (Math.abs(dir[1]) > 0.95) { ux = 1; uy = 0; }
    // right = dir × up
    let rx = dir[1] * uz - dir[2] * uy;
    let ry = dir[2] * ux - dir[0] * uz;
    let rz = dir[0] * uy - dir[1] * ux;
    const rl = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1;
    rx /= rl; ry /= rl; rz /= rl;
    // up2 = right × dir
    const vx = ry * dir[2] - rz * dir[1];
    const vy = rz * dir[0] - rx * dir[2];
    const vz = rx * dir[1] - ry * dir[0];
    const ox = dir[0] + (rx * s[0] + vx * s[1]) * spread;
    const oy = dir[1] + (ry * s[0] + vy * s[1]) * spread;
    const oz = dir[2] + (rz * s[0] + vz * s[1]) * spread;
    const l = Math.sqrt(ox * ox + oy * oy + oz * oz);
    return [ox / l, oy / l, oz / l];
  }

  /** Segment (a→b) vs sphere at c with radius r. Returns t in [0,1] or -1. */
  function segSphere(ax, ay, az, bx, by, bz, cx, cy, cz, r) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const fx = ax - cx, fy = ay - cy, fz = az - cz;
    const a = dx * dx + dy * dy + dz * dz;
    const c = fx * fx + fy * fy + fz * fz - r * r;
    if (c <= 0) return 0;
    if (a < 1e-12) return -1;
    const b = 2 * (fx * dx + fy * dy + fz * dz);
    const disc = b * b - 4 * a * c;
    if (disc < 0) return -1;
    const t = (-b - Math.sqrt(disc)) / (2 * a);
    return t >= 0 && t <= 1 ? t : -1;
  }

  return { weaponDef, makeProjectile, stepProjectile, segPlayer, segSphere, launchVelocity, applySpread, steer };
});
