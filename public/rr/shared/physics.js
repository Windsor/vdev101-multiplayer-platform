/**
 * Ridgerunners — shared player movement.
 *
 * stepPlayer() advances one player by exactly one fixed tick given one input
 * command. The server runs it authoritatively; the client runs the very same
 * code to predict its own movement and replays unacknowledged inputs after
 * each snapshot.
 *
 * Movement model:
 *   - Running: Quake-style friction + acceleration on walkable ground.
 *   - Skiing (hold JUMP on the ground): friction all but disappears. Gravity's
 *     component along the slope accelerates you downhill, and running uphill
 *     converts speed into height. Cresting a hill launches you.
 *   - Jetting (JET): thrust mostly upward, partly steerable with WASD.
 *     Lateral authority fades as you approach the armor's lateral jet speed,
 *     so real speed comes from skiing, not jets.
 *   - Energy: jets drain it, it regenerates otherwise.
 *   - Impact damage: hitting a surface hard along its normal hurts.
 */
(function (root, factory) {
  const mod = factory(
    typeof module === 'object' && module.exports ? require('./defs.js') : root.RR.defs
  );
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else (root.RR = root.RR || {}).physics = mod;
})(typeof self !== 'undefined' ? self : this, function (defs) {
  'use strict';

  const { PHYS, ARMORS, BTN, DT } = defs;
  const tmpN = [0, 1, 0];
  const tmpBoxes = [];

  /** Fresh movement state. */
  function makeMoveState(x, y, z, yaw) {
    return {
      x, y, z,
      vx: 0, vy: 0, vz: 0,
      yaw: yaw || 0,
      pitch: 0,
      energy: 0,
      onGround: false,
      skiing: false,
      jetting: false,
      groundNY: 1,
      lastButtons: 0,
      surface: 0, // 0 air, 1 terrain, 2 structure
    };
  }

  function copyMoveState(s, out) {
    out = out || {};
    out.x = s.x; out.y = s.y; out.z = s.z;
    out.vx = s.vx; out.vy = s.vy; out.vz = s.vz;
    out.yaw = s.yaw; out.pitch = s.pitch;
    out.energy = s.energy;
    out.onGround = s.onGround; out.skiing = s.skiing; out.jetting = s.jetting;
    out.groundNY = s.groundNY; out.lastButtons = s.lastButtons; out.surface = s.surface;
    return out;
  }

  /**
   * @param {object} s     movement state (mutated)
   * @param {object} cmd   { buttons, yaw, pitch }
   * @param {World}  world
   * @param {object} opt   { armor, regenMul, frozen, team, jetMul, runMul,
   *                         noRegen, anchored, drain } — armor id or def.
   *   team:     force fields of this team are passable
   *   jetMul:   jet thrust multiplier (Overdrive, Thruster Pack)
   *   runMul:   run speed multiplier (Bulwark)
   *   noRegen:  energy does not regenerate (static / EMP)
   *   anchored: Siege Anchor; no horizontal movement or jets
   *   drain:    extra energy drain per second (Phase Veil)
   * @returns {object|null} events: { impact: speed, jumped, landed }
   */
  function stepPlayer(s, cmd, world, opt) {
    const armor = typeof opt.armor === 'string' ? ARMORS[opt.armor] : opt.armor;
    const dt = DT;
    const b = cmd.buttons | 0;
    const pressed = b & ~s.lastButtons;
    let events = null;

    s.yaw = cmd.yaw;
    s.pitch = Math.max(-1.55, Math.min(1.55, cmd.pitch));

    if (opt.frozen) {
      s.vx = s.vy = s.vz = 0;
      s.lastButtons = b;
      return null;
    }
    const team = opt.team;
    const runSpeed = armor.runSpeed * (opt.runMul || 1);
    const jetMul = opt.jetMul || 1;

    // --- wish direction (horizontal, from WASD in the yaw frame) ---
    // yaw = 0 looks down -Z; positive yaw turns left (counter-clockwise from above).
    const fwdX = -Math.sin(s.yaw);
    const fwdZ = -Math.cos(s.yaw);
    const rightX = Math.cos(s.yaw);
    const rightZ = -Math.sin(s.yaw);
    let wx = 0;
    let wz = 0;
    if (b & BTN.FWD) { wx += fwdX; wz += fwdZ; }
    if (b & BTN.BACK) { wx -= fwdX; wz -= fwdZ; }
    if (b & BTN.RIGHT) { wx += rightX; wz += rightZ; }
    if (b & BTN.LEFT) { wx -= rightX; wz -= rightZ; }
    let wl = Math.sqrt(wx * wx + wz * wz);
    if (wl > 0) { wx /= wl; wz /= wl; }
    if (opt.anchored) {
      wx = wz = 0;
      wl = 0;
      if (s.onGround) {
        s.vx *= 0.8;
        s.vz *= 0.8;
      }
    }

    const wantSki = !!(b & BTN.JUMP);
    const onGround = s.onGround;
    const walkable = s.groundNY >= PHYS.walkableNormalY;

    // --- jump (edge-triggered) ---
    if ((pressed & BTN.JUMP) && onGround && !opt.anchored) {
      // jump mostly straight up, nudged by the surface normal on slopes
      if (s.vy < 0) s.vy = 0;
      s.vy += armor.jumpSpeed;
      s.onGround = false;
      events = events || {};
      events.jumped = true;
    }

    s.skiing = onGround && wantSki;

    // --- ground movement ---
    if (s.onGround && walkable && !s.skiing) {
      // friction
      const speed = Math.sqrt(s.vx * s.vx + s.vy * s.vy + s.vz * s.vz);
      if (speed > 0.0001) {
        const control = speed < PHYS.stopSpeed ? PHYS.stopSpeed : speed;
        let ns = speed - control * PHYS.groundFriction * dt;
        if (ns < 0) ns = 0;
        const k = ns / speed;
        s.vx *= k; s.vy *= k; s.vz *= k;
      }
      // acceleration toward wish
      if (wl > 0) {
        const cur = s.vx * wx + s.vz * wz;
        const add = runSpeed - cur;
        if (add > 0) {
          let acc = armor.runAccel * runSpeed * dt;
          if (acc > add) acc = add;
          s.vx += acc * wx;
          s.vz += acc * wz;
        }
      }
    } else if (s.onGround && s.skiing) {
      // near-frictionless; tiny steering authority
      const sp = Math.sqrt(s.vx * s.vx + s.vz * s.vz);
      if (sp > 0.0001) {
        const k = Math.max(0, 1 - PHYS.skiFriction * dt);
        s.vx *= k; s.vz *= k;
      }
      if (wl > 0) {
        const cur = s.vx * wx + s.vz * wz;
        if (cur < PHYS.airControlMaxSpeed) {
          s.vx += wx * PHYS.airControl * dt;
          s.vz += wz * PHYS.airControl * dt;
        }
      }
    } else if (!s.onGround && wl > 0) {
      // air control
      const cur = s.vx * wx + s.vz * wz;
      if (cur < PHYS.airControlMaxSpeed) {
        s.vx += wx * PHYS.airControl * dt;
        s.vz += wz * PHYS.airControl * dt;
      }
    }

    // --- jets ---
    const wantJet = !!(b & BTN.JET) && !opt.anchored;
    let jetting = false;
    if (wantJet && s.energy > 0 && (s.jetting || s.energy >= PHYS.jetStartMin)) {
      jetting = true;
      let latShare = 0;
      if (wl > 0) {
        const along = s.vx * wx + s.vz * wz;
        latShare = Math.min(0.95, armor.jetLateral * (jetMul > 1 ? 1.1 : 1)) * clamp(1 - along / (armor.jetMaxLateralSpeed * (jetMul > 1.2 ? 1.15 : 1)), 0, 1);
      }
      const a = armor.jetAccel * jetMul;
      const aUp = a * (1 - latShare * 0.35);
      const aLat = a * latShare;
      s.vy += aUp * dt;
      s.vx += wx * aLat * dt;
      s.vz += wz * aLat * dt;
      s.energy -= armor.jetDrain * (opt.jetDrainMul || 1) * dt;
      if (s.energy < 0) s.energy = 0;
      if (s.onGround && aUp > PHYS.gravity) s.onGround = false;
    } else if (!opt.noRegen) {
      s.energy += armor.energyRegen * (opt.regenMul || 1) * dt;
      if (s.energy > armor.energy) s.energy = armor.energy;
    }
    if (opt.drain) {
      s.energy -= opt.drain * dt;
      if (s.energy < 0) s.energy = 0;
    }
    if (s.energy > armor.energy) s.energy = armor.energy;
    s.jetting = jetting;

    // --- gravity & drag ---
    s.vy -= PHYS.gravity * dt;
    const sp2 = s.vx * s.vx + s.vy * s.vy + s.vz * s.vz;
    if (sp2 > 1) {
      const sp = Math.sqrt(sp2);
      let k = 1 - PHYS.airDrag * sp * dt;
      if (sp * k > PHYS.maxSpeed) k = PHYS.maxSpeed / sp;
      s.vx *= k; s.vy *= k; s.vz *= k;
    }

    // --- integrate with collision (sub-stepped to avoid tunnelling) ---
    const r = armor.radius;
    const h = armor.height;
    const moveLen = Math.sqrt(s.vx * s.vx + s.vy * s.vy + s.vz * s.vz) * dt;
    const steps = Math.max(1, Math.ceil(moveLen / 0.3));
    const sdt = dt / steps;
    let grounded = false;
    let groundNY = 1;
    let surface = 0;
    let maxImpact = 0;
    const wasGround = s.onGround;

    for (let k = 0; k < steps; k++) {
      s.x += s.vx * sdt;
      s.y += s.vy * sdt;
      s.z += s.vz * sdt;

      // boxes
      const near = world.boxesNear(s.x - r - 1, s.z - r - 1, s.x + r + 1, s.z + r + 1, tmpBoxes);
      for (let i = 0; i < near.length; i++) {
        const bx = near[i];
        if (bx.kind === 'field' && team != null && bx.team === team) continue;
        const ox1 = s.x + r - bx.min[0];
        const ox2 = bx.max[0] - (s.x - r);
        const oy1 = s.y + h - bx.min[1];
        const oy2 = bx.max[1] - s.y;
        const oz1 = s.z + r - bx.min[2];
        const oz2 = bx.max[2] - (s.z - r);
        if (ox1 <= 0 || ox2 <= 0 || oy1 <= 0 || oy2 <= 0 || oz1 <= 0 || oz2 <= 0) continue;
        // step up onto low ledges when walking
        if (oy2 <= PHYS.stepHeight && (wasGround || grounded) && s.vy <= 1) {
          s.y = bx.max[1];
          if (s.vy < 0) s.vy = 0;
          grounded = true;
          groundNY = 1;
          surface = 2;
          continue;
        }
        const ox = ox1 < ox2 ? -ox1 : ox2;
        const oy = oy1 < oy2 ? -oy1 : oy2;
        const oz = oz1 < oz2 ? -oz1 : oz2;
        const ax = Math.abs(ox);
        const ay = Math.abs(oy);
        const az = Math.abs(oz);
        if (ay <= ax && ay <= az) {
          s.y += oy;
          if (oy > 0) {
            // landed on top
            if (s.vy < 0) {
              if (-s.vy > maxImpact) maxImpact = -s.vy;
              s.vy = 0;
            }
            grounded = true;
            groundNY = 1;
            surface = 2;
          } else if (s.vy > 0) {
            s.vy = 0; // bonk head
          }
        } else if (ax <= az) {
          s.x += ox;
          if ((ox > 0 && s.vx < 0) || (ox < 0 && s.vx > 0)) {
            if (Math.abs(s.vx) > maxImpact) maxImpact = Math.abs(s.vx);
            s.vx = 0;
          }
        } else {
          s.z += oz;
          if ((oz > 0 && s.vz < 0) || (oz < 0 && s.vz > 0)) {
            if (Math.abs(s.vz) > maxImpact) maxImpact = Math.abs(s.vz);
            s.vz = 0;
          }
        }
      }

      // terrain
      const th = world.heightAt(s.x, s.z);
      if (s.y <= th) {
        s.y = th;
        const n = world.normalAt(s.x, s.z, tmpN);
        const vn = s.vx * n[0] + s.vy * n[1] + s.vz * n[2];
        if (vn < 0) {
          if (-vn > maxImpact) maxImpact = -vn;
          s.vx -= n[0] * vn;
          s.vy -= n[1] * vn;
          s.vz -= n[2] * vn;
        }
        grounded = true;
        groundNY = n[1];
        surface = 1;
      }
    }

    // ground probe: stay "on ground" if within a hair of the surface and not rising off it
    if (!grounded) {
      const th = world.heightAt(s.x, s.z);
      const n = world.normalAt(s.x, s.z, tmpN);
      const vn = s.vx * n[0] + s.vy * n[1] + s.vz * n[2];
      if (s.y - th < PHYS.groundSnap && vn <= 0.5) {
        grounded = true;
        groundNY = n[1];
        surface = 1;
      } else {
        const g = world.groundAt(s.x, s.z, s.y, r, 0.01, team);
        if (g > th && s.y - g < PHYS.groundSnap && s.vy <= 0.5) {
          grounded = true;
          groundNY = 1;
          surface = 2;
        }
      }
      // running downhill: hug the slope instead of bouncing off every bump
      if (!grounded && wasGround && !s.skiing && !jetting && !(pressed & BTN.JUMP) && s.vy <= 0) {
        const drop = s.y - th;
        if (drop > 0 && drop < 0.6 && n[1] >= PHYS.walkableNormalY) {
          s.y = th;
          const vn2 = s.vx * n[0] + s.vy * n[1] + s.vz * n[2];
          if (vn2 > 0) { s.vx -= n[0] * vn2; s.vy -= n[1] * vn2; s.vz -= n[2] * vn2; }
          grounded = true;
          groundNY = n[1];
          surface = 1;
        }
      }
    }

    if (grounded && !wasGround) {
      events = events || {};
      events.landed = true;
    }
    if (maxImpact > PHYS.impactThreshold) {
      events = events || {};
      events.impact = maxImpact;
    }

    s.onGround = grounded;
    s.groundNY = groundNY;
    s.surface = surface;
    s.skiing = grounded && wantSki;
    s.lastButtons = b;
    return events;
  }

  function impactDamage(speed, armorId) {
    const armor = ARMORS[armorId];
    const over = speed - PHYS.impactThreshold;
    if (over <= 0) return 0;
    return over * PHYS.impactDamagePerMs * armor.impactScale;
  }

  /** Muzzle / eye helpers shared by server & client. */
  function eyePos(s, armorId) {
    return [s.x, s.y + ARMORS[armorId].eye, s.z];
  }

  function aimDir(yaw, pitch) {
    const cp = Math.cos(pitch);
    return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
  }

  /** Projectile muzzle point: slightly right and below the eye, like a held weapon. */
  function muzzlePos(s, armorId) {
    const e = eyePos(s, armorId);
    const d = aimDir(s.yaw, s.pitch);
    const rx = Math.cos(s.yaw);
    const rz = -Math.sin(s.yaw);
    return [e[0] + d[0] * 0.6 + rx * 0.25, e[1] + d[1] * 0.6 - 0.2, e[2] + d[2] * 0.6 + rz * 0.25];
  }

  function clamp(v, a, b) {
    return v < a ? a : v > b ? b : v;
  }

  return { makeMoveState, copyMoveState, stepPlayer, impactDamage, eyePos, aimDir, muzzlePos, clamp };
});
