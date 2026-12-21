/**
 * Ridgerunners — shared game definitions.
 *
 * Loaded by the Node server (require) and by the browser (classic <script>,
 * exposed as window.RR.defs). Everything gameplay-relevant that both sides
 * must agree on lives here: tick rate, physics constants, armor classes,
 * weapons, packs and maps.
 *
 * Units: metres, seconds, kilograms. +Y is up.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else (root.RR = root.RR || {}).defs = mod;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TICK_RATE = 60;
  const DT = 1 / TICK_RATE;
  const SNAPSHOT_EVERY = 3; // ticks → 20 Hz snapshots

  const PHYS = {
    gravity: 20,
    airDrag: 0.00055, // quadratic drag coefficient (per metre)
    groundFriction: 9.0, // exponential friction when running on the ground
    skiFriction: 0.03, // tiny friction while skiing (keeps sliding near-lossless)
    stopSpeed: 2.0,
    airControl: 3.0, // m/s² lateral accel from WASD while airborne
    airControlMaxSpeed: 10,
    maxSpeed: 140, // hard safety cap
    walkableNormalY: 0.72, // steeper than this → cannot run up, you slide
    stepHeight: 0.55,
    groundSnap: 0.12,
    impactThreshold: 24, // m/s along the surface normal before impact damage
    impactDamagePerMs: 4.2, // hp per m/s over the threshold (scaled by armor)
    jetStartMin: 4, // energy needed to start a jet burst
    weaponEnergyFloor: 0,
  };

  /**
   * Armor classes. All numbers are tuned against each other; the feel of the
   * game is: light = fast and fragile capper, medium = all-rounder, heavy =
   * slow walking artillery.
   */
  const ARMORS = {
    light: {
      id: 'light',
      name: 'Skimmer',
      blurb: 'Fast, fragile, carries the flag. Only armor that can field the Lance rifle.',
      mass: 90,
      health: 80,
      energy: 60,
      energyRegen: 10.5,
      jetDrain: 22,
      jetAccel: 35,
      jetLateral: 0.85, // share of thrust that can be steered sideways
      jetMaxLateralSpeed: 28,
      runSpeed: 12.5,
      runAccel: 13, // × runSpeed per second
      jumpSpeed: 7.6,
      height: 1.8,
      radius: 0.42,
      eye: 1.62,
      maxWeapons: 3,
      grenades: 4,
      mines: 2,
      impactScale: 1.0,
      color: 0.95,
    },
    medium: {
      id: 'medium',
      name: 'Vanguard',
      blurb: 'Balanced armor. Tough enough to hold midfield, quick enough to chase.',
      mass: 130,
      health: 115,
      energy: 80,
      energyRegen: 9,
      jetDrain: 21,
      jetAccel: 30.5,
      jetLateral: 0.75,
      jetMaxLateralSpeed: 22,
      runSpeed: 10,
      runAccel: 11.5,
      jumpSpeed: 7.0,
      height: 2.0,
      radius: 0.5,
      eye: 1.8,
      maxWeapons: 4,
      grenades: 5,
      mines: 3,
      impactScale: 0.85,
      color: 1.0,
    },
    heavy: {
      id: 'heavy',
      name: 'Bastion',
      blurb: 'Walking artillery. Only armor that can field the Siege Mortar.',
      mass: 185,
      health: 175,
      energy: 110,
      energyRegen: 8,
      jetDrain: 21,
      jetAccel: 26.5,
      jetLateral: 0.6,
      jetMaxLateralSpeed: 15,
      runSpeed: 7.8,
      runAccel: 10,
      jumpSpeed: 6.2,
      height: 2.3,
      radius: 0.62,
      eye: 2.05,
      maxWeapons: 5,
      grenades: 6,
      mines: 4,
      impactScale: 0.65,
      color: 1.05,
    },
  };

  /**
   * Weapons. `kind` selects the projectile behaviour:
   *   'proj'   – straight or ballistic projectile, explodes on contact
   *   'bounce' – ballistic, bounces until fuse expires or it touches a player
   *   'beam'   – hitscan
   *   'repair' – continuous short beam that heals friendly things
   * inherit: fraction of the shooter's velocity added to the projectile.
   */
  const WEAPONS = {
    ripper: {
      id: 'ripper',
      name: 'Ripper Disc',
      slotKey: '1',
      kind: 'proj',
      speed: 72,
      gravity: 0,
      inherit: 0.5,
      refire: 1.2,
      damage: 52,
      directBonus: 0,
      radius: 7.5,
      impulse: 3200,
      ammo: { light: 15, medium: 20, heavy: 25 },
      life: 6,
      size: 0.35,
      color: 0xbfe8ff,
      armors: ['light', 'medium', 'heavy'],
      desc: 'Spinning explosive disc. Slow, deadly, rewards leading your target. Disc-jump with it.',
    },
    rotary: {
      id: 'rotary',
      name: 'Rotary Gun',
      slotKey: '2',
      kind: 'proj',
      speed: 420,
      gravity: 0,
      inherit: 0.0,
      refire: 0.075,
      spinUp: 0.35,
      spread: 0.035,
      damage: 5.5,
      radius: 0,
      impulse: 90,
      ammo: { light: 150, medium: 200, heavy: 260 },
      life: 1.4,
      size: 0.05,
      color: 0xffe08a,
      armors: ['light', 'medium', 'heavy'],
      desc: 'Spins up and sprays fast rounds. Finishes wounded targets at any range.',
    },
    blaster: {
      id: 'blaster',
      name: 'Pulse Blaster',
      slotKey: '3',
      kind: 'proj',
      speed: 240,
      gravity: 0,
      inherit: 0.3,
      refire: 0.32,
      damage: 13,
      radius: 0,
      impulse: 250,
      bounces: 1,
      energyCost: 4.5,
      ammo: null,
      life: 1.5,
      size: 0.18,
      color: 0xff6af0,
      armors: ['light', 'medium', 'heavy'],
      desc: 'Energy sidearm that never runs dry. Shots ricochet once.',
    },
    lobber: {
      id: 'lobber',
      name: 'Lobber',
      slotKey: '4',
      kind: 'bounce',
      speed: 48,
      gravity: 20,
      inherit: 0.5,
      refire: 0.75,
      damage: 48,
      radius: 7.5,
      impulse: 2700,
      fuse: 1.8,
      restitution: 0.45,
      ammo: { light: 12, medium: 16, heavy: 20 },
      life: 6,
      size: 0.22,
      color: 0x9cff6a,
      armors: ['light', 'medium', 'heavy'],
      desc: 'Bouncing grenade launcher. Clears flag stands and doorways.',
    },
    plasma: {
      id: 'plasma',
      name: 'Plasma Caster',
      slotKey: '5',
      kind: 'proj',
      speed: 80,
      gravity: 0,
      inherit: 0.45,
      refire: 0.55,
      damage: 44,
      radius: 4.5,
      impulse: 1100,
      ammo: { light: 25, medium: 30, heavy: 40 },
      life: 4,
      size: 0.4,
      color: 0xff8a2a,
      armors: ['light', 'medium', 'heavy'],
      desc: 'Fist-sized ball of plasma with a tight blast. Brutal in close.',
    },
    lance: {
      id: 'lance',
      name: 'Lance Rifle',
      slotKey: '6',
      kind: 'beam',
      refire: 1.1,
      damage: 20, // base; scaled by energy spent
      maxBonus: 55,
      minEnergy: 12,
      range: 900,
      impulse: 200,
      ammo: null,
      color: 0xff3030,
      armors: ['light'],
      desc: 'Hitscan energy rifle. Drains your whole energy pool — the fuller the charge, the harder it hits.',
    },
    mortar: {
      id: 'mortar',
      name: 'Siege Mortar',
      slotKey: '7',
      kind: 'bounce',
      speed: 52,
      gravity: 24,
      inherit: 0.3,
      refire: 2.1,
      damage: 115,
      radius: 15,
      impulse: 6500,
      fuse: 2.6,
      restitution: 0.15,
      contact: true, // detonates on first hard contact after arming
      armTime: 0.35,
      ammo: { heavy: 12 },
      life: 8,
      size: 0.45,
      color: 0x6affd4,
      armors: ['heavy'],
      desc: 'Lobs a fusion shell with an enormous blast. Generators hate it.',
    },
    mender: {
      id: 'mender',
      name: 'Mender Beam',
      slotKey: '8',
      kind: 'repair',
      refire: 0.1,
      heal: 28, // per second
      energyCost: 8, // per second
      range: 9,
      ammo: null,
      color: 0x6aff9c,
      armors: ['light', 'medium', 'heavy'],
      pack: 'mender',
      desc: 'Provided by the Mender Pack. Repairs teammates, generators, turrets and stations.',
    },
  };

  // Not selectable: fired by base turrets.
  WEAPONS.turret = {
    id: 'turret',
    name: 'Base Turret',
    kind: 'proj',
    speed: 115,
    gravity: 0,
    inherit: 0,
    refire: 1.3,
    damage: 30,
    radius: 4,
    impulse: 900,
    ammo: null,
    life: 3,
    size: 0.35,
    color: 0xffffff,
    armors: [],
  };

  const WEAPON_ORDER = ['ripper', 'rotary', 'blaster', 'lobber', 'plasma', 'lance', 'mortar', 'mender'];

  const GRENADE = {
    id: 'grenade',
    name: 'Hand Grenade',
    kind: 'bounce',
    speed: 26,
    gravity: 20,
    inherit: 0.9,
    damage: 40,
    radius: 7,
    impulse: 2600,
    fuse: 2.0,
    restitution: 0.4,
    life: 4,
    size: 0.2,
    color: 0xd0d0a0,
  };

  const MINE = {
    id: 'mine',
    name: 'Proximity Mine',
    kind: 'mine',
    speed: 14,
    gravity: 20,
    inherit: 0.6,
    damage: 60,
    radius: 6,
    impulse: 3000,
    armTime: 1.5,
    trigger: 3.2,
    life: 300,
    size: 0.28,
    color: 0xffd04a,
  };

  const PACKS = {
    capacitor: {
      id: 'capacitor',
      name: 'Capacitor Pack',
      desc: '+45% energy regeneration. The capper\'s choice.',
    },
    aegis: {
      id: 'aegis',
      name: 'Aegis Pack',
      desc: 'Shield that converts incoming damage into energy drain while you have energy.',
    },
    mender: {
      id: 'mender',
      name: 'Mender Pack',
      desc: 'Adds the Mender Beam. Self-repairs slowly when idle.',
    },
    munitions: {
      id: 'munitions',
      name: 'Munitions Pack',
      desc: '+50% ammunition, +2 grenades, +1 mine.',
    },
  };
  const PACK_ORDER = ['capacitor', 'aegis', 'mender', 'munitions'];

  const DEFAULT_LOADOUTS = {
    light: { armor: 'light', weapons: ['ripper', 'rotary', 'lobber'], pack: 'capacitor' },
    medium: { armor: 'medium', weapons: ['ripper', 'rotary', 'plasma', 'lobber'], pack: 'aegis' },
    heavy: { armor: 'heavy', weapons: ['ripper', 'rotary', 'plasma', 'mortar', 'lobber'], pack: 'aegis' },
  };

  /** Validate / repair a loadout so it never exceeds what the armor allows. */
  /** Deterministic pseudo-random spread so client prediction matches the server. */
  function spreadFor(seq, salt) {
    let h = (seq * 2654435761) ^ (salt * 40503);
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
    h ^= h >>> 16;
    const a = ((h & 0xffff) / 65536) * Math.PI * 2;
    const r = Math.sqrt(((h >>> 16) & 0xffff) / 65536);
    return [Math.cos(a) * r, Math.sin(a) * r];
  }

  function sanitizeLoadout(raw) {
    const armorId = raw && ARMORS[raw.armor] ? raw.armor : 'light';
    const armor = ARMORS[armorId];
    const pack = raw && PACKS[raw.pack] ? raw.pack : DEFAULT_LOADOUTS[armorId].pack;
    const seen = new Set();
    const weapons = [];
    const list = raw && Array.isArray(raw.weapons) ? raw.weapons : DEFAULT_LOADOUTS[armorId].weapons;
    for (const w of list) {
      const def = WEAPONS[w];
      if (!def || def.kind === 'repair' || seen.has(w)) continue;
      if (!def.armors.includes(armorId)) continue;
      seen.add(w);
      weapons.push(w);
      if (weapons.length >= armor.maxWeapons) break;
    }
    if (!weapons.length) weapons.push('ripper');
    if (pack === 'mender') weapons.push('mender');
    return { armor: armorId, weapons, pack };
  }

  /**
   * Maps. Terrain is generated on the server from these parameters and the
   * quantised heightmap is shipped to clients.
   */
  const MAPS = {
    frostline: {
      id: 'frostline',
      name: 'Frostline Basin',
      blurb: 'Snowfields between two ridgetop fortresses. Long downhill runs into the basin.',
      seed: 7341,
      size: 2048,
      grid: 256,
      baseDistance: 780,
      amplitude: 120,
      roughness: 0.52,
      ridge: 0.55,
      valley: 0.6,
      baseHeight: 1.0,
      palette: 'snow',
      weather: 'snow',
      time: 'day',
    },
    cinder: {
      id: 'cinder',
      name: 'Cinder Reach',
      blurb: 'Scorched badlands of ash dunes and black rock spires under a red sky.',
      seed: 1907,
      size: 2048,
      grid: 256,
      baseDistance: 700,
      amplitude: 95,
      roughness: 0.6,
      ridge: 0.8,
      valley: 0.35,
      baseHeight: 0.7,
      palette: 'ash',
      weather: 'embers',
      time: 'dusk',
    },
    verdant: {
      id: 'verdant',
      name: 'Verdant Divide',
      blurb: 'Rolling green hills cut by a great central ridge. Choose high or low.',
      seed: 4410,
      size: 2048,
      grid: 256,
      baseDistance: 820,
      amplitude: 105,
      roughness: 0.46,
      ridge: 1.0,
      valley: 0.15,
      baseHeight: 0.85,
      palette: 'grass',
      weather: 'none',
      time: 'day',
    },
    duskmoor: {
      id: 'duskmoor',
      name: 'Duskmoor',
      blurb: 'Night falls over boggy moorland. Bases glow; everything else hides.',
      seed: 2231,
      size: 2048,
      grid: 256,
      baseDistance: 640,
      amplitude: 80,
      roughness: 0.5,
      ridge: 0.3,
      valley: 0.5,
      baseHeight: 0.6,
      palette: 'moor',
      weather: 'mist',
      time: 'night',
    },
  };
  const MAP_ROTATION = ['frostline', 'cinder', 'verdant', 'duskmoor'];

  const TEAMS = [
    { id: 0, name: 'Ember Covenant', short: 'Ember', color: 0xff6a2a, css: '#ff7a3a' },
    { id: 1, name: 'Glacier Accord', short: 'Glacier', color: 0x3ab8ff, css: '#4cc3ff' },
  ];

  const STRUCTURES = {
    generator: { health: 700, regainPower: 0.4, name: 'Generator' },
    turret: { health: 220, range: 130, refire: 1.3, speed: 110, damage: 30, radius: 4, impulse: 900, name: 'Base Turret' },
    station: { health: 260, name: 'Inventory Station' },
    sensor: { health: 240, range: 320, name: 'Sensor Pylon' },
  };

  const SCORING = {
    kill: 1,
    carrierKill: 2,
    flagGrab: 1,
    flagReturn: 2,
    flagCap: 5,
    defend: 1,
    structureKill: 2,
    repairPer: 300, // hp repaired per point
  };

  const FLAG = {
    touchRadius: 2.6,
    returnTime: 40,
    tossSpeed: 18,
    pickupDelayAfterToss: 1.2,
  };

  // Input bitfield (shared by client, server, bots)
  const BTN = {
    FWD: 1,
    BACK: 2,
    LEFT: 4,
    RIGHT: 8,
    JUMP: 16, // jump on press, ski while held
    JET: 32,
    FIRE: 64,
    GRENADE: 128,
    MINE: 256,
    USE: 512, // repair kit
    DROP: 1024, // toss flag
  };

  return {
    TICK_RATE,
    DT,
    SNAPSHOT_EVERY,
    PHYS,
    ARMORS,
    WEAPONS,
    WEAPON_ORDER,
    GRENADE,
    MINE,
    PACKS,
    PACK_ORDER,
    DEFAULT_LOADOUTS,
    sanitizeLoadout,
    spreadFor,
    MAPS,
    MAP_ROTATION,
    TEAMS,
    STRUCTURES,
    SCORING,
    FLAG,
    BTN,
  };
});
