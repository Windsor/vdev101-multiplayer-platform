/**
 * Ridgerunners — shared vehicle movement.
 *
 * stepVehicle() advances one vehicle by one fixed tick from the pilot's input
 * command. The server runs it authoritatively and the pilot's client runs the
 * same code to predict, exactly like player movement.
 *
 * Flyers ('fly'): anti-grav hull that sinks slowly when idle. Mouse sets the
 * heading and nose pitch (turn-rate limited); W/S thrust along the nose,
 * A/D strafe, Space climbs, JET is an energy-hungry afterburner.
 *
 * Hover tanks ('hover'): ride a spring cushion over terrain and roofs, slide
 * downhill like a skier, W/S/A/D drive in the hull frame, Space hops, JET
 * boosts.
 */
(function (root, factory) {
  const mod = factory(
    typeof module === 'object' && module.exports ? require('./defs.js') : root.RR.defs
  );
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else (root.RR = root.RR || {}).vehicle = mod;
})(typeof self !== 'undefined' ? self : this, function (defs) {
  'use strict';

  const { PHYS, BTN, DT, VEHICLES } = defs;
  const tmpN = [0, 1, 0];
  const tmpBoxes = [];

  function makeVehicleState(kind, x, y, z, yaw) {
    const def = VEHICLES[kind];
    return {
      kind,
      x, y, z,
      vx: 0, vy: 0, vz: 0,
      yaw: yaw || 0,
      pitch: 0,
      roll: 0,
      energy: def.energy,
      onGround: false,
      lastButtons: 0,
    };
  }

  function copyVehicleState(s, out) {
    out = out || {};
    out.kind = s.kind;
    out.x = s.x; out.y = s.y; out.z = s.z;
    out.vx = s.vx; out.vy = s.vy; out.vz = s.vz;
    out.yaw = s.yaw; out.pitch = s.pitch; out.roll = s.roll;
    out.energy = s.energy; out.onGround = s.onGround; out.lastButtons = s.lastButtons;
    return out;
  }

  function wrap(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  /**
   * @param s     vehicle state (mutated)
   * @param cmd   pilot command { buttons, yaw, pitch } or null (unpiloted)
   * @param world World
   * @param opt   { team, disabled } disabled = EMP'd (no thrust)
   * @returns {object|null} { impact } when it hit something hard
   */
  function stepVehicle(s, cmd, world, opt) {
    const def = VEHICLES[s.kind];
    const dt = DT;
    opt = opt || {};
    const b = cmd && !opt.disabled ? cmd.buttons | 0 : 0;
    const pressed = b & ~s.lastButtons;
    let events = null;

    // --- orientation ---
    if (cmd) {
      const dyaw = wrap(cmd.yaw - s.yaw);
      const maxTurn = def.turnRate * dt;
      const turn = Math.max(-maxTurn, Math.min(maxTurn, dyaw));
      s.yaw = wrap(s.yaw + turn);
      const wantPitch = def.type === 'fly' ? Math.max(-0.85, Math.min(0.85, cmd.pitch)) : 0;
      const dp = wantPitch - s.pitch;
      s.pitch += Math.max(-maxTurn, Math.min(maxTurn, dp));
      const strafe = (b & BTN.RIGHT ? 1 : 0) - (b & BTN.LEFT ? 1 : 0);
      const wantRoll = def.type === 'fly' ? Math.max(-0.7, Math.min(0.7, -turn / dt * 0.28 - strafe * 0.25)) : 0;
      s.roll += (wantRoll - s.roll) * Math.min(1, dt * 5);
    } else {
      s.roll *= 1 - Math.min(1, dt * 2);
      if (def.type === 'fly') s.pitch *= 1 - Math.min(1, dt * 1.5);
    }

    const sy = Math.sin(s.yaw);
    const cy = Math.cos(s.yaw);
    const cp = Math.cos(s.pitch);
    const fwd = def.type === 'fly' ? [-sy * cp, Math.sin(s.pitch), -cy * cp] : [-sy, 0, -cy];
    const right = [cy, 0, -sy];

    // --- thrust ---
    let ax = 0, ay = 0, az = 0;
    const throttle = (b & BTN.FWD ? 1 : 0) - (b & BTN.BACK ? 0.6 : 0);
    const strafe = (b & BTN.RIGHT ? 0.6 : 0) - (b & BTN.LEFT ? 0.6 : 0);
    ax += (fwd[0] * throttle + right[0] * strafe) * def.accel;
    ay += fwd[1] * throttle * def.accel;
    az += (fwd[2] * throttle + right[2] * strafe) * def.accel;
    let boosting = false;
    if (b & BTN.JET && s.energy > 1) {
      boosting = true;
      ax += fwd[0] * def.boost;
      ay += fwd[1] * def.boost;
      az += fwd[2] * def.boost;
      s.energy -= def.boostDrain * dt;
      if (s.energy < 0) s.energy = 0;
    } else {
      s.energy = Math.min(def.energy, s.energy + def.regen * dt);
    }

    if (def.type === 'fly') {
      if (b & BTN.JUMP) ay += def.lift;
      // anti-grav: sink slowly when idle, fall properly when disabled
      ay -= PHYS.gravity * (opt.disabled ? 1 : 0.32);
      if (!cmd || opt.disabled) {
        // unpiloted craft settle to the ground
        ay -= PHYS.gravity * 0.2;
      }
    } else {
      // hover cushion over whatever is underneath
      const g = world.groundAt(s.x, s.z, s.y + 1, def.radius * 0.6, 1.5, opt.team);
      const target = g + def.hover;
      const above = s.y - target;
      if (above < def.hover * 1.6 && !opt.disabled) {
        ay += -above * 16 - s.vy * 4.5;
        s.onGround = true;
        // slide downhill like a skier
        const n = world.normalAt(s.x, s.z, tmpN);
        ax += n[0] * PHYS.gravity * 0.75;
        az += n[2] * PHYS.gravity * 0.75;
        if (pressed & BTN.JUMP && s.energy > 18) {
          s.vy += 10;
          s.energy -= 18;
        }
      } else {
        s.onGround = false;
      }
      ay -= PHYS.gravity * (s.onGround ? 0.25 : 1);
    }

    s.vx += ax * dt;
    s.vy += ay * dt;
    s.vz += az * dt;

    // --- drag ---
    const sp = Math.sqrt(s.vx * s.vx + s.vy * s.vy + s.vz * s.vz);
    if (sp > 0.01) {
      // quadratic drag plus gentle damping so idle craft settle
      const lin = def.type === 'fly' ? 0.35 : s.onGround ? (throttle || strafe ? 0.35 : 0.9) : 0.1;
      let k = 1 - (def.drag * sp + lin) * dt;
      const cap = def.maxSpeed * (boosting ? 1.3 : 1);
      if (sp * k > cap) k = Math.max(k * 0.98, cap / sp);
      if (k < 0) k = 0;
      s.vx *= k;
      s.vy *= k;
      s.vz *= k;
    }

    // --- integrate with collision ---
    const r = def.radius;
    const hh = def.height * 0.5;
    const moveLen = Math.sqrt(s.vx * s.vx + s.vy * s.vy + s.vz * s.vz) * dt;
    const steps = Math.max(1, Math.ceil(moveLen / 0.5));
    const sdt = dt / steps;
    let maxImpact = 0;
    for (let k = 0; k < steps; k++) {
      s.x += s.vx * sdt;
      s.y += s.vy * sdt;
      s.z += s.vz * sdt;
      // boxes (vehicle as an AABB around its centre)
      const near = world.boxesNear(s.x - r - 1, s.z - r - 1, s.x + r + 1, s.z + r + 1, tmpBoxes);
      for (let i = 0; i < near.length; i++) {
        const bx = near[i];
        if (bx.kind === 'field' && opt.team != null && bx.team === opt.team) continue;
        const ox1 = s.x + r - bx.min[0];
        const ox2 = bx.max[0] - (s.x - r);
        const oy1 = s.y + hh - bx.min[1];
        const oy2 = bx.max[1] - (s.y - hh);
        const oz1 = s.z + r - bx.min[2];
        const oz2 = bx.max[2] - (s.z - r);
        if (ox1 <= 0 || ox2 <= 0 || oy1 <= 0 || oy2 <= 0 || oz1 <= 0 || oz2 <= 0) continue;
        const ox = ox1 < ox2 ? -ox1 : ox2;
        const oy = oy1 < oy2 ? -oy1 : oy2;
        const oz = oz1 < oz2 ? -oz1 : oz2;
        const ax2 = Math.abs(ox), ay2 = Math.abs(oy), az2 = Math.abs(oz);
        if (ay2 <= ax2 && ay2 <= az2) {
          s.y += oy;
          if ((oy > 0 && s.vy < 0) || (oy < 0 && s.vy > 0)) {
            maxImpact = Math.max(maxImpact, Math.abs(s.vy));
            s.vy = 0;
          }
          if (oy > 0) s.onGround = true;
        } else if (ax2 <= az2) {
          s.x += ox;
          if ((ox > 0 && s.vx < 0) || (ox < 0 && s.vx > 0)) {
            maxImpact = Math.max(maxImpact, Math.abs(s.vx));
            s.vx *= -0.2;
          }
        } else {
          s.z += oz;
          if ((oz > 0 && s.vz < 0) || (oz < 0 && s.vz > 0)) {
            maxImpact = Math.max(maxImpact, Math.abs(s.vz));
            s.vz *= -0.2;
          }
        }
      }
      // terrain: keep the hull's belly above ground
      const th = world.heightAt(s.x, s.z);
      const belly = s.y - hh * 0.8;
      if (belly < th) {
        s.y = th + hh * 0.8;
        const n = world.normalAt(s.x, s.z, tmpN);
        const vn = s.vx * n[0] + s.vy * n[1] + s.vz * n[2];
        if (vn < 0) {
          maxImpact = Math.max(maxImpact, -vn);
          // bounce a little, scrub speed
          s.vx -= n[0] * vn * 1.3;
          s.vy -= n[1] * vn * 1.3;
          s.vz -= n[2] * vn * 1.3;
          s.vx *= 0.9;
          s.vz *= 0.9;
        }
        if (def.type === 'fly') s.onGround = true;
      } else if (def.type === 'fly') {
        s.onGround = belly - th < 0.3;
      }
    }
    // keep inside the world
    const lim = world.half - 10;
    if (s.x < -lim) { s.x = -lim; s.vx = Math.abs(s.vx) * 0.3; }
    if (s.x > lim) { s.x = lim; s.vx = -Math.abs(s.vx) * 0.3; }
    if (s.z < -lim) { s.z = -lim; s.vz = Math.abs(s.vz) * 0.3; }
    if (s.z > lim) { s.z = lim; s.vz = -Math.abs(s.vz) * 0.3; }
    if (s.y > 900) { s.y = 900; if (s.vy > 0) s.vy = 0; }

    if (maxImpact > 16) events = { impact: maxImpact };
    s.lastButtons = b;
    return events;
  }

  /** Damage from a collision at `speed` m/s. */
  function vehicleImpactDamage(kind, speed) {
    const over = speed - 16;
    if (over <= 0) return 0;
    return over * over * 0.45 * (VEHICLES[kind].mass / 1500);
  }

  /** Local offset → world for a vehicle state (yaw only, plus pitch for flyers). */
  function localToWorld(s, lx, ly, lz) {
    const sy = Math.sin(s.yaw);
    const cy = Math.cos(s.yaw);
    const sp = Math.sin(s.pitch);
    const cp = Math.cos(s.pitch);
    // pitch around the local X axis (nose up = positive pitch → -Z tilts up)
    const y1 = ly * cp - lz * sp;
    const z1 = ly * sp + lz * cp;
    return [s.x + lx * cy + z1 * sy, s.y + y1, s.z - lx * sy + z1 * cy];
  }

  /** Weapon muzzles in vehicle-local space, per vehicle and seat. */
  const MUZZLES = {
    gnat: [[[-0.95, -0.15, -2.9], [0.95, -0.15, -2.9]]],
    talon: [[[0, -0.6, -4.2]], [[0, -1.4, 0.2]]],
    ferry: [[]],
    crawler: [[[0, 0.4, -3.6]], [[0, 1.9, 0.4]]],
  };

  /** Where a seated player sits, vehicle-local. */
  const SEATS = {
    gnat: [[0, 0.2, -0.6]],
    talon: [[0, 0.4, -1.6], [0, 0.2, 0.6]],
    ferry: [[0, 0.6, -3], [-1.3, 0.2, -0.5], [1.3, 0.2, -0.5], [-1.3, 0.2, 1.8], [1.3, 0.2, 1.8]],
    crawler: [[0, 0.4, -1.2], [0, 1.4, 0.4]],
  };

  return { makeVehicleState, copyVehicleState, stepVehicle, vehicleImpactDamage, localToWorld, MUZZLES, SEATS };
});
