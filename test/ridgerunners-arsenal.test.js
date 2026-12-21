// Tests for the expanded arsenal: armor abilities, grenade/mine types,
// deployables and vehicles.
const test = require('node:test');
const assert = require('node:assert/strict');

const defs = require('../public/rr/shared/defs.js');
const vehicle = require('../public/rr/shared/vehicle.js');
const { World } = require('../public/rr/shared/world.js');
const { Match } = require('../games/ridgerunners/match.js');

const { BTN, ARMORS, ABILITIES, DEPLOYABLES, VEHICLES } = defs;

// one human, no bots, match already playing
function soloMatch(mapId, loadout) {
  const m = new Match({ config: { map: mapId, teamSize: 1 } });
  const p = m.addHuman('h1', 'Tester');
  for (const q of [...m.players.values()]) if (q.isBot) m.players.delete(q.id);
  m.state = 'playing';
  m.stateTime = 100;
  if (loadout) p.pending = defs.sanitizeLoadout(loadout);
  m.spawnPlayer(p);
  p.invulnUntil = 0;
  return { m, p };
}

function addEnemy(m, armor) {
  const q = m.addHuman('h2', 'Enemy');
  q.team = 1 - m.players.get('h1').team;
  q.pending = defs.sanitizeLoadout({ armor: armor || 'medium' });
  m.spawnPlayer(q);
  q.invulnUntil = 0;
  return q;
}

// a flat open spot in the mission area, away from flags and structures
function flatSpot(m) {
  const w = m.world;
  for (let r = 40; r < 600; r += 13) {
    for (let a = 0; a < Math.PI * 2; a += 0.37) {
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      if (!w.insideMission(x, z)) continue;
      const h = w.heightAt(x, z);
      const flat = [[3, 0], [-3, 0], [0, 3], [0, -3]].every(([dx, dz]) => Math.abs(w.heightAt(x + dx, z + dz) - h) < 0.6);
      if (!flat) continue;
      if (w.boxesNear(x - 12, z - 12, x + 12, z + 12, []).length) continue;
      if (m.structures.some((s) => Math.hypot(s.pos[0] - x, s.pos[2] - z) < 25)) continue;
      if (m.flags.some((f) => Math.hypot(f.home[0] - x, f.home[2] - z) < 25)) continue;
      return [x, w.groundAt(x, z, h + 5, 0.3, 0), z];
    }
  }
  throw new Error('no flat spot');
}

function put(p, pos) {
  p.move.x = pos[0];
  p.move.y = pos[1];
  p.move.z = pos[2];
  p.move.vx = p.move.vy = p.move.vz = 0;
  p.move.onGround = true;
}

const cmd = (buttons = 0, yaw = 0, pitch = 0) => ({ seq: 1, buttons, yaw, pitch, w: 0 });

test('every armor has an ability and the new loadout slots are sanitised', () => {
  for (const id of defs.ARMOR_ORDER) {
    const a = ARMORS[id];
    assert.ok(ABILITIES[a.ability], `${id} ability ${a.ability}`);
  }
  const lo = defs.sanitizeLoadout({ armor: 'titan', weapons: ['sunhammer', 'lance'], pack: 'dp_sentry', grenade: 'empgren', mine: 'nope' });
  assert.equal(lo.armor, 'titan');
  assert.equal(lo.grenade, 'empgren');
  assert.ok(defs.MINES[lo.mine], 'unknown mine falls back to a real one');
  assert.ok(!lo.weapons.includes('lance'));
  assert.equal(ARMORS.titan.canPilot, false);
  assert.equal(ARMORS.titan.canCarryFlag, false);
  // hidden turret / vehicle weapons can never be equipped
  const hidden = defs.sanitizeLoadout({ armor: 'heavy', weapons: ['vbolt', 'turret', 'sentry', 'nest'] });
  for (const w of hidden.weapons) assert.ok(!defs.WEAPONS[w].hidden, `${w} should be hidden`);
});

test('engineer frames get double deployable charges', () => {
  const eng = soloMatch('verdant', { armor: 'engineer', pack: 'dp_sentry' }).p;
  const med = soloMatch('verdant', { armor: 'medium', pack: 'dp_sentry' }).p;
  assert.equal(eng.packCharges, med.packCharges * 2);
});

test('adrenal surge refills energy and then goes on cooldown', () => {
  const { m, p } = soloMatch('cinder', { armor: 'medium' });
  p.move.energy = 3;
  m.useAbility(p, cmd());
  assert.equal(p.move.energy, ARMORS.medium.energy);
  assert.ok(p.surgeUntil > m.stateTime);
  assert.ok(m.modsFor(p).regenMul >= 2);
  p.move.energy = 3;
  m.useAbility(p, cmd());
  assert.equal(p.move.energy, 3, 'second use is blocked by the cooldown');
});

test('bulwark and siege anchor cut incoming damage; anchor toggles', () => {
  const a = soloMatch('cinder', { armor: 'heavy', pack: 'capacitor' });
  const e1 = addEnemy(a.m);
  a.p.hp = 1000;
  a.m.applyDamage(a.p, 100, e1, 'plasma');
  const plain = 1000 - a.p.hp;
  a.p.hp = 1000;
  a.m.useAbility(a.p, cmd());
  assert.ok(a.p.bulwarkUntil > a.m.stateTime);
  a.m.applyDamage(a.p, 100, e1, 'plasma');
  assert.ok(Math.abs(1000 - a.p.hp - plain * (1 - ABILITIES.bulwark.reduce)) < 1e-6);

  const t = soloMatch('cinder', { armor: 'titan', pack: 'capacitor' });
  const e2 = addEnemy(t.m);
  t.m.useAbility(t.p, cmd());
  assert.equal(t.p.anchored, true);
  assert.ok(t.m.modsFor(t.p).anchored);
  t.p.hp = 1000;
  t.m.applyDamage(t.p, 100, e2, 'plasma');
  assert.ok(1000 - t.p.hp < 100 * (1 - ABILITIES.anchor.reduce) + 1e-6);
  t.m.stateTime += ABILITIES.anchor.cooldown + 0.1;
  t.m.useAbility(t.p, cmd());
  assert.equal(t.p.anchored, false);
});

test('phase veil cloaks, drains energy and breaks on damage', () => {
  const { m, p } = soloMatch('frostline', { armor: 'scout' });
  const e = addEnemy(m);
  m.useAbility(p, cmd());
  assert.equal(p.cloak, true);
  assert.equal(m.modsFor(p).drain, ABILITIES.veil.drain);
  p.hp = 500;
  m.applyDamage(p, 20, e, 'plasma');
  assert.equal(p.cloak, false);
});

test('blink dash throws the player in the direction of the movement keys', () => {
  const { m, p } = soloMatch('verdant', { armor: 'light' });
  put(p, flatSpot(m));
  p.move.energy = 60;
  p.move.yaw = 0;
  m.useAbility(p, cmd(BTN.RIGHT, 0, 0));
  // yaw 0 faces -Z, so right is +X
  assert.ok(p.move.vx > ABILITIES.blink.speed - 1);
  assert.ok(Math.abs(p.move.vz) < 1e-6);
});

test('a deployed barrier blocks enemies but lets teammates through', () => {
  const { m, p } = soloMatch('verdant', { armor: 'engineer', pack: 'dp_barrier' });
  const spot = flatSpot(m);
  put(p, spot);
  p.move.yaw = 0;
  p.move.pitch = -0.6;
  const charges = p.packCharges;
  m.usePack(p);
  const s = m.structures.find((q) => q.type === 'barrier');
  assert.ok(s, 'barrier placed');
  assert.equal(p.packCharges, charges - 1);
  assert.ok(m.world.boxes.some((b) => b.dyn === 'd' + s.id) || m.world.boxes.some((b) => b.id === 'd' + s.id));

  // a ray through the middle of the wall along Z
  const cx = (s.wall.min[0] + s.wall.max[0]) / 2;
  const cy = s.wall.min[1] + 1.5;
  const cz = (s.wall.min[2] + s.wall.max[2]) / 2;
  const enemyRay = m.world.raycast(cx, cy, cz + 5, cx, cy, cz - 5, 0, 1 - p.team);
  const friendRay = m.world.raycast(cx, cy, cz + 5, cx, cy, cz - 5, 0, p.team);
  assert.ok(enemyRay, 'enemy fire is blocked');
  assert.ok(!friendRay, 'own team passes');

  m.removeDeployable(s, null, true);
  assert.ok(!m.world.raycast(cx, cy, cz + 5, cx, cy, cz - 5, 0, 1 - p.team), 'box removed with the structure');
});

test('deployables refuse steep, crowded or out-of-reach placements and respect team limits', () => {
  const { m, p } = soloMatch('cinder', { armor: 'engineer', pack: 'dp_rally' });
  put(p, flatSpot(m));
  p.move.pitch = 1.2; // aiming at the sky
  assert.equal(m.findPlacement(p, DEPLOYABLES.sentry).ok, false);

  const flag = m.flags[p.team];
  put(p, flag.home);
  p.move.pitch = -1.2;
  const r = m.findPlacement(p, DEPLOYABLES.sentry);
  assert.equal(r.ok, false);

  // rally: only one per team, a new one replaces the old
  put(p, flatSpot(m));
  p.move.pitch = -0.7;
  m.usePack(p);
  p.move.x += 12;
  m.usePack(p);
  assert.equal(m.structures.filter((s) => s.type === 'rally' && s.team === p.team).length, 1);
});

test('an EMP drains energy and scrambles deployables', () => {
  const { m, p } = soloMatch('verdant', { armor: 'engineer', pack: 'dp_sentry' });
  put(p, flatSpot(m));
  p.move.pitch = -0.6;
  m.usePack(p);
  const s = m.structures.find((q) => q.type === 'sentry');
  assert.ok(s);
  const e = addEnemy(m);
  put(e, [s.pos[0] + 2, s.pos[1], s.pos[2]]);
  e.move.energy = 80;
  const pr = { id: -1, w: defs.WEAPONS.static, wid: 'static', owner: e.id, team: e.team, vx: 0, vy: -1, vz: 0, age: 1 };
  m.explode(pr, s.pos.slice(), null, null);
  assert.ok(s.empUntil > m.stateTime, 'sentry scrambled');
  // the thrower's own team isn't drained, but nearby enemies of the thrower are
  put(p, [s.pos[0] - 2, s.pos[1], s.pos[2]]);
  p.move.energy = 80;
  m.explode(pr, s.pos.slice(), null, null);
  assert.ok(p.move.energy < 80);
  assert.ok(m.modsFor(p).noRegen);
});

test('pilots board, take hull damage instead of armor, and bail out with E', () => {
  const { m, p } = soloMatch('verdant', { armor: 'medium' });
  const spot = flatSpot(m);
  put(p, spot);
  const v = m.spawnVehicle('gnat', p.team, [spot[0] + 3, spot[1], spot[2]], 0);
  m.tryEnter(p);
  assert.equal(p.vehicle, v.id);
  assert.equal(p.seat, 0);
  assert.equal(v.seats[0], p.id);

  const e = addEnemy(m);
  const hp = p.hp;
  assert.equal(m.applyDamage(p, 50, e, 'plasma'), 0);
  assert.equal(p.hp, hp);
  m.damageVehicle(v, 50, e, 'plasma');
  assert.equal(v.hp, VEHICLES.gnat.health - 50);

  m.runSeatCommand(p, cmd(BTN.ENTER), BTN.ENTER, false);
  assert.equal(p.vehicle, null);
  assert.equal(v.seats[0], null);
});

test('titans cannot pilot; destroying a vehicle throws its crew clear and hurts them', () => {
  const { m, p } = soloMatch('cinder', { armor: 'titan', pack: 'capacitor' });
  const spot = flatSpot(m);
  put(p, spot);
  const gnat = m.spawnVehicle('gnat', p.team, [spot[0] + 3, spot[1], spot[2]], 0);
  m.tryEnter(p);
  assert.equal(p.vehicle, null, 'one-seat gnat has no passenger seat for a titan');
  m.vehicles.delete(gnat.id);

  const ferry = m.spawnVehicle('ferry', p.team, [spot[0] - 3, spot[1], spot[2]], 0);
  m.tryEnter(p);
  assert.equal(p.vehicle, ferry.id);
  assert.ok(p.seat > 0, 'titan rides as a passenger');

  const e = addEnemy(m);
  p.hp = ARMORS.titan.health;
  m.damageVehicle(ferry, 1e6, e, 'plasma');
  assert.ok(!m.vehicles.has(ferry.id));
  assert.equal(p.vehicle, null);
  assert.ok(p.hp <= ARMORS.titan.health * 0.6, `crew hurt: ${p.hp}`);
});

test('enemies can hijack an empty vehicle but not one with crew', () => {
  const { m, p } = soloMatch('frostline', { armor: 'light' });
  const spot = flatSpot(m);
  put(p, spot);
  const v = m.spawnVehicle('crawler', 1 - p.team, [spot[0] + 4, spot[1], spot[2]], 0);
  m.tryEnter(p);
  assert.equal(p.vehicle, v.id);
  assert.equal(v.team, p.team);

  const e = addEnemy(m);
  put(e, [spot[0] + 4, spot[1], spot[2] + 2]);
  m.tryEnter(e);
  assert.equal(e.vehicle, null);
});

test('the vehicle bay sells vehicles to its own team with a cooldown and limits', () => {
  const { m, p } = soloMatch('verdant', { armor: 'medium' });
  const bay = m.structures.find((s) => s.type === 'vbay' && s.team === p.team);
  assert.ok(bay, 'each base has a vehicle bay');
  put(p, bay.pos);
  m.buyVehicle(p, 'talon', bay.id);
  assert.equal(m.vehicles.size, 1);
  assert.ok(p.vehicle, 'buyer boards straight away');
  m.runSeatCommand(p, cmd(BTN.ENTER), BTN.ENTER, false);
  put(p, bay.pos);
  m.buyVehicle(p, 'gnat', bay.id);
  assert.equal(m.vehicles.size, 1, 'bay is recharging (and the pad is occupied)');

  const enemyBay = m.structures.find((s) => s.type === 'vbay' && s.team !== p.team);
  put(p, enemyBay.pos);
  m.stateTime += 999;
  m.buyVehicle(p, 'gnat', enemyBay.id);
  assert.equal(m.vehicles.size, 1, 'cannot buy from the enemy bay');
});

test('client vehicle prediction replays to exactly the server state', () => {
  const { m, p } = soloMatch('cinder', { armor: 'medium' });
  const spot = flatSpot(m);
  put(p, spot);
  const v = m.spawnVehicle('gnat', p.team, [spot[0] + 3, spot[1], spot[2]], 0);
  m.tryEnter(p);
  assert.equal(p.vehicle, v.id);

  const clientWorld = World.fromNet(JSON.parse(JSON.stringify(m.world.toNet())));
  const start = vehicle.makeVehicleState('gnat', 0, 0, 0, 0);
  vehicle.copyVehicleState(start, v.s);

  const cmds = [];
  for (let i = 0; i < 180; i++) {
    const buttons = (i < 120 ? BTN.FWD : 0) | (i % 40 < 25 ? BTN.JET : 0) | (i > 60 && i < 90 ? BTN.LEFT : 0);
    cmds.push({ seq: p.lastSeq + 1 + i, buttons, yaw: Math.sin(i / 30) * 0.8, pitch: -0.1, w: 16 });
  }
  // the server queues at most 40 commands, so feed them as a client would
  for (let i = 0; i < cmds.length; i += 20) {
    m.handleMessage('h1', { type: 'rt-in', c: cmds.slice(i, i + 20).map((c) => [c.seq, c.buttons, c.yaw, c.pitch, c.w]) });
    for (let k = 0; k < 20; k++) m.tick();
  }
  for (let k = 0; k < 10; k++) m.tick();
  assert.equal(p.vehicle, v.id, 'still flying');

  for (const c of cmds) vehicle.stepVehicle(start, c, clientWorld, { team: p.team });
  const moved = Math.hypot(v.s.x - spot[0], v.s.z - spot[2]);
  assert.ok(moved > 20, `gnat flew ${moved.toFixed(1)} m`);
  for (const k of ['x', 'y', 'z']) {
    assert.ok(Math.abs(start[k] - v.s[k]) < 0.05, `${k}: client ${start[k]} server ${v.s[k]}`);
  }
});

test('an abandoned vehicle settles on the ground', () => {
  const { m, p } = soloMatch('verdant', { armor: 'medium' });
  const spot = flatSpot(m);
  const v = m.spawnVehicle('crawler', p.team, [spot[0], spot[1] + 6, spot[2]], 0);
  for (let i = 0; i < 60 * 4; i++) m.tick();
  assert.ok(m.vehicles.has(v.id));
  assert.ok(Math.abs(v.s.vy) < 0.5, `vy ${v.s.vy}`);
  assert.ok(v.s.y < spot[1] + 4, `y ${v.s.y} ground ${spot[1]}`);
});
