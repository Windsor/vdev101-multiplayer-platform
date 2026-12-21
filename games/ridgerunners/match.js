/**
 * Ridgerunners — authoritative real-time match.
 *
 * One Match runs per room while the game is in progress. It owns the world,
 * every player (human or bot), projectiles, flags, base structures,
 * deployables and vehicles, and it ticks at defs.TICK_RATE. Humans send
 * batched input commands; the match processes them with the shared movement
 * code, runs weapons, abilities, damage, flags, turrets, stations, generators,
 * deployables, vehicles and scoring, and streams 20 Hz snapshots plus
 * discrete events back to each client.
 */
const defs = require('../../public/rr/shared/defs.js');
const physics = require('../../public/rr/shared/physics.js');
const proj = require('../../public/rr/shared/projectile.js');
const vehicle = require('../../public/rr/shared/vehicle.js');
const quickchat = require('../../public/rr/shared/quickchat.js');
const { generateMap } = require('./mapgen.js');
const { BotBrain, botName } = require('./bots.js');

const { BTN, DT, ARMORS, WEAPONS, STRUCTURES, SCORING, FLAG, TEAMS, ABILITIES, PACKS, DEPLOYABLES, VEHICLES } = defs;
const ARMOR_IDX = {};
defs.ARMOR_ORDER.forEach((a, i) => (ARMOR_IDX[a] = i));
const WEAPON_IDX = {};
defs.WEAPON_ORDER.forEach((w, i) => (WEAPON_IDX[w] = i));
const VEHICLE_IDX = {};
defs.VEHICLE_ORDER.forEach((v, i) => (VEHICLE_IDX[v] = i));

const RESPAWN_MIN = 2.5;
const RESPAWN_AUTO = 12;
const BOT_RESPAWN = 3;
const SPAWN_INVULN = 3;
const WARMUP = 6;
const INTERMISSION = 16;
const MAX_QUEUE = 40;
const VEHICLE_ABANDON = 120;

// player status flag bits shared with the client
const F = {
  JET: 1, SKI: 2, GROUND: 4, FLAG: 8, FIRING: 16, INVULN: 32, BEAM: 64, SPIN: 128, SENSED: 256,
  CLOAK: 512, BURN: 1024, SHIELD: 2048, EMP: 4096, OVERDRIVE: 8192, ANCHOR: 16384, SMOKED: 32768,
};

const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** Vertical offset from a structure's base to its centre of mass (for splash / repair aim). */
const STRUCT_UP = {
  generator: 1.6, turret: 1.0, station: 0.6, sensor: 2.5, vbay: 1.0,
  sentry: 0.8, nest: 0.9, depot: 0.5, watcher: 2.0, hush: 1.0, barrier: 2.1, blastwall: 2.5, relay: 0.2, launch: 0.2, rally: 1.3,
};
const STRUCT_RAD = { generator: 2.2, barrier: 3.2, blastwall: 3.6, vbay: 1.6, relay: 1.2, launch: 1.3 };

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
      empUntil: 0,
      cooldownUntil: 0,
    }));
    this.nextStructId = Math.max(...this.structures.map((s) => s.id)) + 1;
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
    this.vehicles = new Map();
    this.nextVehId = 1;
    this.domes = [];
    this.fields = [];
    this.nextFxId = 1;
    this.score = [0, 0];
    this.events = [];
    this.state = 'warmup';
    this.stateTime = 0;
    this.timeLeft = this.config.timeLimit * 60;
    this.mvp = null;
    this.teamPower = [true, true];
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
    this.leaveVehicleQuietly(p);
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
      grenadeType: 'grenade',
      mineType: 'mine',
      packCharges: 0,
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
      beamWeapon: null,
      idleTime: 0,
      ping: 0,
      pev: [],
      stats: freshStats(),
      repairCarry: 0,
      lastAttacker: null,
      lastAttackerTime: -99,
      // abilities and status effects
      abCd: 0,
      cloak: false,
      anchored: false,
      overdriveUntil: 0,
      bulwarkUntil: 0,
      surgeUntil: 0,
      burnUntil: 0,
      burnDps: 0,
      burnSrc: null,
      empUntil: 0,
      mods: {},
      // vehicles and deployables
      vehicle: null,
      seat: -1,
      vcd: 0,
      relayPending: null,
      relayCd: 0,
      launchCd: 0,
      ramCd: 0,
      rallySpawn: false,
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
          this.leaveVehicleQuietly(bot);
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
      this.leaveVehicleQuietly(p);
      p.alive = false;
      p.deathTime = this.stateTime;
    }
  }

  structInfo(s) {
    const o = { id: s.id, type: s.type, team: s.team, pos: s.pos, facing: s.facing, maxHp: s.maxHp };
    if (s.deployable) {
      o.deployable = 1;
      o.owner = s.owner;
      o.yaw = r3(s.yaw);
      if (s.wall) o.wall = s.wall;
      if (s.link) o.link = s.link;
    }
    if (s.pad) o.pad = s.pad;
    return o;
  }

  sendWelcome(p) {
    this.sendTo(p, {
      type: 'rt-welcome',
      you: p.id,
      team: p.team,
      mapId: this.mapId,
      map: { id: this.mapDef.id, name: this.mapDef.name, blurb: this.mapDef.blurb, palette: this.mapDef.palette, weather: this.mapDef.weather, time: this.mapDef.time },
      world: this.worldNet,
      structures: this.structures.map((s) => this.structInfo(s)),
      flags: this.flags.map((f) => ({ team: f.team, home: f.home })),
      fields: this.fields.map((f) => this.fieldInfo(f)),
      domes: this.domes.map((d) => this.domeInfo(d)),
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
        if (!msg.quiet) this.privateEvent(p, ['msg', 'Loadout saved. Applies at your next spawn, inventory station or depot.']);
        break;
      }
      case 'rt-vehicle': {
        this.buyVehicle(p, String(msg.kind || ''), msg.bay | 0);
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

    this.updateVehicles();
    this.updateProjectiles();
    this.updateStructures();
    this.updateFieldsAndDomes();
    this.updateFlags();

    if (this.tickCount % defs.SNAPSHOT_EVERY === 0) this.sendSnapshots();
    if (this.tickCount % 60 === 0) this.sendRoster();
    if (this.tickCount % 120 === 0) {
      const t = Date.now();
      for (const p of this.players.values()) if (!p.isBot) this.sendTo(p, { type: 'rt-ping', t });
    }
  }

  /** Movement modifiers from packs and status effects (also sent to the client for prediction). */
  modsFor(p) {
    const now = this.stateTime;
    const m = { team: p.team };
    let regen = p.pack === 'capacitor' ? 1.45 : 1;
    if (now < p.surgeUntil) regen *= 2;
    if (p.anchored) regen *= ABILITIES.anchor.regen;
    if (regen !== 1) m.regenMul = regen;
    let jet = p.pack === 'thruster' ? 1.3 : 1;
    if (now < p.overdriveUntil) jet *= ABILITIES.overdrive.jet;
    if (jet !== 1) m.jetMul = jet;
    if (p.pack === 'thruster') m.jetDrainMul = 1.12;
    if (now < p.bulwarkUntil) m.runMul = ABILITIES.bulwark.slow;
    if (now < p.empUntil) m.noRegen = true;
    if (p.anchored) m.anchored = true;
    if (p.cloak) m.drain = ABILITIES.veil.drain;
    return m;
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
      const wantRally = !!(pressed & BTN.JET) || (p.isBot && p.brain && p.brain.wantsRally && p.brain.wantsRally());
      if (p.connected && (((pressed & (BTN.FIRE | BTN.JET)) && t >= RESPAWN_MIN) || (p.isBot && t >= BOT_RESPAWN) || t >= RESPAWN_AUTO || p.respawnNow)) {
        p.respawnNow = false;
        p.rallySpawn = wantRally;
        this.spawnPlayer(p);
      }
      return;
    }

    const frozen = this.state === 'warmup' || this.state === 'ended';
    if (p.vehicle) {
      this.runSeatCommand(p, cmd, pressed, frozen);
      return;
    }

    const opts = (p.mods = this.modsFor(p));
    opts.armor = p.armor;
    opts.frozen = frozen;
    const ev = physics.stepPlayer(p.move, cmd, this.world, opts);
    if (ev && ev.impact) {
      const dmg = physics.impactDamage(ev.impact, p.armor);
      if (dmg > 0.5) {
        this.pushEvent(['snd', 'impact', r2(p.move.x), r2(p.move.y), r2(p.move.z), r2(Math.min(1, dmg / 40))]);
        const credit = this.stateTime - p.lastAttackerTime < 6 ? this.players.get(p.lastAttacker) : null;
        this.applyDamage(p, dmg, credit || null, 'impact', null, true);
        if (!p.alive) return;
      }
    }
    if (p.cloak && p.move.energy <= 0.01) this.setCloak(p, false);
    if (frozen) return;

    this.handleWeaponSwitch(p, cmd);
    p.cooldown -= DT;
    this.updateWeapon(p, cmd, pressed);
    this.handleItems(p, cmd, pressed);
    if (pressed & BTN.ABILITY) this.useAbility(p, cmd);
    if (pressed & BTN.PACK) this.usePack(p);
    if (pressed & BTN.ENTER) this.tryEnter(p);
    if (cmd.buttons & (BTN.FIRE | BTN.JET | BTN.FWD | BTN.BACK | BTN.LEFT | BTN.RIGHT | BTN.JUMP)) p.idleTime = 0;
  }

  handleWeaponSwitch(p, cmd) {
    if (cmd.w !== p.weaponIdx && cmd.w >= 0 && cmd.w < p.weapons.length) {
      p.weaponIdx = cmd.w;
      p.cooldown = Math.max(p.cooldown, 0.3);
      p.spin = 0;
    }
  }

  handleItems(p, cmd, pressed) {
    if (pressed & BTN.GRENADE && p.grenades > 0) {
      p.grenades--;
      this.throwItem(p, p.grenadeType, cmd.seq);
    }
    if (pressed & BTN.MINE && p.mines > 0 && !p.vehicle) {
      p.mines--;
      this.throwItem(p, p.mineType, cmd.seq);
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
  }

  updatePlayerTimers(p) {
    if (!p.alive) return;
    const armor = ARMORS[p.armor];
    const now = this.stateTime;
    p.idleTime += DT;
    // repair kit heal-over-time
    if (p.healPool > 0) {
      const h = Math.min(p.healPool, armor.health * 0.35 * DT);
      p.healPool -= h;
      p.hp = Math.min(armor.health, p.hp + h);
      if (p.hp >= armor.health) p.healPool = 0;
    }
    // mender pack self-repair when idle-ish
    if (p.pack === 'mender' && p.hp < armor.health && now - (p.lastHurt || -99) > 4) {
      p.hp = Math.min(armor.health, p.hp + 3 * DT);
    }
    // burning
    if (now < p.burnUntil && !p.vehicle) {
      const src = p.burnSrc ? this.players.get(p.burnSrc) : null;
      this.applyDamage(p, p.burnDps * DT, src || null, 'burn', null, true);
      if (!p.alive) return;
    }
    if (p.flag >= 0 && p.cloak) this.setCloak(p, false);
    if (p.vehicle) return;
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
    // inventory stations and depots, relay pads, launch plates
    this.checkStation(p);
    this.checkPads(p);
  }

  // ------------------------------------------------------------- abilities
  useAbility(p, cmd) {
    const ab = ABILITIES[ARMORS[p.armor].ability];
    if (!ab || this.state !== 'playing') return;
    const now = this.stateTime;
    if (now < p.abCd) {
      this.privateEvent(p, ['snd-local', 'denied']);
      return;
    }
    const m = p.move;
    const armor = ARMORS[p.armor];
    const toggleOff = (ab.id === 'veil' && p.cloak) || (ab.id === 'anchor' && p.anchored);
    if (!toggleOff && m.energy < ab.cost) {
      this.privateEvent(p, ['msg', `${ab.name} needs ${ab.cost} energy.`]);
      return;
    }
    if (!toggleOff) m.energy -= ab.cost;
    let on = 1;
    switch (ab.id) {
      case 'blink': {
        // wish direction from the movement keys, else straight ahead
        const fwdX = -Math.sin(m.yaw), fwdZ = -Math.cos(m.yaw);
        const rX = Math.cos(m.yaw), rZ = -Math.sin(m.yaw);
        let x = 0, z = 0;
        if (cmd.buttons & BTN.FWD) { x += fwdX; z += fwdZ; }
        if (cmd.buttons & BTN.BACK) { x -= fwdX; z -= fwdZ; }
        if (cmd.buttons & BTN.RIGHT) { x += rX; z += rZ; }
        if (cmd.buttons & BTN.LEFT) { x -= rX; z -= rZ; }
        if (!x && !z) { x = fwdX; z = fwdZ; }
        const l = Math.hypot(x, z);
        m.vx += (x / l) * ab.speed;
        m.vz += (z / l) * ab.speed;
        m.vy = Math.max(m.vy, 0) + 3;
        m.onGround = false;
        break;
      }
      case 'surge':
        m.energy = armor.energy;
        p.surgeUntil = now + ab.duration;
        break;
      case 'bulwark':
        p.bulwarkUntil = now + ab.duration;
        break;
      case 'veil':
        if (p.cloak) {
          this.setCloak(p, false);
          on = 0;
        } else if (p.flag >= 0) {
          m.energy += ab.cost;
          this.privateEvent(p, ['msg', 'Cannot cloak while carrying the flag.']);
          return;
        } else {
          p.cloak = true;
        }
        break;
      case 'nanite': {
        const c = [m.x, m.y + 1, m.z];
        for (const q of this.players.values()) {
          if (!q.alive || q.team !== p.team) continue;
          if (dist3(c, [q.move.x, q.move.y + 1, q.move.z]) > ab.radius) continue;
          q.healPool += ab.heal;
          q.burnUntil = 0;
          q.empUntil = 0;
        }
        for (const s of this.structures) {
          if (s.team !== p.team || dist3(c, this.structureCenter(s)) > ab.radius + 2) continue;
          const healed = this.heal({ kind: 'structure', ref: s }, ab.repair);
          p.stats.repaired += healed;
          s.empUntil = 0;
        }
        for (const v of this.vehicles.values()) {
          if (v.team !== p.team || dist3(c, [v.s.x, v.s.y, v.s.z]) > ab.radius + VEHICLES[v.kind].radius) continue;
          this.heal({ kind: 'vehicle', ref: v }, ab.repair);
          v.empUntil = 0;
        }
        break;
      }
      case 'overdrive':
        p.overdriveUntil = now + ab.duration;
        break;
      case 'dome':
        this.createDome(p);
        break;
      case 'anchor':
        p.anchored = !p.anchored;
        on = p.anchored ? 1 : 0;
        break;
      default:
        break;
    }
    p.abCd = now + ab.cooldown;
    this.pushEvent(['ab', p.id, ab.id, r2(m.x), r2(m.y), r2(m.z), on]);
  }

  setCloak(p, on) {
    if (p.cloak === on) return;
    p.cloak = on;
    if (!on) {
      p.abCd = Math.max(p.abCd, this.stateTime + ABILITIES.veil.cooldown);
      this.pushEvent(['ab', p.id, 'veil', r2(p.move.x), r2(p.move.y), r2(p.move.z), 0]);
    }
  }

  /** Something the player did gives away their position. */
  revealed(p) {
    p.lastFireTime = this.stateTime;
    p.invulnUntil = 0;
    if (p.cloak) this.setCloak(p, false);
  }

  createDome(p) {
    const ab = ABILITIES.dome;
    const d = {
      id: this.nextFxId++,
      team: p.team,
      owner: p.id,
      pos: [p.move.x, p.move.y + 1, p.move.z],
      r: ab.radius,
      until: this.stateTime + ab.duration,
    };
    this.domes.push(d);
    this.pushEvent(['dm', ...this.domeInfo(d)]);
  }

  domeInfo(d) {
    return [d.id, d.team, r2(d.pos[0]), r2(d.pos[1]), r2(d.pos[2]), d.r, r2(d.until - this.stateTime)];
  }

  fieldInfo(f) {
    return [f.id, f.kind, r2(f.pos[0]), r2(f.pos[1]), r2(f.pos[2]), f.r, r2(f.until - this.stateTime), f.team];
  }

  createField(kind, team, ownerId, pos, spec) {
    const f = { id: this.nextFxId++, kind, team, owner: ownerId, pos: pos.slice(), r: spec.radius, until: this.stateTime + spec.time, dps: spec.dps || 0 };
    this.fields.push(f);
    this.pushEvent(['fd', ...this.fieldInfo(f)]);
  }

  inSmoke(pos) {
    for (const f of this.fields) {
      if (f.kind === 'smoke' && dist3(pos, f.pos) < f.r) return true;
    }
    return false;
  }

  updateFieldsAndDomes() {
    const now = this.stateTime;
    this.domes = this.domes.filter((d) => d.until > now);
    this.fields = this.fields.filter((f) => f.until > now);
    if (this.state !== 'playing') return;
    for (const f of this.fields) {
      if (f.kind !== 'fire') continue;
      const owner = this.players.get(f.owner) || null;
      for (const q of this.players.values()) {
        if (!q.alive || q.vehicle) continue;
        if (dist2(f.pos, [q.move.x, 0, q.move.z]) > f.r || Math.abs(q.move.y - f.pos[1]) > 3) continue;
        if (owner && q.team === owner.team && q !== owner && !this.config.friendlyFire) continue;
        this.applyDamage(q, f.dps * DT, owner, 'burn', null, true);
        q.burnUntil = Math.max(q.burnUntil, now + 1.5);
        q.burnDps = Math.max(q.burnDps, 6);
        q.burnSrc = f.owner;
      }
    }
  }

  // ---------------------------------------------------------- deployables
  usePack(p) {
    const pack = PACKS[p.pack];
    if (!pack || !pack.deploy) return;
    if (this.state !== 'playing') return;
    if (p.packCharges <= 0) {
      this.privateEvent(p, ['msg', `${pack.name} is empty. Restock at an inventory station or depot.`]);
      return;
    }
    const d = DEPLOYABLES[pack.deploy];
    const existing = this.structures.filter((s) => s.deployable && s.team === p.team && s.type === d.id);
    if (d.id === 'rally') {
      for (const s of existing) this.removeDeployable(s, null, true);
    } else if (existing.length >= d.limit) {
      this.privateEvent(p, ['msg', `Team limit reached: ${d.limit} × ${d.name}.`]);
      return;
    }
    const place = this.findPlacement(p, d);
    if (!place.ok) {
      this.privateEvent(p, ['msg', place.reason]);
      this.privateEvent(p, ['snd-local', 'denied']);
      return;
    }
    this.revealed(p);
    const s = {
      id: this.nextStructId++,
      type: d.id,
      team: p.team,
      pos: place.pos,
      facing: 1,
      hp: d.health,
      maxHp: d.health,
      alive: true,
      powered: true,
      deployable: true,
      owner: p.id,
      yaw: p.move.yaw,
      pitch: 0,
      cooldown: 1,
      target: null,
      scanTimer: 0,
      empUntil: 0,
    };
    if (place.wall) {
      s.wall = place.wall;
      this.world.addBox('d' + s.id, { min: place.wall.min, max: place.wall.max, kind: place.wall.kind, team: p.team, mat: place.wall.kind });
    }
    if (d.id === 'relay') {
      const prev = p.relayPending ? this.structures.find((q) => q.id === p.relayPending && q.alive) : null;
      if (prev) {
        prev.link = s.id;
        s.link = prev.id;
        p.relayPending = null;
        this.pushEvent(['dp', 'link', prev.id, s.id]);
      } else {
        p.relayPending = s.id;
      }
    }
    this.structures.push(s);
    p.packCharges--;
    this.pushEvent(['dp', 'add', this.structInfo(s)]);
    this.pushEvent(['snd', 'deploy', r2(s.pos[0]), r2(s.pos[1]), r2(s.pos[2]), 1]);
    if (d.id === 'relay' && p.relayPending) this.privateEvent(p, ['msg', 'Relay pad placed. Deploy the second pad to link them.']);
  }

  findPlacement(p, d) {
    const eye = physics.eyePos(p.move, p.armor);
    const dir = physics.aimDir(p.move.yaw, p.move.pitch);
    const reach = 7;
    const end = [eye[0] + dir[0] * reach, eye[1] + dir[1] * reach, eye[2] + dir[2] * reach];
    const hit = this.world.raycast(eye[0], eye[1], eye[2], end[0], end[1], end[2], 0);
    let pt;
    let n;
    if (hit) {
      pt = hit.point.slice();
      n = hit.normal;
    } else {
      const g = this.world.groundAt(end[0], end[2], end[1], 0.3, 0);
      if (end[1] - g > 3.5) return { ok: false, reason: 'Aim at the ground within 7 m to deploy.' };
      pt = [end[0], g, end[2]];
      n = [0, 1, 0];
    }
    if (hit && hit.box && hit.box.dyn != null) return { ok: false, reason: 'Cannot deploy on top of another device.' };
    if (n[1] < 0.7) return { ok: false, reason: 'Surface too steep to deploy on.' };
    if (!this.world.insideMission(pt[0], pt[2])) return { ok: false, reason: 'Outside the mission area.' };
    for (const f of this.flags) {
      if (dist3(pt, f.home) < (d.wall ? 11 : 4)) return { ok: false, reason: 'Too close to a flag stand.' };
    }
    for (const s of this.structures) {
      const minD = s.type === 'vbay' ? 4 : s.deployable ? 2.4 : 3;
      if (dist3(pt, s.pos) < minD) return { ok: false, reason: 'Too close to another structure.' };
      if (s.type === 'vbay' && s.pad && dist3(pt, s.pad) < 8) return { ok: false, reason: 'Keep the vehicle pad clear.' };
    }
    const out = { ok: true, pos: pt };
    if (d.wall) {
      const W = d.wall;
      const alongX = Math.abs(Math.cos(p.move.yaw)) >= Math.abs(Math.sin(p.move.yaw)); // looking along ±Z → wall spans X
      const hx = alongX ? W.w / 2 : W.d / 2;
      const hz = alongX ? W.d / 2 : W.w / 2;
      const min = [pt[0] - hx, pt[1] - 0.25, pt[2] - hz];
      const max = [pt[0] + hx, pt[1] + W.h, pt[2] + hz];
      // must not overlap other solid geometry or anybody standing there
      const near = this.world.boxesNear(min[0], min[2], max[0], max[2], []);
      for (const b of near) {
        if (b.kind === 'vpad') continue;
        if (min[0] < b.max[0] && max[0] > b.min[0] && min[1] < b.max[1] && max[1] > b.min[1] + 0.3 && min[2] < b.max[2] && max[2] > b.min[2]) {
          return { ok: false, reason: 'Something solid is in the way.' };
        }
      }
      for (const q of this.players.values()) {
        if (!q.alive) continue;
        const a = ARMORS[q.armor];
        if (q.move.x + a.radius > min[0] && q.move.x - a.radius < max[0] && q.move.z + a.radius > min[2] && q.move.z - a.radius < max[2] && q.move.y < max[1] && q.move.y + a.height > min[1]) {
          return { ok: false, reason: 'Someone is standing in the way.' };
        }
      }
      out.wall = { min: min.map(r2), max: max.map(r2), kind: W.kind };
      out.pos = [pt[0], pt[1], pt[2]];
    }
    return out;
  }

  removeDeployable(s, src, quiet) {
    const i = this.structures.indexOf(s);
    if (i < 0) return;
    this.structures.splice(i, 1);
    s.alive = false;
    s.hp = 0;
    if (s.wall) this.world.removeBox('d' + s.id);
    if (s.link) {
      const other = this.structures.find((q) => q.id === s.link);
      if (other) other.link = null;
    }
    for (const q of this.players.values()) if (q.relayPending === s.id) q.relayPending = null;
    if (src && src.team !== s.team && !quiet) src.stats.score += SCORING.deployableKill;
    this.pushEvent(['dp', quiet ? 'gone' : 'del', s.id, s.team, src ? src.id : null]);
  }

  checkPads(p) {
    const now = this.stateTime;
    for (const s of this.structures) {
      if (!s.deployable || !s.alive || now < s.empUntil) continue;
      if (s.type !== 'relay' && s.type !== 'launch') continue;
      if (s.team !== p.team) continue;
      const d = dist2(s.pos, [p.move.x, 0, p.move.z]);
      if (d > 1.5 || Math.abs(p.move.y - s.pos[1]) > 1.4) continue;
      if (s.type === 'relay' && s.link && now >= p.relayCd) {
        const other = this.structures.find((q) => q.id === s.link && q.alive);
        if (!other || now < other.empUntil) continue;
        p.relayCd = now + 1.6;
        if (p.flag >= 0) {
          this.privateEvent(p, ['msg', 'Relays cannot carry the flag.']);
          continue;
        }
        p.move.x = other.pos[0];
        p.move.y = other.pos[1] + 0.4;
        p.move.z = other.pos[2];
        p.move.vx = p.move.vy = p.move.vz = 0;
        this.pushEvent(['snd', 'teleport', r2(s.pos[0]), r2(s.pos[1]), r2(s.pos[2]), 1]);
        this.pushEvent(['snd', 'teleport', r2(other.pos[0]), r2(other.pos[1]), r2(other.pos[2]), 1]);
        this.privateEvent(p, ['tp', r2(p.move.x), r2(p.move.y), r2(p.move.z)]);
        return;
      }
      if (s.type === 'launch' && now >= p.launchCd) {
        p.launchCd = now + 1;
        const boost = DEPLOYABLES.launch.boost;
        let hx = p.move.vx, hz = p.move.vz;
        const hl = Math.hypot(hx, hz);
        if (hl < 1) {
          hx = -Math.sin(p.move.yaw);
          hz = -Math.cos(p.move.yaw);
        } else {
          hx /= hl;
          hz /= hl;
        }
        p.move.vx += hx * boost[0];
        p.move.vz += hz * boost[0];
        p.move.vy = boost[1];
        p.move.onGround = false;
        this.pushEvent(['snd', 'launch', r2(s.pos[0]), r2(s.pos[1]), r2(s.pos[2]), 1]);
        return;
      }
    }
  }

  // --------------------------------------------------------------- vehicles
  buyVehicle(p, kind, bayId) {
    const def = VEHICLES[kind];
    if (!def || !p.alive || p.vehicle || this.state !== 'playing') return;
    const bay = this.structures.find((s) => s.id === bayId && s.type === 'vbay');
    if (!bay || bay.team !== p.team) return;
    if (dist3([p.move.x, p.move.y, p.move.z], bay.pos) > 6) {
      this.privateEvent(p, ['msg', 'Stand at the vehicle bay terminal.']);
      return;
    }
    if (!bay.alive || !bay.powered) {
      this.privateEvent(p, ['msg', bay.alive ? 'Vehicle bay offline: generator is down.' : 'Vehicle bay destroyed.']);
      return;
    }
    const now = this.stateTime;
    if (now < bay.cooldownUntil) {
      this.privateEvent(p, ['msg', `Vehicle bay recharging: ${Math.ceil(bay.cooldownUntil - now)} s.`]);
      return;
    }
    const count = [...this.vehicles.values()].filter((v) => v.team === p.team && v.kind === kind).length;
    if (count >= def.limit) {
      this.privateEvent(p, ['msg', `Team limit reached: ${def.limit} × ${def.name}.`]);
      return;
    }
    for (const v of this.vehicles.values()) {
      if (dist3([v.s.x, v.s.y, v.s.z], bay.pad) < 6) {
        this.privateEvent(p, ['msg', 'Launch pad is occupied.']);
        return;
      }
    }
    bay.cooldownUntil = now + def.cooldown;
    const yaw = bay.facing > 0 ? -Math.PI / 2 : Math.PI / 2;
    const v = this.spawnVehicle(kind, p.team, bay.pad, yaw);
    this.pushEvent(['snd', 'vspawn', r2(bay.pad[0]), r2(bay.pad[1]), r2(bay.pad[2]), 1]);
    // the buyer boards straight away if they can fly it
    if (ARMORS[p.armor].canPilot && p.flag < 0) this.enterVehicle(p, v, 0);
    else this.privateEvent(p, ['msg', `${def.name} ready on the pad.`]);
  }

  spawnVehicle(kind, team, pos, yaw) {
    const def = VEHICLES[kind];
    const v = {
      id: this.nextVehId++,
      kind,
      team,
      s: vehicle.makeVehicleState(kind, pos[0], pos[1] + def.height * 0.5 + 0.8, pos[2], yaw),
      hp: def.health,
      maxHp: def.health,
      seats: new Array(def.seats.length).fill(null),
      empUntil: 0,
      idle: 0,
      oob: 0,
      stepped: -1,
      cmd: null,
      lastAttacker: null,
      lastAttackerTime: -99,
      turretYaw: yaw,
      turretPitch: 0,
      mz: 0,
    };
    this.vehicles.set(v.id, v);
    return v;
  }

  tryEnter(p) {
    const c = [p.move.x, p.move.y + 1, p.move.z];
    let best = null;
    let bd = Infinity;
    for (const v of this.vehicles.values()) {
      const def = VEHICLES[v.kind];
      const d = dist3(c, [v.s.x, v.s.y, v.s.z]);
      if (d > def.radius + 3.5 || d >= bd) continue;
      // can't board a vehicle the enemy is sitting in
      if (v.team !== p.team && v.seats.some((id) => id)) continue;
      best = v;
      bd = d;
    }
    if (best) {
      const def = VEHICLES[best.kind];
      const canPilot = ARMORS[p.armor].canPilot && p.flag < 0;
      let seat = -1;
      if (canPilot && !best.seats[0]) seat = 0;
      else {
        for (let i = 1; i < def.seats.length; i++) {
          if (!best.seats[i]) {
            seat = i;
            break;
          }
        }
      }
      if (seat < 0) {
        this.privateEvent(p, ['msg', !canPilot && !best.seats[0] ? (p.flag >= 0 ? 'Flag carriers cannot pilot.' : `${ARMORS[p.armor].name} armor cannot pilot.`) : 'No free seat.']);
        return;
      }
      this.enterVehicle(p, best, seat);
      return;
    }
    // vehicle bay terminal: open the purchase menu
    for (const s of this.structures) {
      if (s.type !== 'vbay' || s.team !== p.team) continue;
      if (dist3([p.move.x, p.move.y, p.move.z], s.pos) < 4.5) {
        const counts = {};
        for (const v of this.vehicles.values()) if (v.team === p.team) counts[v.kind] = (counts[v.kind] || 0) + 1;
        this.privateEvent(p, ['vbay', s.id, counts, r2(Math.max(0, s.cooldownUntil - this.stateTime)), s.alive && s.powered ? 1 : 0]);
        return;
      }
    }
  }

  enterVehicle(p, v, seat) {
    if (v.team !== p.team) {
      v.team = p.team; // hijacked an empty enemy vehicle
      this.pushEvent(['vh', 'hijack', v.id, p.id]);
    }
    v.seats[seat] = p.id;
    p.vehicle = v.id;
    p.seat = seat;
    p.cloak = false;
    p.anchored = false;
    p.repairing = null;
    p.stationTime = 0;
    p.vcd = 0.3;
    v.idle = 0;
    this.placeOccupant(p, v);
    this.pushEvent(['vh', 'enter', v.id, p.id, seat]);
  }

  exitVehicle(p, v, ejected) {
    if (v) {
      const i = v.seats.indexOf(p.id);
      if (i >= 0) v.seats[i] = null;
    }
    p.vehicle = null;
    p.seat = -1;
    if (!v) return;
    const def = VEHICLES[v.kind];
    const a = ARMORS[p.armor];
    // try a few spots around the hull
    const tries = [[def.radius + 1.4, 0, 0], [-(def.radius + 1.4), 0, 0], [0, def.height * 0.5 + 0.6, 0], [0, 0, def.length * 0.5 + 1.5]];
    let pos = null;
    const c = [v.s.x, v.s.y, v.s.z];
    for (const t of tries) {
      const w = vehicle.localToWorld({ ...v.s, pitch: 0 }, t[0], t[1], t[2]);
      const blocked = this.world.raycast(c[0], c[1], c[2], w[0], w[1] + 0.5, w[2], a.radius);
      const ground = this.world.heightAt(w[0], w[2]);
      if (!blocked) {
        pos = [w[0], Math.max(w[1] - a.height * 0.4, ground + 0.05), w[2]];
        break;
      }
    }
    if (!pos) pos = [c[0], c[1] + def.height * 0.5 + 0.5, c[2]];
    p.move.x = pos[0];
    p.move.y = pos[1];
    p.move.z = pos[2];
    p.move.vx = v.s.vx;
    p.move.vy = v.s.vy + (ejected ? 9 : 2);
    p.move.vz = v.s.vz;
    p.move.onGround = false;
    p.stationLock = true;
    this.pushEvent(['vh', 'exit', v.id, p.id]);
    this.privateEvent(p, ['tp', r2(pos[0]), r2(pos[1]), r2(pos[2])]);
  }

  leaveVehicleQuietly(p) {
    if (!p.vehicle) return;
    const v = this.vehicles.get(p.vehicle);
    if (v) {
      const i = v.seats.indexOf(p.id);
      if (i >= 0) v.seats[i] = null;
    }
    p.vehicle = null;
    p.seat = -1;
  }

  placeOccupant(p, v) {
    const seat = vehicle.SEATS[v.kind][p.seat] || [0, 0, 0];
    const w = vehicle.localToWorld(v.s, seat[0], seat[1], seat[2]);
    const m = p.move;
    m.x = w[0];
    m.y = w[1] - ARMORS[p.armor].height * 0.45;
    m.z = w[2];
    m.vx = v.s.vx;
    m.vy = v.s.vy;
    m.vz = v.s.vz;
    m.onGround = false;
    m.jetting = false;
    m.skiing = false;
  }

  runSeatCommand(p, cmd, pressed, frozen) {
    const v = this.vehicles.get(p.vehicle);
    if (!v) {
      p.vehicle = null;
      p.seat = -1;
      return;
    }
    if (pressed & BTN.ENTER && !frozen) {
      this.exitVehicle(p, v, false);
      return;
    }
    const def = VEHICLES[v.kind];
    const seatDef = def.seats[p.seat] || {};
    if (p.seat === 0) {
      v.stepped = this.tickCount;
      v.cmd = cmd;
      v.lastDriver = p.id;
      if (!frozen) {
        const ev = vehicle.stepVehicle(v.s, cmd, this.world, { team: v.team, disabled: this.stateTime < v.empUntil });
        if (ev && ev.impact) this.vehicleImpact(v, ev.impact);
        if (!this.vehicles.has(v.id)) return;
      } else {
        v.s.vx = v.s.vy = v.s.vz = 0;
      }
    } else if (seatDef.turret) {
      v.turretYaw = cmd.yaw;
      v.turretPitch = Math.max(-0.4, Math.min(1.0, cmd.pitch));
    }
    this.placeOccupant(p, v);
    // energy keeps regenerating while seated
    const armor = ARMORS[p.armor];
    p.move.energy = Math.min(armor.energy, p.move.energy + armor.energyRegen * DT);
    if (frozen) return;
    if (seatDef.free) {
      this.handleWeaponSwitch(p, cmd);
      p.cooldown -= DT;
      this.updateWeapon(p, cmd, pressed);
      this.handleItems(p, cmd, pressed);
    } else {
      p.repairing = null;
      if (seatDef.weapon) this.fireVehicleWeapon(p, v, seatDef, cmd);
      if (pressed & BTN.DROP && p.flag >= 0) this.dropCarriedFlag(p, true);
    }
  }

  fireVehicleWeapon(p, v, seatDef, cmd) {
    p.vcd -= DT;
    if (!(cmd.buttons & BTN.FIRE) || p.vcd > 0) return;
    if (this.stateTime < v.empUntil) return;
    const w = WEAPONS[seatDef.weapon];
    if (v.s.energy < (w.energyCost || 0)) return;
    v.s.energy -= w.energyCost || 0;
    p.vcd = w.refire;
    const muzzles = vehicle.MUZZLES[v.kind][p.seat];
    v.mz = (v.mz + 1) % muzzles.length;
    const m = muzzles[v.mz];
    let origin;
    let dir;
    if (seatDef.turret) {
      const base = vehicle.localToWorld({ ...v.s, pitch: 0 }, m[0], m[1], m[2]);
      dir = physics.aimDir(cmd.yaw, Math.max(-0.4, Math.min(1.0, cmd.pitch)));
      origin = [base[0] + dir[0] * 3.4, base[1] + dir[1] * 3.4, base[2] + dir[2] * 3.4];
    } else if (w.id === 'vbomb') {
      origin = vehicle.localToWorld(v.s, m[0], m[1], m[2]);
      dir = [0, -1, 0];
    } else {
      origin = vehicle.localToWorld(v.s, m[0], m[1], m[2]);
      dir = physics.aimDir(cmd.yaw, cmd.pitch);
    }
    if (w.spread) dir = proj.applySpread(dir, w.spread, cmd.seq || 0, 3);
    const vel = proj.launchVelocity(w.id, dir, [v.s.vx, v.s.vy, v.s.vz]);
    const pr = this.spawnProjectile(w.id, p.id, p.team, origin, vel, cmd.seq || 0, 0);
    pr.fromVeh = v.id;
    p.lastFireTime = this.stateTime;
    p.invulnUntil = 0;
  }

  vehicleImpact(v, speed) {
    const dmg = vehicle.vehicleImpactDamage(v.kind, speed);
    if (dmg < 1) return;
    this.pushEvent(['snd', 'vcrash', r2(v.s.x), r2(v.s.y), r2(v.s.z), r2(Math.min(1, dmg / 120))]);
    const credit = this.stateTime - v.lastAttackerTime < 6 ? this.players.get(v.lastAttacker) : null;
    this.damageVehicle(v, dmg, credit || null, 'impact', true);
  }

  damageVehicle(v, amount, src, cause, isEnvironment) {
    if (amount <= 0 || !this.vehicles.has(v.id)) return 0;
    if (this.state !== 'playing' && !isEnvironment) return 0;
    if (src && src.team === v.team && !isEnvironment) {
      if (!this.config.friendlyFire) return 0;
      amount *= 0.5;
    }
    if (src && !isEnvironment) {
      if (this.stateTime < src.overdriveUntil) amount *= ABILITIES.overdrive.damage;
      if (src.anchored) amount *= ABILITIES.anchor.damage;
    }
    v.hp -= amount;
    if (src && src.team !== v.team) {
      v.lastAttacker = src.id;
      v.lastAttackerTime = this.stateTime;
      this.privateEvent(src, ['hit', Math.round(amount), v.hp <= 0 ? 1 : 0]);
    }
    for (const id of v.seats) {
      const q = id && this.players.get(id);
      if (q) this.privateEvent(q, ['vdmg', Math.round(amount)]);
    }
    if (v.hp <= 0) this.destroyVehicle(v, src && src.team !== v.team ? src : this.players.get(v.lastAttacker) || null, cause);
    return amount;
  }

  destroyVehicle(v, killer, cause) {
    if (!this.vehicles.has(v.id)) return;
    this.vehicles.delete(v.id);
    const def = VEHICLES[v.kind];
    const c = [v.s.x, v.s.y, v.s.z];
    this.pushEvent(['vh', 'boom', v.id, r2(c[0]), r2(c[1]), r2(c[2]), killer ? killer.id : null, v.kind]);
    if (killer && killer.team !== v.team) {
      killer.stats.score += SCORING.vehicleKill;
      this.pushEvent(['msgall', `${killer.name} destroyed a ${TEAMS[v.team].short} ${def.name}`]);
    }
    // occupants are thrown clear and hurt
    for (const id of v.seats) {
      const q = id && this.players.get(id);
      if (!q || !q.alive) continue;
      this.exitVehicle(q, v, true);
      this.applyDamage(q, ARMORS[q.armor].health * 0.4, killer, cause === 'impact' ? 'crash' : 'vehicle', null, true);
    }
    // wreck blast
    const fake = { id: -1, wid: 'vehicle', w: { radius: 9, damage: 55, impulse: 4000 }, owner: killer ? killer.id : null, team: killer ? killer.team : -1, vx: 0, vy: 0, vz: 0 };
    this.splash(fake, c, null, null);
    // charges stuck to the hull go off now
    for (const pr of this.projectiles.values()) {
      if (pr.stuckTo === 'v:' + v.id) pr.chain = true;
    }
  }

  updateVehicles() {
    const now = this.stateTime;
    const frozen = this.state !== 'playing';
    for (const v of [...this.vehicles.values()]) {
      const def = VEHICLES[v.kind];
      // validate seats
      for (let i = 0; i < v.seats.length; i++) {
        const q = v.seats[i] && this.players.get(v.seats[i]);
        if (!q || !q.alive || q.vehicle !== v.id) v.seats[i] = null;
      }
      // unpiloted vehicles coast and settle; piloted ones only move on pilot input
      // (like players), so client prediction replays exactly the same steps
      if (!v.seats[0] && !frozen) {
        const ev = vehicle.stepVehicle(v.s, null, this.world, { team: v.team, disabled: now < v.empUntil });
        if (ev && ev.impact) this.vehicleImpact(v, ev.impact);
        if (!this.vehicles.has(v.id)) continue;
      }
      for (const id of v.seats) {
        const q = id && this.players.get(id);
        if (q) this.placeOccupant(q, v);
      }
      // abandoned
      if (v.seats.some((id) => id)) v.idle = 0;
      else v.idle += DT;
      if (v.idle > VEHICLE_ABANDON) {
        this.destroyVehicle(v, null, 'abandoned');
        continue;
      }
      // out of bounds
      if (!this.world.insideMission(v.s.x, v.s.z)) {
        v.oob += DT;
        if (v.oob > 5) this.damageVehicle(v, 30 * DT, null, 'oob', true);
        if (!this.vehicles.has(v.id)) continue;
      } else v.oob = 0;
      // ramming enemies
      if (frozen) continue;
      const sp = Math.hypot(v.s.vx, v.s.vy, v.s.vz);
      if (sp < 12) continue;
      const driver = this.players.get(v.seats[0]) || null;
      for (const q of this.players.values()) {
        if (!q.alive || q.vehicle || q.team === v.team || now < q.ramCd) continue;
        const a = ARMORS[q.armor];
        const qc = [q.move.x, q.move.y + a.height * 0.5, q.move.z];
        if (dist3(qc, [v.s.x, v.s.y, v.s.z]) > def.radius + a.radius + 0.4) continue;
        const rel = Math.hypot(v.s.vx - q.move.vx, v.s.vy - q.move.vy, v.s.vz - q.move.vz);
        if (rel < 12) continue;
        q.ramCd = now + 0.6;
        const dir = [v.s.vx / sp, Math.max(0.3, v.s.vy / sp), v.s.vz / sp];
        this.applyImpulse(q, dir, rel * 70);
        this.applyDamage(q, (rel - 10) * 3.4 * Math.min(1.6, def.mass / 1500), driver, 'ram', dir, false);
        this.damageVehicle(v, (rel - 10) * 0.8, null, 'impact', true);
        this.pushEvent(['snd', 'vcrash', r2(qc[0]), r2(qc[1]), r2(qc[2]), 0.6]);
        if (!this.vehicles.has(v.id)) break;
      }
    }
  }

  // ------------------------------------------------------------- weapons
  currentWeapon(p) {
    return WEAPONS[p.weapons[p.weaponIdx]] || null;
  }

  updateWeapon(p, cmd, pressed) {
    const w = this.currentWeapon(p);
    p.repairing = null;
    p.beamWeapon = null;
    if (!w) return;
    const firing = !!(cmd.buttons & BTN.FIRE);

    if (w.spinUp) {
      // rotary spins up and keeps firing; charge weapons (Sunhammer) fire once per charge
      const hasAmmo = !w.ammo || (p.ammo[w.id] || 0) > 0;
      const charge = w.refire > 1;
      if (firing && hasAmmo && p.cooldown <= 0) p.spin = Math.min(w.spinUp + 0.2, p.spin + DT);
      else if (!charge || !firing) p.spin = Math.max(0, p.spin - DT * (charge ? 3 : 1.5));
      if (firing && p.spin >= w.spinUp && p.cooldown <= 0 && hasAmmo) {
        if (w.ammo) p.ammo[w.id]--;
        p.cooldown += w.refire;
        if (p.cooldown < 0) p.cooldown = 0;
        if (charge) p.spin = 0;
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
      p.beamWeapon = 'mender';
      if (target) {
        const amount = w.heal * DT * (target.kind !== 'player' ? 2.2 : 1) * (p.armor === 'engineer' ? 1.3 : 1);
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
      if (p.cloak) this.setCloak(p, false);
      return;
    }

    if (w.kind === 'stream') {
      if (!firing) return;
      this.revealed(p);
      const t = this.findHostileTarget(p, w.range);
      p.beamWeapon = w.id;
      if (!t) {
        p.repairing = null;
        return;
      }
      p.repairing = t.pos;
      p.repairingHit = true;
      if (t.kind === 'player') {
        const q = t.ref;
        const take = Math.min(q.move.energy, w.drain * DT);
        q.move.energy -= take;
        p.move.energy = Math.min(ARMORS[p.armor].energy, p.move.energy + take * w.transfer);
        this.applyDamage(q, w.damage * DT, p, w.id, null, false);
      } else {
        const take = Math.min(t.ref.s.energy, w.drain * DT);
        t.ref.s.energy -= take;
        p.move.energy = Math.min(ARMORS[p.armor].energy, p.move.energy + take * w.transfer);
        this.damageVehicle(t.ref, w.damage * DT, p, w.id);
      }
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
    if (w.kind === 'arc') {
      if (p.move.energy < w.energyCost) return;
      p.move.energy -= w.energyCost;
      p.cooldown = w.refire;
      this.fireArc(p, w, cmd.seq);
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
    const blocked = this.world.raycast(eye[0], eye[1], eye[2], mz[0], mz[1], mz[2], 0, p.team);
    return blocked ? eye : mz;
  }

  fireProjectile(p, w, seq) {
    this.revealed(p);
    const origin = this.firingOrigin(p);
    const aim = physics.aimDir(p.move.yaw, p.move.pitch);
    const n = w.pellets || 1;
    let lock = null;
    if (w.homing) lock = this.pickHomingTarget(p.team, physics.eyePos(p.move, p.armor), aim, w.homing);
    for (let i = 0; i < n; i++) {
      let dir = aim;
      if (w.spread) dir = proj.applySpread(aim, w.spread, seq, 1 + i);
      const vel = proj.launchVelocity(w.id, dir, [p.move.vx, p.move.vy, p.move.vz]);
      const pr = this.spawnProjectile(w.id, p.id, p.team, origin, vel, seq, i);
      if (p.vehicle) pr.fromVeh = p.vehicle;
      if (lock) this.setHoming(pr, lock);
    }
  }

  throwItem(p, kind, seq) {
    this.revealed(p);
    const eye = physics.eyePos(p.move, p.armor);
    const dir = physics.aimDir(p.move.yaw, p.move.pitch + 0.12);
    const origin = [eye[0] + dir[0] * 0.5, eye[1] + dir[1] * 0.5 - 0.1, eye[2] + dir[2] * 0.5];
    const vel = proj.launchVelocity(kind, dir, [p.move.vx, p.move.vy, p.move.vz]);
    const pr = this.spawnProjectile(kind, p.id, p.team, origin, vel, seq, 0);
    if (p.vehicle) pr.fromVeh = p.vehicle;
  }

  spawnProjectile(wid, ownerId, team, pos, vel, seq, sub) {
    const id = this.nextProjId++;
    const pr = proj.makeProjectile(id, wid, ownerId, team, pos, vel);
    pr.seq = seq || 0;
    this.projectiles.set(id, pr);
    this.pushEvent(['sh', id, wid, ownerId, r3(pos[0]), r3(pos[1]), r3(pos[2]), r3(vel[0]), r3(vel[1]), r3(vel[2]), seq || 0, sub || 0]);
    return pr;
  }

  /** Lock candidates: enemy players in the air (or anywhere if !airOnly) and enemy vehicles. */
  pickHomingTarget(team, eye, dir, spec) {
    let best = null;
    let bestDot = Math.cos(spec.cone);
    const consider = (key, c, ok) => {
      if (!ok) return;
      const dx = c[0] - eye[0], dy = c[1] - eye[1], dz = c[2] - eye[2];
      const d = Math.hypot(dx, dy, dz);
      if (d > spec.range || d < 3) return;
      const dot = (dx * dir[0] + dy * dir[1] + dz * dir[2]) / d;
      if (dot <= bestDot) return;
      if (this.world.raycast(eye[0], eye[1], eye[2], c[0], c[1], c[2], 0, team)) return;
      bestDot = dot;
      best = key;
    };
    for (const q of this.players.values()) {
      if (!q.alive || q.team === team || q.vehicle) continue;
      const a = ARMORS[q.armor];
      const c = [q.move.x, q.move.y + a.height * 0.5, q.move.z];
      consider('p:' + q.id, c, (!spec.airOnly || !q.move.onGround) && !q.cloak && !this.inSmoke(c));
    }
    for (const v of this.vehicles.values()) {
      if (v.team === team) continue;
      consider('v:' + v.id, [v.s.x, v.s.y, v.s.z], true);
    }
    return best;
  }

  setHoming(pr, key) {
    pr.homeKey = key;
    this.pushEvent(['ht', pr.id, key]);
    // warn whoever is being hunted
    if (key[0] === 'p') {
      const q = this.players.get(key.slice(2));
      if (q) this.privateEvent(q, ['lock']);
    } else if (key[0] === 'v') {
      const v = this.vehicles.get(+key.slice(2));
      if (v) for (const id of v.seats) if (id) this.privateEvent(this.players.get(id), ['lock']);
    }
  }

  /** Current world position of a homing key ('p:id', 'v:id', 'f:projId'), or null. */
  keyPos(key) {
    if (!key) return null;
    const id = key.slice(2);
    if (key[0] === 'p') {
      const q = this.players.get(id);
      if (!q || !q.alive || q.vehicle) return null;
      return [q.move.x, q.move.y + ARMORS[q.armor].height * 0.5, q.move.z];
    }
    if (key[0] === 'v') {
      const v = this.vehicles.get(+id);
      return v ? [v.s.x, v.s.y, v.s.z] : null;
    }
    if (key[0] === 'f') {
      const f = this.projectiles.get(+id);
      return f ? [f.x, f.y, f.z] : null;
    }
    return null;
  }

  fireBeam(p, w, frac, seq) {
    this.revealed(p);
    const eye = physics.eyePos(p.move, p.armor);
    const dir = physics.aimDir(p.move.yaw, p.move.pitch);
    const end = [eye[0] + dir[0] * w.range, eye[1] + dir[1] * w.range, eye[2] + dir[2] * w.range];
    const res = this.traceHitscan(p, eye, end);
    const mz = physics.muzzlePos(p.move, p.armor);
    this.pushEvent(['bm', p.id, w.id, r2(mz[0]), r2(mz[1]), r2(mz[2]), r2(res.point[0]), r2(res.point[1]), r2(res.point[2]), seq]);
    const dmg = w.damage + w.maxBonus * frac;
    if (res.player) {
      this.applyDamage(res.player, dmg, p, w.id, dir, false);
      this.applyImpulse(res.player, dir, w.impulse);
    } else if (res.vehicle) {
      this.damageVehicle(res.vehicle, dmg, p, w.id);
    } else if (res.wall) {
      const s = this.structureNear(res.point, 4);
      if (s) this.damageStructure(s, dmg * 0.5, p);
    }
  }

  /**
   * Hitscan from `a` to `b` for shooter p: stops at terrain, solid boxes,
   * enemy domes, the first player or vehicle.
   */
  traceHitscan(p, a, b, skip) {
    const wh = this.world.raycast(a[0], a[1], a[2], b[0], b[1], b[2], 0, p.team);
    let tMax = wh ? wh.t : 1;
    let player = null;
    let veh = null;
    for (const d of this.domes) {
      if (d.team === p.team) continue;
      if (dist3(a, d.pos) < d.r) continue; // shooting out of an enemy dome is fine
      const t = proj.segSphere(a[0], a[1], a[2], b[0], b[1], b[2], d.pos[0], d.pos[1], d.pos[2], d.r);
      if (t >= 0 && t < tMax) tMax = t;
    }
    for (const q of this.players.values()) {
      if (q === p || !q.alive || q.vehicle || (skip && skip.has(q.id))) continue;
      const ar = ARMORS[q.armor];
      const t = proj.segPlayer(a[0], a[1], a[2], b[0], b[1], b[2], q.move.x, q.move.y, q.move.z, ar.radius, ar.height, 0.05);
      if (t >= 0 && t < tMax) {
        tMax = t;
        player = q;
        veh = null;
      }
    }
    for (const v of this.vehicles.values()) {
      if (v.id === p.vehicle) continue;
      const t = proj.segSphere(a[0], a[1], a[2], b[0], b[1], b[2], v.s.x, v.s.y, v.s.z, VEHICLES[v.kind].radius * 0.9);
      if (t >= 0 && t < tMax) {
        tMax = t;
        veh = v;
        player = null;
      }
    }
    const point = [a[0] + (b[0] - a[0]) * tMax, a[1] + (b[1] - a[1]) * tMax, a[2] + (b[2] - a[2]) * tMax];
    return { point, player, vehicle: veh, wall: !!wh && tMax === wh.t };
  }

  fireArc(p, w, seq) {
    this.revealed(p);
    const eye = physics.eyePos(p.move, p.armor);
    const dir = physics.aimDir(p.move.yaw, p.move.pitch);
    const end = [eye[0] + dir[0] * w.range, eye[1] + dir[1] * w.range, eye[2] + dir[2] * w.range];
    const res = this.traceHitscan(p, eye, end);
    const mz = physics.muzzlePos(p.move, p.armor);
    const pts = [mz.map(r2), res.point.map(r2)];
    if (res.vehicle) {
      this.damageVehicle(res.vehicle, w.damage, p, w.id);
      res.vehicle.s.energy = Math.max(0, res.vehicle.s.energy - w.drain * 2);
    } else if (res.player) {
      let cur = res.player;
      const hitSet = new Set([cur.id]);
      let dmg = w.damage;
      for (let k = 0; k <= w.chain && cur; k++) {
        if (cur.team !== p.team || this.config.friendlyFire) {
          this.applyDamage(cur, dmg, p, w.id, dir, false);
          cur.move.energy = Math.max(0, cur.move.energy - w.drain);
        }
        if (k === w.chain) break;
        // jump to the nearest other enemy in range with line of sight
        const from = [cur.move.x, cur.move.y + 1, cur.move.z];
        let next = null;
        let nd = w.chainRange;
        for (const q of this.players.values()) {
          if (!q.alive || q.vehicle || q.team === p.team || hitSet.has(q.id)) continue;
          const c = [q.move.x, q.move.y + 1, q.move.z];
          const d = dist3(from, c);
          if (d < nd && this.world.lineOfSight(from[0], from[1], from[2], c[0], c[1], c[2])) {
            nd = d;
            next = q;
          }
        }
        if (!next) break;
        hitSet.add(next.id);
        pts.push([r2(next.move.x), r2(next.move.y + 1), r2(next.move.z)]);
        dmg *= w.chainFalloff;
        cur = next;
      }
    } else if (res.wall) {
      const s = this.structureNear(res.point, 4);
      if (s) this.damageStructure(s, w.damage * 0.5, p, true);
    }
    this.pushEvent(['arc', p.id, pts, seq]);
  }

  findRepairTarget(p, range) {
    const eye = physics.eyePos(p.move, p.armor);
    const dir = physics.aimDir(p.move.yaw, p.move.pitch);
    let best = null;
    let bestScore = 0.85;
    for (const q of this.players.values()) {
      if (q === p || !q.alive || q.team !== p.team || q.vehicle) continue;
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
    for (const v of this.vehicles.values()) {
      if (v.team !== p.team || v.hp >= v.maxHp) continue;
      const c = [v.s.x, v.s.y, v.s.z];
      const sc = this.aimScore(eye, dir, c, range + VEHICLES[v.kind].radius);
      if (sc > bestScore) {
        bestScore = sc;
        best = { kind: 'vehicle', ref: v, pos: c };
      }
    }
    return best;
  }

  findHostileTarget(p, range) {
    const eye = physics.eyePos(p.move, p.armor);
    const dir = physics.aimDir(p.move.yaw, p.move.pitch);
    let best = null;
    let bestScore = 0.93;
    for (const q of this.players.values()) {
      if (!q.alive || q.team === p.team || q.vehicle) continue;
      const a = ARMORS[q.armor];
      const c = [q.move.x, q.move.y + a.height * 0.5, q.move.z];
      const sc = this.aimScore(eye, dir, c, range);
      if (sc > bestScore) {
        bestScore = sc;
        best = { kind: 'player', ref: q, pos: c };
      }
    }
    for (const v of this.vehicles.values()) {
      if (v.team === p.team) continue;
      const c = [v.s.x, v.s.y, v.s.z];
      const sc = this.aimScore(eye, dir, c, range + VEHICLES[v.kind].radius);
      if (sc > bestScore - 0.03) {
        bestScore = sc;
        best = { kind: 'vehicle', ref: v, pos: c };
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
      // the target itself may be a box; allow if hit point is near it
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
    if (target.kind === 'vehicle') {
      const v = target.ref;
      const h = Math.min(amount, v.maxHp - v.hp);
      v.hp += h;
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
    if (p.vehicle) return;
    const m = ARMORS[p.armor].mass;
    const k = p.anchored ? 0.2 : 1;
    p.move.vx += ((dir[0] * impulse) / m) * k;
    p.move.vy += ((dir[1] * impulse) / m) * k;
    p.move.vz += ((dir[2] * impulse) / m) * k;
    if (dir[1] > 0.2 && !p.anchored) p.move.onGround = false;
  }

  /**
   * @param target   player
   * @param amount   hp
   * @param src      attacking player (or null for world damage)
   * @param cause    weapon id or 'impact' | 'oob' | 'turret' | 'burn' ...
   * @param dir      direction of travel of the damage (for hit indicators)
   */
  applyDamage(target, amount, src, cause, dir, isEnvironment) {
    if (!target.alive || amount <= 0) return 0;
    if (target.vehicle && cause !== 'oob' && cause !== 'suicide') return 0; // the hull takes it
    if (this.state !== 'playing' && !isEnvironment) return 0;
    if (this.stateTime < target.invulnUntil && !isEnvironment) return 0;
    const self = src && src.id === target.id;
    if (src && !self && src.team === target.team && !this.config.friendlyFire) return 0;
    if (src && !self && src.team === target.team) amount *= 0.5;
    if (self) amount *= 0.5;
    const now = this.stateTime;
    // attacker buffs (not for environmental / status damage)
    if (src && !self && cause !== 'impact' && cause !== 'burn') {
      if (now < src.overdriveUntil) amount *= ABILITIES.overdrive.damage;
      if (src.anchored) amount *= ABILITIES.anchor.damage;
    }
    // defender reductions
    if (now < target.bulwarkUntil) amount *= 1 - ABILITIES.bulwark.reduce;
    if (target.anchored) amount *= 1 - ABILITIES.anchor.reduce;
    // aegis pack: soak damage with energy
    if (target.pack === 'aegis' && target.move.energy > 0) {
      const soak = Math.min(amount * 0.65, target.move.energy / 1.6);
      target.move.energy -= soak * 1.6;
      amount -= soak;
    }
    target.hp -= amount;
    target.lastHurt = now;
    if (target.cloak && amount > 3) this.setCloak(target, false);
    if (src && !self) {
      target.lastAttacker = src.id;
      target.lastAttackerTime = now;
      if (cause !== 'burn' || Math.random() < 0.15) this.privateEvent(src, ['hit', Math.round(amount), target.hp <= 0 ? 1 : 0]);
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
    if (cause !== 'burn' || Math.random() < 0.1) this.privateEvent(target, ['dmg', Math.round(amount), r2(fx), r2(fz), cause]);
    if (target.hp <= 0) {
      target.hp = 0;
      this.killPlayer(target, src, cause);
    }
    return amount;
  }

  killPlayer(p, killer, cause) {
    if (!p.alive) return;
    if (p.vehicle) {
      const v = this.vehicles.get(p.vehicle);
      this.leaveVehicleQuietly(p);
      if (v) this.pushEvent(['vh', 'exit', v.id, p.id]);
    }
    p.alive = false;
    p.deathTime = this.stateTime;
    p.stats.deaths++;
    const hadFlag = p.flag >= 0;
    this.dropCarriedFlag(p, false);
    p.healPool = 0;
    p.cloak = false;
    p.anchored = false;
    p.burnUntil = 0;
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

  explode(pr, point, directVictim, directVehicle) {
    const w = pr.w;
    const owner = this.players.get(pr.owner) || null;
    this.projectiles.delete(pr.id);
    this.pushEvent(['ex', pr.id, pr.wid, r2(point[0]), r2(point[1]), r2(point[2]), directVictim || directVehicle ? 1 : w.quiet ? 2 : 0]);
    const vel = [pr.vx, pr.vy, pr.vz];
    const vl = Math.hypot(vel[0], vel[1], vel[2]) || 1;
    const vdir = [vel[0] / vl, vel[1] / vl, vel[2] / vl];
    const now = this.stateTime;

    if (w.field) {
      const g = this.world.groundAt(point[0], point[2], point[1] + 0.5, 0.2, 0.5);
      this.createField(w.field.kind, pr.team, pr.owner, [point[0], Math.max(g, point[1] - 1), point[2]], w.field);
    }
    if (w.cluster) {
      for (let i = 0; i < w.cluster.count; i++) {
        const a = (i / w.cluster.count) * Math.PI * 2 + Math.random() * 0.6;
        const up = 0.5 + Math.random() * 0.5;
        const sp = w.cluster.speed * (0.6 + Math.random() * 0.6);
        const b = this.spawnProjectile(w.cluster.wid, pr.owner, pr.team, [point[0], point[1] + 0.4, point[2]], [Math.cos(a) * sp, up * sp, Math.sin(a) * sp], 0, 0);
        b.age = Math.random() * 0.3;
      }
    }

    if (!w.radius) {
      if (directVictim) {
        this.applyDamage(directVictim, w.damage, owner, pr.wid, vdir, false);
        this.applyImpulse(directVictim, vdir, w.impulse);
        if (w.burn) this.ignite(directVictim, w.burn, pr.owner);
        if (w.emp) this.empPlayer(directVictim, w.emp);
      } else if (directVehicle) {
        this.damageVehicle(directVehicle, w.damage, owner, pr.wid);
      }
      return;
    }
    this.splash(pr, point, directVictim, directVehicle);

    // static: drain energy, halt regen and knock devices offline
    if (w.emp) {
      for (const q of this.players.values()) {
        if (!q.alive || q.vehicle) continue;
        if (q.team === pr.team && q.id !== pr.owner && !this.config.friendlyFire) continue;
        if (dist3(point, [q.move.x, q.move.y + 1, q.move.z]) > w.radius) continue;
        this.empPlayer(q, w.emp);
      }
      for (const s of this.structures) {
        if (s.team === pr.team || s.type === 'generator') continue;
        if (dist3(point, this.structureCenter(s)) > w.radius + 2) continue;
        this.empStructure(s, w.emp.time * 1.5);
      }
      for (const v of this.vehicles.values()) {
        if (v.team === pr.team) continue;
        if (dist3(point, [v.s.x, v.s.y, v.s.z]) > w.radius + VEHICLES[v.kind].radius) continue;
        v.empUntil = Math.max(v.empUntil, now + w.emp.time);
        v.s.energy = Math.max(0, v.s.energy - w.emp.drain);
      }
    }
    // concussion knocks the flag loose
    if (w.knockFlag) {
      for (const q of this.players.values()) {
        if (!q.alive || q.flag < 0 || q.vehicle) continue;
        if (dist3(point, [q.move.x, q.move.y + 1, q.move.z]) < w.radius) this.dropCarriedFlag(q, false);
      }
    }
    // mines caught in a blast chain-detonate
    for (const other of this.projectiles.values()) {
      if (other.w.kind !== 'mine' || other === pr) continue;
      if (Math.hypot(other.x - point[0], other.y - point[1], other.z - point[2]) < w.radius * 0.6 && other.age > 0.3) {
        other.chain = true;
      }
    }
  }

  /** Radius damage + knockback to players, structures and vehicles. */
  splash(pr, point, directVictim, directVehicle) {
    const w = pr.w;
    const owner = this.players.get(pr.owner) || null;
    const ownerTeam = pr.team;
    for (const q of this.players.values()) {
      if (!q.alive || q.vehicle) continue;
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
      if (w.burn && fall > 0.3 && !isTeammate) this.ignite(q, w.burn, pr.owner);
    }

    // structures
    for (const s of [...this.structures]) {
      if (!s.alive && s.hp <= 0) continue;
      if (s.team === ownerTeam && !this.config.friendlyFire) continue;
      const c = this.structureCenter(s);
      const rad = STRUCT_RAD[s.type] || 1.4;
      const dist = Math.max(0, Math.hypot(point[0] - c[0], point[1] - c[1], point[2] - c[2]) - rad);
      if (dist >= w.radius) continue;
      const fall = 1 - dist / w.radius;
      this.damageStructure(s, w.damage * fall * (w.structureMul || 1), owner);
    }

    // vehicles: armored hulls take splash at 80%
    for (const v of [...this.vehicles.values()]) {
      if (v.id === pr.fromVeh && pr.age < 0.5) continue;
      const def = VEHICLES[v.kind];
      const d = v === directVehicle ? 0 : Math.max(0, dist3(point, [v.s.x, v.s.y, v.s.z]) - def.radius);
      if (d >= w.radius) continue;
      const fall = 1 - d / w.radius;
      if (v.team !== ownerTeam || this.config.friendlyFire || !owner) {
        const k = (w.impulse * fall) / def.mass;
        const dx = v.s.x - point[0], dy = v.s.y - point[1], dz = v.s.z - point[2];
        const l = Math.hypot(dx, dy, dz) || 1;
        v.s.vx += (dx / l) * k;
        v.s.vy += (dy / l) * k;
        v.s.vz += (dz / l) * k;
        this.damageVehicle(v, w.damage * fall * 0.8 * (w.structureMul ? Math.min(1.2, w.structureMul) : 1), owner, pr.wid);
      }
    }
  }

  ignite(q, burn, ownerId) {
    if (!q.alive || q.vehicle) return;
    q.burnUntil = Math.max(q.burnUntil, this.stateTime + burn.time);
    q.burnDps = Math.max(burn.dps, this.stateTime < q.burnUntil ? q.burnDps : 0);
    q.burnSrc = ownerId;
  }

  empPlayer(q, emp) {
    q.move.energy = Math.max(0, q.move.energy - emp.drain);
    q.empUntil = Math.max(q.empUntil, this.stateTime + emp.time);
    if (q.cloak) this.setCloak(q, false);
  }

  empStructure(s, time) {
    s.empUntil = Math.max(s.empUntil, this.stateTime + time);
    if (s.wall && s.wall.kind === 'field' && !s.fieldDown) {
      s.fieldDown = true;
      this.world.removeBox('d' + s.id);
      this.pushEvent(['dp', 'field', s.id, 0]);
    }
  }

  // ---------------------------------------------------------- projectiles
  updateProjectiles() {
    const now = this.stateTime;
    for (const pr of [...this.projectiles.values()]) {
      if (!this.projectiles.has(pr.id)) continue;
      if (pr.chain) {
        this.explode(pr, [pr.x, pr.y, pr.z], null, null);
        continue;
      }
      // sticky charges ride whatever they stuck to
      if (pr.stuckTo) {
        const pos = this.keyPos(pr.stuckTo);
        if (pos) {
          pr.x = pos[0] + pr.off[0];
          pr.y = pos[1] + pr.off[1];
          pr.z = pos[2] + pr.off[2];
        } else {
          pr.stuckTo = null;
        }
      }
      // homing: follow the target, but flares are irresistible
      if (pr.w.homing && pr.homeKey !== undefined) {
        if (pr.homeKey && pr.homeKey[0] !== 'f') {
          for (const f of this.projectiles.values()) {
            if (!f.w.decoy || f.team === pr.team) continue;
            const dx = f.x - pr.x, dy = f.y - pr.y, dz = f.z - pr.z;
            const d = Math.hypot(dx, dy, dz);
            if (d < 90 && d > 0.1) {
              const sp = Math.hypot(pr.vx, pr.vy, pr.vz) || 1;
              if ((dx * pr.vx + dy * pr.vy + dz * pr.vz) / (d * sp) > 0.2) {
                this.setHoming(pr, 'f:' + f.id);
                break;
              }
            }
          }
        }
        pr.home = this.keyPos(pr.homeKey);
        if (this.tickCount % 10 === pr.id % 10) {
          this.pushEvent(['pu', pr.id, r2(pr.x), r2(pr.y), r2(pr.z), r2(pr.vx), r2(pr.vy), r2(pr.vz)]);
        }
      }
      // enemy domes swallow projectiles
      if (this.domes.length && !pr.resting) {
        let absorbed = false;
        for (const d of this.domes) {
          if (d.team === pr.team) continue;
          if (dist3([pr.x, pr.y, pr.z], d.pos) < d.r && dist3([pr.px, pr.py, pr.pz], d.pos) >= d.r - 0.01) {
            absorbed = true;
            break;
          }
        }
        if (absorbed) {
          this.projectiles.delete(pr.id);
          this.pushEvent(['ex', pr.id, pr.wid, r2(pr.x), r2(pr.y), r2(pr.z), 3]);
          continue;
        }
      }
      const res = proj.stepProjectile(pr, this.world, DT);
      // player / vehicle hits along this tick's path
      let victim = null;
      let vVictim = null;
      let tBest = 2;
      if (pr.w.kind !== 'mine' && !pr.resting) {
        const r = (pr.w.size || 0.1) * 0.5;
        for (const q of this.players.values()) {
          if (!q.alive || q.vehicle) continue;
          if (q.id === pr.owner && pr.age < 0.25) continue;
          if (q.id === pr.owner && pr.w.kind !== 'bounce') continue;
          const a = ARMORS[q.armor];
          const t = proj.segPlayer(pr.px, pr.py, pr.pz, pr.x, pr.y, pr.z, q.move.x, q.move.y, q.move.z, a.radius, a.height, r);
          if (t >= 0 && t < tBest) {
            tBest = t;
            victim = q;
          }
        }
        for (const v of this.vehicles.values()) {
          if (v.id === pr.fromVeh) continue;
          const t = proj.segSphere(pr.px, pr.py, pr.pz, pr.x, pr.y, pr.z, v.s.x, v.s.y, v.s.z, VEHICLES[v.kind].radius * 0.9 + r);
          if (t >= 0 && t < tBest) {
            tBest = t;
            vVictim = v;
            victim = null;
          }
        }
      }
      if (victim || vVictim) {
        const pt = [pr.px + (pr.x - pr.px) * tBest, pr.py + (pr.y - pr.py) * tBest, pr.pz + (pr.z - pr.pz) * tBest];
        if (pr.w.kind === 'sticky') {
          // attach instead of exploding
          const key = victim ? 'p:' + victim.id : 'v:' + vVictim.id;
          const base = this.keyPos(key);
          pr.stuck = true;
          pr.resting = true;
          pr.stuckTo = key;
          pr.off = [pt[0] - base[0], pt[1] - base[1], pt[2] - base[2]];
          pr.x = pt[0]; pr.y = pt[1]; pr.z = pt[2];
          pr.vx = pr.vy = pr.vz = 0;
          this.pushEvent(['stk', pr.id, key, r2(pr.off[0]), r2(pr.off[1]), r2(pr.off[2])]);
          if (victim) this.privateEvent(victim, ['msg', 'A limpet charge is stuck to you!']);
          continue;
        }
        this.explode(pr, pt, victim, vVictim);
        continue;
      }
      if (res && res.explode) {
        this.explode(pr, res.point, null, null);
        continue;
      }
      if (res && res.expire) {
        this.projectiles.delete(pr.id);
        this.pushEvent(['ex', pr.id, pr.wid, r2(pr.x), r2(pr.y), r2(pr.z), 2]);
        continue;
      }
      if (pr.bounced) this.pushEvent(['bn', pr.id, r2(pr.x), r2(pr.y), r2(pr.z), r2(pr.vx), r2(pr.vy), r2(pr.vz)]);
      if (pr.w.kind === 'sticky' && pr.stuck && !pr.stuckAnnounced && !pr.stuckTo) {
        pr.stuckAnnounced = true;
        this.pushEvent(['bn', pr.id, r2(pr.x), r2(pr.y), r2(pr.z), 0, 0, 0]);
      }
      // proximity mines
      if (pr.w.kind === 'mine') {
        if (pr.leapT != null) {
          pr.leapT -= DT;
          if (pr.leapT <= 0) this.explode(pr, [pr.x, pr.y, pr.z], null, null);
          continue;
        }
        if (pr.age < pr.w.armTime) continue;
        for (const q of this.players.values()) {
          if (!q.alive || q.team === pr.team || q.vehicle) continue;
          const a = ARMORS[q.armor];
          if (Math.hypot(q.move.x - pr.x, q.move.y + a.height * 0.4 - pr.y, q.move.z - pr.z) < pr.w.trigger) {
            if (pr.w.leap) {
              // spring up to chest height, then detonate
              pr.resting = false;
              pr.vy = Math.sqrt(2 * 20 * pr.w.leap);
              pr.leapT = 0.32;
              this.pushEvent(['bn', pr.id, r2(pr.x), r2(pr.y), r2(pr.z), 0, r2(pr.vy), 0]);
              this.pushEvent(['snd', 'mine-leap', r2(pr.x), r2(pr.y), r2(pr.z), 1]);
            } else {
              this.explode(pr, [pr.x, pr.y, pr.z], null, null);
            }
            break;
          }
        }
      }
    }
    void now;
  }

  // ----------------------------------------------------------- structures
  structureCenter(s) {
    const up = STRUCT_UP[s.type] || 1;
    return [s.pos[0], s.pos[1] + up, s.pos[2]];
  }

  structureNear(pt, radius) {
    let best = null;
    let bd = radius;
    for (const s of this.structures) {
      const c = this.structureCenter(s);
      const d = Math.hypot(pt[0] - c[0], pt[1] - c[1], pt[2] - c[2]) - (STRUCT_RAD[s.type] || 0) * 0.5;
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    return best;
  }

  damageStructure(s, amount, src) {
    if (this.state !== 'playing' || amount <= 0 || s.hp <= 0) return;
    if (src && src.team === s.team && !this.config.friendlyFire) return;
    if (src) {
      if (this.stateTime < src.overdriveUntil) amount *= ABILITIES.overdrive.damage;
      if (src.anchored) amount *= ABILITIES.anchor.damage;
    }
    s.hp -= amount;
    if (src) this.privateEvent(src, ['hit', Math.round(amount), 0]);
    if (s.hp <= 0) {
      s.hp = 0;
      s.alive = false;
      if (s.deployable) {
        this.removeDeployable(s, src, false);
        return;
      }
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
        if (s.team !== team || s.type === 'generator' || s.deployable) continue; // deployables carry their own cells
        s.powered = powered;
      }
      const was = this.teamPower[team];
      if (was !== powered) {
        this.teamPower[team] = powered;
        this.pushEvent(['st', powered ? 'powerOn' : 'powerOff', gens[0] ? gens[0].id : 0, team]);
      }
    }
  }

  /** Enemy player q is hidden from automated systems (turrets, sensors) of the other team at distance d. */
  stealthed(q, d) {
    if (q.cloak && d > 6) return true;
    if (q.pack === 'veilpack' && d > 25) return true;
    if (d > 25 && this.hushed(q)) return true;
    return this.inSmoke([q.move.x, q.move.y + 1, q.move.z]);
  }

  hushed(q) {
    for (const s of this.structures) {
      if (s.type !== 'hush' || s.team !== q.team || !s.alive || this.stateTime < s.empUntil) continue;
      if (dist3(s.pos, [q.move.x, q.move.y, q.move.z]) < DEPLOYABLES.hush.range) return true;
    }
    return false;
  }

  /** Hostile things a team's turret at `head` could shoot: players and vehicles. */
  turretTargets(team, head, range, airOnly) {
    const out = [];
    for (const q of this.players.values()) {
      if (!q.alive || q.team === team || q.vehicle || this.stateTime < q.invulnUntil) continue;
      if (airOnly && q.move.onGround) continue;
      const a = ARMORS[q.armor];
      const c = [q.move.x, q.move.y + a.height * 0.5, q.move.z];
      const d = dist3(c, head);
      if (d > range || this.stealthed(q, d)) continue;
      out.push({ key: 'p:' + q.id, c, vel: [q.move.vx, q.move.vy, q.move.vz], d });
    }
    for (const v of this.vehicles.values()) {
      if (v.team === team) continue;
      const def = VEHICLES[v.kind];
      if (airOnly && def.type !== 'fly') continue;
      const c = [v.s.x, v.s.y, v.s.z];
      const d = dist3(c, head);
      if (d > range) continue;
      out.push({ key: 'v:' + v.id, c, vel: [v.s.vx, v.s.vy, v.s.vz], d });
    }
    return out;
  }

  updateStructures() {
    const now = this.stateTime;
    for (const s of this.structures) {
      // barrier fields come back after an EMP
      if (s.fieldDown && now >= s.empUntil && s.alive) {
        s.fieldDown = false;
        this.world.addBox('d' + s.id, { min: s.wall.min, max: s.wall.max, kind: 'field', team: s.team, mat: 'field' });
        this.pushEvent(['dp', 'field', s.id, 1]);
      }
      if (s.type !== 'turret' && s.type !== 'sentry' && s.type !== 'nest') continue;
      if (!s.alive || !s.powered || now < s.empUntil || this.state !== 'playing') {
        s.target = null;
        continue;
      }
      let cfg;
      if (s.type === 'turret') cfg = { range: STRUCTURES.turret.range, refire: STRUCTURES.turret.refire, weapon: 'turret', up: 1.3, air: false, rate: 3.2 };
      else if (s.type === 'sentry') cfg = { range: DEPLOYABLES.sentry.range, refire: DEPLOYABLES.sentry.refire, weapon: 'sentry', up: 1.05, air: false, rate: 4 };
      else cfg = { range: DEPLOYABLES.nest.range, refire: DEPLOYABLES.nest.refire, weapon: 'nest', up: 1.3, air: true, rate: 2.5 };
      const W = WEAPONS[cfg.weapon];
      const head = [s.pos[0], s.pos[1] + cfg.up, s.pos[2]];
      s.scanTimer -= DT;
      if (s.scanTimer <= 0) {
        s.scanTimer = 0.25;
        let best = null;
        for (const t of this.turretTargets(s.team, head, cfg.range, cfg.air)) {
          if (best && t.d >= best.d) continue;
          if (this.world.raycast(head[0], head[1], head[2], t.c[0], t.c[1], t.c[2], 0, s.team)) continue;
          best = t;
        }
        s.target = best ? best.key : null;
      }
      s.cooldown -= DT;
      if (!s.target) continue;
      const tgt = this.turretTargets(s.team, head, cfg.range * 1.1, cfg.air).find((t) => t.key === s.target);
      if (!tgt) {
        s.target = null;
        continue;
      }
      // lead the target (homing nests just point at it)
      const c = tgt.c;
      const tFlight = W.homing ? 0 : tgt.d / W.speed;
      const aim = [c[0] + tgt.vel[0] * tFlight * 0.85, c[1] + tgt.vel[1] * tFlight * 0.6, c[2] + tgt.vel[2] * tFlight * 0.85];
      const dx = aim[0] - head[0];
      const dy = aim[1] - head[1];
      const dz = aim[2] - head[2];
      const wantYaw = Math.atan2(-dx, -dz);
      const wantPitch = Math.atan2(dy, Math.hypot(dx, dz)) + (W.homing ? 0.5 : 0);
      let dyaw = wantYaw - s.yaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      const rate = cfg.rate * DT;
      s.yaw += Math.max(-rate, Math.min(rate, dyaw));
      s.pitch += Math.max(-rate, Math.min(rate, wantPitch - s.pitch));
      if (Math.abs(dyaw) < 0.07 && Math.abs(wantPitch - s.pitch) < 0.07 && s.cooldown <= 0) {
        s.cooldown = cfg.refire;
        const dir = physics.aimDir(s.yaw, s.pitch);
        const origin = [head[0] + dir[0] * 1.2, head[1] + dir[1] * 1.2, head[2] + dir[2] * 1.2];
        const pr = this.spawnProjectile(cfg.weapon, `s${s.id}`, s.team, origin, [dir[0] * W.speed, dir[1] * W.speed, dir[2] * W.speed], 0, 0);
        if (W.homing) this.setHoming(pr, s.target);
      }
    }
  }

  checkStation(p) {
    let on = null;
    for (const s of this.structures) {
      if ((s.type !== 'station' && s.type !== 'depot') || s.team !== p.team) continue;
      const r = s.type === 'depot' ? 1.5 : 1.3;
      if (Math.hypot(p.move.x - s.pos[0], p.move.z - s.pos[2]) < r && Math.abs(p.move.y - s.pos[1]) < 1.4) {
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
    if (!on.alive || !on.powered || this.stateTime < on.empUntil) {
      if (p.stationTime === 0) this.privateEvent(p, ['msg', !on.alive ? 'Station destroyed.' : this.stateTime < on.empUntil ? 'Station scrambled by static.' : 'Station offline: generator is down.']);
      p.stationTime = -1;
      return;
    }
    if (p.stationTime < 0) p.stationTime = 0;
    p.stationTime += DT;
    if (p.stationTime >= 1.0) {
      p.stationLock = true;
      p.stationTime = 0;
      const frac = p.hp / ARMORS[p.armor].health;
      if (p.flag >= 0 && !ARMORS[p.pending.armor].canCarryFlag) {
        this.privateEvent(p, ['msg', 'Cannot switch to an armor that cannot carry the flag.']);
        return;
      }
      this.equip(p, p.pending);
      p.hp = Math.max(1, frac * ARMORS[p.armor].health);
      this.privateEvent(p, ['msg', `${on.type === 'depot' ? 'Field depot' : 'Inventory station'}: loadout equipped and resupplied.`]);
      this.pushEvent(['snd', 'station', r2(on.pos[0]), r2(on.pos[1]), r2(on.pos[2]), 1]);
    }
  }

  // ---------------------------------------------------------------- spawn
  equip(p, loadout) {
    const lo = defs.sanitizeLoadout(loadout);
    const prevWeapon = p.weapons[p.weaponIdx];
    if (p.armor !== lo.armor) {
      p.cloak = false;
      p.anchored = false;
    }
    p.loadout = lo;
    p.armor = lo.armor;
    p.pack = lo.pack;
    p.weapons = lo.weapons.slice();
    p.ammo = {};
    for (const w of p.weapons) {
      const n = defs.ammoFor(w, lo.armor, lo.pack);
      if (n != null) p.ammo[w] = n;
    }
    const armor = ARMORS[lo.armor];
    p.grenades = armor.grenades + (lo.pack === 'munitions' ? 2 : 0);
    p.mines = armor.mines + (lo.pack === 'munitions' ? 1 : 0);
    p.grenadeType = lo.grenade;
    p.mineType = lo.mine;
    const pack = PACKS[lo.pack];
    p.packCharges = pack.deploy ? pack.charges * (lo.armor === 'engineer' ? 2 : 1) : 0;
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
    let spawnAt = [best[0] + (Math.random() - 0.5) * 2, best[1] + 0.05, best[2] + (Math.random() - 0.5) * 2];
    if (p.rallySpawn) {
      const rally = this.structures.find((s) => s.type === 'rally' && s.team === p.team && s.alive && this.stateTime >= s.empUntil);
      if (rally) {
        const a = Math.random() * Math.PI * 2;
        const x = rally.pos[0] + Math.cos(a) * 2.2;
        const z = rally.pos[2] + Math.sin(a) * 2.2;
        spawnAt = [x, this.world.groundAt(x, z, rally.pos[1] + 2, 0.5, 2) + 0.1, z];
      }
    }
    p.rallySpawn = false;
    const base = this.waypoints[p.team].center;
    const enemy = this.waypoints[1 - p.team].center;
    const yaw = Math.atan2(-(enemy[0] - base[0]), -(enemy[2] - base[2]));
    p.move = physics.makeMoveState(spawnAt[0], spawnAt[1], spawnAt[2], yaw);
    p.move.energy = armor.energy;
    p.hp = armor.health;
    p.alive = true;
    p.flag = -1;
    p.invulnUntil = this.stateTime + SPAWN_INVULN;
    p.stationLock = true; // don't instantly re-equip if spawned on a pad
    p.oobTime = 0;
    p.cooldown = 0.4;
    p.lastAttacker = null;
    p.cloak = false;
    p.anchored = false;
    p.overdriveUntil = p.bulwarkUntil = p.surgeUntil = p.burnUntil = p.empUntil = 0;
    p.abCd = 0;
    p.vehicle = null;
    p.seat = -1;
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
      const pilot = p.vehicle && p.seat === 0;
      for (const f of this.flags) {
        if (f.state === 'carried') continue;
        const fy = f.pos[1] + 1.0;
        const d = Math.hypot(cx - f.pos[0], (cy - fy) * 0.8, cz - f.pos[2]);
        if (d > FLAG.touchRadius + a.radius + (p.vehicle ? 1.5 : 0)) continue;
        if (f.noPickup === p.id && this.stateTime < f.noPickupUntil) continue;
        if (f.team === p.team) {
          if (f.state === 'dropped') {
            p.stats.returns++;
            p.stats.score += SCORING.flagReturn;
            this.returnFlag(f, p);
          } else if (f.state === 'home' && p.flag >= 0) {
            this.capture(p);
          }
        } else if (p.flag < 0 && a.canCarryFlag && !pilot) {
          const fromHome = f.state === 'home';
          f.state = 'carried';
          f.carrier = p.id;
          p.flag = f.team;
          p.invulnUntil = 0;
          if (p.cloak) this.setCloak(p, false);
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
      p.vehicle = null;
      p.seat = -1;
      p.relayPending = null;
      p.deathTime = this.stateTime - 10;
      p.respawnNow = true;
      p.queue.length = 0;
      p.stats = freshStats();
      if (p.brain) p.brain.reset();
      this.sendWelcome(p);
    }
  }

  // ------------------------------------------------------------- network
  pushEvent(ev) {
    this.events.push(ev);
  }

  privateEvent(p, ev) {
    if (p && !p.isBot) p.pev.push(ev);
  }

  sensedBy(team) {
    // enemies visible to `team` on radar: in range of a powered sensor or watcher, near a teammate, or firing recently
    const now = this.stateTime;
    const sensors = this.structures.filter((s) => s.type === 'sensor' && s.team === team && s.alive && s.powered && now >= s.empUntil);
    const watchers = this.structures.filter((s) => s.type === 'watcher' && s.team === team && s.alive && now >= s.empUntil);
    const mates = [...this.players.values()].filter((q) => q.alive && q.team === team);
    const out = new Set();
    for (const q of this.players.values()) {
      if (!q.alive || q.team === team) continue;
      const qp = [q.move.x, q.move.y, q.move.z];
      let seen = now - q.lastFireTime < 1.5 || q.flag >= 0 || !!q.vehicle;
      if (!seen) {
        const moving = Math.hypot(q.move.vx, q.move.vy, q.move.vz) > 2.5;
        for (const s of watchers) {
          if (moving && dist3(qp, s.pos) < DEPLOYABLES.watcher.range) {
            seen = true;
            break;
          }
        }
      }
      if (!seen) {
        for (const s of sensors) {
          const d = dist2(qp, s.pos);
          if (d < STRUCTURES.sensor.range && !this.stealthed(q, d)) {
            seen = true;
            break;
          }
        }
      }
      if (!seen) {
        for (const m of mates) {
          const d = Math.hypot(q.move.x - m.move.x, q.move.z - m.move.z);
          if (d < (q.cloak ? 12 : 80) && !(q.pack === 'veilpack' && d > 25)) {
            seen = true;
            break;
          }
        }
      }
      if (seen) out.add(q.id);
    }
    return out;
  }

  playerFlags(p) {
    const m = p.move;
    const now = this.stateTime;
    let flags = 0;
    if (m.jetting) flags |= F.JET;
    if (m.skiing) flags |= F.SKI;
    if (m.onGround) flags |= F.GROUND;
    if (p.flag >= 0) flags |= F.FLAG;
    if (now - p.lastFireTime < 0.15) flags |= F.FIRING;
    if (now < p.invulnUntil) flags |= F.INVULN;
    if (p.repairing && p.repairingHit) flags |= F.BEAM;
    if (p.spin > 0) flags |= F.SPIN;
    if (p.cloak) flags |= F.CLOAK;
    if (now < p.burnUntil) flags |= F.BURN;
    if (now < p.bulwarkUntil || this.domes.some((d) => d.team === p.team && dist3(d.pos, [m.x, m.y + 1, m.z]) < d.r)) flags |= F.SHIELD;
    if (now < p.empUntil) flags |= F.EMP;
    if (now < p.overdriveUntil) flags |= F.OVERDRIVE;
    if (p.anchored) flags |= F.ANCHOR;
    if (this.inSmoke([m.x, m.y + 1, m.z])) flags |= F.SMOKED;
    return flags;
  }

  sendSnapshots() {
    const now = this.stateTime;
    const sensed = [this.sensedBy(0), this.sensedBy(1)];
    const plist = [];
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const m = p.move;
      const w = p.weapons[p.weaponIdx];
      const flags = this.playerFlags(p);
      plist.push({
        p,
        flags,
        row: [
          p.id, r2(m.x), r2(m.y), r2(m.z), r2(m.vx), r2(m.vy), r2(m.vz), r3(m.yaw), r3(m.pitch),
          flags, r2(p.hp / ARMORS[p.armor].health), ARMOR_IDX[p.armor], WEAPON_IDX[p.beamWeapon || w] ?? 0, p.team,
          p.repairing && p.repairingHit ? p.repairing.map(r2) : 0,
          p.vehicle || 0, p.seat,
        ],
      });
    }
    const flags = this.flags.map((f) => [
      f.state === 'home' ? 0 : f.state === 'carried' ? 1 : 2,
      r2(f.pos[0]), r2(f.pos[1]), r2(f.pos[2]),
      f.carrier,
      f.state === 'dropped' ? Math.max(0, Math.ceil(FLAG.returnTime - (this.stateTime - f.dropTime))) : 0,
    ]);
    const structs = this.structures.map((s) => [s.id, r2(s.hp / s.maxHp), s.alive ? 1 : 0, s.powered && now >= s.empUntil ? 1 : 0, r3(s.yaw), r3(s.pitch)]);
    const vrows = [];
    for (const v of this.vehicles.values()) {
      const s = v.s;
      let vf = 0;
      if (v.cmd && v.seats[0] && v.cmd.buttons & BTN.JET && s.energy > 1) vf |= 1;
      if (now < v.empUntil) vf |= 2;
      vrows.push([
        v.id, VEHICLE_IDX[v.kind], r2(s.x), r2(s.y), r2(s.z), r2(s.vx), r2(s.vy), r2(s.vz), r3(s.yaw), r3(s.pitch), r3(s.roll),
        r2(v.hp / v.maxHp), v.team, v.seats.map((id) => id || 0), vf, r3(v.turretYaw), r3(v.turretPitch),
      ]);
    }
    const events = this.events;
    this.events = [];

    for (const p of this.players.values()) {
      if (p.isBot || !p.ws) {
        p.pev.length = 0;
        continue;
      }
      const m = p.move;
      const ab = ABILITIES[ARMORS[p.armor].ability];
      let abActive = 0;
      if (ab.id === 'veil') abActive = p.cloak ? -1 : 0;
      else if (ab.id === 'anchor') abActive = p.anchored ? -1 : 0;
      else if (ab.id === 'overdrive') abActive = Math.max(0, p.overdriveUntil - now);
      else if (ab.id === 'bulwark') abActive = Math.max(0, p.bulwarkUntil - now);
      else if (ab.id === 'surge') abActive = Math.max(0, p.surgeUntil - now);
      const me = {
        alive: p.alive ? 1 : 0,
        x: m.x, y: m.y, z: m.z, vx: m.vx, vy: m.vy, vz: m.vz,
        e: r3(m.energy), og: m.onGround ? 1 : 0, sk: m.skiing ? 1 : 0, jt: m.jetting ? 1 : 0,
        lb: m.lastButtons, gny: r3(m.groundNY), sf: m.surface,
        hp: r2(p.hp), armor: p.armor, pack: p.pack,
        weapons: p.weapons, wi: p.weaponIdx, ammo: p.ammo,
        gr: p.grenades, mi: p.mines, rk: p.repairKit, gt: p.grenadeType, mt: p.mineType, pc: p.packCharges,
        cd: r2(Math.max(0, p.cooldown)), spin: r2(p.spin),
        st: r2(Math.max(0, p.stationTime)), oob: p.oobTime > 0 ? r2(p.oobTime) : 0,
        inv: now < p.invulnUntil ? 1 : 0,
        flag: p.flag, team: p.team,
        fl: p.alive ? this.playerFlags(p) : 0,
        mods: p.mods,
        ab: [ab.id, r2(Math.max(0, p.abCd - now)), r2(abActive)],
        veh: p.vehicle ? [p.vehicle, p.seat] : 0,
        respawnIn: p.alive ? 0 : r2(Math.max(0, RESPAWN_MIN - (this.stateTime - p.deathTime))),
      };
      if (p.vehicle && p.seat === 0) {
        const v = this.vehicles.get(p.vehicle);
        if (v) me.vs = vehicle.copyVehicleState(v.s, {});
      }
      const mySensed = sensed[p.team];
      const rows = [];
      for (const it of plist) {
        if (it.p === p) continue;
        const row = it.row.slice();
        if (it.p.team !== p.team && mySensed.has(it.p.id)) row[9] |= F.SENSED;
        rows.push(row);
      }
      const msg = {
        type: 'rt-s',
        tick: this.tickCount,
        ack: p.lastSeq,
        me,
        p: rows,
        v: vrows,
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

function freshStats() {
  return { score: 0, kills: 0, deaths: 0, caps: 0, grabs: 0, returns: 0, defends: 0, repaired: 0 };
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

module.exports = { Match, normaliseConfig, STATUS: F };
