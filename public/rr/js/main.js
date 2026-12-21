/**
 * Ridgerunners client — entry point.
 *
 * Responsibilities:
 *   - connect to the platform server and re-attach to our player (rejoin rt)
 *   - fixed 60 Hz input/prediction loop using the shared movement code,
 *     with server reconciliation (replay unacknowledged inputs)
 *   - snapshot interpolation for other players (100 ms behind)
 *   - projectiles flown locally with the shared projectile code, adopted /
 *     corrected by server events
 *   - camera, HUD, audio, effects and menus
 */
import * as THREE from 'three';
import { Input, loadSettings, saveSettings } from './input.js';
import { Audio } from './audio.js';
import { Renderer } from './render.js';
import { FX } from './fx.js';
import { HUD } from './hud.js';
import { buildArmor, buildWeapon, buildVehicle, teamColor } from './models.js';

const RR = window.RR;
const { defs, physics, projectile: PJ, vehicle: VEH } = RR;
const { World } = RR.world;
const { BTN, DT, ARMORS, WEAPONS, WEAPON_ORDER, TEAMS, PHYS, VEHICLES, VEHICLE_ORDER, DEPLOYABLES, PACKS } = defs;
const ARMOR_IDS = defs.ARMOR_ORDER;
// player status bits (mirror of the server's STATUS table)
const SF = { CLOAK: 512, BURN: 1024, SHIELD: 2048, EMP: 4096, OVERDRIVE: 8192, ANCHOR: 16384, SMOKED: 32768 };
const isThrown = (wid) => !!(defs.GRENADES[wid] || defs.MINES[wid]);
const INTERP_DELAY = 0.1;

// ------------------------------------------------------------------ identity
const SESSION_KEY = 'imposter:identity';
let identity = null;
try {
  identity = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
} catch {
  identity = null;
}
if (!identity || !identity.code || !identity.playerId) {
  location.href = '/';
}

// ------------------------------------------------------------------ systems
const settings = loadSettings();
const canvas = document.getElementById('view');
const input = new Input(canvas, settings);
const audio = new Audio(settings);
const renderer = new Renderer(canvas, settings);
const fx = new FX(renderer.scene, settings.quality);
const hud = new HUD(settings);
const camera = renderer.camera;

// ------------------------------------------------------------------ state
const G = {
  ws: null,
  connected: false,
  welcomed: false,
  playing: false, // user clicked "play"
  you: null,
  team: 0,
  isHost: false,
  world: null,
  mapInfo: null,
  structures: [],
  flagHomes: [],
  config: {},
  me: null, // last server "me" block
  pred: physics.makeMoveState(0, 0, 0, 0),
  predPrev: { x: 0, y: 0, z: 0 },
  smooth: new THREE.Vector3(),
  armor: 'light',
  alive: false,
  seq: 0,
  history: [],
  outbox: [],
  ack: 0,
  players: new Map(),
  roster: [],
  rosterById: new Map(),
  score: [0, 0],
  timeLeft: 0,
  matchState: 'warmup',
  stateTime: 0,
  flags: [],
  structSnap: [],
  projectiles: new Map(), // key: server id (number) or 'L'+seq for unadopted local shots
  clockOffset: null,
  weaponIdx: 0,
  lastWeaponIdx: 0,
  localCd: 0,
  localSpin: 0,
  recoil: 0,
  lastKiller: null,
  lastCause: '',
  endInfo: null,
  bytes: 0,
  kbps: 0,
  fps: 0,
  ping: 0,
  thirdPerson: settings.thirdPerson,
  scoreboardHeld: false,
  qcConsumed: new Set(),
  deathPos: null,
  deathTime: 0,
  stepPhase: 0,
  bigMapImage: null,
  ownView: null,
  lastWarmCount: -1,
  loadout: null,
  vehicles: new Map(), // id -> { buf, view, kind, team, state }
  vpred: null, // predicted state of the vehicle we pilot
  vpredPrev: null,
  myVeh: null, // [vehicleId, seat] or null
  domes: [],
  fields: [],
  lockT: 0,
  chargeSnd: false,
  vbayOpen: null,
};

/** Movement options for prediction, mirroring the server's modsFor(). */
function moveOpts(frozen) {
  const m = (G.me && G.me.mods) || {};
  return { ...m, team: G.team, armor: G.armor, frozen };
}

function loadSavedLoadout() {
  try {
    const lo = JSON.parse(localStorage.getItem('rr:loadout') || 'null');
    return lo ? defs.sanitizeLoadout(lo) : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ network
function connect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = (G.ws = new WebSocket(`${proto}//${location.host}`));
  hud.loading(G.welcomed ? 'Reconnecting…' : 'Connecting…');
  ws.addEventListener('open', () => {
    G.connected = true;
    G.rejoined = false;
    G.homeViews = 0;
    send({ type: 'rejoin', code: identity.code, playerId: identity.playerId, rt: true });
  });
  ws.addEventListener('message', (e) => {
    G.bytes += e.data.length;
    let msg;
    try {
      msg = JSON.parse(e.data);
    } catch {
      return;
    }
    onMessage(msg);
  });
  ws.addEventListener('close', () => {
    G.connected = false;
    hud.loading('Connection lost — reconnecting…');
    setTimeout(connect, 1200);
  });
}

function send(msg) {
  if (G.ws && G.ws.readyState === 1) G.ws.send(JSON.stringify(msg));
}

function onMessage(msg) {
  switch (msg.type) {
    case 'identity':
      G.rejoined = true;
      break;
    case 'view': {
      const scr = msg.view.screen;
      if (scr === 'home') {
        // every new socket is greeted with "home" before our rejoin is processed;
        // a second one without an identity means the room/player is gone
        G.homeViews = (G.homeViews || 0) + 1;
        if (G.rejoined || G.homeViews >= 2) location.href = '/';
      } else if (scr === 'lobby') {
        location.href = '/';
      } else if (msg.view.me) {
        G.isHost = !!msg.view.me.isHost;
      }
      break;
    }
    case 'rt-exit':
      location.href = '/';
      break;
    case 'rt-welcome':
      onWelcome(msg);
      break;
    case 'rt-s':
      onSnapshot(msg);
      break;
    case 'rt-roster':
      G.roster = msg.roster;
      G.rosterById = new Map(msg.roster.map((p) => [p.id, p]));
      if (G.scoreboardHeld) showScoreboard(true);
      break;
    case 'rt-ping':
      send({ type: 'rt-pong', t: msg.t });
      break;
    case 'error':
      hud.center(msg.message || 'Error');
      break;
    default:
      break;
  }
}

// ------------------------------------------------------------------ welcome
function onWelcome(msg) {
  const newMap = !G.world || G.mapId !== msg.mapId || msg.tick < (G.lastTick || 0);
  G.you = msg.you;
  G.team = msg.team;
  G.config = msg.config;
  G.teams = msg.teams;
  G.roster = msg.roster;
  G.rosterById = new Map(msg.roster.map((p) => [p.id, p]));
  G.score = msg.score;
  G.matchState = msg.state;
  G.timeLeft = msg.timeLeft;
  G.loadout = msg.loadout;
  hud.setTeams(msg.teams);
  if (newMap) {
    G.mapId = msg.mapId;
    G.mapInfo = msg.map;
    hud.loading('Building terrain…', msg.map);
    G.world = World.fromNet(msg.world);
    G.structures = msg.structures;
    G.flagHomes = msg.flags;
    const pal = renderer.setMap(G.world, msg.map, msg.structures, msg.flags);
    G.palette = pal;
    fx.setWeather(msg.map.weather, pal.weatherColor);
    for (const [, e] of G.players) removePlayerView(e);
    G.players.clear();
    for (const [, p] of G.projectiles) releaseProjMesh(p);
    G.projectiles.clear();
    for (const [, v] of G.vehicles) removeVehicleView(v);
    G.vehicles.clear();
    clearDomesAndFields();
    G.bigMapImage = buildMapImage(G.world, msg.map.palette);
    document.getElementById('mapname').textContent = msg.map.name;
    if (G.ownView) {
      removePlayerView(G.ownView);
      G.ownView = null;
    }
  }
  // deployed walls and fields live in the client world too so prediction collides with them
  for (const s of msg.structures) {
    if (s.wall) G.world.addBox('d' + s.id, { min: s.wall.min, max: s.wall.max, kind: s.wall.kind, team: s.team, mat: s.wall.kind });
    if (!newMap) {
      if (!G.structures.find((q) => q.id === s.id)) G.structures.push(s);
      renderer.addStructureView(s);
    }
  }
  if (!newMap) G.structures = G.structures.filter((q) => msg.structures.some((s) => s.id === q.id));
  if (Array.isArray(msg.fields)) for (const f of msg.fields) addField(f);
  if (Array.isArray(msg.domes)) for (const d of msg.domes) addDome(d);
  G.history = [];
  G.alive = false;
  G.endInfo = null;
  hud.endScreen(false);
  G.welcomed = true;
  // re-send our saved loadout preference
  const saved = loadSavedLoadout();
  if (saved) {
    G.loadout = saved;
    send({ type: 'rt-loadout', loadout: saved, quiet: true });
  }
  if (!G.playing) hud.clickToPlay(msg.map, msg.team);
  else {
    hud.show('loading', false);
    hud.big(msg.map.name, '#fff', 3);
  }
  // spawn the camera somewhere sensible until we spawn
  const b = G.world.meta.bases[G.team];
  G.deathPos = new THREE.Vector3(b.x, b.y + 30, b.z);
}

// ------------------------------------------------------------------ snapshot
function onSnapshot(s) {
  if (!G.world) return;
  G.lastTick = s.tick;
  const now = performance.now() / 1000;
  const serverT = s.tick * DT;
  const sample = serverT - now;
  if (G.clockOffset == null || Math.abs(sample - G.clockOffset) > 1) G.clockOffset = sample;
  else if (sample > G.clockOffset) G.clockOffset += (sample - G.clockOffset) * 0.3;
  else G.clockOffset += (sample - G.clockOffset) * 0.02;

  G.score = s.sc;
  G.timeLeft = s.tl;
  const prevState = G.matchState;
  G.matchState = s.ms;
  G.stateTime = s.mt;
  G.flags = s.f;
  G.structSnap = s.s;
  renderer.updateStructures(s.s, now, fx);

  // --- our own state ---
  const me = s.me;
  const wasAlive = G.alive;
  G.me = me;
  G.team = me.team;
  if (me.armor !== G.armor) {
    G.armor = me.armor;
    if (G.ownView) {
      removePlayerView(G.ownView);
      G.ownView = null;
    }
  }
  G.weapons = me.weapons;
  if (G.weaponIdx >= me.weapons.length) G.weaponIdx = me.weapons.length - 1;
  G.ack = s.ack;
  const prevVeh = G.myVeh;
  G.myVeh = me.alive && me.veh ? me.veh : null;
  if (!!prevVeh !== !!G.myVeh || (prevVeh && G.myVeh && prevVeh[0] !== G.myVeh[0])) {
    G.vpred = null;
    hud.show('vbay', false);
  }
  updateVehicleSnapshot(s, serverT, now);
  if (me.alive && G.myVeh) {
    // seated: the server places us; pilots predict the vehicle itself
    const p = G.pred;
    G.predPrev = { x: p.x, y: p.y, z: p.z };
    p.x = me.x; p.y = me.y; p.z = me.z;
    p.vx = me.vx; p.vy = me.vy; p.vz = me.vz;
    p.energy = me.e;
    p.onGround = false;
    p.jetting = p.skiing = false;
    while (G.history.length && G.history[0].seq <= s.ack) G.history.shift();
    if (me.vs) {
      const before = G.vpred ? { x: G.vpred.x, y: G.vpred.y, z: G.vpred.z } : null;
      const vs = VEH.copyVehicleState(me.vs, G.vpred || {});
      const frozen = G.matchState !== 'playing';
      const vopt = { team: G.team, disabled: myVehicleDisabled() };
      if (!frozen) for (const h of G.history) VEH.stepVehicle(vs, h.cmd, G.world, vopt);
      if (before) {
        const err = Math.hypot(before.x - vs.x, before.y - vs.y, before.z - vs.z);
        G.vsmooth = err < 8 ? (G.vsmooth || new THREE.Vector3()).add(new THREE.Vector3(before.x - vs.x, before.y - vs.y, before.z - vs.z)) : new THREE.Vector3();
      } else G.vsmooth = new THREE.Vector3();
      G.vpred = vs;
      if (!G.vpredPrev) G.vpredPrev = { x: vs.x, y: vs.y, z: vs.z };
    } else G.vpred = null;
  } else if (me.alive) {
    const before = { x: G.pred.x, y: G.pred.y, z: G.pred.z };
    const p = G.pred;
    p.x = me.x; p.y = me.y; p.z = me.z;
    p.vx = me.vx; p.vy = me.vy; p.vz = me.vz;
    p.energy = me.e;
    p.onGround = !!me.og;
    p.skiing = !!me.sk;
    p.jetting = !!me.jt;
    p.lastButtons = me.lb;
    p.groundNY = me.gny;
    p.surface = me.sf;
    // drop acknowledged inputs, replay the rest
    while (G.history.length && G.history[0].seq <= s.ack) G.history.shift();
    const frozen = G.matchState !== 'playing';
    const opts = moveOpts(frozen);
    for (const h of G.history) physics.stepPlayer(p, h.cmd, G.world, opts);
    if (wasAlive) {
      const ex = before.x - p.x;
      const ey = before.y - p.y;
      const ez = before.z - p.z;
      const err = Math.hypot(ex, ey, ez);
      if (err < 5) G.smooth.add(new THREE.Vector3(ex, ey, ez));
      else G.smooth.set(0, 0, 0);
    } else {
      G.smooth.set(0, 0, 0);
      G.predPrev = { x: p.x, y: p.y, z: p.z };
    }
  }
  G.alive = !!me.alive;
  if (wasAlive && !G.alive) {
    G.deathPos = new THREE.Vector3(G.pred.x, G.pred.y + 1.5, G.pred.z);
    G.deathTime = now;
  }

  // --- other players ---
  const seen = new Set();
  for (const row of s.p) {
    const id = row[0];
    seen.add(id);
    let e = G.players.get(id);
    if (!e) {
      e = { id, buf: [], view: null, armorIdx: -1, team: row[13], lastSeen: now };
      G.players.set(id, e);
    }
    e.buf.push({ t: serverT, row });
    while (e.buf.length > 30) e.buf.shift();
    e.lastSeen = now;
    e.alive = true;
  }
  for (const [id, e] of G.players) {
    if (!seen.has(id)) {
      e.alive = false;
      e.buf.length = 0;
      if (e.view) e.view.root.visible = false;
      if (now - e.lastSeen > 10) {
        removePlayerView(e);
        audio.dropRemote(id);
        G.players.delete(id);
      }
    }
  }

  // --- events ---
  for (const ev of s.ev) handleEvent(ev, false);
  for (const ev of s.pev) handleEvent(ev, true);

  // local predicted shots the server never confirmed
  for (const [key, p] of G.projectiles) {
    if (p.local && !p.adopted && p.seq <= s.ack) {
      releaseProjMesh(p);
      G.projectiles.delete(key);
    }
  }

  if (prevState === 'warmup' && G.matchState === 'playing') {
    hud.big('Go!', '#8dffb0', 1.5);
    audio.play('go');
  }
}

// ------------------------------------------------------------------ events
function nameOf(id) {
  const p = G.rosterById.get(id);
  return p ? p.name : '???';
}
function playerRef(id) {
  return G.rosterById.get(id) || null;
}
function teamName(t) {
  return TEAMS[t].name;
}

function handleEvent(ev, priv) {
  const type = ev[0];
  switch (type) {
    case 'sh': {
      const [, id, wid, owner, x, y, z, vx, vy, vz, seq, sub] = ev;
      const team = ownerTeam(owner);
      const lkey = 'L' + seq + ':' + (sub || 0);
      if (owner === G.you && seq && G.projectiles.has(lkey)) {
        const p = G.projectiles.get(lkey);
        G.projectiles.delete(lkey);
        p.adopted = true;
        p.serverId = id;
        p.vx = vx; p.vy = vy; p.vz = vz;
        G.projectiles.set(id, p);
        return;
      }
      const p = PJ.makeProjectile(id, wid, owner, team, [x, y, z], [vx, vy, vz]);
      p.mesh = getProjMesh(wid, team);
      p.mesh.position.set(x, y, z);
      G.projectiles.set(id, p);
      const pos = [x, y, z];
      if (sub) return; // extra pellets: one sound / flash per shot
      const thrown = isThrown(wid);
      if (owner !== G.you) {
        audio.play(thrown ? 'throw' : `fire-${wid}`, pos);
        if (!thrown && wid !== 'bomblet') fx.muzzleFlash(new THREE.Vector3(x, y, z), WEAPONS[wid] ? WEAPONS[wid].color : 0xffffff, wid === 'rotary' || wid === 'flamer' ? 0.4 : 0.8);
      } else if (thrown) {
        audio.play('throw');
        if (defs.MINES[wid]) setTimeout(() => audio.play('mine-arm', pos), 1500);
      } else if (wid !== 'bomblet') {
        // our own vehicle-gun / seat shots are not predicted
        audio.play(`fire-${wid}`);
      }
      break;
    }
    case 'ex': {
      const [, id, wid, x, y, z, direct] = ev;
      const p = G.projectiles.get(id);
      if (p) {
        releaseProjMesh(p);
        G.projectiles.delete(id);
      }
      if (direct === 2) return; // expired quietly
      if (direct === 3) {
        // swallowed by a dome
        fx.spark(x, y, z, 0x8adcff, 10, 5, 0.3);
        audio.play('absorb', [x, y, z]);
        return;
      }
      if (p && p.exploded && direct !== 1) return; // already shown locally
      explosionAt(x, y, z, wid, direct === 1);
      break;
    }
    case 'ht': {
      const p = G.projectiles.get(ev[1]);
      if (p) p.homeKey = ev[2];
      break;
    }
    case 'pu': {
      const [, id, x, y, z, vx, vy, vz] = ev;
      const p = G.projectiles.get(id);
      if (p && !p.exploded) {
        p.x = x; p.y = y; p.z = z;
        p.vx = vx; p.vy = vy; p.vz = vz;
      }
      break;
    }
    case 'stk': {
      const [, id, key, ox, oy, oz] = ev;
      const p = G.projectiles.get(id);
      if (p) {
        p.stuck = true;
        p.resting = true;
        p.stuckTo = key;
        p.off = [ox, oy, oz];
        p.vx = p.vy = p.vz = 0;
        audio.play('stick', [p.x, p.y, p.z]);
      }
      break;
    }
    case 'arc': {
      const [, owner, pts] = ev;
      let a = pts[0];
      if (owner === G.you && !G.thirdPerson) {
        const vm = renderer.muzzleWorld();
        if (vm) a = [vm.x, vm.y, vm.z];
      } else {
        const e = G.players.get(owner);
        if (e && e.view && e.view.gunModel) {
          const w = new THREE.Vector3();
          e.view.gunModel.muzzle.getWorldPosition(w);
          a = [w.x, w.y, w.z];
        }
      }
      fx.arc([a, ...pts.slice(1)], WEAPONS.arc.color);
      audio.play('fire-arc', owner === G.you ? null : pts[0]);
      if (owner === G.you) G.recoil = 0.6;
      break;
    }
    case 'ab':
      abilityEvent(ev);
      break;
    case 'dm':
      addDome(ev.slice(1));
      audio.play('dome', [ev[3], ev[4], ev[5]]);
      break;
    case 'fd':
      addField(ev.slice(1));
      break;
    case 'dp':
      deployEvent(ev);
      break;
    case 'vh':
      vehicleEvent(ev);
      break;
    case 'bn': {
      const [, id, x, y, z, vx, vy, vz] = ev;
      const p = G.projectiles.get(id);
      if (p) {
        p.x = x; p.y = y; p.z = z;
        p.vx = vx; p.vy = vy; p.vz = vz;
        p.resting = false;
      }
      audio.play(p && p.wid === 'blaster' ? 'ricochet' : 'bounce', [x, y, z]);
      break;
    }
    case 'bm': {
      const [, owner, wid, ax, ay, az, bx, by, bz] = ev;
      if (owner === G.you) return;
      fx.beam(new THREE.Vector3(ax, ay, az), new THREE.Vector3(bx, by, bz), WEAPONS[wid].color, 0.07, 0.45);
      fx.spark(bx, by, bz, 0xff4040, 10, 6, 0.4);
      audio.play('fire-lance', [ax, ay, az]);
      break;
    }
    case 'k': {
      const [, killerId, victimId, cause, carrier, x, y, z] = ev;
      const killer = playerRef(killerId);
      const victim = playerRef(victimId);
      hud.killFeed(killer, victim, cause, G.you, carrier);
      // armor breakup
      fx.explosion(x, y + 1, z, 'plasma', null, false);
      fx.spark(x, y + 1, z, victim ? (victim.team === 0 ? 0xff7a3a : 0x4cc3ff) : 0xffffff, 24, 12, 0.9);
      audio.play('explode', [x, y, z], 0.35);
      if (victimId === G.you) {
        G.lastKiller = killerId && killerId !== G.you ? nameOf(killerId) : null;
        G.lastCause = cause;
        audio.play('death');
      } else if (killerId === G.you) {
        audio.play('kill');
        hud.center(`You destroyed ${nameOf(victimId)}${carrier ? ' — flag carrier!' : ''}`, 2);
      }
      break;
    }
    case 'fl':
      flagEvent(ev);
      break;
    case 'st': {
      const [, kind, sid, team] = ev;
      const s = G.structures.find((q) => q.id === sid);
      const ours = team === G.team;
      if (kind === 'destroyed' && s) {
        explosionAt(s.pos[0], s.pos[1] + 1.5, s.pos[2], s.type === 'generator' ? 'mortar' : 'lobber', false);
        const label = defs.STRUCTURES[s.type].name;
        if (s.type === 'generator') {
          hud.big(ours ? 'Our generator is down!' : 'Enemy generator destroyed!', ours ? '#ff6a6a' : '#8dffb0', 3);
          if (ours) audio.play('alarm');
        } else hud.chat(null, `${teamName(team)} ${label} destroyed`, false, false, true);
      } else if (kind === 'repaired' && s) {
        hud.chat(null, `${teamName(team)} ${defs.STRUCTURES[s.type].name} repaired`, false, false, true);
      } else if (kind === 'powerOff') {
        hud.chat(null, `${teamName(team)} base has lost power`, false, false, true);
      } else if (kind === 'powerOn') {
        hud.chat(null, `${teamName(team)} base power restored`, false, false, true);
        if (ours) audio.play('power-on');
      }
      break;
    }
    case 'chat': {
      const [, fromId, team, text, qc] = ev;
      if (team !== -1 && team !== G.team) return;
      const from = playerRef(fromId);
      hud.chat(from, text, team !== -1, !!qc, false);
      audio.play(qc ? 'qc' : 'chat');
      break;
    }
    case 'join':
      hud.chat(null, `${ev[2]} joined ${teamName(ev[3])}`, false, false, true);
      break;
    case 'leave':
      hud.chat(null, `${ev[2]} left the game`, false, false, true);
      break;
    case 'team':
      hud.chat(null, `${nameOf(ev[1])} switched to ${teamName(ev[2])}`, false, false, true);
      if (ev[1] === G.you) G.team = ev[2];
      break;
    case 'snd': {
      const [, name, x, y, z, k] = ev;
      audio.play(name, [x, y, z], k);
      if (name === 'impact') fx.dust(new THREE.Vector3(x, y, z), G.palette.spray, 10);
      if (name === 'teleport') for (let i = 0; i < 30 * fx.mul; i++) fx.glow.emit(x + (Math.random() - 0.5) * 1.5, y + Math.random() * 2.5, z + (Math.random() - 0.5) * 1.5, 0, 2, 0, 0.6, 0.3, 0.05, 1, new THREE.Color(0xc8a0ff));
      if (name === 'launch') fx.ring(x, y + 0.3, z, 3, 0xffcf4a);
      break;
    }
    case 'sp': {
      const [, id, x, y, z] = ev;
      const c = teamColor(ownerTeam(id));
      for (let i = 0; i < 30 * fx.mul; i++) {
        const a = Math.random() * Math.PI * 2;
        fx.glow.emit(x + Math.cos(a) * 0.8, y + Math.random() * 2, z + Math.sin(a) * 0.8, 0, 2 + Math.random() * 3, 0, 0.8, 0.4, 0.05, 0.9, c, new THREE.Color(0xffffff));
      }
      if (id !== G.you) audio.play('spawn', [x, y, z]);
      break;
    }
    case 'state':
      break;
    case 'end': {
      const [, reason, winner, mvpId, nextId, nextName, secs] = ev;
      G.endInfo = { winner, mvpId, nextName, until: performance.now() / 1000 + secs, reason };
      if (winner === G.team) audio.play('flag-cap-us');
      else if (winner >= 0) audio.play('flag-cap-them');
      break;
    }
    // ---- private ----
    case 'msg':
      hud.center(ev[1], 3);
      break;
    case 'hit':
      hud.hitMarker(ev[2] === 1);
      audio.play('hit');
      break;
    case 'dmg': {
      const [, amount, fxz, fzz] = ev;
      let ang = null;
      if (fxz || fzz) {
        // direction the damage came from, relative to where we look
        const bearing = Math.atan2(-fxz, -fzz);
        ang = -(bearing - input.yaw);
      }
      hud.damage(amount, ang);
      audio.play('hurt', null, Math.min(1, amount / 30));
      fx.shake = Math.min(1, fx.shake + amount / 60);
      break;
    }
    case 'spawn': {
      const [, x, y, z, yaw] = ev;
      input.yaw = yaw;
      input.pitch = 0;
      G.pred = physics.makeMoveState(x, y, z, yaw);
      G.predPrev = { x, y, z };
      G.smooth.set(0, 0, 0);
      G.history = [];
      hud.deathScreen(false);
      audio.play('spawn');
      G.localCd = 0.4;
      break;
    }
    case 'snd-local':
      audio.play(ev[1]);
      break;
    case 'lock':
      G.lockT = 1.6;
      audio.play('lock');
      break;
    case 'vdmg':
      fx.shake = Math.min(1, fx.shake + ev[1] / 120);
      break;
    case 'tp': {
      const [, x, y, z] = ev;
      G.pred.x = x; G.pred.y = y; G.pred.z = z;
      G.pred.vx = G.pred.vy = G.pred.vz = 0;
      G.predPrev = { x, y, z };
      G.smooth.set(0, 0, 0);
      G.history = [];
      break;
    }
    case 'vbay': {
      const [, bayId, counts, cooldown, online] = ev;
      input.releaseLock();
      G.vbayOpen = bayId;
      hud.openVbay({ counts, cooldown, online: !!online }, (kind) => {
        send({ type: 'rt-vehicle', kind, bay: bayId });
        G.vbayOpen = null;
        input.requestLock();
      });
      break;
    }
    default:
      break;
  }
}

function flagEvent(ev) {
  const [, kind, flagTeam, pid] = ev;
  const who = pid ? nameOf(pid) : '';
  const ours = flagTeam === G.team; // our flag?
  const me = pid === G.you;
  switch (kind) {
    case 'grab':
    case 'pickup':
      if (me) {
        hud.big('You have the enemy flag!', '#ffcf4a', 3);
        audio.play('flag-grab-us');
      } else if (ours) {
        hud.big(`${who} took our flag!`, '#ff6a6a', 3);
        audio.play('flag-grab-them');
      } else {
        hud.center(`${who} ${kind === 'grab' ? 'took' : 'picked up'} the enemy flag`, 3);
        audio.play('flag-grab-us');
      }
      break;
    case 'drop':
    case 'toss':
      hud.center(`${who} ${kind === 'toss' ? 'tossed' : 'dropped'} the ${ours ? 'our' : 'enemy'} flag`.replace('the our', 'our'), 3);
      audio.play('flag-drop');
      break;
    case 'return':
      hud.center(`${who} returned the ${teamName(flagTeam)} flag`, 3);
      audio.play('flag-return');
      break;
    case 'autoreturn':
      hud.center(`The ${teamName(flagTeam)} flag was returned to base`, 3);
      audio.play('flag-return');
      break;
    case 'cap': {
      const capTeam = 1 - flagTeam;
      hud.big(`${who} captured the flag for ${TEAMS[capTeam].short}!`, TEAMS[capTeam].css, 4);
      audio.play(capTeam === G.team ? 'flag-cap-us' : 'flag-cap-them');
      break;
    }
    default:
      break;
  }
}

// ------------------------------------------------------------------ expanded-content events
function abilityEvent(ev) {
  const [, pid, id, x, y, z, on] = ev;
  const mine = pid === G.you;
  const pos = mine ? null : [x, y, z];
  const col = teamColor(ownerTeam(pid));
  if (id === 'blink') {
    audio.play('ab-blink', pos);
    for (let i = 0; i < 24 * fx.mul; i++) fx.glow.emit(x + (Math.random() - 0.5), y + Math.random() * 1.8, z + (Math.random() - 0.5), (Math.random() - 0.5) * 4, 0, (Math.random() - 0.5) * 4, 0.4, 0.4, 0.05, 1, col);
  } else if (id === 'nanite') {
    audio.play('ab-on', pos);
    const c = new THREE.Color(0x6aff9c);
    for (let i = 0; i < 80 * fx.mul; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 11;
      fx.glow.emit(x + Math.cos(a) * r, y + 0.3 + Math.random() * 2.5, z + Math.sin(a) * r, 0, 1.2, 0, 1.2, 0.35, 0.05, 0.9, c);
    }
    fx.ring(x, y + 0.2, z, 11, 0x6aff9c);
  } else if (id === 'dome') {
    // the dome itself arrives as a 'dm' event
  } else {
    audio.play(on ? 'ab-on' : 'ab-off', pos);
    if (on) fx.ring(x, y + 0.2, z, 3, col.getHex());
  }
  if (mine && on && id !== 'veil' && id !== 'anchor') hud.center(defs.ABILITIES[id].name, 1.5);
}

function addDome(d) {
  const [id, team, x, y, z, r, secs] = d;
  if (G.domes.some((q) => q.id === id)) return;
  const h = fx.dome(x, y, z, r, TEAMS[team].color);
  G.domes.push({ id, team, x, y, z, r, until: performance.now() / 1000 + secs, h });
}

function addField(f) {
  const [id, kind, x, y, z, r, secs, team] = f;
  if (G.fields.some((q) => q.id === id)) return;
  const world = G.world;
  G.fields.push({ id, kind, x, y, z, r, team, until: performance.now() / 1000 + secs, ground: (gx, gz) => world.heightAt(gx, gz) });
  if (kind === 'fire') audio.play('explode', [x, y, z], 0.3);
}

function clearDomesAndFields() {
  for (const d of G.domes) fx.removeMesh(d.h.mesh);
  G.domes = [];
  G.fields = [];
}

function updateDomesAndFields(dt, time) {
  const now = performance.now() / 1000;
  for (let i = G.domes.length - 1; i >= 0; i--) {
    const d = G.domes[i];
    const left = d.until - now;
    if (left <= 0) {
      fx.removeMesh(d.h.mesh);
      G.domes.splice(i, 1);
      continue;
    }
    d.h.mat.opacity = 0.14 + Math.sin(time * 6) * 0.03 + (left < 1 ? Math.sin(time * 30) * 0.05 : 0);
    d.h.wire.rotation.y += dt * 0.3;
  }
  for (let i = G.fields.length - 1; i >= 0; i--) {
    const f = G.fields[i];
    if (f.until <= now) {
      G.fields.splice(i, 1);
      continue;
    }
    fx.fieldTick(f, dt);
  }
}

function deployEvent(ev) {
  const kind = ev[1];
  if (kind === 'add') {
    const info = ev[2];
    if (!G.structures.find((q) => q.id === info.id)) G.structures.push(info);
    if (info.wall) G.world.addBox('d' + info.id, { min: info.wall.min, max: info.wall.max, kind: info.wall.kind, team: info.team, mat: info.wall.kind });
    renderer.addStructureView(info);
    const p = info.pos;
    for (let i = 0; i < 20 * fx.mul; i++) fx.glow.emit(p[0] + (Math.random() - 0.5), p[1] + Math.random() * 1.5, p[2] + (Math.random() - 0.5), 0, 1.5, 0, 0.6, 0.3, 0.05, 0.9, teamColor(info.team));
    if (info.owner === G.you) hud.center(`${DEPLOYABLES[info.type].name} deployed`, 1.5);
  } else if (kind === 'del' || kind === 'gone') {
    const id = ev[2];
    const s = G.structures.find((q) => q.id === id);
    G.structures = G.structures.filter((q) => q.id !== id);
    G.world.removeBox('d' + id);
    renderer.removeStructureView(id);
    if (s && kind === 'del') {
      explosionAt(s.pos[0], s.pos[1] + 0.8, s.pos[2], 'lobber', false);
      if (s.team === G.team) hud.chat(null, `Our ${DEPLOYABLES[s.type].name} was destroyed`, false, false, true);
    }
  } else if (kind === 'link') {
    const a = G.structures.find((q) => q.id === ev[2]);
    const b = G.structures.find((q) => q.id === ev[3]);
    if (a) a.link = ev[3];
    if (b) b.link = ev[2];
  } else if (kind === 'field') {
    const s = G.structures.find((q) => q.id === ev[2]);
    if (!s || !s.wall) return;
    if (ev[3]) G.world.addBox('d' + s.id, { min: s.wall.min, max: s.wall.max, kind: 'field', team: s.team, mat: 'field' });
    else G.world.removeBox('d' + s.id);
    audio.play(ev[3] ? 'ab-on' : 'emp', s.pos);
  }
}

function vehicleEvent(ev) {
  const kind = ev[1];
  if (kind === 'boom') {
    const [, , id, x, y, z, killerId, vkind] = ev;
    const v = G.vehicles.get(id);
    if (v) {
      removeVehicleView(v);
      G.vehicles.delete(id);
    }
    fx.explosion(x, y, z, 'mortar', null, false);
    fx.explosion(x + 1, y + 0.5, z - 1, 'lobber', null, false);
    audio.play('explode', [x, y, z], 1);
    fx.shake = Math.min(1.2, fx.shake + Math.max(0, 1 - camera.position.distanceTo(new THREE.Vector3(x, y, z)) / 60));
    if (killerId === G.you) hud.center(`${VEHICLES[vkind].name} destroyed`, 2);
  } else if (kind === 'enter' || kind === 'exit') {
    const v = G.vehicles.get(ev[2]);
    const st = v && v.state;
    audio.play('venter', st ? [st.x, st.y, st.z] : null);
    if (ev[3] === G.you && kind === 'enter') {
      const def = v ? VEHICLES[v.kind] : null;
      const seat = ev[4];
      if (def) hud.center(seat === 0 ? `Piloting the ${def.name} — E to bail out` : `${def.name}: ${def.seats[seat].weapon ? WEAPONS[def.seats[seat].weapon].name : 'passenger'} seat`, 3);
    }
  } else if (kind === 'hijack') {
    if (ev[3] === G.you) hud.center('Vehicle hijacked!', 2);
  }
}

function ownerTeam(owner) {
  if (typeof owner === 'string' && owner[0] === 's') {
    const s = G.structures.find((q) => `s${q.id}` === owner);
    return s ? s.team : 0;
  }
  const r = G.rosterById.get(owner);
  if (r) return r.team;
  if (owner === G.you) return G.team;
  return 0;
}

function explosionAt(x, y, z, wid, direct) {
  const w = PJ.weaponDef(wid) || {};
  const ground = G.world ? y - G.world.heightAt(x, z) < 1.5 : false;
  const n = G.world ? G.world.normalAt(x, z) : [0, 1, 0];
  fx.explosion(x, y, z, wid, n, ground);
  const r = w.radius || 0;
  if (r > 1) {
    audio.play('explode', [x, y, z], Math.min(1, r / 12));
    const d = camera.position.distanceTo(new THREE.Vector3(x, y, z));
    if (d < r * 4) fx.shake = Math.min(1.2, fx.shake + (1 - d / (r * 4)) * (r / 10));
  } else {
    audio.play('zap', [x, y, z]);
  }
}

// ------------------------------------------------------------------ projectile meshes (pooled)
const meshPool = new Map();
function getProjMesh(wid, team) {
  const key = wid + ':' + (wid === 'mine' ? team : 0);
  const pool = meshPool.get(key);
  if (pool && pool.length) {
    const m = pool.pop();
    m.visible = true;
    return m;
  }
  const m = fx.projectileMesh(wid, team);
  m.userData.poolKey = key;
  return m;
}
function releaseProjMesh(p) {
  if (!p.mesh) return;
  p.mesh.visible = false;
  const key = p.mesh.userData.poolKey;
  if (!meshPool.has(key)) meshPool.set(key, []);
  meshPool.get(key).push(p.mesh);
  p.mesh = null;
}

// ------------------------------------------------------------------ player views
function makePlayerView(armorIdx, team) {
  const armorId = ARMOR_IDS[armorIdx] || 'light';
  const m = buildArmor(armorId, team);
  renderer.scene.add(m.root);
  return { ...m, armorId, team, weaponIdx: -1, gunModel: null, phase: Math.random() * 6, hp: 1 };
}
function removePlayerView(e) {
  const v = e.view || e;
  if (v && v.root) {
    renderer.scene.remove(v.root);
    v.root.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
  }
  if (e.view) e.view = null;
}

function setViewWeapon(v, wid) {
  if (v.weaponId === wid) return;
  v.weaponId = wid;
  if (v.gunModel) v.parts.gun.remove(v.gunModel.root);
  v.gunModel = buildWeapon(wid);
  v.gunModel.root.scale.setScalar(1.1);
  v.gunModel.root.rotation.x = -Math.PI / 2; // hand points down the forearm
  v.parts.gun.add(v.gunModel.root);
}

/**
 * Pose a player model.
 * st: { x,y,z, vx,vy,vz, yaw, pitch, jet, ski, ground, flag, inv, hp, firing, spin }
 */
function animateView(v, st, dt, time) {
  const p = v.parts;
  v.root.position.set(st.x, st.y, st.z);
  v.root.rotation.y = st.yaw;
  const hs = Math.hypot(st.vx, st.vz);
  const airborne = !st.ground;
  let legSwing = 0;
  let knee = 0.1;
  let lean = 0;
  if (!airborne && !st.ski && hs > 0.5) {
    v.phase += dt * Math.min(hs, 14) * 0.85;
    legSwing = Math.sin(v.phase) * Math.min(0.85, hs * 0.08);
    knee = 0.2 + Math.max(0, Math.sin(v.phase + 1.2)) * 0.6 * Math.min(1, hs / 8);
  }
  if (st.ski && !airborne) {
    lean = 0.28;
    knee = 0.45;
  }
  if (airborne) {
    knee = st.jet ? 0.55 : 0.35;
    legSwing = st.jet ? -0.15 : 0.1;
  }
  p.legL.rotation.x = legSwing - (airborne ? 0.2 : st.ski ? 0.25 : 0);
  p.legR.rotation.x = -legSwing - (airborne ? 0.05 : st.ski ? 0.25 : 0);
  p.legL.userData.knee.rotation.x = knee + (legSwing > 0 ? legSwing * 0.3 : 0);
  p.legR.userData.knee.rotation.x = knee + (legSwing < 0 ? -legSwing * 0.3 : 0);
  if (st.ski) {
    p.legL.position.x = -Math.abs(p.legL.position.x);
  }
  p.hips.rotation.x = -lean * 0.5;
  p.torso.rotation.x = -lean + st.pitch * 0.25;
  p.head.rotation.x = st.pitch * 0.5;
  // arms aim the weapon with pitch
  const aim = Math.PI / 2 + st.pitch * 0.75;
  p.armR.rotation.x = aim;
  p.armL.rotation.x = aim - 0.15;
  p.armL.rotation.z = 0.45;
  p.armL.rotation.y = -0.4;
  p.armR.userData.elbow.rotation.x = 0.1;
  p.armL.userData.elbow.rotation.x = 0.5;
  if (v.gunModel && v.gunModel.spinner && st.spin) v.gunModel.spinner.rotation.z += dt * 40;
  // spawn shimmer
  if (v.mats) v.mats.accent.emissiveIntensity = st.inv ? 0.6 + Math.sin(time * 18) * 0.5 : 0.25;
  // jets
  if (st.jet) {
    const w = new THREE.Vector3();
    const vel = new THREE.Vector3(st.vx, st.vy, st.vz);
    for (const n of p.nozzles) {
      n.getWorldPosition(w);
      fx.jet(w, vel, 1);
    }
  }
  // ski spray
  if (st.ski && !airborne && hs > 6) fx.skiSpray(new THREE.Vector3(st.x, st.y, st.z), new THREE.Vector3(st.vx, st.vy, st.vz), G.palette.spray);
  // damage smoke
  if (st.hp < 0.35 && Math.random() < 0.15) {
    fx.smoke.emit(st.x, st.y + 1.6, st.z, st.vx * 0.3, 1.5, st.vz * 0.3, 1.2, 0.3, 1.0, 0.4, new THREE.Color(0x303030), null, -0.5, 1);
  }
}

// ------------------------------------------------------------------ interpolation
function sampleRemote(e, renderT) {
  const b = e.buf;
  if (!b.length) return null;
  let a = b[0];
  let c = b[b.length - 1];
  if (renderT >= c.t) {
    // extrapolate briefly
    const dt = Math.min(0.2, renderT - c.t);
    const r = c.row;
    return rowState(r, r, 0, dt);
  }
  for (let i = b.length - 1; i > 0; i--) {
    if (b[i - 1].t <= renderT) {
      a = b[i - 1];
      c = b[i];
      break;
    }
  }
  const span = c.t - a.t;
  const k = span > 0 ? Math.max(0, Math.min(1, (renderT - a.t) / span)) : 1;
  return rowState(a.row, c.row, k, 0);
}

function rowState(a, b, k, extra) {
  const lerp = (i) => a[i] + (b[i] - a[i]) * k;
  let dyaw = b[7] - a[7];
  while (dyaw > Math.PI) dyaw -= Math.PI * 2;
  while (dyaw < -Math.PI) dyaw += Math.PI * 2;
  const f = b[9];
  return {
    x: lerp(1) + b[4] * extra,
    y: lerp(2) + b[5] * extra,
    z: lerp(3) + b[6] * extra,
    vx: lerp(4), vy: lerp(5), vz: lerp(6),
    yaw: a[7] + dyaw * k,
    pitch: lerp(8),
    jet: !!(f & 1), ski: !!(f & 2), ground: !!(f & 4), flag: !!(f & 8), firing: !!(f & 16),
    inv: !!(f & 32), repairing: !!(f & 64), spin: !!(f & 128), sensed: !!(f & 256),
    hp: b[10], armorIdx: b[11], weaponIdx: b[12], team: b[13], repairPos: b[14],
    flags: f, veh: b[15] || 0, seat: b[16] == null ? -1 : b[16],
  };
}

// ------------------------------------------------------------------ vehicles
function updateVehicleSnapshot(s, serverT, now) {
  const seen = new Set();
  for (const row of s.v || []) {
    const id = row[0];
    seen.add(id);
    let v = G.vehicles.get(id);
    if (!v) {
      v = { id, buf: [], view: null, kind: VEHICLE_ORDER[row[1]], team: row[12] };
      G.vehicles.set(id, v);
    }
    v.buf.push({ t: serverT, row });
    while (v.buf.length > 30) v.buf.shift();
    v.last = row;
  }
  for (const [id, v] of G.vehicles) {
    if (!seen.has(id)) {
      removeVehicleView(v);
      G.vehicles.delete(id);
    }
  }
}

function myVehicleDisabled() {
  const v = G.myVeh && G.vehicles.get(G.myVeh[0]);
  return !!(v && v.last && v.last[14] & 2);
}

function removeVehicleView(v) {
  if (v.view) {
    renderer.scene.remove(v.view.root);
    v.view.root.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
    v.view = null;
  }
}

function lerpAngle(a, b, k) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}

function sampleVehicle(v, renderT) {
  const b = v.buf;
  if (!b.length) return null;
  let a = b[0];
  let c = b[b.length - 1];
  let k = 1;
  let extra = 0;
  if (renderT >= c.t) {
    a = c;
    extra = Math.min(0.2, renderT - c.t);
  } else {
    for (let i = b.length - 1; i > 0; i--) {
      if (b[i - 1].t <= renderT) {
        a = b[i - 1];
        c = b[i];
        break;
      }
    }
    const span = c.t - a.t;
    k = span > 0 ? Math.max(0, Math.min(1, (renderT - a.t) / span)) : 1;
  }
  const A = a.row;
  const C = c.row;
  const L = (i) => A[i] + (C[i] - A[i]) * k;
  return {
    x: L(2) + C[5] * extra, y: L(3) + C[6] * extra, z: L(4) + C[7] * extra,
    vx: L(5), vy: L(6), vz: L(7),
    yaw: lerpAngle(A[8], C[8], k), pitch: L(9), roll: L(10),
    hp: C[11], team: C[12], seats: C[13], flags: C[14], tyaw: lerpAngle(A[15], C[15], k), tpitch: L(16),
  };
}

function updateVehicleViews(dt, time, renderT, alpha) {
  for (const [, v] of G.vehicles) {
    let st = sampleVehicle(v, renderT);
    if (!st) continue;
    // the vehicle we pilot is drawn from prediction
    if (G.myVeh && G.myVeh[0] === v.id && G.myVeh[1] === 0 && G.vpred && G.vpredPrev) {
      const p = G.vpred;
      const pp = G.vpredPrev;
      const sm = G.vsmooth || new THREE.Vector3();
      st = { ...st, x: pp.x + (p.x - pp.x) * alpha + sm.x, y: pp.y + (p.y - pp.y) * alpha + sm.y, z: pp.z + (p.z - pp.z) * alpha + sm.z, vx: p.vx, vy: p.vy, vz: p.vz, yaw: p.yaw, pitch: p.pitch, roll: p.roll };
      sm.multiplyScalar(Math.max(0, 1 - dt * 8));
    } else if (G.myVeh && G.myVeh[0] === v.id) {
      // we are a gunner or passenger: track the newest snapshot for a steady view
      const r = v.last;
      if (r) st = { ...st, x: st.x + (r[2] - st.x) * 0.5, y: st.y + (r[3] - st.y) * 0.5, z: st.z + (r[4] - st.z) * 0.5 };
    }
    v.state = st;
    if (!v.view || v.view.team !== st.team) {
      removeVehicleView(v);
      v.view = buildVehicle(v.kind, st.team);
      v.view.team = st.team;
      renderer.scene.add(v.view.root);
    }
    const r = v.view.root;
    r.position.set(st.x, st.y, st.z);
    r.rotation.order = 'YXZ';
    r.rotation.set(st.pitch, st.yaw, st.roll);
    if (v.view.turretYaw) {
      v.view.turretYaw.rotation.y = st.tyaw - st.yaw;
      v.view.turretPitch.rotation.x = st.tpitch;
    }
    const def = VEHICLES[v.kind];
    const piloted = !!st.seats[0];
    const emp = st.flags & 2;
    v.view.glowMat.emissiveIntensity = emp ? 0.2 + Math.random() * 1.5 : piloted ? 2 : 0.6;
    // exhaust
    const boosting = st.flags & 1;
    if (piloted && !emp) {
      const w = new THREE.Vector3();
      const back = new THREE.Vector3(Math.sin(st.yaw), 0, Math.cos(st.yaw));
      for (const t of v.view.thrusters) {
        t.getWorldPosition(w);
        if (def.type === 'fly') fx.jet(w, new THREE.Vector3(st.vx + back.x * (boosting ? 30 : 12), st.vy, st.vz + back.z * (boosting ? 30 : 12)), boosting ? 1.6 : 0.7);
        else if (Math.random() < 0.5) fx.dust(new THREE.Vector3(st.x, G.world.heightAt(st.x, st.z), st.z), G.palette.spray, 1);
      }
    }
    if (emp) fx.crackle(st.x, st.y - 0.5, st.z, 2);
    if (st.hp < 0.3 && Math.random() < 0.3) fx.smoke.emit(st.x, st.y + 1, st.z, st.vx * 0.3, 2, st.vz * 0.3, 1.5, 0.6, 2, 0.45, new THREE.Color(0x282828), null, -0.4, 0.8);
    if (st.hp < 0.15 && Math.random() < 0.2) fx.spark(st.x, st.y + 0.5, st.z, 0xff8a30, 3, 4, 0.4);
    // engine hum for vehicles around us (our own is a loop)
    if (!(G.myVeh && G.myVeh[0] === v.id)) audio.remoteJet('v' + v.id, [st.x, st.y, st.z], piloted && camera.position.distanceTo(r.position) < 250);
  }
}

// ------------------------------------------------------------------ local tick
function canControl() {
  return G.playing && input.locked && !hud.isOpen('loadout') && !hud.isOpen('menu') && !hud.isOpen('help') && !hud.isOpen('chatform') && !hud.isOpen('vbay');
}

function currentButtons() {
  if (!canControl()) return 0;
  let b = input.buttons();
  // keys typed into the quick-chat menu must not also move / throw
  if (G.qcConsumed.size) {
    const map = { KeyW: BTN.FWD, KeyS: BTN.BACK, KeyA: BTN.LEFT, KeyD: BTN.RIGHT, KeyG: BTN.GRENADE, KeyF: BTN.MINE, KeyH: BTN.USE, KeyX: BTN.DROP, KeyQ: BTN.ABILITY, KeyR: BTN.PACK, KeyE: BTN.ENTER };
    for (const code of G.qcConsumed) if (map[code]) b &= ~map[code];
  }
  if (hud.qcState) b &= ~(BTN.GRENADE | BTN.MINE | BTN.USE | BTN.DROP | BTN.ABILITY | BTN.PACK | BTN.ENTER);
  return b;
}

function tickLocal() {
  if (!G.world || !G.me) return;
  const buttons = currentButtons();
  const cmd = { buttons, yaw: input.yaw, pitch: input.pitch, w: G.weaponIdx };
  const seq = ++G.seq;
  G.history.push({ seq, cmd });
  if (G.history.length > 180) G.history.shift();
  G.outbox.push([seq, buttons, Math.round(cmd.yaw * 10000) / 10000, Math.round(cmd.pitch * 10000) / 10000, cmd.w]);

  // projectiles fly at the same fixed rate as on the server
  stepProjectiles();

  if (!G.alive) return;
  const frozen = G.matchState !== 'playing';
  if (G.myVeh) {
    if (G.vpred && G.myVeh[1] === 0) {
      G.vpredPrev = { x: G.vpred.x, y: G.vpred.y, z: G.vpred.z };
      if (!frozen) VEH.stepVehicle(G.vpred, cmd, G.world, { team: G.team, disabled: myVehicleDisabled() });
    }
    const def = G.myVeh && G.vehicles.get(G.myVeh[0]) ? VEHICLES[G.vehicles.get(G.myVeh[0]).kind] : null;
    if (!frozen && def && def.seats[G.myVeh[1]] && def.seats[G.myVeh[1]].free) predictWeapon(cmd, seq);
    return;
  }
  G.predPrev = { x: G.pred.x, y: G.pred.y, z: G.pred.z };
  const wasGround = G.pred.onGround;
  const vyBefore = G.pred.vy;
  const ev = physics.stepPlayer(G.pred, cmd, G.world, moveOpts(frozen));
  if (ev) {
    if (ev.jumped) audio.play('jump');
    if (ev.landed && !wasGround && vyBefore < -6) {
      audio.play('land', null, Math.min(1, -vyBefore / 25));
      if (-vyBefore > 10) fx.dust(new THREE.Vector3(G.pred.x, G.pred.y, G.pred.z), G.palette.spray, 5);
    }
  }
  if (!frozen) predictWeapon(cmd, seq);
}

function predictWeapon(cmd, seq) {
  const me = G.me;
  const wid = me.weapons[G.weaponIdx];
  const w = WEAPONS[wid];
  G.localCd -= DT;
  if (!w) return;
  const firing = !!(cmd.buttons & BTN.FIRE);
  if (w.spinUp) {
    const hasAmmo = !w.ammo || (me.ammo[wid] || 0) > 0;
    const charge = w.refire > 1; // Sunhammer: one shot per charge
    if (firing && hasAmmo && G.localCd <= 0) {
      if (charge && G.localSpin === 0) audio.play('charge');
      G.localSpin = Math.min(w.spinUp + 0.2, G.localSpin + DT);
    } else if (!charge || !firing) G.localSpin = Math.max(0, G.localSpin - DT * (charge ? 3 : 1.5));
    if (firing && G.localSpin >= w.spinUp && G.localCd <= 0 && hasAmmo) {
      G.localCd += w.refire;
      if (G.localCd < 0) G.localCd = 0;
      if (charge) G.localSpin = 0;
      localShot(w, seq);
    }
    return;
  }
  G.localSpin = 0;
  if (!firing || G.localCd > 0) return;
  if (w.kind === 'repair' || w.kind === 'stream') return;
  if (w.kind === 'arc') {
    // hitscan lightning: the server's 'arc' event draws it
    if (G.pred.energy < w.energyCost) return;
    G.pred.energy -= w.energyCost;
    G.localCd = w.refire;
    return;
  }
  if (w.kind === 'beam') {
    if (G.pred.energy < w.minEnergy) return;
    G.localCd = w.refire;
    G.pred.energy = 0;
    const eye = physics.eyePos(G.pred, G.armor);
    const dir = physics.aimDir(G.pred.yaw, G.pred.pitch);
    const end = [eye[0] + dir[0] * w.range, eye[1] + dir[1] * w.range, eye[2] + dir[2] * w.range];
    const hit = G.world.raycast(eye[0], eye[1], eye[2], end[0], end[1], end[2], 0);
    let tEnd = hit ? hit.t : 1;
    // also stop at the first visible player along the line
    for (const [, e] of G.players) {
      if (!e.alive || !e.state) continue;
      const a = ARMORS[ARMOR_IDS[e.state.armorIdx]];
      const t = PJ.segPlayer(eye[0], eye[1], eye[2], end[0], end[1], end[2], e.state.x, e.state.y, e.state.z, a.radius, a.height, 0.05);
      if (t >= 0 && t < tEnd) tEnd = t;
    }
    const b = new THREE.Vector3(eye[0] + (end[0] - eye[0]) * tEnd, eye[1] + (end[1] - eye[1]) * tEnd, eye[2] + (end[2] - eye[2]) * tEnd);
    const a = renderer.muzzleWorld() || new THREE.Vector3(...physics.muzzlePos(G.pred, G.armor));
    fx.beam(a, b, w.color, 0.06, 0.45);
    fx.spark(b.x, b.y, b.z, 0xff4040, 10, 6, 0.4);
    audio.play('fire-lance');
    G.recoil = 1;
    return;
  }
  if (w.energyCost && G.pred.energy < w.energyCost) return;
  if (w.ammo && (me.ammo[wid] || 0) <= 0) return;
  if (w.energyCost) G.pred.energy -= w.energyCost;
  G.localCd = w.refire;
  localShot(w, seq);
}

function localShot(w, seq) {
  const eye = physics.eyePos(G.pred, G.armor);
  const mz = physics.muzzlePos(G.pred, G.armor);
  const blocked = G.world.raycast(eye[0], eye[1], eye[2], mz[0], mz[1], mz[2], 0, G.team);
  const origin = blocked ? eye : mz;
  const aim = physics.aimDir(G.pred.yaw, G.pred.pitch);
  const vm = !G.thirdPerson && renderer.muzzleWorld();
  const n = w.pellets || 1;
  for (let i = 0; i < n; i++) {
    let dir = aim;
    if (w.spread) dir = PJ.applySpread(aim, w.spread, seq, 1 + i);
    const vel = PJ.launchVelocity(w.id, dir, [G.pred.vx, G.pred.vy, G.pred.vz]);
    const key = 'L' + seq + ':' + i;
    const p = PJ.makeProjectile(key, w.id, G.you, G.team, origin, vel);
    p.local = true;
    p.seq = seq;
    p.mesh = getProjMesh(w.id, G.team);
    p.mesh.position.set(origin[0], origin[1], origin[2]);
    // the visible start point is the viewmodel muzzle; blend toward the true path over a few frames
    if (vm) p.visOff = new THREE.Vector3(vm.x - origin[0], vm.y - origin[1], vm.z - origin[2]);
    G.projectiles.set(key, p);
  }
  audio.play(`fire-${w.id}`);
  const flashAt = vm || new THREE.Vector3(...origin);
  const light = w.id === 'rotary' || w.id === 'flamer';
  fx.muzzleFlash(flashAt, w.color, light ? 0.35 : w.id === 'sunhammer' ? 1.6 : 0.7);
  G.recoil = light ? 0.3 : w.id === 'mortar' || w.id === 'hailstorm' || w.id === 'sunhammer' || w.id === 'scatter' ? 1.4 : 1;
  if (w.id === 'mortar' || w.id === 'hailstorm' || w.id === 'sunhammer') fx.shake = Math.min(1, fx.shake + 0.25);
}

/** World position for a homing / sticky key ('p:id', 'v:id', 'f:projId'). */
function keyPos(key) {
  if (!key) return null;
  const id = key.slice(2);
  if (key[0] === 'p') {
    if (id === G.you) return G.alive ? [G.pred.x, G.pred.y + ARMORS[G.armor].height * 0.5, G.pred.z] : null;
    const e = G.players.get(id);
    if (!e || !e.alive || !e.state) return null;
    return [e.state.x, e.state.y + ARMORS[ARMOR_IDS[e.state.armorIdx]].height * 0.5, e.state.z];
  }
  if (key[0] === 'v') {
    const v = G.vehicles.get(+id);
    return v && v.state ? [v.state.x, v.state.y, v.state.z] : null;
  }
  if (key[0] === 'f') {
    const f = G.projectiles.get(+id);
    return f ? [f.x, f.y, f.z] : null;
  }
  return null;
}

function stepProjectiles() {
  for (const [key, p] of G.projectiles) {
    if (p.exploded) {
      p.waitT = (p.waitT || 0) + DT;
      if (p.waitT > 1) G.projectiles.delete(key);
      continue;
    }
    if (p.homeKey) p.home = keyPos(p.homeKey);
    if (p.stuckTo) {
      const at = keyPos(p.stuckTo);
      if (at) {
        p.x = at[0] + p.off[0];
        p.y = at[1] + p.off[1];
        p.z = at[2] + p.off[2];
      }
    }
    const res = PJ.stepProjectile(p, G.world, DT);
    if (p.visOff) {
      p.visOff.multiplyScalar(0.8);
      if (p.visOff.lengthSq() < 0.0001) p.visOff = null;
    }
    if (res && res.explode) {
      if (p.w.kind === 'proj' && !p.w.homing) {
        // impact against terrain/structures: show it now; the server event is de-duplicated
        p.exploded = true;
        explosionAt(res.point[0], res.point[1], res.point[2], p.wid, false);
        releaseProjMesh(p);
      } else {
        // fused grenades/shells: wait for the server's detonation, but don't wait forever
        p.resting = true;
        p.vx = p.vy = p.vz = 0;
        p.fuseWait = (p.fuseWait || 0) + DT;
        if (p.fuseWait > 0.6) {
          p.exploded = true;
          explosionAt(p.x, p.y, p.z, p.wid, false);
          releaseProjMesh(p);
        }
      }
    } else if (res && res.expire) {
      releaseProjMesh(p);
      G.projectiles.delete(key);
    } else if (p.bounced && p.local) {
      audio.play(p.wid === 'blaster' ? 'ricochet' : 'bounce', [p.x, p.y, p.z]);
    }
  }
}

// ------------------------------------------------------------------ camera
const tmpV = new THREE.Vector3();
function updateCamera(dt, alpha, time) {
  const p = G.pred;
  let eye = G.alive && G.myVeh ? vehicleEye() : null;
  if (eye) {
    camera.rotation.set(input.pitch, input.yaw, 0);
  } else if (G.alive) {
    const x = G.predPrev.x + (p.x - G.predPrev.x) * alpha + G.smooth.x;
    const y = G.predPrev.y + (p.y - G.predPrev.y) * alpha + G.smooth.y;
    const z = G.predPrev.z + (p.z - G.predPrev.z) * alpha + G.smooth.z;
    G.smooth.multiplyScalar(Math.max(0, 1 - dt * 10));
    G.renderPos = new THREE.Vector3(x, y, z);
    eye = new THREE.Vector3(x, y + ARMORS[G.armor].eye, z);
    // view bob while running
    const hs = Math.hypot(p.vx, p.vz);
    if (p.onGround && !p.skiing && hs > 1 && settings.viewBob) {
      G.stepPhase += dt * hs * 0.9;
      eye.y += Math.abs(Math.sin(G.stepPhase)) * 0.05;
      if (Math.sin(G.stepPhase) * Math.sin(G.stepPhase - dt * hs * 0.9) < 0) audio.play('step', null, Math.min(1, hs / 8));
    }
    camera.rotation.set(input.pitch, input.yaw, 0);
    if (G.thirdPerson) {
      const back = physics.aimDir(input.yaw, input.pitch);
      const dist = 4.5 + ARMORS[G.armor].height * 0.5;
      const target = new THREE.Vector3(eye.x - back[0] * dist, eye.y - back[1] * dist + 0.7, eye.z - back[2] * dist);
      const hit = G.world.raycast(eye.x, eye.y, eye.z, target.x, target.y, target.z, 0.3);
      if (hit) target.lerpVectors(eye, target, Math.max(0, hit.t - 0.08));
      eye = target;
    }
  } else {
    // death / spectator camera: drift above where we fell
    const base = G.deathPos || new THREE.Vector3(0, 100, 0);
    const t = time - G.deathTime;
    const a = t * 0.15;
    eye = new THREE.Vector3(base.x + Math.sin(a) * 9, base.y + 4 + Math.min(8, t * 1.5), base.z + Math.cos(a) * 9);
    const gh = G.world ? G.world.heightAt(eye.x, eye.z) + 1.5 : 0;
    if (eye.y < gh) eye.y = gh;
    camera.position.copy(eye);
    camera.lookAt(base);
    camera.rotation.order = 'YXZ';
  }
  if (G.alive) camera.position.copy(eye);
  // shake
  if (fx.shake > 0) {
    const s = fx.shake * 0.25;
    camera.position.x += (Math.random() - 0.5) * s;
    camera.position.y += (Math.random() - 0.5) * s;
    camera.rotation.z = (Math.random() - 0.5) * s * 0.05;
  } else camera.rotation.z = 0;
  // speed widens the field of view slightly
  const speed = G.alive ? Math.hypot(p.vx, p.vy, p.vz) : 0;
  const fov = settings.fov + Math.min(14, Math.max(0, speed - 25) * 0.15);
  if (Math.abs(camera.fov - fov) > 0.05) {
    camera.fov += (fov - camera.fov) * Math.min(1, dt * 4);
    camera.updateProjectionMatrix();
  }
  // shadow camera follows the player
  if (renderer.sun) {
    const c = G.renderPos || camera.position;
    renderer.sun.position.set(c.x + renderer.sunDir.x * 300, c.y + renderer.sunDir.y * 300, c.z + renderer.sunDir.z * 300);
    renderer.sun.target.position.set(c.x, c.y, c.z);
  }
}

/** Camera position while seated in a vehicle (null if the vehicle isn't known yet). */
function vehicleEye() {
  const v = G.vehicles.get(G.myVeh[0]);
  if (!v || !v.state) return null;
  const def = VEHICLES[v.kind];
  const seatIdx = G.myVeh[1];
  const seat = def.seats[seatIdx] || {};
  const sp = VEH.SEATS[v.kind][seatIdx] || [0, 0, 0];
  const st = v.state;
  const seatW = VEH.localToWorld(st, sp[0], sp[1], sp[2]);
  G.renderPos = new THREE.Vector3(seatW[0], seatW[1] - ARMORS[G.armor].height * 0.45, seatW[2]);
  if (seat.free) return new THREE.Vector3(seatW[0], seatW[1] + 0.55, seatW[2]);
  if (seat.bombsight) {
    const b = VEH.localToWorld({ ...st, pitch: 0, roll: 0 }, 0, -def.height * 0.5 - 0.6, 0.6);
    return new THREE.Vector3(b[0], b[1], b[2]);
  }
  const view = seat.view || [0, 3, 10];
  const base = new THREE.Vector3(st.x, st.y + view[1], st.z);
  const back = physics.aimDir(input.yaw, input.pitch);
  const target = new THREE.Vector3(base.x - back[0] * view[2], base.y - back[1] * view[2], base.z - back[2] * view[2]);
  const hit = G.world.raycast(base.x, base.y, base.z, target.x, target.y, target.z, 0.4);
  if (hit) target.lerpVectors(base, target, Math.max(0.1, hit.t - 0.05));
  const gh = G.world.heightAt(target.x, target.z) + 0.8;
  if (target.y < gh) target.y = gh;
  return target;
}

// ------------------------------------------------------------------ frame
let last = performance.now();
let acc = 0;
let fpsFrames = 0;
let fpsT = 0;
let lastSend = 0;

function frame(nowMs) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (nowMs - last) / 1000);
  last = nowMs;
  const time = nowMs / 1000;
  fpsFrames++;
  fpsT += dt;
  if (fpsT >= 1) {
    G.fps = fpsFrames;
    G.kbps = Math.round(G.bytes / 1024 / fpsT);
    G.bytes = 0;
    fpsFrames = 0;
    fpsT = 0;
  }
  if (!G.world) {
    renderer.render(false);
    return;
  }

  // weapon wheel
  const wheel = input.takeWheel();
  if (wheel && G.weapons && G.weapons.length && canControl()) {
    selectWeapon((G.weaponIdx + wheel + G.weapons.length) % G.weapons.length);
  }

  acc += dt;
  let steps = 0;
  while (acc >= DT && steps < 8) {
    acc -= DT;
    tickLocal();
    steps++;
  }
  if (steps >= 8) acc = 0;
  if (G.outbox.length && (nowMs - lastSend > 15 || G.outbox.length > 4)) {
    send({ type: 'rt-in', c: G.outbox });
    G.outbox = [];
    lastSend = nowMs;
  }

  const alpha = acc / DT;
  updateVehicleViews(dt, time, performance.now() / 1000 + (G.clockOffset || 0) - INTERP_DELAY, alpha);
  updateCamera(dt, alpha, time);
  updateDomesAndFields(dt, time);
  updateWorldViews(dt, time);
  updateHud(dt, time);
  updateAudio(dt);
  fx.setScale(renderer.pxScale);
  fx.update(dt, camera.position, time);
  renderer.animateStructures(time, dt, fx);
  if (renderer.skyMat) renderer.skyMat.uniforms.time.value = time;

  // viewmodel
  const seatFree = G.myVeh && G.vehicles.get(G.myVeh[0]) && (VEHICLES[G.vehicles.get(G.myVeh[0]).kind].seats[G.myVeh[1]] || {}).free;
  const showVm = G.alive && !G.thirdPerson && G.me && (!G.myVeh || seatFree);
  if (showVm) {
    renderer.setViewWeapon(G.me.weapons[G.weaponIdx]);
    G.recoil = Math.max(0, G.recoil - dt * 6);
    const hs = Math.hypot(G.pred.vx, G.pred.vz);
    renderer.updateViewModel(dt, {
      time: time * Math.min(1.6, 0.6 + hs / 12),
      bob: G.pred.onGround && !G.pred.skiing && settings.viewBob ? Math.min(1, hs / 8) : 0,
      recoil: G.recoil,
      spin: G.localSpin > 0 ? G.localSpin * 3 : 0,
      swayX: Math.max(-0.04, Math.min(0.04, -(G.pred.vx * Math.cos(input.yaw) - G.pred.vz * Math.sin(input.yaw)) * 0.0015)),
      swayY: Math.max(-0.05, Math.min(0.05, -G.pred.vy * 0.0012)),
    });
  }
  renderer.render(showVm);
}

function updateWorldViews(dt, time) {
  const now = performance.now() / 1000;
  const renderT = now + (G.clockOffset || 0) - INTERP_DELAY;
  const carrierPos = [null, null];

  for (const [id, e] of G.players) {
    if (!e.alive) continue;
    const st = sampleRemote(e, renderT);
    if (!st) continue;
    e.state = st;
    if (!e.view || e.view.armorId !== ARMOR_IDS[st.armorIdx] || e.view.team !== st.team) {
      removePlayerView(e);
      e.view = makePlayerView(st.armorIdx, st.team);
    }
    if (st.veh) {
      // seated in a vehicle: the hull stands in for the body
      e.view.root.visible = false;
      audio.remoteJet(id, [st.x, st.y + 1, st.z], false);
      continue;
    }
    e.view.root.visible = true;
    setViewWeapon(e.view, WEAPON_ORDER[st.weaponIdx] || 'ripper');
    animateView(e.view, st, dt, time);
    applyStatusLook(e.view, st.flags, st.team === G.team, time, st);
    if (st.flag) {
      const w = new THREE.Vector3();
      e.view.parts.flagMount.getWorldPosition(w);
      carrierPos[G.flags.findIndex((f) => f[4] === id)] = { x: w.x, y: w.y - 1.2, z: w.z, yaw: st.yaw };
    }
    if (st.firing && e.view.gunModel && Math.random() < 0.5) {
      const w = new THREE.Vector3();
      e.view.gunModel.muzzle.getWorldPosition(w);
      const def = WEAPONS[WEAPON_ORDER[st.weaponIdx]];
      if (def && def.id === 'rotary') fx.muzzleFlash(w, def.color, 0.35);
    }
    if (st.repairing && Array.isArray(st.repairPos)) {
      const w = new THREE.Vector3();
      e.view.gunModel.muzzle.getWorldPosition(w);
      if (WEAPON_ORDER[st.weaponIdx] === 'siphon') fx.stream(w, new THREE.Vector3(...st.repairPos));
      else repairBeam(w, new THREE.Vector3(...st.repairPos));
    }
    audio.remoteJet(id, [st.x, st.y + 1, st.z], st.jet && camera.position.distanceTo(e.view.root.position) < 300);
  }

  // our own body (third person) and carried flag
  if (G.alive && G.renderPos && G.myVeh) {
    if (G.ownView) G.ownView.root.visible = false;
  } else if (G.alive && G.renderPos) {
    if (G.thirdPerson) {
      if (!G.ownView || G.ownView.armorId !== G.armor || G.ownView.team !== G.team) {
        if (G.ownView) removePlayerView(G.ownView);
        G.ownView = makePlayerView(ARMOR_IDS.indexOf(G.armor), G.team);
      }
      G.ownView.root.visible = true;
      setViewWeapon(G.ownView, G.me.weapons[G.weaponIdx]);
      animateView(G.ownView, {
        x: G.renderPos.x, y: G.renderPos.y, z: G.renderPos.z,
        vx: G.pred.vx, vy: G.pred.vy, vz: G.pred.vz, yaw: input.yaw, pitch: input.pitch,
        jet: G.pred.jetting, ski: G.pred.skiing, ground: G.pred.onGround, inv: !!G.me.inv, hp: G.me.hp / ARMORS[G.armor].health, spin: G.localSpin > 0,
      }, dt, time);
      applyStatusLook(G.ownView, G.me.fl || 0, true, time, { x: G.renderPos.x, y: G.renderPos.y, z: G.renderPos.z });
    } else {
      if (G.ownView) G.ownView.root.visible = false;
      // first-person jet exhaust below us
      if (G.pred.jetting) {
        const back = new THREE.Vector3(Math.sin(input.yaw), 0, Math.cos(input.yaw)).multiplyScalar(0.45);
        fx.jet(new THREE.Vector3(G.renderPos.x + back.x, G.renderPos.y + 0.9, G.renderPos.z + back.z), new THREE.Vector3(G.pred.vx, G.pred.vy, G.pred.vz), 0.8);
      }
      if (G.pred.skiing && G.pred.onGround && Math.hypot(G.pred.vx, G.pred.vz) > 6) {
        fx.skiSpray(G.renderPos, new THREE.Vector3(G.pred.vx, G.pred.vy, G.pred.vz), G.palette.spray);
      }
    }
    const myFlag = G.flags.findIndex((f) => f[0] === 1 && f[4] === G.you);
    if (myFlag >= 0) {
      if (G.thirdPerson && G.ownView) {
        const w = new THREE.Vector3();
        G.ownView.parts.flagMount.getWorldPosition(w);
        carrierPos[myFlag] = { x: w.x, y: w.y - 1.2, z: w.z, yaw: input.yaw };
      } else {
        carrierPos[myFlag] = { x: G.renderPos.x, y: G.renderPos.y - 50, z: G.renderPos.z, yaw: input.yaw };
      }
    }
    // our own siphon stream: aim at the enemy the server would pick
    if (G.me && G.me.weapons[G.weaponIdx] === 'siphon' && (currentButtons() & BTN.FIRE)) {
      const t = siphonTarget();
      if (t) fx.stream(renderer.muzzleWorld() || camera.position.clone(), t);
    }
    // our own mender beam
    if (G.me && G.me.weapons[G.weaponIdx] === 'mender' && (currentButtons() & BTN.FIRE) && G.pred.energy > 1) {
      const a = renderer.muzzleWorld() || camera.position.clone();
      const d = physics.aimDir(input.yaw, input.pitch);
      const e = physics.eyePos(G.pred, G.armor);
      const end = [e[0] + d[0] * 9, e[1] + d[1] * 9, e[2] + d[2] * 9];
      const hit = G.world.raycast(e[0], e[1], e[2], end[0], end[1], end[2], 0);
      const t = hit ? hit.t : 1;
      repairBeam(a, new THREE.Vector3(e[0] + d[0] * 9 * t, e[1] + d[1] * 9 * t, e[2] + d[2] * 9 * t));
    }
  } else if (G.ownView) G.ownView.root.visible = false;

  renderer.updateFlags(G.flags, time, carrierPos);

  // projectile visuals
  for (const [, p] of G.projectiles) {
    if (!p.mesh) continue;
    const m = p.mesh;
    const ox = p.visOff ? p.visOff.x : 0;
    const oy = p.visOff ? p.visOff.y : 0;
    const oz = p.visOff ? p.visOff.z : 0;
    m.position.set(p.x + ox, p.y + oy, p.z + oz);
    if (m.userData.stretch) {
      tmpV.set(p.x + p.vx, p.y + p.vy, p.z + p.vz);
      m.lookAt(tmpV);
    }
    if (m.userData.spin) m.userData.spin.rotation.y += dt * 30;
    if (m.userData.blink) m.userData.blink.visible = Math.sin(time * (p.wid === 'mine' ? 6 : 14)) > 0;
    if (!p.resting) fx.trail(p.wid, m.position.x, m.position.y, m.position.z);
  }
}

/** Cloak, burn, static and shield looks on a player model. */
function applyStatusLook(v, flags, mate, time, st) {
  const cloaked = !!(flags & SF.CLOAK);
  if (cloaked !== !!v.cloaked) {
    v.cloaked = cloaked;
    v.root.traverse((o) => {
      if (!o.isMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m.userData.baseOpacity == null) {
          m.userData.baseOpacity = m.opacity;
          m.userData.baseTransparent = m.transparent;
        }
        m.transparent = cloaked || m.userData.baseTransparent;
        m.opacity = cloaked ? (mate ? 0.3 : 0.05) : m.userData.baseOpacity;
        m.depthWrite = !cloaked;
        m.needsUpdate = true;
      }
      o.castShadow = !cloaked;
    });
  }
  if (cloaked && !mate && Math.random() < 0.05) fx.glow.emit(st.x + (Math.random() - 0.5) * 0.6, st.y + Math.random() * 1.8, st.z + (Math.random() - 0.5) * 0.6, 0, 0.3, 0, 0.3, 0.2, 0.05, 0.4, new THREE.Color(0xc8a0ff));
  if (flags & SF.BURN) fx.burn(st.x, st.y, st.z);
  if (flags & SF.EMP) fx.crackle(st.x, st.y, st.z);
  if (v.mats) {
    if (flags & SF.SHIELD) v.mats.accent.emissiveIntensity = 1.2 + Math.sin(time * 10) * 0.4;
    else if (flags & SF.OVERDRIVE) v.mats.accent.emissiveIntensity = 1.6 + Math.sin(time * 16) * 0.8;
    else if (flags & SF.ANCHOR) v.mats.accent.emissiveIntensity = 1.0;
  }
  if (flags & SF.ANCHOR && Math.random() < 0.1) fx.dust(new THREE.Vector3(st.x, st.y, st.z), G.palette.spray, 1);
}

/** The enemy our siphon would latch onto (mirror of the server's cone test). */
function siphonTarget() {
  const eye = physics.eyePos(G.pred, G.armor);
  const dir = physics.aimDir(input.yaw, input.pitch);
  let best = null;
  let bestDot = 0.93;
  for (const [, e] of G.players) {
    if (!e.alive || !e.state || e.state.team === G.team || e.state.veh) continue;
    const h = ARMORS[ARMOR_IDS[e.state.armorIdx]].height;
    const c = [e.state.x, e.state.y + h * 0.5, e.state.z];
    const dx = c[0] - eye[0], dy = c[1] - eye[1], dz = c[2] - eye[2];
    const d = Math.hypot(dx, dy, dz);
    if (d > WEAPONS.siphon.range || d < 0.01) continue;
    const dot = (dx * dir[0] + dy * dir[1] + dz * dir[2]) / d;
    if (dot > bestDot && G.world.lineOfSight(eye[0], eye[1], eye[2], c[0], c[1], c[2])) {
      bestDot = dot;
      best = new THREE.Vector3(...c);
    }
  }
  return best;
}

let repairBeams = [];
function repairBeam(a, b) {
  // drawn with particles each frame (cheap and looks like a stream)
  const c = new THREE.Color(0x6aff9c);
  const d = new THREE.Vector3().subVectors(b, a);
  const n = Math.max(3, Math.floor(d.length() * 2));
  for (let i = 0; i < n * fx.mul; i++) {
    const k = Math.random();
    fx.glow.emit(a.x + d.x * k, a.y + d.y * k + Math.sin(k * 20 + performance.now() / 60) * 0.05, a.z + d.z * k, 0, 0, 0, 0.08, 0.18, 0.05, 0.8, c);
  }
}

// ------------------------------------------------------------------ HUD per frame
function updateHud(dt, time) {
  const me = G.me;
  if (!me) return;
  const energyMax = ARMORS[G.armor].energy;
  const vit = { hp: me.hp, e: G.alive ? G.pred.energy : 0, alive: G.alive };
  const speed = G.alive ? Math.hypot(G.pred.vx, G.pred.vy, G.pred.vz) : 0;
  hud.updateVitals(vit, G.armor, me.pack, speed, energyMax);
  hud.updateWeapons({ ...me, wi: G.weaponIdx });
  hud.updateAbility(me.ab);
  const myV = G.myVeh ? G.vehicles.get(G.myVeh[0]) : null;
  hud.updateVehicle(myV && myV.state ? { hp: myV.state.hp, e: G.vpred && G.myVeh[1] === 0 ? G.vpred.energy / VEHICLES[myV.kind].energy : null } : null);
  G.lockT = Math.max(0, G.lockT - dt);
  hud.updateStatus(G.alive ? me.fl || 0 : 0, G.lockT);
  hud.prompt(promptText());
  hud.updateScore(G.score, G.timeLeft, G.matchState, G.stateTime);
  hud.updateFlags(G.flags, G.team, nameOf);
  hud.updateCenterWidgets(me, dt, { fps: G.fps, ping: G.rosterById.get(G.you) ? G.rosterById.get(G.you).ping : 0, kbps: G.kbps });

  // warmup countdown
  if (G.matchState === 'warmup') {
    const left = Math.ceil(6 - G.stateTime);
    if (left !== G.lastWarmCount && left > 0 && left <= 5) {
      G.lastWarmCount = left;
      hud.big(`Match begins in ${left}`, '#fff', 1.1);
      audio.play('countdown');
    }
  } else G.lastWarmCount = -1;

  // death screen
  if (!G.alive && G.playing && G.matchState !== 'ended') {
    hud.deathScreen(true, G.lastKiller, G.lastCause, me.respawnIn || 0);
  } else hud.deathScreen(false);

  // end screen
  if (G.endInfo) {
    const secs = G.endInfo.until - performance.now() / 1000;
    const mvp = G.rosterById.get(G.endInfo.mvpId);
    hud.endScreen(true, { winner: G.endInfo.winner, mvp, nextName: G.endInfo.nextName, secs: Math.max(0, secs), roster: G.roster, score: G.score });
  }

  // compass markers
  const pos = G.alive && G.renderPos ? G.renderPos : camera.position;
  const markers = [];
  const bearingTo = (x, z) => Math.atan2(x - pos.x, -(z - pos.z));
  G.flags.forEach((f, i) => {
    markers.push({ bearing: bearingTo(f[1], f[3]), color: TEAMS[i].css });
  });
  hud.drawCompass(input.yaw, markers);

  // radar
  const blips = [];
  for (const [, e] of G.players) {
    if (!e.alive || !e.state) continue;
    const st = e.state;
    const mate = st.team === G.team;
    if (!mate && !st.sensed) continue;
    blips.push({ x: st.x, z: st.z, color: mate ? '#8dffb0' : '#ff5050', shape: st.flag ? 'tri' : 'dot', size: 3, dy: Math.abs(st.y - pos.y) > 15 ? Math.sign(st.y - pos.y) : 0 });
  }
  for (const [, v] of G.vehicles) {
    if (!v.state) continue;
    const mate = v.state.team === G.team;
    blips.push({ x: v.state.x, z: v.state.z, color: mate ? '#8dffb0' : '#ff5050', shape: 'square', size: 4 });
  }
  for (const s of G.structures) {
    const snap = G.structSnap.find((r) => r[0] === s.id);
    const alive = !snap || snap[2];
    if (s.deployable && s.team === G.team) {
      blips.push({ x: s.pos[0], z: s.pos[2], color: 'rgba(141,240,168,.55)', shape: 'dot', size: 2 });
    } else if (s.type === 'generator' || s.type === 'turret' || s.type === 'vbay') {
      blips.push({ x: s.pos[0], z: s.pos[2], color: alive ? (s.team === 0 ? 'rgba(255,122,58,.6)' : 'rgba(76,195,255,.6)') : 'rgba(120,120,120,.5)', shape: 'square' });
    }
  }
  G.flags.forEach((f, i) => blips.push({ x: f[1], z: f[3], color: TEAMS[i].css, shape: 'flag', edge: true }));
  hud.drawRadar(pos, input.yaw, blips);

  // big map
  if (hud.isOpen('bigmap') && G.bigMapImage) {
    const mapBlips = blips.map((b) => ({ ...b, size: 5 }));
    for (const b of G.world.meta.bases) mapBlips.push({ x: b.x, z: b.z, color: TEAMS[b.team].css, shape: 'square', label: `${TEAMS[b.team].short} base` });
    hud.drawBigMap(G.world, G.bigMapImage, mapBlips, { x: pos.x, z: pos.z, yaw: input.yaw });
  }

  // in-world markers
  const W = window.innerWidth;
  const H = window.innerHeight;
  const ov = [];
  const project = (x, y, z) => {
    tmpV.set(x, y, z).project(camera);
    const behind = tmpV.z > 1;
    return { x: (tmpV.x * 0.5 + 0.5) * W, y: (-tmpV.y * 0.5 + 0.5) * H, behind };
  };
  G.flags.forEach((f, i) => {
    if (f[0] === 1 && f[4] === G.you) return;
    const sp = project(f[1], f[2] + 3.2, f[3]);
    if (sp.behind) return;
    const d = Math.hypot(f[1] - pos.x, f[2] - pos.y, f[3] - pos.z);
    const label = i === G.team ? 'OUR FLAG' : 'ENEMY FLAG';
    const state = f[0] === 1 ? 'TAKEN' : f[0] === 2 ? `DROPPED ${f[5]}s` : '';
    ov.push({ kind: 'flag', x: Math.max(20, Math.min(W - 20, sp.x)), y: Math.max(30, Math.min(H - 30, sp.y)), label, sub: `${Math.round(d)}m ${state}`, color: TEAMS[i].css });
  });
  for (const [, e] of G.players) {
    if (!e.alive || !e.state || !e.view) continue;
    const st = e.state;
    const h = ARMORS[ARMOR_IDS[st.armorIdx]].height;
    const d = camera.position.distanceTo(tmpV.set(st.x, st.y, st.z));
    const sp = project(st.x, st.y + h + 0.5, st.z);
    if (sp.behind) continue;
    const mate = st.team === G.team;
    const name = nameOf(e.id);
    if (mate) {
      if (d > 400) continue;
      ov.push({ kind: 'name', x: sp.x, y: sp.y, label: name, color: '#8dffb0', hp: d < 120 ? st.hp : null, alpha: d > 250 ? 0.6 : 1, flag: st.flag, flagColor: TEAMS[1 - G.team].css });
    } else {
      const near = Math.hypot(sp.x - W / 2, sp.y - H / 2) < 60 + 3000 / Math.max(10, d);
      if (st.flag || (near && d < 350 && G.world.lineOfSight(camera.position.x, camera.position.y, camera.position.z, st.x, st.y + h * 0.6, st.z))) {
        ov.push({ kind: 'name', x: sp.x, y: sp.y, label: name, color: '#ff6a6a', hp: d < 160 ? st.hp : null, flag: st.flag, flagColor: TEAMS[G.team].css });
      }
    }
  }
  for (const s of G.structures) {
    const d = Math.hypot(s.pos[0] - pos.x, s.pos[1] - pos.y, s.pos[2] - pos.z);
    if (d > 45) continue;
    const snap = G.structSnap.find((r) => r[0] === s.id);
    if (!snap) continue;
    const dd = DEPLOYABLES[s.type];
    const up = s.type === 'sensor' ? 5.8 : s.type === 'generator' ? 3.8 : s.wall ? s.wall.max[1] - s.pos[1] + 0.6 : dd && dd.size ? dd.size[1] + 0.8 : 2.8;
    const sp = project(s.pos[0], s.pos[1] + up, s.pos[2]);
    if (sp.behind || Math.hypot(sp.x - W / 2, sp.y - H / 2) > 220) continue;
    const def = defs.STRUCTURES[s.type] || dd;
    const label = `${def ? def.name : s.type}${snap[2] ? (snap[3] ? '' : s.deployable ? ' (scrambled)' : ' (no power)') : ' (destroyed)'}`;
    ov.push({ kind: 'struct', x: sp.x, y: sp.y, label, hp: snap[1], color: s.team === G.team ? '#8dffb0' : '#ff8a8a' });
  }
  for (const [, v] of G.vehicles) {
    if (!v.state || (G.myVeh && G.myVeh[0] === v.id)) continue;
    const st = v.state;
    const d = camera.position.distanceTo(tmpV.set(st.x, st.y, st.z));
    if (d > 450) continue;
    const sp = project(st.x, st.y + VEHICLES[v.kind].height + 0.8, st.z);
    if (sp.behind) continue;
    const mate = st.team === G.team;
    const crew = st.seats.filter(Boolean).length;
    ov.push({ kind: 'name', x: sp.x, y: sp.y, label: `${VEHICLES[v.kind].name}${crew ? '' : ' (empty)'}`, color: mate ? '#8dffb0' : '#ff6a6a', hp: d < 200 ? st.hp : null, alpha: d > 300 ? 0.6 : 1 });
  }
  hud.drawOverlay(ov, dt);

  // warnings
  if (G.alive && G.pred.energy < energyMax * 0.1 && (currentButtons() & BTN.JET)) audio.play('lowenergy');
  if (G.alive && me.hp < ARMORS[G.armor].health * 0.25) audio.play('heartbeat');
}

function updateAudio() {
  if (!audio.ctx) return;
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  audio.setListener(camera.position, fwd, up);
  const p = G.pred;
  const alive = G.alive && G.playing;
  const sp = alive ? Math.hypot(p.vx, p.vy, p.vz) : 0;
  audio.setLoop('jet', alive && p.jetting ? 0.5 : 0, 700 + sp * 6, 0.8 + sp * 0.004);
  audio.setLoop('jetHiss', alive && p.jetting ? 0.18 : 0, 2200 + sp * 10);
  audio.setLoop('ski', alive && p.skiing && p.onGround ? Math.min(0.45, sp / 70) : 0, 2500 + sp * 30);
  audio.setLoop('wind', alive ? Math.min(0.55, Math.max(0, sp - 12) / 100) : 0, 250 + sp * 14);
  audio.setLoop('spin', alive && G.localSpin > 0 ? 0.08 : 0, 60 + G.localSpin * 400);
  const mending = alive && G.me && G.me.weapons[G.weaponIdx] === 'mender' && (currentButtons() & BTN.FIRE);
  audio.setLoop('repair', mending ? 0.06 : 0, 520 + Math.sin(performance.now() / 90) * 60);
  audio.setLoop('ambient', G.playing ? 0.06 : 0, 220);
  const v = alive && G.myVeh ? G.vehicles.get(G.myVeh[0]) : null;
  const vs = v && v.state ? Math.hypot(v.state.vx, v.state.vy, v.state.vz) : 0;
  const boosting = v && v.state && v.state.flags & 1;
  audio.setLoop('engine', v ? 0.09 : 0, 45 + vs * 1.6);
  audio.setLoop('engineHiss', v ? (boosting ? 0.22 : 0.06) : 0, 800 + vs * 20);
  audio.setLoop('burn', alive && G.me && G.me.fl & SF.BURN ? 0.25 : 0, 700);
  const siphoning = alive && !G.myVeh && G.me && G.me.weapons[G.weaponIdx] === 'siphon' && (currentButtons() & BTN.FIRE);
  audio.setLoop('stream', siphoning ? 0.06 : 0, 300 + Math.sin(performance.now() / 70) * 40);
}

function promptText() {
  if (!G.playing || !G.me) return '';
  if (!G.alive) {
    const rally = G.structures.some((s) => s.type === 'rally' && s.team === G.team);
    return rally && G.matchState !== 'ended' ? 'Right-click to spawn at your rally beacon' : '';
  }
  if (G.myVeh) return 'E — leave vehicle';
  const p = G.pred;
  let best = null;
  let bd = Infinity;
  for (const [, v] of G.vehicles) {
    if (!v.state) continue;
    const def = VEHICLES[v.kind];
    const d = Math.hypot(v.state.x - p.x, v.state.y - (p.y + 1), v.state.z - p.z);
    if (d > def.radius + 3.5 || d >= bd) continue;
    if (v.state.team !== G.team && v.state.seats.some(Boolean)) continue;
    best = v;
    bd = d;
  }
  if (best) return `E — board ${VEHICLES[best.kind].name}${best.state.team !== G.team ? ' (hijack)' : ''}`;
  for (const s of G.structures) {
    if (s.type === 'vbay' && s.team === G.team && Math.hypot(s.pos[0] - p.x, s.pos[1] - p.y, s.pos[2] - p.z) < 4.5) return 'E — vehicle bay terminal';
  }
  return '';
}

// ------------------------------------------------------------------ weapons / keys
function selectWeapon(i) {
  if (!G.weapons || i < 0 || i >= G.weapons.length || i === G.weaponIdx) return;
  G.lastWeaponIdx = G.weaponIdx;
  G.weaponIdx = i;
  G.localCd = Math.max(G.localCd, 0.3);
  G.localSpin = 0;
  audio.play('switch');
}

function closeOverlays() {
  let closed = false;
  for (const id of ['loadout', 'help', 'bigmap', 'menu', 'vbay']) {
    if (hud.isOpen(id)) {
      hud.show(id, false);
      closed = true;
    }
  }
  if (hud.qcState) {
    hud.qcClose();
    closed = true;
  }
  return closed;
}

function openMenu() {
  hud.buildMenu({ isHost: G.isHost }, {
    setting(k, v) {
      settings[k] = v;
      saveSettings(settings);
      if (k === 'volume') audio.setVolume(v);
      if (k === 'fov') renderer.setFov(v);
      if (k === 'crosshair') {
        hud.xhFor = null;
        hud.setCrosshair(G.me ? G.me.weapons[G.weaponIdx] : 'ripper');
      }
    },
    action(a) {
      if (a === 'loadout') {
        hud.show('menu', false);
        openLoadout();
      } else if (a === 'team') {
        send({ type: 'rt-team' });
        hud.show('menu', false);
      } else if (a === 'help') {
        hud.show('menu', false);
        hud.show('help', true);
      } else if (a === 'suicide') {
        send({ type: 'rt-suicide' });
        hud.show('menu', false);
      } else if (a === 'lobby') {
        if (confirm('End the match for everyone and return to the lobby?')) send({ type: 'rt-lobby' });
      } else if (a === 'leave') {
        if (confirm('Leave the game?')) {
          sessionStorage.removeItem(SESSION_KEY);
          send({ type: 'leave' });
          setTimeout(() => (location.href = '/'), 150);
        }
      }
    },
  });
  hud.show('menu', true);
  input.releaseLock();
}

function openLoadout() {
  input.releaseLock();
  const current = G.loadout || loadSavedLoadout() || defs.DEFAULT_LOADOUTS.light;
  hud.openLoadout(current, (lo) => {
    G.loadout = lo;
    localStorage.setItem('rr:loadout', JSON.stringify(lo));
    send({ type: 'rt-loadout', loadout: lo });
  });
}

function showScoreboard(on) {
  const m = Math.floor(G.timeLeft / 60);
  const s = Math.floor(G.timeLeft % 60);
  hud.scoreboard(on, G.roster, G.you, G.score, G.mapInfo ? G.mapInfo.name : '', `${m}:${String(s).padStart(2, '0')} remaining · first to ${G.config.scoreLimit}`);
}

input.on('key', (code) => {
  if (!G.welcomed) return;
  // quick chat menu captures letters
  if (hud.qcState) {
    G.qcConsumed.add(code);
    const id = hud.qcKey(code);
    if (id) send({ type: 'rt-qc', id });
    return;
  }
  switch (code) {
    case 'Escape':
      if (!closeOverlays()) openMenu();
      return;
    case 'F1':
      hud.show('help', !hud.isOpen('help'));
      if (hud.isOpen('help')) input.releaseLock();
      return;
    case 'Tab':
      G.scoreboardHeld = true;
      showScoreboard(true);
      return;
    case 'KeyI':
    case 'KeyL':
      if (hud.isOpen('loadout')) hud.show('loadout', false);
      else openLoadout();
      return;
    case 'KeyM':
      hud.show('bigmap', !hud.isOpen('bigmap'));
      return;
    default:
      break;
  }
  if (!canControl()) return;
  if (code.startsWith('Digit')) {
    const n = parseInt(code.slice(5), 10);
    if (n >= 1 && n <= 9) selectWeapon(n - 1);
    return;
  }
  switch (code) {
    case 'KeyZ':
      selectWeapon(G.lastWeaponIdx);
      break;
    case 'KeyV':
      hud.qcOpen();
      G.qcConsumed.add('KeyV');
      break;
    case 'KeyT':
      openChat(false);
      break;
    case 'KeyY':
    case 'KeyU':
      openChat(true);
      break;
    case 'KeyC':
      G.thirdPerson = !G.thirdPerson;
      settings.thirdPerson = G.thirdPerson;
      saveSettings(settings);
      break;
    case 'KeyK':
      send({ type: 'rt-suicide' });
      break;
    default:
      break;
  }
});

input.on('keyup', (code) => {
  G.qcConsumed.delete(code);
  if (code === 'Tab') {
    G.scoreboardHeld = false;
    showScoreboard(false);
  }
});

let chatTeam = false;
function openChat(team) {
  chatTeam = team;
  input.enabled = false;
  input.keys.clear();
  hud.openChat(team);
}
input.on('textkey', (e) => {
  if (!hud.isOpen('chatform')) {
    input.enabled = true;
    return;
  }
  if (e.code === 'Enter') {
    const text = document.getElementById('chatinput').value.trim();
    if (text) send({ type: 'rt-chat', text, team: chatTeam });
    hud.closeChat();
    input.enabled = true;
    e.preventDefault();
  } else if (e.code === 'Escape') {
    hud.closeChat();
    input.enabled = true;
    e.preventDefault();
  }
});
document.getElementById('chatform').addEventListener('submit', (e) => e.preventDefault());

input.on('click', (e) => {
  if (!G.welcomed) return;
  if (e.target && e.target.closest && e.target.closest('.panel, button, input, select')) return;
  if (hud.isOpen('loadout') || hud.isOpen('menu') || hud.isOpen('help') || hud.isOpen('vbay')) return;
  startPlaying();
});
document.getElementById('playbtn').addEventListener('click', startPlaying);
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => {
  b.closest('.screen').classList.add('hidden');
}));

function startPlaying() {
  audio.init();
  if (!G.playing) {
    G.playing = true;
    hud.show('clicktoplay', false);
    hud.show('hud', true);
    hud.big(G.mapInfo ? G.mapInfo.name : '', '#fff', 2.5);
    hud.chat(null, 'Press F1 for the field manual, I for loadout, V for quick chat. Q is your armor ability, R deploys, E boards vehicles.', false, false, true);
  }
  input.requestLock();
}

input.on('lock', (locked) => {
  if (!locked && G.playing && !hud.isOpen('chatform') && !hud.isOpen('loadout') && !hud.isOpen('help') && !hud.isOpen('bigmap') && !hud.isOpen('menu') && !hud.isOpen('vbay')) {
    openMenu();
  }
  if (locked) {
    hud.show('menu', false);
  }
});

// ------------------------------------------------------------------ map image
function buildMapImage(world, palette) {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const img = g.createImageData(S, S);
  let mn = Infinity;
  let mx = -Infinity;
  for (const h of world.heights) {
    mn = Math.min(mn, h);
    mx = Math.max(mx, h);
  }
  const light = [-0.5, 0.75, -0.4];
  const ll = Math.hypot(...light);
  const tint = { snow: [0.85, 0.9, 1], ash: [0.75, 0.5, 0.4], grass: [0.55, 0.8, 0.45], moor: [0.5, 0.55, 0.6] }[palette] || [0.8, 0.8, 0.8];
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const wx = (x / S) * world.size - world.half;
      const wz = (y / S) * world.size - world.half;
      const h = world.heightAt(wx, wz);
      const n = world.normalAt(wx, wz);
      const shade = Math.max(0.15, (n[0] * light[0] + n[1] * light[1] + n[2] * light[2]) / ll);
      const hn = (h - mn) / (mx - mn);
      const v = (0.35 + hn * 0.65) * shade;
      const i = (y * S + x) * 4;
      // contour lines every 20 m
      const contour = Math.abs((h / 20) % 1) < 0.06 ? 0.75 : 1;
      img.data[i] = Math.min(255, v * 255 * tint[0] * contour);
      img.data[i + 1] = Math.min(255, v * 255 * tint[1] * contour);
      img.data[i + 2] = Math.min(255, v * 255 * tint[2] * contour);
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  // buildings
  g.fillStyle = 'rgba(30,30,30,.8)';
  for (const b of world.boxes) {
    if (b.max[1] - b.min[1] < 0.5) continue;
    const x0 = ((b.min[0] + world.half) / world.size) * S;
    const z0 = ((b.min[2] + world.half) / world.size) * S;
    const x1 = ((b.max[0] + world.half) / world.size) * S;
    const z1 = ((b.max[2] + world.half) / world.size) * S;
    g.fillRect(x0, z0, Math.max(1, x1 - x0), Math.max(1, z1 - z0));
  }
  return c;
}

// debugging / automated testing hook
window.__rr = { G, input, hud, renderer, fx, send };

// ------------------------------------------------------------------ boot
connect();
requestAnimationFrame(frame);
