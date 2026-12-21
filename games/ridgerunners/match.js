/**
 * Ridgerunners — authoritative real-time match.
 *
 * One Match runs per room while the game is in progress. It owns the world,
 * every player (human or bot), projectiles, flags and base structures, and it
 * ticks at defs.TICK_RATE. Humans send batched input commands; the match
 * processes them with the shared movement code, runs weapons, damage, flags,
 * turrets, stations, generators and scoring, and streams 20 Hz snapshots plus
 * discrete events back to each client.
 */
const defs = require('../../public/rr/shared/defs.js');
const physics = require('../../public/rr/shared/physics.js');
const proj = require('../../public/rr/shared/projectile.js');
const quickchat = require('../../public/rr/shared/quickchat.js');
const { generateMap } = require('./mapgen.js');
const { BotBrain, botName } = require('./bots.js');

const { BTN, DT, ARMORS, WEAPONS, STRUCTURES, SCORING, FLAG, TEAMS } = defs;
const ARMOR_IDX = { light: 0, medium: 1, heavy: 2 };
const WEAPON_IDX = {};
defs.WEAPON_ORDER.forEach((w, i) => (WEAPON_IDX[w] = i));

const RESPAWN_MIN = 2.5;
const RESPAWN_AUTO = 12;
const BOT_RESPAWN = 3;
const SPAWN_INVULN = 3;
const WARMUP = 6;
const INTERMISSION = 16;
const MAX_QUEUE = 40;

const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;

class Match {
  /**
   * @param {object} opts { config, onEmpty?, log? }
   * config: { map, teamSize, botSkill, scoreLimit, timeLimit, friendlyFire }
   */
  constructor(opts) {
    this.config = normaliseConfig(opts.config || {});
    this.players = new Map();
    this.nextProjId = 1;
    this.tickCount = 0;
    this.rotationIndex = 0;
    this.timer = null;
    this.log = opts.log || (() => {});
    this.loadMap(this.config.map === 'rotation' ? defs.MAP_ROTATION[0] : this.config.map);
  }

  // ------------------------------------------------------------------ setup
  loadMap(mapId) {
    const gen = generateMap(mapId);
    this.mapId = gen.def.id;
    this.mapDef = gen.def;
    this.world = gen.world;
    this.spawns = gen.spawns;
    this.waypoints = gen.waypoints;
    this.worldNet = this.world.toNet();
    this.structures = gen.structures.map((s) => ({
      ...s,
      hp: STRUCTURES[s.type].health,
      maxHp: STRUCTURES[s.type].health,
      alive: true,
      powered: true,
      yaw: s.facing > 0 ? -Math.PI / 2 : Math.PI / 2,
      pitch: 0,
      cooldown: 0,
      target: null,
      scanTimer: 0,
      repairCredit: {},
    }));
    this.flags = gen.flags.map((f) => ({
      team: f.team,
      home: f.pos.slice(),
      pos: f.pos.slice(),
      vel: [0, 0, 0],
      state: 'home',
      carrier: null,
      dropTime: 0,
      noPickup: null,
      noPickupUntil: 0,
      resting: true,
    }));
    this.projectiles = new Map();
    this.score = [0, 0];
    this.events = [];
    this.state = 'warmup';
    this.stateTime = 0;
    this.timeLeft = this.config.timeLimit * 60;
    this.mvp = null;
  }

  start() {
    if (this.timer) return;
    this.balanceBots();
    let last = process.hrtime.bigint();
    let acc = 0;
    // A 4 ms interval with an accumulator gives a steady 60 Hz in Node.
    this.timer = setInterval(() => {
      const now = process.hrtime.bigint();
      acc += Number(now - last) / 1e9;
      last = now;
      if (acc > 0.25) acc = 0.25;
      while (acc >= DT) {
        acc -= DT;
        this.tick();
      }
    }, 4);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // --------------------------------------------------------------- players
  addHuman(id, name) {
    let p = this.players.get(id);
    if (p) {
      p.name = name;
      return p;
    }
    const team = this.pickTeam();
    p = this.makePlayer(id, name, team, false);
    this.players.set(id, p);
    this.balanceBots();
    this.pushEvent(['join', id, name, team]);
    return p;
  }

  removeHuman(id) {
    const p = this.players.get(id);
    if (!p) return;
    if (p.alive) this.dropCarriedFlag(p, false);
    this.players.delete(id);
    this.pushEvent(['leave', id, p.name]);
    this.balanceBots();
  }

  humanCount() {
    let n = 0;
    for (const p of this.players.values()) if (!p.isBot) n++;
    return n;
  }

  makePlayer(id, name, team, isBot) {
    const lo = defs.sanitizeLoadout(defs.DEFAULT_LOADOUTS.light);
    return {
      id,
      name,
      team,
      isBot,
      brain: null,
      ws: null,
      connected: isBot,
      alive: false,
      move: physics.makeMoveState(0, 0, 0, 0),
      armor: 'light',
      hp: 0,
      loadout: lo,
      pending: lo,
      weapons: lo.weapons.slice(),
      ammo: {},
      weaponIdx: 0,
      cooldown: 0,
      spin: 0,
      grenades: 0,
      mines: 0,
      repairKit: 0,
      healPool: 0,
      pack: lo.pack,
      queue: [],
      tokens: 6,
      lastSeq: 0,
      lastButtons: 0,
      deathTime: 0,
      respawnReady: 0,
      invulnUntil: 0,
      flag: -1,
      stationTime: 0,
      stationLock: false,
      oobTime: 0,
      lastDamage: {},
      lastFireTime: -99,
      repairing: null,
      idleTime: 0,
      ping: 0,
      pev: [],
      stats: { score: 0, kills: 0, deaths: 0, caps: 0, grabs: 0, returns: 0, defends: 0, repaired: 0 },
      repairCarry: 0,
      lastAttacker: null,
      lastAttackerTime: -99,
    };
  }

  pickTeam() {
    const humans = [0, 0];
    const all = [0, 0];
    for (const p of this.players.values()) {
      all[p.team]++;
      if (!p.isBot) humans[p.team]++;
    }
    if (humans[0] !== humans[1]) return humans[0] < humans[1] ? 0 : 1;
    if (all[0] !== all[1]) return all[0] < all[1] ? 0 : 1;
    return Math.random() < 0.5 ? 0 : 1;
  }

  balanceBots() {
    const size = this.config.teamSize;
    for (let team = 0; team < 2; team++) {
      const members = [...this.players.values()].filter((p) => p.team === team);
      const humans = members.filter((p) => !p.isBot).length;
      const bots = members.filter((p) => p.isBot);
      const wantBots = Math.max(0, size - humans);
      if (bots.length > wantBots) {
        // remove bots that are not carrying a flag first
        bots.sort((a, b) => (a.flag >= 0) - (b.flag >= 0));
        for (let i = 0; i < bots.length - wantBots; i++) {
          const bot = bots[i];
          if (bot.alive) this.dropCarriedFlag(bot, false);
          this.players.delete(bot.id);
        }
      } else {
        for (let i = bots.length; i < wantBots; i++) {
          const id = `bot-${team}-${Math.random().toString(36).slice(2, 8)}`;
          const used = new Set([...this.players.values()].map((p) => p.name));
          const bot = this.makePlayer(id, botName(used), team, true);
          bot.brain = new BotBrain(this, bot, this.config.botSkill);
          bot.pending = defs.sanitizeLoadout(bot.brain.preferredLoadout());
          bot.respawnReady = this.stateTime;
          this.players.set(id, bot);
        }
      }
    }
  }

  connect(id, ws) {
    const p = this.players.get(id);
    if (!p) return;
    p.ws = ws;
    p.connected = true;
    p.queue.length = 0;
    this.sendWelcome(p);
  }

  disconnect(id) {
    const p = this.players.get(id);
    if (!p) return;
    p.ws = null;
    p.connected = false;
    if (p.alive) {
      this.dropCarriedFlag(p, false);
      p.alive = false;
      p.deathTime = this.stateTime;
    }
  }

  sendWelcome(p) {
    this.sendTo(p, {
      type: 'rt-welcome',
      you: p.id,
      team: p.team,
      mapId: this.mapId,
      map: { id: this.mapDef.id, name: this.mapDef.name, blurb: this.mapDef.blurb, palette: this.mapDef.palette, weather: this.mapDef.weather, time: this.mapDef.time },
      world: this.worldNet,
      structures: this.structures.map((s) => ({ id: s.id, type: s.type, team: s.team, pos: s.pos, facing: s.facing, maxHp: s.maxHp })),
      flags: this.flags.map((f) => ({ team: f.team, home: f.home })),
      config: this.config,
      teams: TEAMS,
      state: this.state,
      stateTime: this.stateTime,
      timeLeft: this.timeLeft,
      score: this.score,
      roster: this.roster(),
      loadout: p.pending,
      tick: this.tickCount,
    });
  }

  sendTo(p, msg) {
    if (p.ws && p.ws.readyState === 1) {
      try {
        p.ws.send(JSON.stringify(msg));
      } catch (e) {
        /* ignore */
      }
    }
  }

  roster() {
    return [...this.players.values()].map((p) => ({
      id: p.id,
      name: p.name,
      team: p.team,
      bot: p.isBot,
      score: Math.round(p.stats.score),
      kills: p.stats.kills,
      deaths: p.stats.deaths,
      caps: p.stats.caps,
      grabs: p.stats.grabs,
      returns: p.stats.returns,
      ping: p.isBot ? 0 : p.ping,
      armor: p.armor,
      alive: p.alive,
    }));
  }

  // -------------------------------------------------------------- messages
  handleMessage(id, msg) {
    const p = this.players.get(id);
    if (!p) return;
    switch (msg.type) {
      case 'rt-in': {
        if (!Array.isArray(msg.c)) return;
        for (const c of msg.c) {
          if (!Array.isArray(c) || c.length < 5) continue;
          const seq = c[0] | 0;
          if (seq <= p.lastSeq) continue;
          p.queue.push({ seq, buttons: c[1] | 0, yaw: +c[2] || 0, pitch: +c[3] || 0, w: c[4] | 0 });
        }
        while (p.queue.length > MAX_QUEUE) p.queue.shift();
        break;
      }
      case 'rt-loadout': {
        p.pending = defs.sanitizeLoadout(msg.loadout || {});
        if (!msg.quiet) this.privateEvent(p, ['msg', 'Loadout saved — applies at your next spawn or inventory station.']);
        break;
      }
      case 'rt-chat': {
        const text = String(msg.text || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 160);
        if (!text) return;
        this.pushEvent(['chat', p.id, msg.team ? p.team : -1, text, null]);
        break;
      }
      case 'rt-qc': {
        const it = quickchat.BY_ID[msg.id];
        if (!it) return;
        const now = this.stateTime;
        if (p.lastQc && now - p.lastQc < 0.8) return;
        p.lastQc = now;
        this.pushEvent(['chat', p.id, it.team ? p.team : -1, it.text, it.id]);
        break;
      }
      case 'rt-team': {
        const other = 1 - p.team;
        const counts = [0, 0];
        for (const q of this.players.values()) if (!q.isBot) counts[q.team]++;
        if (counts[other] > counts[p.team]) {
          this.privateEvent(p, ['msg', 'Teams would be unbalanced.']);
          return;
        }
        if (p.alive) this.killPlayer(p, null, 'switch');
        p.team = other;
        this.balanceBots();
        this.pushEvent(['team', p.id, p.team]);
        this.sendWelcome(p);
        break;
      }
      case 'rt-suicide': {
        if (p.alive && this.state !== 'ended') this.killPlayer(p, p, 'suicide');
        break;
      }
      case 'rt-pong': {
        const sent = +msg.t;
        if (sent) p.ping = Math.max(0, Math.min(999, Math.round(Date.now() - sent)));
        break;
      }
      default:
        break;
    }
  }

  // ------------------------------------------------------------------ tick
  tick() {
    this.tickCount++;
    this.stateTime += DT;

    if (this.state === 'warmup' && this.stateTime >= WARMUP) {
      this.state = 'playing';
      this.pushEvent(['state', 'playing']);
    }
    if (this.state === 'playing') {
      this.timeLeft -= DT;
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        this.endMatch('time');
      }
    }
    if (this.state === 'ended') {
      if (this.stateTime - this.endedAt >= INTERMISSION) {
        this.nextMap();
        return;
      }
    }

    // players: bots think, everyone consumes inputs
    for (const p of this.players.values()) {
      if (p.isBot) {
        const cmd = p.brain.think(DT);
        cmd.seq = ++p.lastSeq;
        p.queue.length = 0;
        this.runCommand(p, cmd);
      } else {
        p.tokens = Math.min(p.tokens + 1, 8);
        let n = 0;
        while (p.queue.length && p.tokens >= 1 && n < 8) {
          const cmd = p.queue.shift();
          p.tokens -= 1;
          n++;
          this.runCommand(p, cmd);
          p.lastSeq = cmd.seq;
        }
      }
      this.updatePlayerTimers(p);
    }

    this.updateProjectiles();
    this.updateStructures();
    this.updateFlags();

    if (this.tickCount % defs.SNAPSHOT_EVERY === 0) this.sendSnapshots();
    if (this.tickCount % 60 === 0) this.sendRoster();
    if (this.tickCount % 120 === 0) {
      const t = Date.now();
      for (const p of this.players.values()) if (!p.isBot) this.sendTo(p, { type: 'rt-ping', t });
    }
  }

  runCommand(p, cmd) {
    const pressed = cmd.buttons & ~p.lastButtons;
    p.lastButtons = cmd.buttons;
    p.move.yaw = cmd.yaw;
    p.move.pitch = cmd.pitch;

    if (!p.alive) {
      p.move.lastButtons = cmd.buttons;
      if (this.state === 'ended') return;
      const t = this.stateTime - p.deathTime;
      if (p.connected && ((pressed & BTN.FIRE && t >= RESPAWN_MIN) || (p.isBot && t >= BOT_RESPAWN) || t >= RESPAWN_AUTO || p.respawnNow)) {
        p.respawnNow = false;
        this.spawnPlayer(p);
      }
      return;
    }

    const frozen = this.state === 'warmup' || this.state === 'ended';
    const regenMul = p.pack === 'capacitor' ? 1.45 : 1;
    const ev = physics.stepPlayer(p.move, cmd, this.world, { armor: p.armor, regenMul, frozen });
    if (ev && ev.impact) {
      const dmg = physics.impactDamage(ev.impact, p.armor);
      if (dmg > 0.5) {
        this.pushEvent(['snd', 'impact', r2(p.move.x), r2(p.move.y), r2(p.move.z), r2(Math.min(1, dmg / 40))]);
        const credit = this.stateTime - p.lastAttackerTime < 6 ? this.players.get(p.lastAttacker) : null;
        this.applyDamage(p, dmg, credit || null, 'impact', null, true);
        if (!p.alive) return;
      }
    }
    if (frozen) return;

    // weapon switching
    if (cmd.w !== p.weaponIdx && cmd.w >= 0 && cmd.w < p.weapons.length) {
      p.weaponIdx = cmd.w;
      p.cooldown = Math.max(p.cooldown, 0.3);
      p.spin = 0;
    }
    p.cooldown -= DT;
    this.updateWeapon(p, cmd, pressed);

    if (pressed & BTN.GRENADE && p.grenades > 0) {
      p.grenades--;
      this.throwItem(p, 'grenade', cmd.seq);
    }
    if (pressed & BTN.MINE && p.mines > 0) {
      p.mines--;
      this.throwItem(p, 'mine', cmd.seq);
    }
    if (pressed & BTN.USE && p.repairKit > 0 && p.hp < ARMORS[p.armor].health) {
      p.repairKit--;
      p.healPool += ARMORS[p.armor].health * 0.6;
      this.privateEvent(p, ['msg', 'Repair kit applied.']);
      this.pushEvent(['snd', 'repairkit', r2(p.move.x), r2(p.move.y), r2(p.move.z), 1]);
    }
    if (pressed & BTN.DROP && p.flag >= 0) {
      this.dropCarriedFlag(p, true);
    }
    if (cmd.buttons & (BTN.FIRE | BTN.JET | BTN.FWD | BTN.BACK | BTN.LEFT | BTN.RIGHT | BTN.JUMP)) p.idleTime = 0;
  }

  updatePlayerTimers(p) {
    if (!p.alive) return;
    const armor = ARMORS[p.armor];
    p.idleTime += DT;
    // repair kit heal-over-time
    if (p.healPool > 0) {
      const h = Math.min(p.healPool, armor.health * 0.35 * DT);
      p.healPool -= h;
      p.hp = Math.min(armor.health, p.hp + h);
      if (p.hp >= armor.health) p.healPool = 0;
    }
    // mender pack self-repair when idle-ish
    if (p.pack === 'mender' && p.hp < armor.health && this.stateTime - (p.lastHurt || -99) > 4) {
      p.hp = Math.min(armor.health, p.hp + 3 * DT);
    }
    // out of bounds
    if (!this.world.insideMission(p.move.x, p.move.z)) {
      p.oobTime += DT;
      if (p.oobTime > 4) this.applyDamage(p, 18 * DT, null, 'oob', null, true);
    } else {
      p.oobTime = 0;
    }
    if (!p.alive) return;
    // fell through the world somehow
    if (p.move.y < this.world.heightAt(p.move.x, p.move.z) - 5) {
      p.move.y = this.world.heightAt(p.move.x, p.move.z) + 1;
      p.move.vy = 0;
    }
    // inventory stations
    this.checkStation(p);
  }

  // ------------------------------------------------------------- weapons
  currentWeapon(p) {
    return WEAPONS[p.weapons[p.weaponIdx]] || null;
  }

  updateWeapon(p, cmd, pressed) {
    const w = this.currentWeapon(p);
    p.repairing = null;
    if (!w) return;
    const firing = !!(cmd.buttons & BTN.FIRE);

    if (w.id === 'rotary') {
      if (firing && (p.ammo.rotary || 0) > 0) p.spin = Math.min(w.spinUp + 0.2, p.spin + DT);
      else p.spin = Math.max(0, p.spin - DT * 1.5);
      if (firing && p.spin >= w.spinUp && p.cooldown <= 0 && (p.ammo.rotary || 0) > 0) {
        p.ammo.rotary--;
        p.cooldown += w.refire;
        if (p.cooldown < 0) p.cooldown = 0;
        this.fireProjectile(p, w, cmd.seq);
      }
      return;
    }

    if (w.kind === 'repair') {
      if (!firing) return;
      const armor = ARMORS[p.armor];
      if (p.move.energy < w.energyCost * DT) return;
      p.move.energy -= w.energyCost * DT;
      const target = this.findRepairTarget(p, w.range);
      p.repairing = target ? target.pos : physics.aimDir(p.move.yaw, p.move.pitch);
      p.repairingHit = !!target;
      if (target) {
        const amount = w.heal * DT * (target.kind === 'structure' ? 2.2 : 1);
        const healed = this.heal(target, amount);
        p.repairCarry += healed;
        p.stats.repaired += healed;
        while (p.repairCarry >= SCORING.repairPer) {
          p.repairCarry -= SCORING.repairPer;
          p.stats.score += 1;
        }
      } else if (p.hp < armor.health) {
        // no target: repair yourself slowly
        p.hp = Math.min(armor.health, p.hp + w.heal * 0.5 * DT);
      }
      p.lastFireTime = this.stateTime;
      return;
    }

    if (!firing || p.cooldown > 0) return;
    if (w.kind === 'beam') {
      if (p.move.energy < w.minEnergy) {
        if (pressed & BTN.FIRE) this.privateEvent(p, ['msg', 'Lance needs energy to fire.']);
        return;
      }
      const frac = p.move.energy / ARMORS[p.armor].energy;
      p.move.energy = 0;
      p.cooldown = w.refire;
      this.fireBeam(p, w, frac, cmd.seq);
      return;
    }
    if (w.energyCost) {
      if (p.move.energy < w.energyCost) return;
      p.move.energy -= w.energyCost;
    } else if (w.ammo) {
      if ((p.ammo[w.id] || 0) <= 0) {
        if (pressed & BTN.FIRE) this.privateEvent(p, ['snd-local', 'dryfire']);
        return;
      }
      p.ammo[w.id]--;
    }
    p.cooldown = w.refire;
    this.fireProjectile(p, w, cmd.seq);
  }

  firingOrigin(p) {
    const eye = physics.eyePos(p.move, p.armor);
    const mz = physics.muzzlePos(p.move, p.armor);
    const blocked = this.world.raycast(eye[0], eye[1], eye[2], mz[0], mz[1], mz[2], 0);
    return blocked ? eye : mz;
  }

  fireProjectile(p, w, seq) {
    p.lastFireTime = this.stateTime;
    p.invulnUntil = 0; // firing ends spawn protection
    const origin = this.firingOrigin(p);
    let dir = physics.aimDir(p.move.yaw, p.move.pitch);
    if (w.spread) dir = proj.applySpread(dir, w.spread, seq, 1);
    const vel = proj.launchVelocity(w.id, dir, [p.move.vx, p.move.vy, p.move.vz]);
    this.spawnProjectile(w.id, p.id, p.team, origin, vel, seq);
  }

  throwItem(p, kind, seq) {
    p.lastFireTime = this.stateTime;
    p.invulnUntil = 0;
    const eye = physics.eyePos(p.move, p.armor);
    const dir = physics.aimDir(p.move.yaw, p.move.pitch + 0.12);
    const origin = [eye[0] + dir[0] * 0.5, eye[1] + dir[1] * 0.5 - 0.1, eye[2] + dir[2] * 0.5];
    const vel = proj.launchVelocity(kind, dir, [p.move.vx, p.move.vy, p.move.vz]);
    this.spawnProjectile(kind, p.id, p.team, origin, vel, seq);
  }

  spawnProjectile(wid, ownerId, team, pos, vel, seq) {
    const id = this.nextProjId++;
    const pr = proj.makeProjectile(id, wid, ownerId, team, pos, vel);
    pr.seq = seq || 0;
    this.projectiles.set(id, pr);
    this.pushEvent(['sh', id, wid, ownerId, r3(pos[0]), r3(pos[1]), r3(pos[2]), r3(vel[0]), r3(vel[1]), r3(vel[2]), seq || 0]);
    return pr;
  }

  fireBeam(p, w, frac, seq) {
    p.lastFireTime = this.stateTime;
    p.invulnUntil = 0;
    const eye = physics.eyePos(p.move, p.armor);
    const dir = physics.aimDir(p.move.yaw, p.move.pitch);
    const end = [eye[0] + dir[0] * w.range, eye[1] + dir[1] * w.range, eye[2] + dir[2] * w.range];
    const wh = this.world.raycast(eye[0], eye[1], eye[2], end[0], end[1], end[2], 0);
    let tMax = wh ? wh.t : 1;
    let victim = null;
    for (const q of this.players.values()) {
      if (q === p || !q.alive) continue;
      const a = ARMORS[q.armor];
      const t = proj.segPlayer(eye[0], eye[1], eye[2], end[0], end[1], end[2], q.move.x, q.move.y, q.move.z, a.radius, a.height, 0.05);
      if (t >= 0 && t < tMax) {
        tMax = t;
        victim = q;
      }
    }
    const hit = [eye[0] + (end[0] - eye[0]) * tMax, eye[1] + (end[1] - eye[1]) * tMax, eye[2] + (end[2] - eye[2]) * tMax];
    const mz = physics.muzzlePos(p.move, p.armor);
    this.pushEvent(['bm', p.id, w.id, r2(mz[0]), r2(mz[1]), r2(mz[2]), r2(hit[0]), r2(hit[1]), r2(hit[2]), seq]);
    if (victim) {
      const dmg = w.damage + w.maxBonus * frac;
      this.applyDamage(victim, dmg, p, w.id, dir, false);
      this.applyImpulse(victim, dir, w.impulse);
    } else if (wh) {
      // lance also chips structures it hits directly
      const s = this.structureNear(hit, 2.5);
      if (s) this.damageStructure(s, (w.damage + w.maxBonus * frac) * 0.5, p);
    }
  }

  findRepairTarget(p, range) {
    const eye = physics.eyePos(p.move, p.armor);
    const dir = physics.aimDir(p.move.yaw, p.move.pitch);
    let best = null;
    let bestScore = 0.85;
    for (const q of this.players.values()) {
      if (q === p || !q.alive || q.team !== p.team) continue;
      const a = ARMORS[q.armor];
      if (q.hp >= a.health) continue;
      const c = [q.move.x, q.move.y + a.height * 0.5, q.move.z];
      const sc = this.aimScore(eye, dir, c, range);
      if (sc > bestScore) {
        bestScore = sc;
        best = { kind: 'player', ref: q, pos: c };
      }
    }
    for (const s of this.structures) {
      if (s.team !== p.team || s.hp >= s.maxHp) continue;
      const c = this.structureCenter(s);
      const sc = this.aimScore(eye, dir, c, range + 1.5);
      if (sc > bestScore) {
        bestScore = sc;
        best = { kind: 'structure', ref: s, pos: c };
      }
    }
    return best;
  }

  aimScore(eye, dir, c, range) {
    const dx = c[0] - eye[0];
    const dy = c[1] - eye[1];
    const dz = c[2] - eye[2];
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d > range || d < 0.01) return d < 0.01 ? 1 : 0;
    const dot = (dx * dir[0] + dy * dir[1] + dz * dir[2]) / d;
    if (!this.world.lineOfSight(eye[0], eye[1], eye[2], c[0], c[1], c[2])) {
      // the structure itself may be a box; allow if hit point is near it
      const hit = this.world.raycast(eye[0], eye[1], eye[2], c[0], c[1], c[2], 0);
      if (!hit || hit.t < 0.85) return 0;
    }
    return dot;
  }

  heal(target, amount) {
    if (target.kind === 'player') {
      const q = target.ref;
      const max = ARMORS[q.armor].health;
      const h = Math.min(amount, max - q.hp);
      q.hp += h;
      return h;
    }
    const s = target.ref;
    const before = s.hp;
    s.hp = Math.min(s.maxHp, s.hp + amount);
    if (!s.alive && s.hp >= s.maxHp * (s.type === 'generator' ? STRUCTURES.generator.regainPower : 0.5)) {
      s.alive = true;
      this.pushEvent(['st', 'repaired', s.id, s.team]);
      this.recomputePower();
    }
    return s.hp - before;
  }

  // ------------------------------------------------------------- damage
  applyImpulse(p, dir, impulse) {
    const m = ARMORS[p.armor].mass;
    p.move.vx += (dir[0] * impulse) / m;
    p.move.vy += (dir[1] * impulse) / m;
    p.move.vz += (dir[2] * impulse) / m;
    if (dir[1] > 0.2) p.move.onGround = false;
  }

  /**
   * @param target   player
   * @param amount   hp
   * @param src      attacking player (or null for world damage)
   * @param cause    weapon id or 'impact' | 'oob' | 'turret' ...
   * @param dir      direction of travel of the damage (for hit indicators)
   */
  applyDamage(target, amount, src, cause, dir, isEnvironment) {
    if (!target.alive || amount <= 0) return 0;
    if (this.state !== 'playing' && !isEnvironment) return 0;
    if (this.stateTime < target.invulnUntil && !isEnvironment) return 0;
    const self = src && src.id === target.id;
    if (src && !self && src.team === target.team && !this.config.friendlyFire) return 0;
    if (src && !self && src.team === target.team) amount *= 0.5;
    if (self) amount *= 0.5;

    // aegis pack: soak damage with energy
    if (target.pack === 'aegis' && target.move.energy > 0) {
      const soak = Math.min(amount * 0.65, target.move.energy / 1.6);
      target.move.energy -= soak * 1.6;
      amount -= soak;
    }
    target.hp -= amount;
    target.lastHurt = this.stateTime;
    if (src && !self) {
      target.lastAttacker = src.id;
      target.lastAttackerTime = this.stateTime;
      this.privateEvent(src, ['hit', Math.round(amount), target.hp <= 0 ? 1 : 0]);
    }
    let fx = 0;
    let fz = 0;
    if (dir) {
      fx = -dir[0];
      fz = -dir[2];
    } else if (src && !self) {
      fx = src.move.x - target.move.x;
      fz = src.move.z - target.move.z;
    }
    this.privateEvent(target, ['dmg', Math.round(amount), r2(fx), r2(fz), cause]);
    if (target.hp <= 0) {
      target.hp = 0;
      this.killPlayer(target, src, cause);
    }
    return amount;
  }

  killPlayer(p, killer, cause) {
    if (!p.alive) return;
    p.alive = false;
    p.deathTime = this.stateTime;
    p.stats.deaths++;
    const hadFlag = p.flag >= 0;
    this.dropCarriedFlag(p, false);
    p.healPool = 0;
    if (killer && killer.id !== p.id) {
      if (killer.team !== p.team) {
        killer.stats.kills++;
        killer.stats.score += SCORING.kill;
        if (hadFlag) killer.stats.score += SCORING.carrierKill;
        // defending: victim was near the killer's flag or the killer's carrier
        const myFlag = this.flags[killer.team];
        const near = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]) < 45;
        const vp = [p.move.x, p.move.y, p.move.z];
        if (near(vp, myFlag.home) || near(vp, myFlag.pos)) {
          killer.stats.score += SCORING.defend;
          killer.stats.defends++;
        }
      } else {
        killer.stats.score -= 1; // team kill
      }
    } else if (cause === 'suicide') {
      p.stats.score -= 1;
    }
    this.pushEvent(['k', killer ? killer.id : null, p.id, cause, hadFlag ? 1 : 0, r2(p.move.x), r2(p.move.y), r2(p.move.z)]);
    if (p.brain) p.brain.onDeath();
  }

  explode(pr, point, directVictim) {
    const w = pr.w;
    const owner = this.players.get(pr.owner) || null;
    const ownerTeam = pr.team;
    this.pushEvent(['ex', pr.id, pr.wid, r2(point[0]), r2(point[1]), r2(point[2]), directVictim ? 1 : 0]);
    this.projectiles.delete(pr.id);
    const vel = [pr.vx, pr.vy, pr.vz];
    const vl = Math.hypot(vel[0], vel[1], vel[2]) || 1;
    const vdir = [vel[0] / vl, vel[1] / vl, vel[2] / vl];

    if (!w.radius) {
      if (directVictim) {
        this.applyDamage(directVictim, w.damage, owner, pr.wid, vdir, false);
        this.applyImpulse(directVictim, vdir, w.impulse);
      }
      return;
    }

    // splash
    for (const q of this.players.values()) {
      if (!q.alive) continue;
      const a = ARMORS[q.armor];
      const cx = q.move.x;
      const cy = q.move.y + a.height * 0.5;
      const cz = q.move.z;
      // distance to the player's box
      const dx = Math.max(Math.abs(point[0] - cx) - a.radius, 0);
      const dy = Math.max(Math.abs(point[1] - cy) - a.height * 0.5, 0);
      const dz = Math.max(Math.abs(point[2] - cz) - a.radius, 0);
      let dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (q === directVictim) dist = 0;
      if (dist >= w.radius) continue;
      if (q !== directVictim && !this.world.lineOfSight(point[0], point[1] + 0.15, point[2], cx, cy, cz)) continue;
      const fall = 1 - dist / w.radius;
      let dmg = w.damage * fall;
      if (q === directVictim && w.directBonus) dmg += w.directBonus;
      let kx = cx - point[0];
      let ky = cy - point[1];
      let kz = cz - point[2];
      const kl = Math.sqrt(kx * kx + ky * ky + kz * kz) || 1;
      kx /= kl; ky /= kl; kz /= kl;
      ky = ky * 0.7 + 0.45;
      const kn = Math.sqrt(kx * kx + ky * ky + kz * kz);
      const kdir = [kx / kn, ky / kn, kz / kn];
      const isTeammate = owner && q !== owner && q.team === ownerTeam && !this.config.friendlyFire;
      // knockback applies to yourself (disc jumping) and enemies; teammates only with FF
      if (!isTeammate) this.applyImpulse(q, kdir, w.impulse * fall);
      if (owner) this.applyDamage(q, dmg, owner, pr.wid, [-kdir[0], -kdir[1], -kdir[2]], false);
      else if (q.team !== ownerTeam) this.applyDamage(q, dmg, null, pr.wid, [-kdir[0], -kdir[1], -kdir[2]], false);
    }

    // structures
    for (const s of this.structures) {
      if (!s.alive && s.hp <= 0) continue;
      if (s.team === ownerTeam && !this.config.friendlyFire) continue;
      const c = this.structureCenter(s);
      const rad = s.type === 'generator' ? 2.2 : 1.4;
      const dist = Math.max(0, Math.hypot(point[0] - c[0], point[1] - c[1], point[2] - c[2]) - rad);
      if (dist >= w.radius) continue;
      const fall = 1 - dist / w.radius;
      this.damageStructure(s, w.damage * fall * (pr.wid === 'mortar' ? 1.4 : 1), owner);
    }
    // mines caught in a blast chain-detonate
    for (const other of this.projectiles.values()) {
      if (other.wid !== 'mine' || other === pr) continue;
      if (Math.hypot(other.x - point[0], other.y - point[1], other.z - point[2]) < w.radius * 0.6 && other.age > 0.3) {
        other.chain = true;
      }
    }
  }

  // ---------------------------------------------------------- projectiles
  updateProjectiles() {
    for (const pr of [...this.projectiles.values()]) {
      if (!this.projectiles.has(pr.id)) continue;
      if (pr.chain) {
        this.explode(pr, [pr.x, pr.y, pr.z], null);
        continue;
      }
      const res = proj.stepProjectile(pr, this.world, DT);
      // player hits along this tick's path
      let victim = null;
      let tBest = 2;
      if (pr.w.kind !== 'mine' && !pr.resting) {
        const r = (pr.w.size || 0.1) * 0.5;
        for (const q of this.players.values()) {
          if (!q.alive) continue;
          if (q.id === pr.owner && pr.age < 0.25) continue;
          if (q.id === pr.owner && pr.w.kind !== 'bounce') continue;
          const a = ARMORS[q.armor];
          const t = proj.segPlayer(pr.px, pr.py, pr.pz, pr.x, pr.y, pr.z, q.move.x, q.move.y, q.move.z, a.radius, a.height, r);
          if (t >= 0 && t < tBest) {
            tBest = t;
            victim = q;
          }
        }
      }
      if (victim) {
        const pt = [pr.px + (pr.x - pr.px) * tBest, pr.py + (pr.y - pr.py) * tBest, pr.pz + (pr.z - pr.pz) * tBest];
        this.explode(pr, pt, victim);
        continue;
      }
      if (res && res.explode) {
        // direct structure hit (e.g. disc on generator) counts via splash
        this.explode(pr, res.point, null);
        continue;
      }
      if (res && res.expire) {
        this.projectiles.delete(pr.id);
        this.pushEvent(['ex', pr.id, pr.wid, r2(pr.x), r2(pr.y), r2(pr.z), 2]);
        continue;
      }
      if (pr.bounced) this.pushEvent(['bn', pr.id, r2(pr.x), r2(pr.y), r2(pr.z), r2(pr.vx), r2(pr.vy), r2(pr.vz)]);
      // proximity mines
      if (pr.w.kind === 'mine' && pr.age >= pr.w.armTime) {
        for (const q of this.players.values()) {
          if (!q.alive || q.team === pr.team) continue;
          const a = ARMORS[q.armor];
          if (Math.hypot(q.move.x - pr.x, q.move.y + a.height * 0.4 - pr.y, q.move.z - pr.z) < pr.w.trigger) {
            this.explode(pr, [pr.x, pr.y, pr.z], null);
            break;
          }
        }
      }
    }
  }

  // ----------------------------------------------------------- structures
  structureCenter(s) {
    const up = { generator: 1.6, turret: 1.0, station: 0.6, sensor: 2.5 }[s.type] || 1;
    return [s.pos[0], s.pos[1] + up, s.pos[2]];
  }

  structureNear(pt, radius) {
    let best = null;
    let bd = radius;
    for (const s of this.structures) {
      const c = this.structureCenter(s);
      const d = Math.hypot(pt[0] - c[0], pt[1] - c[1], pt[2] - c[2]);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    return best;
  }

  damageStructure(s, amount, src) {
    if (this.state !== 'playing' || amount <= 0 || s.hp <= 0) return;
    s.hp -= amount;
    if (src) this.privateEvent(src, ['hit', Math.round(amount), 0]);
    if (s.hp <= 0) {
      s.hp = 0;
      s.alive = false;
      if (src && src.team !== s.team) src.stats.score += SCORING.structureKill;
      this.pushEvent(['st', 'destroyed', s.id, s.team, src ? src.id : null]);
      this.recomputePower();
    }
  }

  recomputePower() {
    for (let team = 0; team < 2; team++) {
      const gens = this.structures.filter((s) => s.team === team && s.type === 'generator');
      const powered = gens.some((g) => g.alive);
      for (const s of this.structures) {
        if (s.team !== team || s.type === 'generator') continue;
        if (s.powered !== powered) {
          s.powered = powered;
        }
      }
      const was = this.teamPower ? this.teamPower[team] : true;
      this.teamPower = this.teamPower || [true, true];
      if (was !== powered) {
        this.teamPower[team] = powered;
        this.pushEvent(['st', powered ? 'powerOn' : 'powerOff', gens[0] ? gens[0].id : 0, team]);
      }
    }
  }

  updateStructures() {
    for (const s of this.structures) {
      if (s.type !== 'turret') continue;
      if (!s.alive || !s.powered || this.state !== 'playing') {
        s.target = null;
        continue;
      }
      const T = STRUCTURES.turret;
      const head = [s.pos[0], s.pos[1] + 1.3, s.pos[2]];
      s.scanTimer -= DT;
      if (s.scanTimer <= 0) {
        s.scanTimer = 0.25;
        let best = null;
        let bd = T.range;
        for (const q of this.players.values()) {
          if (!q.alive || q.team === s.team || this.stateTime < q.invulnUntil) continue;
          const a = ARMORS[q.armor];
          const c = [q.move.x, q.move.y + a.height * 0.5, q.move.z];
          const d = Math.hypot(c[0] - head[0], c[1] - head[1], c[2] - head[2]);
          if (d < bd && this.world.lineOfSight(head[0], head[1], head[2], c[0], c[1], c[2])) {
            bd = d;
            best = q;
          }
        }
        s.target = best ? best.id : null;
      }
      const tgt = s.target ? this.players.get(s.target) : null;
      s.cooldown -= DT;
      if (!tgt || !tgt.alive) continue;
      const a = ARMORS[tgt.armor];
      // lead the target
      const c = [tgt.move.x, tgt.move.y + a.height * 0.5, tgt.move.z];
      const d = Math.hypot(c[0] - head[0], c[1] - head[1], c[2] - head[2]);
      const tFlight = d / T.speed;
      const aim = [c[0] + tgt.move.vx * tFlight * 0.85, c[1] + tgt.move.vy * tFlight * 0.6, c[2] + tgt.move.vz * tFlight * 0.85];
      const dx = aim[0] - head[0];
      const dy = aim[1] - head[1];
      const dz = aim[2] - head[2];
      const wantYaw = Math.atan2(-dx, -dz);
      const wantPitch = Math.atan2(dy, Math.hypot(dx, dz));
      let dyaw = wantYaw - s.yaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      const rate = 3.2 * DT;
      s.yaw += Math.max(-rate, Math.min(rate, dyaw));
      s.pitch += Math.max(-rate, Math.min(rate, wantPitch - s.pitch));
      if (Math.abs(dyaw) < 0.07 && Math.abs(wantPitch - s.pitch) < 0.07 && s.cooldown <= 0) {
        s.cooldown = T.refire;
        const dir = physics.aimDir(s.yaw, s.pitch);
        const origin = [head[0] + dir[0] * 1.4, head[1] + dir[1] * 1.4, head[2] + dir[2] * 1.4];
        this.spawnProjectile('turret', `s${s.id}`, s.team, origin, [dir[0] * T.speed, dir[1] * T.speed, dir[2] * T.speed], 0);
      }
    }
  }

  checkStation(p) {
    let on = null;
    for (const s of this.structures) {
      if (s.type !== 'station' || s.team !== p.team) continue;
      if (Math.hypot(p.move.x - s.pos[0], p.move.z - s.pos[2]) < 1.3 && Math.abs(p.move.y - s.pos[1]) < 1.2) {
        on = s;
        break;
      }
    }
    if (!on) {
      p.stationTime = 0;
      p.stationLock = false;
      return;
    }
    if (p.stationLock) return;
    if (!on.alive || !on.powered) {
      if (p.stationTime === 0) this.privateEvent(p, ['msg', on.alive ? 'Station offline — generator is down.' : 'Station destroyed.']);
      p.stationTime = -1;
      return;
    }
    if (p.stationTime < 0) p.stationTime = 0;
    p.stationTime += DT;
    if (p.stationTime >= 1.0) {
      p.stationLock = true;
      p.stationTime = 0;
      const frac = p.hp / ARMORS[p.armor].health;
      this.equip(p, p.pending);
      p.hp = Math.max(1, frac * ARMORS[p.armor].health);
      if (p.flag >= 0 && p.armor === 'heavy') {
        // heavies can carry, nothing special
      }
      this.privateEvent(p, ['msg', 'Inventory station: loadout equipped and resupplied.']);
      this.pushEvent(['snd', 'station', r2(on.pos[0]), r2(on.pos[1]), r2(on.pos[2]), 1]);
    }
  }

  // ---------------------------------------------------------------- spawn
  equip(p, loadout) {
    const lo = defs.sanitizeLoadout(loadout);
    const prevWeapon = p.weapons[p.weaponIdx];
    p.loadout = lo;
    p.armor = lo.armor;
    p.pack = lo.pack;
    p.weapons = lo.weapons.slice();
    const mul = lo.pack === 'munitions' ? 1.5 : 1;
    p.ammo = {};
    for (const w of p.weapons) {
      const def = WEAPONS[w];
      if (def.ammo) p.ammo[w] = Math.round((def.ammo[lo.armor] || 0) * mul);
    }
    const armor = ARMORS[lo.armor];
    p.grenades = armor.grenades + (lo.pack === 'munitions' ? 2 : 0);
    p.mines = armor.mines + (lo.pack === 'munitions' ? 1 : 0);
    p.repairKit = 1;
    const idx = p.weapons.indexOf(prevWeapon);
    p.weaponIdx = idx >= 0 ? idx : 0;
    p.spin = 0;
  }

  spawnPlayer(p) {
    this.equip(p, p.pending);
    const armor = ARMORS[p.armor];
    const pts = this.spawns[p.team];
    // choose the spawn farthest from enemies, with a little randomness
    let best = pts[0];
    let bestScore = -Infinity;
    for (const pt of pts) {
      let minD = 400;
      for (const q of this.players.values()) {
        if (!q.alive || q.team === p.team) continue;
        minD = Math.min(minD, Math.hypot(q.move.x - pt[0], q.move.z - pt[2]));
      }
      const score = minD + Math.random() * 60;
      if (score > bestScore) {
        bestScore = score;
        best = pt;
      }
    }
    const base = this.waypoints[p.team].center;
    const enemy = this.waypoints[1 - p.team].center;
    const yaw = Math.atan2(-(enemy[0] - base[0]), -(enemy[2] - base[2]));
    p.move = physics.makeMoveState(best[0] + (Math.random() - 0.5) * 2, best[1] + 0.05, best[2] + (Math.random() - 0.5) * 2, yaw);
    p.move.energy = armor.energy;
    p.hp = armor.health;
    p.alive = true;
    p.flag = -1;
    p.invulnUntil = this.stateTime + SPAWN_INVULN;
    p.stationLock = true; // don't instantly re-equip if spawned on a pad
    p.oobTime = 0;
    p.cooldown = 0.4;
    p.lastAttacker = null;
    this.pushEvent(['sp', p.id, r2(p.move.x), r2(p.move.y), r2(p.move.z)]);
    this.privateEvent(p, ['spawn', r2(p.move.x), r2(p.move.y), r2(p.move.z), r3(yaw)]);
    if (p.brain) p.brain.onSpawn();
  }

  // ---------------------------------------------------------------- flags
  dropCarriedFlag(p, tossed) {
    if (p.flag < 0) return;
    const f = this.flags[p.flag];
    p.flag = -1;
    f.state = 'dropped';
    f.carrier = null;
    f.dropTime = this.stateTime;
    const a = ARMORS[p.armor];
    f.pos = [p.move.x, p.move.y + a.height * 0.6, p.move.z];
    f.vel = [p.move.vx, p.move.vy, p.move.vz];
    if (tossed) {
      const d = physics.aimDir(p.move.yaw, p.move.pitch + 0.25);
      f.vel[0] += d[0] * FLAG.tossSpeed;
      f.vel[1] += d[1] * FLAG.tossSpeed;
      f.vel[2] += d[2] * FLAG.tossSpeed;
      f.noPickup = p.id;
      f.noPickupUntil = this.stateTime + FLAG.pickupDelayAfterToss;
      this.pushEvent(['fl', 'toss', f.team, p.id]);
    } else {
      f.noPickup = null;
      this.pushEvent(['fl', 'drop', f.team, p.id]);
    }
    f.resting = false;
  }

  returnFlag(f, by) {
    f.state = 'home';
    f.pos = f.home.slice();
    f.vel = [0, 0, 0];
    f.carrier = null;
    f.resting = true;
    this.pushEvent(['fl', by ? 'return' : 'autoreturn', f.team, by ? by.id : null]);
  }

  updateFlags() {
    for (const f of this.flags) {
      if (f.state === 'carried') {
        const c = this.players.get(f.carrier);
        if (!c || !c.alive) {
          // should not happen (death drops), but be safe
          f.state = 'dropped';
          f.dropTime = this.stateTime;
          f.resting = false;
          continue;
        }
        const a = ARMORS[c.armor];
        f.pos = [c.move.x, c.move.y + a.height * 0.6, c.move.z];
        continue;
      }
      if (f.state === 'dropped') {
        if (!f.resting) {
          f.vel[1] -= defs.PHYS.gravity * DT;
          const nx = f.pos[0] + f.vel[0] * DT;
          const ny = f.pos[1] + f.vel[1] * DT;
          const nz = f.pos[2] + f.vel[2] * DT;
          const hit = this.world.raycast(f.pos[0], f.pos[1], f.pos[2], nx, ny, nz, 0.2);
          if (hit) {
            const n = hit.normal;
            const vn = f.vel[0] * n[0] + f.vel[1] * n[1] + f.vel[2] * n[2];
            f.vel = [(f.vel[0] - 1.3 * vn * n[0]) * 0.6, (f.vel[1] - 1.3 * vn * n[1]) * 0.6, (f.vel[2] - 1.3 * vn * n[2]) * 0.6];
            f.pos = [hit.point[0] + n[0] * 0.05, hit.point[1] + n[1] * 0.05, hit.point[2] + n[2] * 0.05];
            if (Math.hypot(f.vel[0], f.vel[1], f.vel[2]) < 1.5 && n[1] > 0.5) {
              f.resting = true;
              f.vel = [0, 0, 0];
            }
          } else {
            f.pos = [nx, ny, nz];
          }
          if (!this.world.insideMission(f.pos[0], f.pos[2]) && this.stateTime - f.dropTime > 2) {
            this.returnFlag(f, null);
            continue;
          }
        }
        if (this.stateTime - f.dropTime >= FLAG.returnTime) {
          this.returnFlag(f, null);
          continue;
        }
      }
    }

    if (this.state !== 'playing') return;
    // touches
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const a = ARMORS[p.armor];
      const cx = p.move.x;
      const cy = p.move.y + a.height * 0.5;
      const cz = p.move.z;
      for (const f of this.flags) {
        if (f.state === 'carried') continue;
        const fy = f.pos[1] + 1.0;
        const d = Math.hypot(cx - f.pos[0], (cy - fy) * 0.8, cz - f.pos[2]);
        if (d > FLAG.touchRadius + a.radius) continue;
        if (f.noPickup === p.id && this.stateTime < f.noPickupUntil) continue;
        if (f.team === p.team) {
          if (f.state === 'dropped') {
            p.stats.returns++;
            p.stats.score += SCORING.flagReturn;
            this.returnFlag(f, p);
          } else if (f.state === 'home' && p.flag >= 0) {
            this.capture(p);
          }
        } else if (p.flag < 0) {
          const fromHome = f.state === 'home';
          f.state = 'carried';
          f.carrier = p.id;
          p.flag = f.team;
          p.invulnUntil = 0;
          if (fromHome) {
            p.stats.grabs++;
            p.stats.score += SCORING.flagGrab;
          }
          this.pushEvent(['fl', fromHome ? 'grab' : 'pickup', f.team, p.id]);
        }
      }
    }
  }

  capture(p) {
    const f = this.flags[p.flag];
    p.flag = -1;
    p.stats.caps++;
    p.stats.score += SCORING.flagCap;
    this.score[p.team]++;
    f.state = 'home';
    f.pos = f.home.slice();
    f.vel = [0, 0, 0];
    f.carrier = null;
    f.resting = true;
    this.pushEvent(['fl', 'cap', f.team, p.id]);
    if (this.score[p.team] >= this.config.scoreLimit) this.endMatch('score');
  }

  // ---------------------------------------------------------- match flow
  endMatch(reason) {
    if (this.state === 'ended') return;
    this.state = 'ended';
    this.endedAt = this.stateTime;
    let mvp = null;
    for (const p of this.players.values()) if (!mvp || p.stats.score > mvp.stats.score) mvp = p;
    const winner = this.score[0] === this.score[1] ? -1 : this.score[0] > this.score[1] ? 0 : 1;
    this.mvp = mvp ? mvp.id : null;
    const next = this.nextMapId();
    this.pushEvent(['end', reason, winner, this.mvp, next, defs.MAPS[next].name, INTERMISSION]);
    this.sendRoster();
  }

  nextMapId() {
    if (this.config.map !== 'rotation') return this.config.map;
    const idx = defs.MAP_ROTATION.indexOf(this.mapId);
    return defs.MAP_ROTATION[(idx + 1) % defs.MAP_ROTATION.length];
  }

  nextMap() {
    const id = this.nextMapId();
    this.loadMap(id);
    for (const p of this.players.values()) {
      p.alive = false;
      p.flag = -1;
      p.deathTime = this.stateTime - 10;
      p.respawnNow = true;
      p.queue.length = 0;
      p.stats = { score: 0, kills: 0, deaths: 0, caps: 0, grabs: 0, returns: 0, defends: 0, repaired: 0 };
      if (p.brain) p.brain.reset();
      this.sendWelcome(p);
    }
  }

  // ------------------------------------------------------------- network
  pushEvent(ev) {
    this.events.push(ev);
  }

  privateEvent(p, ev) {
    if (!p.isBot) p.pev.push(ev);
  }

  sensedBy(team) {
    // enemies visible to `team` on radar: in range of a powered sensor, near a teammate, or firing recently
    const sensors = this.structures.filter((s) => s.type === 'sensor' && s.team === team && s.alive && s.powered);
    const mates = [...this.players.values()].filter((q) => q.alive && q.team === team);
    const out = new Set();
    for (const q of this.players.values()) {
      if (!q.alive || q.team === team) continue;
      let seen = this.stateTime - q.lastFireTime < 1.5 || q.flag >= 0;
      if (!seen) {
        for (const s of sensors) {
          if (Math.hypot(q.move.x - s.pos[0], q.move.z - s.pos[2]) < STRUCTURES.sensor.range) {
            seen = true;
            break;
          }
        }
      }
      if (!seen) {
        for (const m of mates) {
          if (Math.hypot(q.move.x - m.move.x, q.move.z - m.move.z) < 80) {
            seen = true;
            break;
          }
        }
      }
      if (seen) out.add(q.id);
    }
    return out;
  }

  sendSnapshots() {
    const sensed = [this.sensedBy(0), this.sensedBy(1)];
    const plist = [];
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const m = p.move;
      const w = p.weapons[p.weaponIdx];
      let flags = 0;
      if (m.jetting) flags |= 1;
      if (m.skiing) flags |= 2;
      if (m.onGround) flags |= 4;
      if (p.flag >= 0) flags |= 8;
      if (this.stateTime - p.lastFireTime < 0.15) flags |= 16;
      if (this.stateTime < p.invulnUntil) flags |= 32;
      if (p.repairing) flags |= 64;
      if (p.spin > 0) flags |= 128;
      plist.push({
        p,
        row: [
          p.id, r2(m.x), r2(m.y), r2(m.z), r2(m.vx), r2(m.vy), r2(m.vz), r3(m.yaw), r3(m.pitch),
          flags, r2(p.hp / ARMORS[p.armor].health), ARMOR_IDX[p.armor], WEAPON_IDX[w] ?? 0, p.team,
          p.repairing && p.repairingHit ? p.repairing.map(r2) : 0,
        ],
      });
    }
    const flags = this.flags.map((f) => [
      f.state === 'home' ? 0 : f.state === 'carried' ? 1 : 2,
      r2(f.pos[0]), r2(f.pos[1]), r2(f.pos[2]),
      f.carrier,
      f.state === 'dropped' ? Math.max(0, Math.ceil(FLAG.returnTime - (this.stateTime - f.dropTime))) : 0,
    ]);
    const structs = this.structures.map((s) => [s.id, r2(s.hp / s.maxHp), s.alive ? 1 : 0, s.powered ? 1 : 0, r3(s.yaw), r3(s.pitch)]);
    const events = this.events;
    this.events = [];

    for (const p of this.players.values()) {
      if (p.isBot || !p.ws) {
        p.pev.length = 0;
        continue;
      }
      const m = p.move;
      const me = {
        alive: p.alive ? 1 : 0,
        x: m.x, y: m.y, z: m.z, vx: m.vx, vy: m.vy, vz: m.vz,
        e: r3(m.energy), og: m.onGround ? 1 : 0, sk: m.skiing ? 1 : 0, jt: m.jetting ? 1 : 0,
        lb: m.lastButtons, gny: r3(m.groundNY), sf: m.surface,
        hp: r2(p.hp), armor: p.armor, pack: p.pack,
        weapons: p.weapons, wi: p.weaponIdx, ammo: p.ammo,
        gr: p.grenades, mi: p.mines, rk: p.repairKit,
        cd: r2(Math.max(0, p.cooldown)), spin: r2(p.spin),
        st: r2(Math.max(0, p.stationTime)), oob: p.oobTime > 0 ? r2(p.oobTime) : 0,
        inv: this.stateTime < p.invulnUntil ? 1 : 0,
        flag: p.flag, team: p.team,
        respawnIn: p.alive ? 0 : r2(Math.max(0, RESPAWN_MIN - (this.stateTime - p.deathTime))),
      };
      const mySensed = sensed[p.team];
      const rows = [];
      for (const it of plist) {
        if (it.p === p) continue;
        const row = it.row.slice();
        if (it.p.team !== p.team && mySensed.has(it.p.id)) row[9] |= 256;
        rows.push(row);
      }
      const msg = {
        type: 'rt-s',
        tick: this.tickCount,
        ack: p.lastSeq,
        me,
        p: rows,
        f: flags,
        s: structs,
        sc: this.score,
        tl: Math.ceil(this.timeLeft),
        ms: this.state,
        mt: r2(this.stateTime),
        ev: events,
        pev: p.pev,
      };
      p.pev = [];
      this.sendTo(p, msg);
    }
  }

  sendRoster() {
    const roster = this.roster();
    for (const p of this.players.values()) {
      if (!p.isBot) this.sendTo(p, { type: 'rt-roster', roster, score: this.score });
    }
  }
}

function normaliseConfig(c) {
  const int = (v, d, lo, hi) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
  };
  const map = c.map === 'rotation' || defs.MAPS[c.map] ? c.map : 'rotation';
  return {
    map,
    teamSize: int(c.teamSize, 5, 1, 16),
    botSkill: ['easy', 'normal', 'hard', 'elite'].includes(c.botSkill) ? c.botSkill : 'normal',
    scoreLimit: int(c.scoreLimit, 5, 1, 20),
    timeLimit: int(c.timeLimit, 20, 1, 60),
    friendlyFire: c.friendlyFire === 'on' || c.friendlyFire === true,
  };
}

module.exports = { Match, normaliseConfig };
