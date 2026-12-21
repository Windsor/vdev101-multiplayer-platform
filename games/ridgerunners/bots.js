/**
 * Ridgerunners — bot AI.
 *
 * Bots produce exactly the same input commands as human players (buttons +
 * yaw/pitch + weapon slot), so they obey the same physics and rules.
 *
 * Roles:
 *   offense  – light cappers: ski + jet to the enemy flag, run it home
 *   defense  – heavies that hold the flag stand and return dropped flags
 *   midfield – mediums that hunt carriers and escort friendly cappers
 *   raider   – push into the enemy bunker and destroy the generator
 *   engineer – mender-pack defenders who repair the generator and turrets
 *
 * Movement is a simple but effective controller: ski whenever the ground ahead
 * slopes down or momentum is high, jet to keep clearance over terrain ahead,
 * glide when energy is low, and walk indoors. Aiming leads targets using the
 * real projectile speed, inheritance and gravity, then adds skill-scaled error.
 */
const defs = require('../../public/rr/shared/defs.js');
const physics = require('../../public/rr/shared/physics.js');

const { BTN, ARMORS, WEAPONS, PHYS } = defs;

const SKILL = {
  easy: { aimErr: 0.1, react: 0.8, turn: 3.5, fireCone: 0.05, lead: 0.55, jetSkill: 0.6, strafe: 0.3 },
  normal: { aimErr: 0.055, react: 0.5, turn: 6, fireCone: 0.06, lead: 0.8, jetSkill: 0.8, strafe: 0.6 },
  hard: { aimErr: 0.03, react: 0.32, turn: 9, fireCone: 0.07, lead: 0.92, jetSkill: 0.92, strafe: 0.85 },
  elite: { aimErr: 0.015, react: 0.18, turn: 14, fireCone: 0.08, lead: 1.0, jetSkill: 1.0, strafe: 1 },
};

const CALLSIGNS = [
  'Kestrel', 'Ashwing', 'Halcyon', 'Torque', 'Vesper', 'Cobalt', 'Riptide', 'Sable', 'Quill', 'Marrow',
  'Talon', 'Brisk', 'Cinder', 'Gale', 'Nimbus', 'Ostrich', 'Pike', 'Rook', 'Scree', 'Thistle',
  'Umber', 'Vane', 'Wren', 'Yarrow', 'Zephyr', 'Ballast', 'Corvid', 'Dusk', 'Ember', 'Flint',
  'Gannet', 'Harrow', 'Ibex', 'Jackal', 'Kiln', 'Lumen', 'Mistral', 'Nettle', 'Onyx', 'Petrel',
  'Quarry', 'Rime', 'Skua', 'Tern', 'Ursa', 'Vireo', 'Whit', 'Xeric', 'Yawl', 'Zinc',
  'Anvil', 'Bramble', 'Crag', 'Drift', 'Escarp', 'Fathom', 'Grit', 'Hollow', 'Ingot', 'Jolt',
];

function botName(used) {
  for (let i = 0; i < 200; i++) {
    const n = CALLSIGNS[Math.floor(Math.random() * CALLSIGNS.length)];
    if (!used.has(n)) return n;
  }
  return `Runner${Math.floor(Math.random() * 999)}`;
}

const ROLE_ORDER = ['offense', 'defense', 'midfield', 'offense', 'engineer', 'raider', 'midfield', 'offense', 'defense', 'raider', 'midfield', 'offense', 'defense', 'midfield', 'offense', 'defense'];

const LOADOUTS = {
  offense: [
    { armor: 'light', weapons: ['ripper', 'rotary', 'lobber'], pack: 'capacitor', grenade: 'concussion', mine: 'mine' },
    { armor: 'light', weapons: ['ripper', 'rotary', 'plasma'], pack: 'thruster', grenade: 'grenade', mine: 'mine' },
    { armor: 'scout', weapons: ['ripper', 'limpet'], pack: 'veilpack', grenade: 'flare', mine: 'staticmine' },
    { armor: 'light', weapons: ['ripper', 'scatter', 'needle'], pack: 'dp_rally', grenade: 'smoke', mine: 'mine' },
  ],
  sniper: [
    { armor: 'light', weapons: ['lance', 'ripper', 'rotary'], pack: 'capacitor', grenade: 'flare', mine: 'mine' },
    { armor: 'scout', weapons: ['lance', 'needle'], pack: 'dp_watcher', grenade: 'smoke', mine: 'staticmine' },
  ],
  defense: [
    { armor: 'heavy', weapons: ['ripper', 'rotary', 'plasma', 'mortar', 'lobber'], pack: 'aegis', grenade: 'grenade', mine: 'mine' },
    { armor: 'heavy', weapons: ['mortar', 'ripper', 'rotary', 'plasma', 'scatter'], pack: 'dp_sentry', grenade: 'concussion', mine: 'bouncer' },
    { armor: 'titan', weapons: ['sunhammer', 'mortar', 'hailstorm', 'rotary', 'seeker', 'flamer'], pack: 'aegis', grenade: 'incendiary', mine: 'clustermine' },
    { armor: 'warden', weapons: ['ripper', 'rotary', 'static', 'seeker'], pack: 'dp_barrier', grenade: 'smoke', mine: 'clustermine' },
  ],
  midfield: [
    { armor: 'medium', weapons: ['ripper', 'rotary', 'plasma', 'seeker'], pack: 'aegis', grenade: 'grenade', mine: 'mine' },
    { armor: 'medium', weapons: ['ripper', 'rotary', 'siphon', 'lobber'], pack: 'capacitor', grenade: 'empgren', mine: 'mine' },
    { armor: 'assault', weapons: ['ripper', 'breacher', 'scatter', 'rotary'], pack: 'thruster', grenade: 'concussion', mine: 'bouncer' },
  ],
  raider: [
    { armor: 'medium', weapons: ['plasma', 'ripper', 'rotary', 'lobber'], pack: 'munitions', grenade: 'grenade', mine: 'mine' },
    { armor: 'assault', weapons: ['breacher', 'ripper', 'flamer', 'scatter'], pack: 'munitions', grenade: 'incendiary', mine: 'mine' },
  ],
  engineer: [
    { armor: 'engineer', weapons: ['ripper', 'rotary', 'arc'], pack: 'dp_sentry', grenade: 'empgren', mine: 'mine' },
    { armor: 'engineer', weapons: ['ripper', 'static', 'arc'], pack: 'dp_nest', grenade: 'smoke', mine: 'staticmine' },
    { armor: 'engineer', weapons: ['ripper', 'rotary', 'flamer'], pack: 'dp_depot', grenade: 'grenade', mine: 'mine' },
    { armor: 'medium', weapons: ['ripper', 'rotary', 'plasma', 'lobber'], pack: 'mender', grenade: 'grenade', mine: 'mine' },
  ],
};

class BotBrain {
  constructor(match, player, skill) {
    this.match = match;
    this.p = player;
    this.skill = SKILL[skill] || SKILL.normal;
    const mates = [...match.players.values()].filter((q) => q.isBot && q.team === player.team).length;
    this.role = ROLE_ORDER[mates % ROLE_ORDER.length];
    this.variant = this.role === 'offense' && Math.random() < 0.2 ? 'sniper' : this.role;
    this.reset();
  }

  reset() {
    this.target = null;
    this.targetSeenAt = 0;
    this.scanTimer = 0;
    this.aimYaw = 0;
    this.aimPitch = 0;
    this.errYaw = 0;
    this.errPitch = 0;
    this.errTimer = 0;
    this.strafeDir = 1;
    this.strafeTimer = 0;
    this.patrol = null;
    this.patrolTimer = 0;
    this.stuckTimer = 0;
    this.lastPos = null;
    this.unstick = 0;
    this.grenadeTimer = 2 + Math.random() * 4;
    this.weaponIdx = 0;
    this.goalTimer = 0;
    this.pathStage = 0;
    this.time = 0;
    this.abilityTimer = 1 + Math.random() * 2;
    this.deployTimer = 4 + Math.random() * 6;
    this.deployLook = false;
  }

  preferredLoadout() {
    const opts = LOADOUTS[this.variant] || LOADOUTS[this.role];
    return opts[Math.floor(Math.random() * opts.length)];
  }

  onSpawn() {
    this.target = null;
    this.pathStage = 0;
    this.aimYaw = this.p.move.yaw;
    this.aimPitch = 0;
  }

  onDeath() {
    // occasionally rethink the loadout between lives
    if (Math.random() < 0.25) this.p.pending = defs.sanitizeLoadout(this.preferredLoadout());
  }

  // ------------------------------------------------------------- helpers
  pos() {
    return this.p.move;
  }

  enemyTeam() {
    return 1 - this.p.team;
  }

  centerOf(q) {
    const a = ARMORS[q.armor];
    return [q.move.x, q.move.y + a.height * 0.5, q.move.z];
  }

  visible(q) {
    const e = physics.eyePos(this.p.move, this.p.armor);
    const c = this.centerOf(q);
    return this.match.world.lineOfSight(e[0], e[1], e[2], c[0], c[1], c[2]);
  }

  insideBase(team) {
    const b = this.match.world.meta.bases[team];
    const m = this.p.move;
    return Math.abs(m.x - b.x) < 14 && Math.abs(m.z - b.z) < 11 && m.y < b.y + 6.5;
  }

  // ---------------------------------------------------------------- think
  think(dt) {
    const p = this.p;
    const m = this.match;
    this.time += dt;
    const cmd = { buttons: 0, yaw: this.aimYaw, pitch: this.aimPitch, w: this.weaponIdx };
    if (!p.alive) {
      cmd.buttons = Math.random() < 0.1 ? BTN.FIRE : 0;
      return cmd;
    }
    if (m.state === 'warmup') return cmd;

    const goal = this.exitBuilding(this.chooseGoal(dt));
    this.updateTarget(dt);

    // movement toward goal
    let buttons = this.navigate(goal, dt);

    // aiming + firing
    const tgt = this.target ? m.players.get(this.target) : null;
    let wantYaw;
    let wantPitch;
    let firing = false;
    const structTarget = !tgt && goal.shoot ? goal.shoot : null;
    if (tgt && tgt.alive && this.time - this.targetSeenAt >= this.skill.react) {
      const sol = this.aimAt(tgt);
      wantYaw = sol.yaw;
      wantPitch = sol.pitch;
      firing = sol.ok;
      this.weaponIdx = sol.weaponIdx;
      buttons = this.combatMove(buttons, tgt, dt);
    } else if (structTarget) {
      const sol = this.aimAtPoint(structTarget, [0, 0, 0], false);
      wantYaw = sol.yaw;
      wantPitch = sol.pitch;
      firing = sol.ok;
      this.weaponIdx = sol.weaponIdx;
    } else if (goal.repair) {
      const e = physics.eyePos(p.move, p.armor);
      const d = [goal.repair[0] - e[0], goal.repair[1] - e[1], goal.repair[2] - e[2]];
      wantYaw = Math.atan2(-d[0], -d[2]);
      wantPitch = Math.atan2(d[1], Math.hypot(d[0], d[2]));
      const idx = p.weapons.indexOf('mender');
      if (idx >= 0) {
        this.weaponIdx = idx;
        firing = Math.hypot(d[0], d[1], d[2]) < 8;
      }
    } else {
      wantYaw = this.moveYaw != null ? this.moveYaw : this.aimYaw;
      wantPitch = -0.05;
    }

    // smooth aim with a turn-rate limit and wandering error
    this.errTimer -= dt;
    if (this.errTimer <= 0) {
      this.errTimer = 0.25 + Math.random() * 0.35;
      this.errYawT = (Math.random() - 0.5) * 2 * this.skill.aimErr;
      this.errPitchT = (Math.random() - 0.5) * 2 * this.skill.aimErr;
    }
    this.errYaw += ((this.errYawT || 0) - this.errYaw) * Math.min(1, dt * 4);
    this.errPitch += ((this.errPitchT || 0) - this.errPitch) * Math.min(1, dt * 4);
    const turn = this.skill.turn * dt;
    let dy = wantYaw + this.errYaw - this.aimYaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    this.aimYaw += Math.max(-turn, Math.min(turn, dy));
    this.aimPitch += Math.max(-turn, Math.min(turn, wantPitch + this.errPitch - this.aimPitch));
    this.aimPitch = Math.max(-1.5, Math.min(1.5, this.aimPitch));
    if (this.aimYaw > Math.PI) this.aimYaw -= Math.PI * 2;
    if (this.aimYaw < -Math.PI) this.aimYaw += Math.PI * 2;

    // movement buttons were computed against moveYaw; re-express them relative to aim yaw
    buttons = this.reframe(buttons, this.aimYaw);

    if (firing && Math.abs(dy) < this.skill.fireCone + 0.02) buttons |= BTN.FIRE;

    // grenades at close range, repair kit when hurt
    this.grenadeTimer -= dt;
    if (tgt && tgt.alive && this.grenadeTimer <= 0 && p.grenades > 0) {
      const d = Math.hypot(tgt.move.x - p.move.x, tgt.move.z - p.move.z);
      if (d < 22 && Math.random() < 0.5) buttons |= BTN.GRENADE;
      this.grenadeTimer = 3 + Math.random() * 5;
    }
    if (p.hp < ARMORS[p.armor].health * 0.4 && p.repairKit > 0) buttons |= BTN.USE;
    // defenders drop mines on the flag stand
    if (this.role === 'defense' && p.mines > 0 && goal.atHome && Math.random() < 0.004) buttons |= BTN.MINE;

    buttons |= this.specials(goal, tgt, dt);
    // deploying: look at the ground in front, then press the pack key
    if (this.deployLook) {
      this.aimPitch = -0.75;
      buttons |= BTN.PACK;
      this.deployLook = false;
    }

    cmd.buttons = buttons;
    cmd.yaw = this.aimYaw;
    cmd.pitch = this.aimPitch;
    cmd.w = Math.min(this.weaponIdx, p.weapons.length - 1);
    return cmd;
  }

  /** Rally beacon spawning for offense when the team has one up. */
  wantsRally() {
    if (this.role !== 'offense' && this.role !== 'raider') return false;
    return this.match.structures.some((s) => s.type === 'rally' && s.team === this.p.team && s.alive);
  }

  /** Armor ability (Q) and deploy pack (R) decisions. Returns extra buttons. */
  specials(goal, tgt, dt) {
    const p = this.p;
    const m = this.match;
    const armor = ARMORS[p.armor];
    const ab = defs.ABILITIES[armor.ability];
    let b = 0;
    this.abilityTimer -= dt;
    const fight = tgt && tgt.alive;
    const dist = fight ? Math.hypot(tgt.move.x - p.move.x, tgt.move.y - p.move.y, tgt.move.z - p.move.z) : 999;
    const hpFrac = p.hp / armor.health;
    const efrac = p.move.energy / armor.energy;
    const ready = m.stateTime >= p.abCd && this.abilityTimer <= 0;
    if (ready && ab) {
      let use = false;
      switch (ab.id) {
        case 'blink':
          use = (p.flag >= 0 && fight && dist < 40) || (fight && dist < 12 && hpFrac < 0.5);
          break;
        case 'surge':
          use = efrac < 0.15 && (p.flag >= 0 || fight || !p.move.onGround);
          break;
        case 'bulwark':
          use = fight && dist < 60 && hpFrac < 0.6;
          break;
        case 'veil': {
          const ef = m.flags[this.enemyTeam()];
          const near = Math.hypot(ef.pos[0] - p.move.x, ef.pos[2] - p.move.z);
          const want = p.flag < 0 && near < 160 && near > 12 && efrac > 0.3 && !fight;
          use = want !== p.cloak;
          break;
        }
        case 'nanite': {
          let hurt = 0;
          for (const q of m.players.values()) {
            if (!q.alive || q.team !== p.team) continue;
            if (Math.hypot(q.move.x - p.move.x, q.move.y - p.move.y, q.move.z - p.move.z) > ab.radius) continue;
            if (q.hp < ARMORS[q.armor].health * 0.6) hurt++;
          }
          use = hurt >= 1 && efrac > 0.4;
          break;
        }
        case 'overdrive':
          use = fight && dist < 90 && efrac > 0.3;
          break;
        case 'dome':
          use = fight && dist < 80 && (hpFrac < 0.7 || goal.atHome);
          break;
        case 'anchor': {
          const want = !!goal.atHome && fight && dist < 150;
          use = want !== p.anchored;
          break;
        }
        default:
          break;
      }
      if (use) {
        b |= BTN.ABILITY;
        // toggles get a long hold so they don't flap on and off
        this.abilityTimer = ab.toggle ? 6 + Math.random() * 4 : 1.5 + Math.random() * 2;
      }
    }
    // deployables: engineers and anyone carrying a deploy pack set up near home (or forward for rally)
    const pack = defs.PACKS[p.pack];
    this.deployTimer -= dt;
    if (pack && pack.deploy && p.packCharges > 0 && this.deployTimer <= 0 && !fight && p.move.onGround && !p.vehicle) {
      this.deployTimer = 3 + Math.random() * 5;
      const home = m.flags[p.team].home;
      const dHome = Math.hypot(home[0] - p.move.x, home[2] - p.move.z);
      const ef = m.flags[this.enemyTeam()].home;
      const dEnemy = Math.hypot(ef[0] - p.move.x, ef[2] - p.move.z);
      let ok = false;
      const have = m.structures.filter((q) => q.type === pack.deploy && q.team === p.team).length;
      if (pack.deploy === 'rally') ok = have === 0 && dEnemy < 220 && dEnemy > 60;
      else if (pack.deploy === 'watcher') ok = dEnemy < 220 && dEnemy > 60;
      else ok = dHome < 45 && dHome > 12;
      if (ok) this.deployLook = true;
    }
    return b;
  }

  // ---------------------------------------------------------------- goals
  chooseGoal(dt) {
    const m = this.match;
    const p = this.p;
    const myFlag = m.flags[p.team];
    const enemyFlag = m.flags[this.enemyTeam()];
    const wpMine = m.waypoints[p.team];
    const wpEnemy = m.waypoints[this.enemyTeam()];

    if (p.flag >= 0) {
      // carrying: run home; if our flag is gone, hover near home
      return { pos: myFlag.home, fast: true, approach: myFlag.state === 'home' ? 'through' : 'hold' };
    }

    // anyone: return our dropped flag if it is close
    if (myFlag.state === 'dropped') {
      const d = Math.hypot(myFlag.pos[0] - p.move.x, myFlag.pos[2] - p.move.z);
      if (d < 220 || this.role === 'defense' || this.role === 'midfield') return { pos: myFlag.pos, fast: true, approach: 'through' };
    }
    // chase our carrier
    if (myFlag.state === 'carried' && (this.role === 'midfield' || this.role === 'defense')) {
      const c = m.players.get(myFlag.carrier);
      const homeDist = c ? Math.hypot(c.move.x - myFlag.home[0], c.move.z - myFlag.home[2]) : 0;
      if (c && (this.role === 'midfield' || homeDist < 260)) {
        this.forceTarget(c);
        return { pos: [c.move.x, c.move.y, c.move.z], fast: true, approach: 'through' };
      }
    }

    switch (this.role) {
      case 'offense': {
        if (enemyFlag.state === 'carried') {
          const c = m.players.get(enemyFlag.carrier);
          if (c && c.id !== p.id) return { pos: [c.move.x, c.move.y + 6, c.move.z], fast: true, approach: 'hold' };
        }
        return { pos: enemyFlag.pos, fast: true, approach: 'through' };
      }
      case 'raider': {
        const gen = m.structures.find((s) => s.type === 'generator' && s.team === this.enemyTeam());
        if (!gen || !gen.alive) {
          return { pos: enemyFlag.pos, fast: true, approach: 'through' };
        }
        return this.indoorPath(wpEnemy, this.enemyTeam(), gen);
      }
      case 'engineer': {
        const broken = m.structures
          .filter((s) => s.team === p.team && s.hp < s.maxHp * 0.7)
          .sort((a, b) => (a.type === 'generator' ? -1 : 1) - (b.type === 'generator' ? -1 : 1))[0];
        if (broken) {
          const c = m.structureCenter(broken);
          if (broken.type === 'generator') {
            const g = this.indoorPath(wpMine, p.team, null);
            if (g.indoorFinal) {
              g.repair = c;
              g.pos = [c[0] + (wpMine.gen[0] - c[0]) * 0.6, wpMine.gen[1], c[2]];
            }
            return g;
          }
          const dist = Math.hypot(c[0] - p.move.x, c[2] - p.move.z);
          return { pos: [c[0], c[1] + 0.5, c[2]], fast: false, approach: 'hold', repair: dist < 12 ? c : null };
        }
        return this.patrolAround(myFlag.home, 30, dt, true);
      }
      case 'defense':
        return this.patrolAround(myFlag.home, 22, dt, true);
      case 'midfield':
      default: {
        if (enemyFlag.state === 'carried') {
          const c = m.players.get(enemyFlag.carrier);
          if (c && c.id !== p.id) return { pos: [c.move.x, c.move.y + 4, c.move.z], fast: true, approach: 'hold' };
        }
        const mid = [(wpMine.center[0] * 0.6 + wpEnemy.center[0] * 0.4), 0, (wpMine.center[2] * 0.6 + wpEnemy.center[2] * 0.4)];
        mid[1] = m.world.heightAt(mid[0], mid[2]);
        return this.patrolAround(mid, 120, dt, false);
      }
    }
  }

  /** If we're inside a bunker and the goal is outside it, walk out through the nearer door first. */
  exitBuilding(goal) {
    if (goal.indoor) return goal;
    const m = this.match;
    for (let team = 0; team < 2; team++) {
      if (!this.insideBase(team)) continue;
      const b = m.world.meta.bases[team];
      const gx = goal.pos[0];
      const gz = goal.pos[2];
      if (Math.abs(gx - b.x) < 14 && Math.abs(gz - b.z) < 11) return goal;
      // doors are on the ±X walls at the base's z
      const front = [b.x + b.facing * 18, b.y + 0.5, b.z];
      const back = [b.x - b.facing * 18, b.y + 0.5, b.z];
      const df = Math.hypot(front[0] - gx, front[2] - gz);
      const db = Math.hypot(back[0] - gx, back[2] - gz);
      const door = df <= db ? front : back;
      const s = this.p.move;
      // line up with the doorway (|z - b.z| < 2) before heading out
      if (Math.abs(s.z - b.z) > 1.5) {
        return { pos: [s.x + (door[0] - s.x) * 0.15, door[1], b.z], fast: false, approach: 'through', indoor: true };
      }
      return { pos: door, fast: false, approach: 'through', indoor: true };
    }
    return goal;
  }

  indoorPath(wp, team, gen) {
    const p = this.p;
    const inside = this.insideBase(team);
    const dFront = Math.hypot(wp.frontOut[0] - p.move.x, wp.frontOut[2] - p.move.z);
    if (!inside) {
      if (this.pathStage === 0 && dFront > 6) return { pos: wp.frontOut, fast: true, approach: 'hold' };
      this.pathStage = 1;
      if (dFront > 40) this.pathStage = 0;
      return { pos: wp.frontIn, fast: false, approach: 'hold', indoor: true };
    }
    this.pathStage = 1;
    const g = { pos: wp.gen, fast: false, approach: 'hold', indoor: true, indoorFinal: true };
    if (gen) g.shoot = this.match.structureCenter(gen);
    return g;
  }

  patrolAround(center, radius, dt, atHome) {
    this.patrolTimer -= dt;
    if (!this.patrol || this.patrolTimer <= 0) {
      const a = Math.random() * Math.PI * 2;
      const r = radius * (0.3 + Math.random() * 0.7);
      const x = center[0] + Math.cos(a) * r;
      const z = center[2] + Math.sin(a) * r;
      this.patrol = [x, this.match.world.groundAt(x, z, center[1] + 20, 0.5, 30), z];
      this.patrolTimer = 5 + Math.random() * 6;
    }
    return { pos: this.patrol, fast: false, approach: 'hold', atHome };
  }

  // ------------------------------------------------------------- movement
  /**
   * Returns movement buttons expressed in the frame of this.moveYaw (the
   * direction to the goal). reframe() later rotates them into the aim frame.
   */
  navigate(goal, dt) {
    const p = this.p;
    const m = this.match;
    const w = m.world;
    const s = p.move;
    const armor = ARMORS[p.armor];
    const dx = goal.pos[0] - s.x;
    const dz = goal.pos[2] - s.z;
    const dyGoal = goal.pos[1] - s.y;
    const dist = Math.hypot(dx, dz);
    this.moveYaw = Math.atan2(-dx, -dz);
    const dirX = dist > 0.01 ? dx / dist : 0;
    const dirZ = dist > 0.01 ? dz / dist : 0;
    const hspeed = Math.hypot(s.vx, s.vz);
    const along = s.vx * dirX + s.vz * dirZ;
    const efrac = s.energy / armor.energy;
    let b = 0;

    // stuck detection
    if (this.lastPos) {
      const moved = Math.hypot(s.x - this.lastPos[0], s.z - this.lastPos[2]);
      if (moved < 0.03 && dist > 4) this.stuckTimer += dt;
      else this.stuckTimer = Math.max(0, this.stuckTimer - dt * 2);
    }
    this.lastPos = [s.x, s.y, s.z];
    if (this.stuckTimer > 1.2) {
      this.unstick = 0.9;
      this.unstickDir = Math.random() < 0.5 ? BTN.LEFT : BTN.RIGHT;
      this.stuckTimer = 0;
    }
    if (this.unstick > 0) {
      this.unstick -= dt;
      return BTN.FWD | this.unstickDir | (s.energy > 5 ? BTN.JET : BTN.JUMP);
    }

    const indoor = goal.indoor || this.insideBase(0) || this.insideBase(1);
    if (indoor) {
      if (dist > 1.2) b |= BTN.FWD;
      // tiny hop over door sills / onto pads
      if (s.onGround && dyGoal > 0.6 && dist < 4) b |= BTN.JUMP;
      return b;
    }

    if (dist < 2.5 && goal.approach === 'hold') {
      return 0;
    }

    // obstacle directly ahead (walls of a bunker / flag stand pillars)
    const ahead = 3 + hspeed * 0.25;
    const hit = w.raycast(s.x, s.y + 1.0, s.z, s.x + dirX * ahead, s.y + 1.0, s.z + dirZ * ahead, 0.3);
    const blocked = hit && hit.what === 'box';

    // terrain profile ahead
    const look = [15, 40, 80, 140];
    let maxAhead = -Infinity;
    for (const L of look) {
      if (L > dist + 20) break;
      maxAhead = Math.max(maxAhead, w.heightAt(s.x + dirX * L, s.z + dirZ * L));
    }
    if (maxAhead === -Infinity) maxAhead = w.heightAt(goal.pos[0], goal.pos[2]);
    const groundHere = w.heightAt(s.x, s.z);
    const slopeAhead = w.heightAt(s.x + dirX * 12, s.z + dirZ * 12) - groundHere;
    const clearance = s.y - maxAhead;
    const jetSkill = this.skill.jetSkill;

    b |= BTN.FWD;

    if (dist < 25 && goal.approach === 'hold') {
      // arriving: brake by not skiing, small hop/jet if the goal is above us
      if (dyGoal > 3 && efrac > 0.1) b |= BTN.JET;
      if (along > 12) b = (b & ~BTN.FWD) | BTN.BACK;
      return b;
    }

    const alt = s.y - groundHere;

    // Final run at a flag: cancel sideways drift so we don't orbit it at speed.
    // Right in the move frame is (-dirZ, dirX).
    if (goal.approach === 'through' && dist < 50) {
      const lat = s.vx * -dirZ + s.vz * dirX;
      const drift = Math.abs(lat);
      if (drift > 3) b |= lat > 0 ? BTN.LEFT : BTN.RIGHT;
      if (drift > 6 && drift > along * 0.35) {
        if (s.onGround) {
          // let ground friction eat the sideways speed, then jet across
          if (s.energy > 6) b |= BTN.JET;
          return b;
        }
        if (s.energy > 1) b |= BTN.JET;
        if (alt < 4) b |= BTN.JUMP;
        return b;
      }
    }

    if (s.onGround) {
      const downhill = slopeAhead < -0.4;
      // ski whenever there is momentum to keep or a slope to use
      if (downhill || hspeed > 9) b |= BTN.JUMP;
      // take off when slow on flat/uphill ground, or when the energy bank is full
      if (!downhill && hspeed < 14 && efrac > 0.4 * jetSkill && dist > 30) b |= BTN.JET;
      if (efrac > 0.95 && dist > 150 && !downhill) b |= BTN.JET;
      if (blocked && s.energy > 4) b |= BTN.JET;
      if (dyGoal > 6 && dist < 60 && efrac > 0.2) b |= BTN.JET;
    } else {
      // predict where we'll be in ~1.2 s and how much room we'll have over the terrain there
      const T = 1.2;
      const fx = s.x + s.vx * T;
      const fz = s.z + s.vz * T;
      const fy = s.y + s.vy * T - 0.5 * PHYS.gravity * T * T;
      const futureClear = fy - Math.max(w.heightAt(fx, fz), w.heightAt(s.x + s.vx * T * 0.5, s.z + s.vz * T * 0.5));
      const needClear = clearance < -2 && dist > 60; // a ridge ahead taller than we are
      if (futureClear < 2 && efrac > 0.03 && slopeAhead > -1) b |= BTN.JET;
      if (needClear && efrac > 0.15) b |= BTN.JET;
      if (blocked && s.energy > 2) b |= BTN.JET;
      // climb toward high goals (rooftops, raised stands)
      if (dyGoal > 2 && dist < 80 && efrac > 0.05) b |= BTN.JET;
      // spend surplus energy on lateral speed while it still helps
      if (along < armor.jetMaxLateralSpeed && efrac > 0.7 * jetSkill && dist > 100) b |= BTN.JET;
      // final approach on a flag: dive toward it
      if (goal.approach === 'through' && dist < 70 && dyGoal < -2) b &= ~BTN.JET;
      // landing: be ready to ski
      if (alt < 4) b |= BTN.JUMP;
      // falling hard toward the ground: burn jets to avoid impact damage
      const n = w.normalAt(s.x, s.z);
      const vn = s.vx * n[0] + s.vy * n[1] + s.vz * n[2];
      if (vn < -(PHYS.impactThreshold - 4) && alt < -vn * 0.9 && s.energy > 1) b |= BTN.JET;
    }
    return b;
  }

  combatMove(buttons, tgt, dt) {
    if (this.p.flag >= 0 || this.role === 'offense') return buttons; // keep running
    this.strafeTimer -= dt;
    if (this.strafeTimer <= 0) {
      this.strafeTimer = 0.6 + Math.random() * 1.1;
      this.strafeDir = Math.random() < 0.5 ? -1 : 1;
    }
    if (Math.random() < this.skill.strafe) {
      buttons |= this.strafeDir > 0 ? BTN.RIGHT : BTN.LEFT;
    }
    const d = Math.hypot(tgt.move.x - this.p.move.x, tgt.move.z - this.p.move.z);
    if (d < 25 && this.p.move.energy > ARMORS[this.p.armor].energy * 0.5 && Math.random() < 0.04) buttons |= BTN.JET;
    return buttons;
  }

  /** Rotate FWD/BACK/LEFT/RIGHT intent from moveYaw's frame into the aim yaw frame. */
  reframe(buttons, aimYaw) {
    const mv = this.moveYaw != null ? this.moveYaw : aimYaw;
    let x = 0;
    let z = 0;
    const fx = -Math.sin(mv), fz = -Math.cos(mv);
    const rx = Math.cos(mv), rz = -Math.sin(mv);
    if (buttons & BTN.FWD) { x += fx; z += fz; }
    if (buttons & BTN.BACK) { x -= fx; z -= fz; }
    if (buttons & BTN.RIGHT) { x += rx; z += rz; }
    if (buttons & BTN.LEFT) { x -= rx; z -= rz; }
    let out = buttons & ~(BTN.FWD | BTN.BACK | BTN.LEFT | BTN.RIGHT);
    if (x === 0 && z === 0) return out;
    const afx = -Math.sin(aimYaw), afz = -Math.cos(aimYaw);
    const arx = Math.cos(aimYaw), arz = -Math.sin(aimYaw);
    const l = Math.hypot(x, z);
    const f = (x * afx + z * afz) / l;
    const r = (x * arx + z * arz) / l;
    if (f > 0.38) out |= BTN.FWD;
    else if (f < -0.38) out |= BTN.BACK;
    if (r > 0.38) out |= BTN.RIGHT;
    else if (r < -0.38) out |= BTN.LEFT;
    return out;
  }

  // ---------------------------------------------------------------- combat
  forceTarget(q) {
    if (this.target !== q.id && this.visible(q)) {
      this.target = q.id;
      this.targetSeenAt = this.time;
    }
  }

  updateTarget(dt) {
    this.scanTimer -= dt;
    if (this.scanTimer > 0) return;
    this.scanTimer = 0.3;
    const m = this.match;
    const p = this.p;
    let best = null;
    let bestScore = Infinity;
    for (const q of m.players.values()) {
      if (!q.alive || q.team === p.team) continue;
      const d = Math.hypot(q.move.x - p.move.x, q.move.y - p.move.y, q.move.z - p.move.z);
      if (d > 260) continue;
      if (!this.visible(q)) continue;
      let score = d;
      if (q.flag >= 0) score *= 0.3;
      if (q.id === this.target) score *= 0.7;
      if (score < bestScore) {
        bestScore = score;
        best = q;
      }
    }
    if (!best) {
      this.target = null;
      return;
    }
    if (best.id !== this.target) {
      this.target = best.id;
      this.targetSeenAt = this.time;
    }
  }

  pickWeapon(dist, targetBelow, targetAirborne) {
    const p = this.p;
    const has = (w) => {
      const i = p.weapons.indexOf(w);
      if (i < 0) return -1;
      const def = WEAPONS[w];
      if (def.ammo && (p.ammo[w] || 0) <= 0) return -1;
      if (def.radius && dist < def.radius * 0.8 && def.kind !== 'sticky') return -1; // don't splash yourself
      if (def.energyCost && p.move.energy < def.energyCost) return -1;
      if (def.kind === 'beam' && p.move.energy < def.minEnergy) return -1;
      return i;
    };
    const prefs = [];
    if (dist > 140) prefs.push(targetAirborne ? 'seeker' : 'lance', 'lance', 'needle', 'mortar', 'hailstorm', 'rotary');
    else if (dist > 70) prefs.push(targetAirborne ? 'seeker' : targetBelow ? 'mortar' : 'lance', targetBelow ? 'hailstorm' : 'needle', 'static', 'ripper', 'rotary', 'plasma');
    else if (dist > 30) prefs.push('sunhammer', targetAirborne ? 'seeker' : 'breacher', 'ripper', 'arc', targetBelow && !targetAirborne ? 'lobber' : 'plasma', 'static', 'plasma', 'needle', 'rotary', 'blaster');
    else if (dist > 14) prefs.push('arc', 'siphon', 'ripper', 'limpet', targetBelow && !targetAirborne ? 'lobber' : 'plasma', 'plasma', 'flamer', 'rotary', 'blaster', 'scatter');
    else prefs.push('scatter', 'flamer', 'siphon', 'plasma', 'arc', 'rotary', 'blaster', 'ripper');
    for (const w of prefs) {
      const i = has(w);
      if (i >= 0) return i;
    }
    for (let i = 0; i < p.weapons.length; i++) {
      if (p.weapons[i] === 'mender') continue;
      if (has(p.weapons[i]) >= 0) return i;
    }
    return 0;
  }

  aimAt(tgt) {
    const a = ARMORS[tgt.armor];
    const p = this.p;
    const dist = Math.hypot(tgt.move.x - p.move.x, tgt.move.y - p.move.y, tgt.move.z - p.move.z);
    const below = tgt.move.y < p.move.y - 8;
    const airborne = !tgt.move.onGround;
    const wi = this.pickWeapon(dist, below, airborne);
    const wid = p.weapons[wi];
    const w = WEAPONS[wid];
    // splash weapons aim at the feet of grounded targets
    const splashAtFeet = w && w.radius && !airborne;
    const point = [tgt.move.x, tgt.move.y + (splashAtFeet ? 0.2 : a.height * 0.55), tgt.move.z];
    const vel = [tgt.move.vx * this.skill.lead, airborne ? tgt.move.vy * this.skill.lead : 0, tgt.move.vz * this.skill.lead];
    const sol = this.aimAtPoint(point, vel, airborne && !tgt.move.jetting, wi);
    return sol;
  }

  aimAtPoint(point, tvel, targetFalls, forceIdx) {
    const p = this.p;
    const wi = forceIdx != null ? forceIdx : this.pickWeapon(Math.hypot(point[0] - p.move.x, point[2] - p.move.z), false, false);
    const w = WEAPONS[p.weapons[wi]] || WEAPONS.ripper;
    const origin = physics.muzzlePos(p.move, p.armor);
    let aim = point.slice();
    if (w.kind === 'proj' || w.kind === 'bounce' || w.kind === 'sticky') {
      const inh = w.inherit || 0;
      let t = Math.hypot(point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]) / w.speed;
      for (let k = 0; k < 4; k++) {
        aim = [
          point[0] + (tvel[0] - inh * p.move.vx) * t,
          point[1] + (tvel[1] - inh * p.move.vy) * t - (targetFalls ? 0.5 * PHYS.gravity * t * t * 0.5 : 0),
          point[2] + (tvel[2] - inh * p.move.vz) * t,
        ];
        t = Math.hypot(aim[0] - origin[0], aim[1] - origin[1], aim[2] - origin[2]) / w.speed;
      }
      if (w.gravity) aim[1] += 0.5 * w.gravity * t * t;
    }
    const dx = aim[0] - origin[0];
    const dy = aim[1] - origin[1];
    const dz = aim[2] - origin[2];
    const yaw = Math.atan2(-dx, -dz);
    const pitch = Math.atan2(dy, Math.hypot(dx, dz));
    const hitscan = w.kind === 'beam' || w.kind === 'arc' || w.kind === 'stream';
    const range = hitscan ? w.range : w.speed * (w.life || 2) * 0.8;
    const ok = Math.hypot(dx, dy, dz) < range;
    return { yaw, pitch, ok, weaponIdx: wi };
  }
}

module.exports = { BotBrain, botName, SKILL };
