/**
 * Ridgerunners — shared game definitions.
 *
 * Loaded by the Node server (require) and by the browser (classic <script>,
 * exposed as window.RR.defs). Everything gameplay-relevant that both sides
 * must agree on lives here: tick rate, physics constants, armor classes,
 * weapons, packs and maps.
 *
 * Units: metres, seconds, kilograms. +Y is up.
 *
 * Content: 8 armor frames with abilities, 19 weapons, 6 grenade types,
 * 4 mine types, 16 packs (10 of them deployables) and 4 vehicles.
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
   * Armor classes. All numbers are tuned against each other. The original
   * three (light / medium / heavy) keep their ids and network indices; five
   * specialist frames extend the roster. Every armor has one ability (Q).
   *
   * ammoMul scales each weapon's base ammo; model picks the body silhouette.
   */
  const ARMORS = {
    light: {
      id: 'light',
      name: 'Skimmer',
      blurb: 'Fast, fragile flag runner. Blink Dash gives a burst of sideways speed.',
      ability: 'blink',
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
      ammoMul: 1,
      impactScale: 1.0,
      canPilot: true,
      canCarryFlag: true,
      color: 0.95,
    },
    medium: {
      id: 'medium',
      name: 'Vanguard',
      blurb: 'Balanced armor. Adrenal Surge refills energy and doubles regeneration.',
      ability: 'surge',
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
      ammoMul: 1.33,
      impactScale: 0.85,
      canPilot: true,
      canCarryFlag: true,
      color: 1.0,
    },
    heavy: {
      id: 'heavy',
      name: 'Bastion',
      blurb: 'Walking artillery. Bulwark cuts incoming damage by 60% for a few seconds.',
      ability: 'bulwark',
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
      ammoMul: 1.67,
      impactScale: 0.65,
      canPilot: true,
      canCarryFlag: true,
      color: 1.05,
    },
    scout: {
      id: 'scout',
      name: 'Wisp',
      blurb: 'Ultralight infiltrator. Phase Veil cloaks you until you fire, get hit or run dry.',
      ability: 'veil',
      mass: 75,
      health: 62,
      energy: 70,
      energyRegen: 11,
      jetDrain: 21,
      jetAccel: 36.5,
      jetLateral: 0.9,
      jetMaxLateralSpeed: 31,
      runSpeed: 14,
      runAccel: 14,
      jumpSpeed: 8,
      height: 1.72,
      radius: 0.38,
      eye: 1.55,
      maxWeapons: 2,
      grenades: 3,
      mines: 1,
      ammoMul: 0.8,
      impactScale: 1.1,
      canPilot: true,
      canCarryFlag: true,
      color: 0.9,
    },
    engineer: {
      id: 'engineer',
      name: 'Artificer',
      blurb: 'Builder frame. Built-in Mender Beam, double deployable charges, Nanite Cloud heals and repairs.',
      ability: 'nanite',
      mass: 115,
      health: 100,
      energy: 85,
      energyRegen: 9.5,
      jetDrain: 21,
      jetAccel: 32,
      jetLateral: 0.78,
      jetMaxLateralSpeed: 24,
      runSpeed: 10.8,
      runAccel: 12,
      jumpSpeed: 7.2,
      height: 1.9,
      radius: 0.46,
      eye: 1.72,
      maxWeapons: 3,
      grenades: 4,
      mines: 3,
      ammoMul: 1.15,
      impactScale: 0.9,
      canPilot: true,
      canCarryFlag: true,
      color: 1.0,
    },
    assault: {
      id: 'assault',
      name: 'Striker',
      blurb: 'Aggressive medium. Overdrive boosts weapon damage and jet thrust.',
      ability: 'overdrive',
      mass: 140,
      health: 125,
      energy: 78,
      energyRegen: 9,
      jetDrain: 21,
      jetAccel: 31.5,
      jetLateral: 0.76,
      jetMaxLateralSpeed: 23,
      runSpeed: 10.4,
      runAccel: 11.5,
      jumpSpeed: 7.0,
      height: 2.05,
      radius: 0.52,
      eye: 1.84,
      maxWeapons: 4,
      grenades: 5,
      mines: 2,
      ammoMul: 1.4,
      impactScale: 0.82,
      canPilot: true,
      canCarryFlag: true,
      color: 1.0,
    },
    warden: {
      id: 'warden',
      name: 'Warden',
      blurb: 'Heavy support. Aegis Dome projects a bubble that destroys enemy projectiles.',
      ability: 'dome',
      mass: 175,
      health: 160,
      energy: 120,
      energyRegen: 8.5,
      jetDrain: 21,
      jetAccel: 27,
      jetLateral: 0.62,
      jetMaxLateralSpeed: 16,
      runSpeed: 8.2,
      runAccel: 10,
      jumpSpeed: 6.4,
      height: 2.25,
      radius: 0.6,
      eye: 2.0,
      maxWeapons: 4,
      grenades: 5,
      mines: 4,
      ammoMul: 1.5,
      impactScale: 0.7,
      canPilot: true,
      canCarryFlag: true,
      color: 1.02,
    },
    titan: {
      id: 'titan',
      name: 'Colossus',
      blurb: 'Super-heavy siege frame. Six weapons. Siege Anchor roots you for more damage and armor. Cannot carry the flag or pilot.',
      ability: 'anchor',
      mass: 260,
      health: 260,
      energy: 140,
      energyRegen: 9,
      jetDrain: 24,
      jetAccel: 23.5,
      jetLateral: 0.5,
      jetMaxLateralSpeed: 11,
      runSpeed: 6.3,
      runAccel: 9,
      jumpSpeed: 5.4,
      height: 2.65,
      radius: 0.75,
      eye: 2.38,
      maxWeapons: 6,
      grenades: 6,
      mines: 5,
      ammoMul: 2,
      impactScale: 0.5,
      canPilot: false,
      canCarryFlag: false,
      color: 1.1,
    },
  };
  // Network index order. The first three must never move.
  const ARMOR_ORDER = ['light', 'medium', 'heavy', 'scout', 'engineer', 'assault', 'warden', 'titan'];
  const ALL_ARMORS = ARMOR_ORDER.slice();
  const except = (...ids) => ALL_ARMORS.filter((a) => !ids.includes(a));

  /** Armor abilities (Q). cost = energy; cooldown in seconds; duration for timed effects. */
  const ABILITIES = {
    blink: { id: 'blink', name: 'Blink Dash', cost: 18, cooldown: 3.5, speed: 21, desc: 'Burst of speed in the direction you are moving.' },
    surge: { id: 'surge', name: 'Adrenal Surge', cost: 0, cooldown: 15, duration: 5, desc: 'Instantly refill energy, then double regeneration for 5 s.' },
    bulwark: { id: 'bulwark', name: 'Bulwark', cost: 20, cooldown: 16, duration: 4.5, reduce: 0.6, slow: 0.7, desc: '60% damage reduction for 4.5 s while you move slower.' },
    veil: { id: 'veil', name: 'Phase Veil', cost: 10, cooldown: 2, drain: 7, toggle: true, desc: 'Toggle cloak. Drains energy; breaks when you fire, take damage or hold the flag.' },
    nanite: { id: 'nanite', name: 'Nanite Cloud', cost: 25, cooldown: 18, radius: 11, heal: 45, repair: 160, desc: 'Heal nearby allies, repair nearby structures and cleanse burns and static.' },
    overdrive: { id: 'overdrive', name: 'Overdrive', cost: 15, cooldown: 20, duration: 6, damage: 1.35, jet: 1.25, desc: '+35% weapon damage and +25% jet thrust for 6 s.' },
    dome: { id: 'dome', name: 'Aegis Dome', cost: 35, cooldown: 24, duration: 6, radius: 7.5, desc: 'Projects a 6 s bubble that destroys enemy projectiles entering it.' },
    anchor: { id: 'anchor', name: 'Siege Anchor', cost: 0, cooldown: 1.5, toggle: true, damage: 1.3, reduce: 0.4, regen: 2, desc: 'Toggle. Rooted in place: +30% damage, -40% damage taken, double regeneration.' },
  };

  /**
   * Weapons. `kind` selects the behaviour:
   *   'proj'   – straight or ballistic projectile, explodes on contact
   *   'bounce' – ballistic, bounces until fuse expires or it touches a player
   *   'sticky' – ballistic, sticks to the first thing it touches, then a fuse
   *   'beam'   – hitscan (Lance)
   *   'arc'    – hitscan that chains to nearby enemies
   *   'stream' – continuous hostile beam (energy siphon)
   *   'repair' – continuous short beam that heals friendly things
   * Optional modifiers: pellets, homing, burn, emp, cluster, spinUp (charge).
   * inherit: fraction of the shooter's velocity added to the projectile.
   * ammo: base count for a 1.0 ammoMul armor (null = energy weapon).
   */
  const WEAPONS = {
    ripper: {
      id: 'ripper', name: 'Ripper Disc', kind: 'proj',
      speed: 72, gravity: 0, inherit: 0.5, refire: 1.2,
      damage: 52, directBonus: 0, radius: 7.5, impulse: 3200,
      ammo: 15, life: 6, size: 0.35, color: 0xbfe8ff,
      armors: ALL_ARMORS,
      desc: 'Spinning explosive disc. Slow, deadly, rewards leading your target. Disc-jump with it.',
    },
    rotary: {
      id: 'rotary', name: 'Rotary Gun', kind: 'proj',
      speed: 420, gravity: 0, inherit: 0.0, refire: 0.075, spinUp: 0.35, spread: 0.035,
      damage: 5.5, radius: 0, impulse: 90,
      ammo: 150, life: 1.4, size: 0.05, color: 0xffe08a,
      armors: ALL_ARMORS,
      desc: 'Spins up and sprays fast rounds. Finishes wounded targets at any range.',
    },
    blaster: {
      id: 'blaster', name: 'Pulse Blaster', kind: 'proj',
      speed: 240, gravity: 0, inherit: 0.3, refire: 0.32,
      damage: 13, radius: 0, impulse: 250, bounces: 1, energyCost: 4.5,
      ammo: null, life: 1.5, size: 0.18, color: 0xff6af0,
      armors: ALL_ARMORS,
      desc: 'Energy sidearm that never runs dry. Shots ricochet once.',
    },
    lobber: {
      id: 'lobber', name: 'Lobber', kind: 'bounce',
      speed: 48, gravity: 20, inherit: 0.5, refire: 0.75,
      damage: 48, radius: 7.5, impulse: 2700, fuse: 1.8, restitution: 0.45,
      ammo: 12, life: 6, size: 0.22, color: 0x9cff6a,
      armors: except('scout'),
      desc: 'Bouncing grenade launcher. Clears flag stands and doorways.',
    },
    plasma: {
      id: 'plasma', name: 'Plasma Caster', kind: 'proj',
      speed: 80, gravity: 0, inherit: 0.45, refire: 0.55,
      damage: 44, radius: 4.5, impulse: 1100,
      ammo: 25, life: 4, size: 0.4, color: 0xff8a2a,
      armors: ALL_ARMORS,
      desc: 'Fist-sized ball of plasma with a tight blast. Brutal in close.',
    },
    lance: {
      id: 'lance', name: 'Lance Rifle', kind: 'beam',
      refire: 1.1, damage: 20, maxBonus: 55, minEnergy: 12, range: 900, impulse: 200,
      ammo: null, color: 0xff3030,
      armors: ['light', 'scout'],
      desc: 'Hitscan energy rifle. Drains your whole energy pool. The fuller the charge, the harder it hits.',
    },
    mortar: {
      id: 'mortar', name: 'Siege Mortar', kind: 'bounce',
      speed: 52, gravity: 24, inherit: 0.3, refire: 2.1,
      damage: 115, radius: 15, impulse: 6500, fuse: 2.6, restitution: 0.15,
      contact: true, armTime: 0.35, structureMul: 1.4,
      ammo: 7, life: 8, size: 0.45, color: 0x6affd4,
      armors: ['heavy', 'titan'],
      desc: 'Lobs a fusion shell with an enormous blast. Generators hate it.',
    },
    mender: {
      id: 'mender', name: 'Mender Beam', kind: 'repair',
      refire: 0.1, heal: 28, energyCost: 8, range: 9,
      ammo: null, color: 0x6aff9c,
      armors: ALL_ARMORS, pack: 'mender',
      desc: 'From the Mender Pack, built into the Artificer. Repairs teammates, structures, deployables and vehicles.',
    },
    // ---- expanded arsenal ----
    scatter: {
      id: 'scatter', name: 'Scattergun', kind: 'proj',
      speed: 260, gravity: 0, inherit: 0.2, refire: 0.95, pellets: 9, spread: 0.075,
      damage: 7.5, radius: 0, impulse: 160,
      ammo: 24, life: 0.55, size: 0.06, color: 0xffd0a0,
      armors: ALL_ARMORS,
      desc: 'Nine-pellet blast. Devastating at point blank, useless at range.',
    },
    seeker: {
      id: 'seeker', name: 'Seeker Rack', kind: 'proj',
      speed: 62, gravity: 0, inherit: 0.25, refire: 1.6,
      damage: 46, radius: 4, impulse: 1500,
      homing: { range: 320, cone: 0.22, turn: 2.4, airOnly: true },
      ammo: 8, life: 7, size: 0.32, color: 0xffb040,
      armors: ['medium', 'assault', 'heavy', 'warden', 'titan'],
      desc: 'Missiles lock onto jetting or airborne targets and vehicles in front of you. Flares decoy them.',
    },
    flamer: {
      id: 'flamer', name: 'Pyre Projector', kind: 'proj',
      speed: 36, gravity: -3, inherit: 0.6, refire: 0.08,
      damage: 2.6, radius: 0, impulse: 30, burn: { dps: 9, time: 3 },
      ammo: 120, life: 0.55, size: 0.7, color: 0xff7a1a, pierce: true,
      armors: ['engineer', 'medium', 'assault', 'heavy', 'warden', 'titan'],
      desc: 'Short-range stream of burning gel. Sets targets alight for 3 s.',
    },
    arc: {
      id: 'arc', name: 'Arc Caster', kind: 'arc',
      refire: 0.8, damage: 22, range: 62, chain: 2, chainRange: 15, chainFalloff: 0.6,
      energyCost: 14, drain: 8, impulse: 150,
      ammo: null, color: 0x9ad8ff,
      armors: ALL_ARMORS,
      desc: 'Hitscan lightning that jumps to two nearby enemies and saps their energy.',
    },
    siphon: {
      id: 'siphon', name: 'Siphon Beam', kind: 'stream',
      refire: 0.1, range: 32, drain: 34, damage: 6, transfer: 0.5,
      ammo: null, color: 0xc27aff,
      armors: ['scout', 'light', 'engineer', 'medium'],
      desc: 'Continuous beam that drains an enemy\'s energy into your own. Grounds jetters.',
    },
    needle: {
      id: 'needle', name: 'Needle Driver', kind: 'proj',
      speed: 950, gravity: 0, inherit: 0, refire: 1.5,
      damage: 68, radius: 0, impulse: 700,
      ammo: 10, life: 1.2, size: 0.05, color: 0xa0fff0,
      armors: ['scout', 'light', 'assault'],
      desc: 'Magnetic slug thrower. Near-instant, heavy single shots for marksmen.',
    },
    breacher: {
      id: 'breacher', name: 'Breacher Rockets', kind: 'proj',
      speed: 96, gravity: 0, inherit: 0.35, refire: 1.0,
      damage: 60, radius: 6.5, impulse: 3000,
      ammo: 10, life: 5, size: 0.3, color: 0xffa060,
      armors: ['medium', 'assault', 'heavy', 'warden', 'titan'],
      desc: 'Fast dumb-fire rockets. Higher velocity than the disc, smaller blast.',
    },
    hailstorm: {
      id: 'hailstorm', name: 'Hailstorm Mortar', kind: 'bounce',
      speed: 48, gravity: 24, inherit: 0.3, refire: 2.4,
      damage: 45, radius: 8, impulse: 2500, fuse: 2.8, restitution: 0.2,
      contact: true, armTime: 0.35, cluster: { wid: 'bomblet', count: 6, speed: 13 },
      ammo: 5, life: 8, size: 0.45, color: 0xffe36a,
      armors: ['heavy', 'titan'],
      desc: 'Shell bursts into six bouncing bomblets. Area denial.',
    },
    static: {
      id: 'static', name: 'Static Cannon', kind: 'proj',
      speed: 125, gravity: 0, inherit: 0.4, refire: 1.4,
      damage: 16, radius: 7, impulse: 600, emp: { drain: 45, time: 3 },
      ammo: 10, life: 3, size: 0.32, color: 0x6ab8ff,
      armors: ['engineer', 'medium', 'assault', 'warden'],
      desc: 'EMP shell. Drains energy, halts regeneration and knocks deployables and vehicles offline.',
    },
    sunhammer: {
      id: 'sunhammer', name: 'Sunhammer', kind: 'proj',
      speed: 62, gravity: 4, inherit: 0.2, refire: 3.6, spinUp: 1.2,
      damage: 165, radius: 14, impulse: 9500, structureMul: 1.25,
      ammo: 4, life: 6, size: 0.9, color: 0xfff1a0,
      armors: ['titan'],
      desc: 'Hold to charge for 1.2 s, then a slow fusion sun detonates in a huge blast.',
    },
    limpet: {
      id: 'limpet', name: 'Limpet Launcher', kind: 'sticky',
      speed: 52, gravity: 18, inherit: 0.5, refire: 1.0,
      damage: 72, radius: 5.5, impulse: 2600, fuse: 2.2,
      ammo: 6, life: 12, size: 0.24, color: 0xff4a8a,
      armors: ['scout', 'light', 'engineer'],
      desc: 'Sticky charges cling to anything, including players and vehicles, and detonate after 2.2 s.',
    },
  };

  // ---- non-selectable weapons (structures, deployables, vehicles, sub-munitions) ----
  const hidden = (w) => Object.assign({ ammo: null, armors: [], hidden: true, inherit: 0, gravity: 0 }, w);
  WEAPONS.turret = hidden({ id: 'turret', name: 'Base Turret', kind: 'proj', speed: 115, refire: 1.3, damage: 30, radius: 4, impulse: 900, life: 3, size: 0.35, color: 0xffffff });
  WEAPONS.bomblet = hidden({ id: 'bomblet', name: 'Bomblet', kind: 'bounce', speed: 13, gravity: 20, damage: 32, radius: 6, impulse: 1600, fuse: 1.1, restitution: 0.35, life: 3, size: 0.16, color: 0xffe36a });
  WEAPONS.sentry = hidden({ id: 'sentry', name: 'Sentry', kind: 'proj', speed: 150, refire: 0.55, damage: 11, radius: 0, impulse: 220, life: 1.2, size: 0.16, color: 0xffa0a0 });
  WEAPONS.nest = hidden({ id: 'nest', name: 'Seeker Nest', kind: 'proj', speed: 52, refire: 3.5, damage: 30, radius: 4, impulse: 1300, life: 6, size: 0.3, color: 0xffb040, homing: { range: 200, cone: 1.2, turn: 1.6, airOnly: true } });
  WEAPONS.vbolt = hidden({ id: 'vbolt', name: 'Gnat Blasters', kind: 'proj', speed: 210, refire: 0.22, damage: 16, radius: 2, impulse: 400, life: 2, size: 0.22, color: 0x7affd0, energyCost: 3 });
  WEAPONS.vchain = hidden({ id: 'vchain', name: 'Chain Cannon', kind: 'proj', speed: 300, refire: 0.12, damage: 9, radius: 1.5, impulse: 180, life: 1.6, size: 0.12, color: 0xffe08a, spread: 0.02, energyCost: 1.6 });
  WEAPONS.vbomb = hidden({ id: 'vbomb', name: 'Gravity Bomb', kind: 'bounce', speed: 0, gravity: 20, inherit: 1, refire: 0.7, damage: 120, radius: 13, impulse: 7000, fuse: 6, contact: true, armTime: 0.2, life: 10, size: 0.5, color: 0xffd080, structureMul: 1.3, energyCost: 12 });
  WEAPONS.vshell = hidden({ id: 'vshell', name: 'Crawler Cannon', kind: 'bounce', speed: 110, gravity: 14, inherit: 0.4, refire: 1.6, damage: 85, radius: 10, impulse: 5200, fuse: 4, contact: true, armTime: 0.1, life: 6, size: 0.4, color: 0xa0ffd8, structureMul: 1.3, energyCost: 10 });

  // Network/display order of weapons. The first eight must never move.
  const WEAPON_ORDER = [
    'ripper', 'rotary', 'blaster', 'lobber', 'plasma', 'lance', 'mortar', 'mender',
    'scatter', 'seeker', 'flamer', 'arc', 'siphon', 'needle', 'breacher', 'hailstorm', 'static', 'sunhammer', 'limpet',
  ];

  /** Throwables. Each loadout picks one grenade type and one mine type. */
  const GRENADES = {
    grenade: {
      id: 'grenade', name: 'Frag Grenade', kind: 'bounce', short: 'FRAG',
      speed: 26, gravity: 20, inherit: 0.9, damage: 40, radius: 7, impulse: 2600,
      fuse: 2.0, restitution: 0.4, life: 4, size: 0.2, color: 0xd0d0a0,
      desc: 'Standard fragmentation grenade.',
    },
    concussion: {
      id: 'concussion', name: 'Concussion Grenade', kind: 'bounce', short: 'CONC',
      speed: 26, gravity: 20, inherit: 0.9, damage: 12, radius: 9.5, impulse: 7600,
      fuse: 1.6, restitution: 0.4, life: 4, size: 0.2, color: 0x80c0ff, knockFlag: true,
      desc: 'Huge knockback, little damage. Knocks the flag loose from carriers.',
    },
    flare: {
      id: 'flare', name: 'Decoy Flare', kind: 'bounce', short: 'FLARE',
      speed: 24, gravity: 14, inherit: 0.9, damage: 0, radius: 0, impulse: 0,
      fuse: 6, restitution: 0.3, life: 6, size: 0.18, color: 0xffe0a0, decoy: true, quiet: true,
      desc: 'Burns brightly for 6 s. Missiles in range divert to it.',
    },
    empgren: {
      id: 'empgren', name: 'Static Grenade', kind: 'bounce', short: 'STATIC',
      speed: 26, gravity: 20, inherit: 0.9, damage: 8, radius: 9, impulse: 400,
      fuse: 1.8, restitution: 0.4, life: 4, size: 0.2, color: 0x6ab8ff, emp: { drain: 60, time: 4 },
      desc: 'Drains energy, halts regeneration and disables deployables and vehicles.',
    },
    incendiary: {
      id: 'incendiary', name: 'Incendiary Grenade', kind: 'bounce', short: 'FIRE',
      speed: 26, gravity: 20, inherit: 0.9, damage: 14, radius: 6, impulse: 600,
      fuse: 1.6, restitution: 0.3, life: 4, size: 0.2, color: 0xff6a1a,
      burn: { dps: 9, time: 3 }, field: { kind: 'fire', radius: 6, time: 6, dps: 11 },
      desc: 'Leaves a 6 m pool of fire for 6 s.',
    },
    smoke: {
      id: 'smoke', name: 'Smoke Grenade', kind: 'bounce', short: 'SMOKE',
      speed: 26, gravity: 20, inherit: 0.9, damage: 0, radius: 0, impulse: 0,
      fuse: 1.2, restitution: 0.3, life: 4, size: 0.2, color: 0xa0a0a0,
      field: { kind: 'smoke', radius: 11, time: 14 },
      desc: 'Thick cloud for 14 s. Hides everyone inside from turrets, sensors and target markers.',
    },
  };
  const GRENADE_ORDER = ['grenade', 'concussion', 'flare', 'empgren', 'incendiary', 'smoke'];

  const MINES = {
    mine: {
      id: 'mine', name: 'Proximity Mine', kind: 'mine', short: 'PROX',
      speed: 14, gravity: 20, inherit: 0.6, damage: 60, radius: 6, impulse: 3000,
      armTime: 1.5, trigger: 3.2, life: 300, size: 0.28, color: 0xffd04a,
      desc: 'Detonates when an enemy comes close.',
    },
    bouncer: {
      id: 'bouncer', name: 'Leaper Mine', kind: 'mine', short: 'LEAP',
      speed: 14, gravity: 20, inherit: 0.6, damage: 82, radius: 7, impulse: 3600,
      armTime: 1.5, trigger: 3.6, life: 300, size: 0.26, color: 0xff8a4a, leap: 2.4,
      desc: 'Springs to chest height before detonating. Bigger blast.',
    },
    staticmine: {
      id: 'staticmine', name: 'Static Mine', kind: 'mine', short: 'STAT',
      speed: 14, gravity: 20, inherit: 0.6, damage: 10, radius: 8, impulse: 300,
      armTime: 1.5, trigger: 4, life: 300, size: 0.26, color: 0x6ab8ff, emp: { drain: 80, time: 5 },
      desc: 'Drains a victim\'s energy and halts regeneration. Grounds flag runners.',
    },
    clustermine: {
      id: 'clustermine', name: 'Cluster Mine', kind: 'mine', short: 'CLUS',
      speed: 14, gravity: 20, inherit: 0.6, damage: 30, radius: 5, impulse: 1500,
      armTime: 1.5, trigger: 3.4, life: 300, size: 0.3, color: 0xffe36a, cluster: { wid: 'bomblet', count: 5, speed: 9 },
      desc: 'Pops and scatters five bomblets across the area.',
    },
  };
  const MINE_ORDER = ['mine', 'bouncer', 'staticmine', 'clustermine'];
  // back-compat aliases
  const GRENADE = GRENADES.grenade;
  const MINE = MINES.mine;

  /**
   * Deployables, placed from a deploy pack with R. Team limits stop spam.
   * `wall` deployables add a collision box to the world on every machine.
   */
  const DEPLOYABLES = {
    sentry: { id: 'sentry', name: 'Sentry Turret', health: 150, limit: 8, range: 75, refire: 0.55, weapon: 'sentry', size: [1.2, 1.4, 1.2], desc: 'Compact automatic turret. Range 75 m.' },
    nest: { id: 'nest', name: 'Seeker Nest', health: 170, limit: 3, range: 180, refire: 3.5, weapon: 'nest', size: [1.4, 1.6, 1.4], desc: 'Fires homing missiles at airborne enemies and vehicles.' },
    depot: { id: 'depot', name: 'Field Depot', health: 220, limit: 3, size: [1.6, 1.0, 1.6], desc: 'Remote inventory station: re-equip your loadout in the field.' },
    watcher: { id: 'watcher', name: 'Watcher Pylon', health: 90, limit: 6, range: 150, size: [0.6, 3.2, 0.6], desc: 'Motion sensor. Reveals moving enemies (even cloaked) within 150 m on radar.' },
    hush: { id: 'hush', name: 'Hush Emitter', health: 100, limit: 3, range: 60, size: [0.9, 1.8, 0.9], desc: 'Jams enemy radar and turrets for teammates within 60 m.' },
    barrier: { id: 'barrier', name: 'Barrier Field', health: 260, limit: 8, wall: { w: 6, h: 4.2, d: 0.4, kind: 'field' }, desc: 'Force field that blocks enemies and their fire. Teammates pass through.' },
    blastwall: { id: 'blastwall', name: 'Blast Wall', health: 650, limit: 6, wall: { w: 7, h: 5, d: 0.7, kind: 'blastwall' }, desc: 'Solid armored wall.' },
    relay: { id: 'relay', name: 'Relay Pad', health: 120, limit: 8, range: 1.6, size: [2.2, 0.3, 2.2], desc: 'Deploy two linked pads. Step on one to teleport to the other.' },
    launch: { id: 'launch', name: 'Launch Plate', health: 140, limit: 4, size: [2.4, 0.35, 2.4], boost: [16, 34], desc: 'Catapults anyone who steps on it high into the air, forwards.' },
    rally: { id: 'rally', name: 'Rally Beacon', health: 160, limit: 1, size: [0.8, 2.4, 0.8], desc: 'Forward spawn point. Right-click while dead to spawn there.' },
  };
  const DEPLOY_ORDER = ['sentry', 'nest', 'depot', 'watcher', 'hush', 'barrier', 'blastwall', 'relay', 'launch', 'rally'];

  const PACKS = {
    capacitor: { id: 'capacitor', name: 'Capacitor Pack', desc: '+45% energy regeneration. The capper\'s choice.' },
    aegis: { id: 'aegis', name: 'Aegis Pack', desc: 'Shield that converts incoming damage into energy drain while you have energy.' },
    mender: { id: 'mender', name: 'Mender Pack', desc: 'Adds the Mender Beam. Self-repairs slowly when idle.' },
    munitions: { id: 'munitions', name: 'Munitions Pack', desc: '+50% ammunition, +2 grenades, +1 mine.' },
    thruster: { id: 'thruster', name: 'Thruster Pack', desc: '+30% jet thrust and lateral authority, +12% jet drain.' },
    veilpack: { id: 'veilpack', name: 'Ghost Pack', desc: 'Invisible to enemy sensors and radar; turrets only see you inside 25 m.' },
    // deployable packs: R places the device. Charges double for the Artificer.
    dp_sentry: { id: 'dp_sentry', name: 'Sentry Pack', deploy: 'sentry', charges: 1, desc: DEPLOYABLES.sentry.desc, armors: except('scout') },
    dp_nest: { id: 'dp_nest', name: 'Seeker Nest Pack', deploy: 'nest', charges: 1, desc: DEPLOYABLES.nest.desc, armors: ['engineer', 'medium', 'assault', 'heavy', 'warden', 'titan'] },
    dp_depot: { id: 'dp_depot', name: 'Depot Pack', deploy: 'depot', charges: 1, desc: DEPLOYABLES.depot.desc, armors: ['engineer', 'heavy', 'warden', 'titan'] },
    dp_watcher: { id: 'dp_watcher', name: 'Watcher Pack', deploy: 'watcher', charges: 2, desc: DEPLOYABLES.watcher.desc, armors: ALL_ARMORS },
    dp_hush: { id: 'dp_hush', name: 'Hush Pack', deploy: 'hush', charges: 1, desc: DEPLOYABLES.hush.desc, armors: ALL_ARMORS },
    dp_barrier: { id: 'dp_barrier', name: 'Barrier Pack', deploy: 'barrier', charges: 2, desc: DEPLOYABLES.barrier.desc, armors: except('scout') },
    dp_blastwall: { id: 'dp_blastwall', name: 'Blast Wall Pack', deploy: 'blastwall', charges: 1, desc: DEPLOYABLES.blastwall.desc, armors: ['engineer', 'heavy', 'warden', 'titan'] },
    dp_relay: { id: 'dp_relay', name: 'Relay Pack', deploy: 'relay', charges: 2, desc: DEPLOYABLES.relay.desc, armors: ALL_ARMORS },
    dp_launch: { id: 'dp_launch', name: 'Launch Plate Pack', deploy: 'launch', charges: 1, desc: DEPLOYABLES.launch.desc, armors: ALL_ARMORS },
    dp_rally: { id: 'dp_rally', name: 'Rally Pack', deploy: 'rally', charges: 1, desc: DEPLOYABLES.rally.desc, armors: ALL_ARMORS },
  };
  for (const p of Object.values(PACKS)) if (!p.armors) p.armors = ALL_ARMORS;
  const PACK_ORDER = ['capacitor', 'aegis', 'mender', 'munitions', 'thruster', 'veilpack', ...DEPLOY_ORDER.map((d) => 'dp_' + d)];

  /**
   * Vehicles, bought at a base Vehicle Bay while the generator has power.
   * Seat 0 pilots. Gunner seats fire the listed weapon with their own aim;
   * 'free' seats let passengers use their own weapons.
   */
  const VEHICLES = {
    gnat: {
      id: 'gnat', name: 'Gnat', type: 'fly', blurb: 'One-seat scout flyer. Fast and fragile, twin blasters.',
      health: 300, mass: 700, radius: 2.0, length: 5.5, height: 1.6,
      maxSpeed: 92, accel: 42, boost: 34, lift: 26, energy: 100, regen: 14, boostDrain: 28,
      turnRate: 2.8, drag: 0.004, seats: [{ weapon: 'vbolt', view: [0, 2.6, 9] }], limit: 3, cooldown: 6,
    },
    talon: {
      id: 'talon', name: 'Talon', type: 'fly', blurb: 'Two-seat gunship. Pilot fires a chain cannon; the bombardier drops gravity bombs.',
      health: 600, mass: 1400, radius: 3.0, length: 8, height: 2.2,
      maxSpeed: 74, accel: 32, boost: 24, lift: 22, energy: 140, regen: 13, boostDrain: 26,
      turnRate: 2.0, drag: 0.005, seats: [{ weapon: 'vchain', view: [0, 3.4, 12] }, { weapon: 'vbomb', view: [0, 1.5, 0], bombsight: true }], limit: 2, cooldown: 10,
    },
    ferry: {
      id: 'ferry', name: 'Ferry', type: 'fly', blurb: 'Armored transport: pilot plus four passengers who keep their own weapons.',
      health: 950, mass: 2200, radius: 3.6, length: 10, height: 2.8,
      maxSpeed: 62, accel: 24, boost: 18, lift: 20, energy: 120, regen: 12, boostDrain: 22,
      turnRate: 1.5, drag: 0.006, seats: [{ weapon: null, view: [0, 4.2, 15] }, { free: true }, { free: true }, { free: true }, { free: true }], limit: 1, cooldown: 12,
    },
    crawler: {
      id: 'crawler', name: 'Crawler', type: 'hover', blurb: 'Two-seat hover tank. Pilot fires a chain cannon; the gunner runs a heavy cannon turret.',
      health: 1150, mass: 3000, radius: 3.1, length: 7, height: 2.2, hover: 1.7,
      maxSpeed: 44, accel: 20, boost: 14, lift: 0, energy: 120, regen: 12, boostDrain: 24,
      turnRate: 1.6, drag: 0.004, seats: [{ weapon: 'vchain', view: [0, 4, 12] }, { weapon: 'vshell', view: [0, 4.6, 10], turret: true }], limit: 2, cooldown: 12,
    },
  };
  const VEHICLE_ORDER = ['gnat', 'talon', 'ferry', 'crawler'];

  const DEFAULT_LOADOUTS = {
    light: { armor: 'light', weapons: ['ripper', 'rotary', 'lobber'], pack: 'capacitor', grenade: 'grenade', mine: 'mine' },
    medium: { armor: 'medium', weapons: ['ripper', 'rotary', 'plasma', 'lobber'], pack: 'aegis', grenade: 'grenade', mine: 'mine' },
    heavy: { armor: 'heavy', weapons: ['ripper', 'rotary', 'plasma', 'mortar', 'lobber'], pack: 'aegis', grenade: 'grenade', mine: 'mine' },
    scout: { armor: 'scout', weapons: ['ripper', 'limpet'], pack: 'capacitor', grenade: 'flare', mine: 'staticmine' },
    engineer: { armor: 'engineer', weapons: ['ripper', 'rotary', 'arc'], pack: 'dp_sentry', grenade: 'empgren', mine: 'mine' },
    assault: { armor: 'assault', weapons: ['ripper', 'breacher', 'scatter', 'rotary'], pack: 'thruster', grenade: 'concussion', mine: 'bouncer' },
    warden: { armor: 'warden', weapons: ['ripper', 'rotary', 'static', 'seeker'], pack: 'dp_barrier', grenade: 'smoke', mine: 'clustermine' },
    titan: { armor: 'titan', weapons: ['sunhammer', 'mortar', 'hailstorm', 'rotary', 'seeker', 'flamer'], pack: 'aegis', grenade: 'incendiary', mine: 'clustermine' },
  };

  /** Ammo a fresh loadout carries for weapon `w` in armor `armorId`. */
  function ammoFor(w, armorId, pack) {
    const def = WEAPONS[w];
    if (!def || def.ammo == null) return null;
    const base = typeof def.ammo === 'object' ? def.ammo[armorId] || 0 : def.ammo * (ARMORS[armorId].ammoMul || 1);
    return Math.max(1, Math.round(base * (pack === 'munitions' ? 1.5 : 1)));
  }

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

  /** Validate / repair a loadout so it never exceeds what the armor allows. */
  function sanitizeLoadout(raw) {
    const armorId = raw && ARMORS[raw.armor] ? raw.armor : 'light';
    const armor = ARMORS[armorId];
    const dflt = DEFAULT_LOADOUTS[armorId];
    let pack = raw && PACKS[raw.pack] ? raw.pack : dflt.pack;
    if (!PACKS[pack].armors.includes(armorId)) pack = dflt.pack;
    const seen = new Set();
    const weapons = [];
    const list = raw && Array.isArray(raw.weapons) ? raw.weapons : dflt.weapons;
    for (const w of list) {
      const def = WEAPONS[w];
      if (!def || def.hidden || def.kind === 'repair' || seen.has(w)) continue;
      if (!def.armors.includes(armorId)) continue;
      seen.add(w);
      weapons.push(w);
      if (weapons.length >= armor.maxWeapons) break;
    }
    if (!weapons.length) weapons.push('ripper');
    if (pack === 'mender' || armorId === 'engineer') weapons.push('mender');
    const grenade = raw && GRENADES[raw.grenade] ? raw.grenade : dflt.grenade;
    const mine = raw && MINES[raw.mine] ? raw.mine : dflt.mine;
    return { armor: armorId, weapons, pack, grenade, mine };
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
    vbay: { health: 400, name: 'Vehicle Bay' },
  };

  const SCORING = {
    kill: 1,
    carrierKill: 2,
    flagGrab: 1,
    flagReturn: 2,
    flagCap: 5,
    defend: 1,
    structureKill: 2,
    deployableKill: 1,
    vehicleKill: 3,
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
    ABILITY: 2048, // armor ability (Q)
    PACK: 4096, // use pack: deploy (R)
    ENTER: 8192, // enter / leave a vehicle (E)
  };

  return {
    TICK_RATE,
    DT,
    SNAPSHOT_EVERY,
    PHYS,
    ARMORS,
    ARMOR_ORDER,
    ABILITIES,
    WEAPONS,
    WEAPON_ORDER,
    GRENADE,
    MINE,
    GRENADES,
    GRENADE_ORDER,
    MINES,
    MINE_ORDER,
    DEPLOYABLES,
    DEPLOY_ORDER,
    VEHICLES,
    VEHICLE_ORDER,
    PACKS,
    PACK_ORDER,
    DEFAULT_LOADOUTS,
    sanitizeLoadout,
    ammoFor,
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
