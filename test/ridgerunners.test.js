const test = require('node:test');
const assert = require('node:assert/strict');

const defs = require('../public/rr/shared/defs.js');
const physics = require('../public/rr/shared/physics.js');
const projectile = require('../public/rr/shared/projectile.js');
const { World } = require('../public/rr/shared/world.js');
const { generateMap } = require('../games/ridgerunners/mapgen.js');
const { Match, normaliseConfig } = require('../games/ridgerunners/match.js');
const Ridgerunners = require('../games/ridgerunners');

const maps = new Map();
function map(id) {
  if (!maps.has(id)) maps.set(id, generateMap(id));
  return maps.get(id);
}

function fakeSocket() {
  const sent = [];
  return { readyState: 1, sent, send: (s) => sent.push(JSON.parse(s)) };
}

test('game definition is registered as a realtime game with its own client', () => {
  assert.equal(Ridgerunners.id, 'ridgerunners');
  assert.equal(Ridgerunners.realtime, true);
  assert.equal(Ridgerunners.clientUrl, '/rr/');
  assert.equal(typeof Ridgerunners.createMatch, 'function');
});

test('every map generates with equally high bases and survives the network round trip', () => {
  for (const id of defs.MAP_ROTATION) {
    const m = map(id);
    const [a, b] = m.world.meta.bases;
    assert.ok(Math.abs(a.y - b.y) < 0.5, `${id}: bases at ${a.y} and ${b.y}`);
    assert.equal(m.structures.filter((s) => s.type === 'generator').length, 2);
    assert.equal(m.flags.length, 2);
    assert.equal(m.spawns[0].length, m.spawns[1].length);

    const copy = World.fromNet(JSON.parse(JSON.stringify(m.world.toNet())));
    let worst = 0;
    for (let i = 0; i < copy.heights.length; i += 97) worst = Math.max(worst, Math.abs(copy.heights[i] - m.world.heights[i]));
    assert.ok(worst <= 0.05, `${id}: height error ${worst}`);
    assert.equal(copy.boxes.length, m.world.boxes.length);
  }
});

test('map generation is deterministic', () => {
  const a = generateMap('verdant').world;
  const b = map('verdant').world;
  assert.equal(a.heightAt(123.4, -456.7), b.heightAt(123.4, -456.7));
});

test('a player stands on the ground, runs to armor top speed, and jets upward', () => {
  const { world } = map('frostline');
  const s = physics.makeMoveState(0, world.heightAt(0, 0) + 0.5, 0, 0);
  s.energy = defs.ARMORS.light.energy;

  for (let i = 0; i < 120; i++) physics.stepPlayer(s, { buttons: 0, yaw: 0, pitch: 0 }, world, { armor: 'light' });
  assert.equal(s.onGround, true);

  for (let i = 0; i < 120; i++) physics.stepPlayer(s, { buttons: defs.BTN.FWD, yaw: -Math.PI / 2, pitch: 0 }, world, { armor: 'light' });
  const run = Math.hypot(s.vx, s.vz);
  assert.ok(run > defs.ARMORS.light.runSpeed * 0.9, `run speed ${run}`);

  const startY = s.y;
  const startEnergy = s.energy;
  for (let i = 0; i < 120; i++) physics.stepPlayer(s, { buttons: defs.BTN.JET, yaw: 0, pitch: 0 }, world, { armor: 'light' });
  assert.ok(s.y > startY + 5 && s.vy > 0, `jets lift the player (${s.y - startY} m)`);
  assert.ok(s.energy < startEnergy, 'jets drain energy');
});

test('skiing keeps momentum that running friction would kill', () => {
  const world = new World({ size: 512, grid: 64, heights: new Float32Array(65 * 65), boxes: [] });
  const go = (buttons) => {
    const s = physics.makeMoveState(0, 0, 0, 0);
    s.onGround = true;
    s.vx = 40;
    for (let i = 0; i < 60; i++) physics.stepPlayer(s, { buttons, yaw: 0, pitch: 0 }, world, { armor: 'medium' });
    return Math.hypot(s.vx, s.vz);
  };
  const skiing = go(defs.BTN.JUMP);
  const walking = go(0);
  assert.ok(skiing > 35, `ski speed ${skiing}`);
  assert.ok(walking < 15, `walk speed ${walking}`);
});

test('heavier armors take less impact damage, and slow landings are free', () => {
  assert.equal(physics.impactDamage(defs.PHYS.impactThreshold - 1, 'light'), 0);
  const fast = defs.PHYS.impactThreshold + 20;
  assert.ok(physics.impactDamage(fast, 'light') > 0);
  assert.ok(physics.impactDamage(fast, 'heavy') <= physics.impactDamage(fast, 'light'));
});

test('projectiles inherit part of the shooter velocity', () => {
  const still = projectile.launchVelocity('ripper', [0, 0, -1], [0, 0, 0]);
  const moving = projectile.launchVelocity('ripper', [0, 0, -1], [30, 0, 0]);
  assert.equal(still[0], 0);
  assert.ok(moving[0] > 0 && moving[0] <= 30);
  assert.equal(moving[2], still[2]);
});

test('weapon spread is deterministic per shot so the client can predict it', () => {
  const a = projectile.applySpread([0, 0, -1], 0.05, 42, 7);
  const b = projectile.applySpread([0, 0, -1], 0.05, 42, 7);
  const c = projectile.applySpread([0, 0, -1], 0.05, 43, 7);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.ok(Math.abs(Math.hypot(...a) - 1) < 1e-6);
});

test('a projectile hits terrain and a swept segment hits a player box', () => {
  const { world } = map('verdant');
  const y = world.heightAt(0, 0);
  const p = projectile.makeProjectile(1, 'ripper', 'x', 0, [0, y + 20, 0], [0, -60, 0]);
  let hit = null;
  for (let i = 0; i < 120 && !hit; i++) {
    const r = projectile.stepProjectile(p, world, defs.DT);
    if (r && r.explode) hit = r;
  }
  assert.ok(hit, 'projectile should hit the ground');
  assert.ok(Math.abs(hit.point[1] - world.heightAt(hit.point[0], hit.point[2])) < 1.5);
  assert.ok(projectile.segPlayer(0, 1, -5, 0, 1, 5, 0, 0, 0, 0.5, 2, 0) >= 0);
  assert.equal(projectile.segPlayer(5, 1, -5, 5, 1, 5, 0, 0, 0, 0.5, 2, 0), -1);
});

test('loadouts are sanitised against armor limits', () => {
  const lance = defs.sanitizeLoadout({ armor: 'heavy', weapons: ['lance', 'mortar', 'mortar'], pack: 'nope' });
  assert.equal(lance.armor, 'heavy');
  assert.ok(!lance.weapons.includes('lance'), 'lance is light-only');
  assert.equal(lance.weapons.filter((w) => w === 'mortar').length, 1);
  assert.ok(defs.PACKS[lance.pack]);

  const many = defs.sanitizeLoadout({ armor: 'light', weapons: Object.keys(defs.WEAPONS) });
  assert.ok(many.weapons.filter((w) => w !== 'mender').length <= defs.ARMORS.light.maxWeapons);

  assert.deepEqual(defs.sanitizeLoadout(null).armor, 'light');
});

test('match config is clamped to safe values', () => {
  const c = normaliseConfig({ map: 'nowhere', teamSize: '99', scoreLimit: -3, botSkill: 'godlike' });
  assert.equal(c.map, 'rotation');
  assert.equal(c.teamSize, 16);
  assert.equal(c.scoreLimit, 1);
  assert.equal(c.botSkill, 'normal');
});

test('bots fill both teams and a short bot-only match runs without errors', () => {
  const m = new Match({ config: { map: 'cinder', teamSize: 3 } });
  m.balanceBots();
  const teams = [0, 0];
  for (const p of m.players.values()) teams[p.team]++;
  assert.deepEqual(teams, [3, 3]);
  for (let i = 0; i < 60 * 20; i++) m.tick();
  assert.equal(m.state, 'playing');
  const moved = [...m.players.values()].some((p) => p.alive && Math.hypot(p.move.vx, p.move.vz) > 5);
  assert.ok(moved, 'bots should be moving');
});

test('a human gets a welcome, snapshots, and replaces a bot on their team', () => {
  const m = new Match({ config: { map: 'frostline', teamSize: 2 } });
  m.balanceBots();
  const ws = fakeSocket();
  const p = m.addHuman('h1', 'Tester');
  m.connect('h1', ws);
  let total = 0;
  for (const q of m.players.values()) if (q.team === p.team) total++;
  assert.equal(total, 2, 'team stays at teamSize');

  const welcome = ws.sent.find((x) => x.type === 'rt-welcome');
  assert.ok(welcome);
  assert.equal(welcome.you, 'h1');
  assert.ok(welcome.world && welcome.structures.length > 0);

  m.handleMessage('h1', { type: 'rt-in', c: [[1, defs.BTN.FWD, 0, 0, 16]] });
  for (let i = 0; i < 10; i++) m.tick();
  const snap = ws.sent.find((x) => x.type === 'rt-s');
  assert.ok(snap, 'snapshot sent');
  assert.ok(Array.isArray(snap.p));
});

test('grabbing the enemy flag and touching your own flag scores a capture', () => {
  const m = new Match({ config: { map: 'verdant', teamSize: 1, scoreLimit: 3 } });
  const p = m.addHuman('h1', 'Runner');
  for (const q of [...m.players.values()]) if (q.isBot) m.players.delete(q.id);
  m.state = 'playing';
  m.spawnPlayer(p);
  p.invulnUntil = 0;

  const enemy = m.flags[1 - p.team];
  const home = m.flags[p.team];
  const put = (pos) => {
    p.move.x = pos[0];
    p.move.y = pos[1];
    p.move.z = pos[2];
  };

  put(enemy.home);
  m.updateFlags();
  assert.equal(enemy.state, 'carried');
  assert.equal(p.flag, enemy.team);

  put(home.home);
  m.updateFlags();
  assert.equal(p.flag, -1);
  assert.equal(enemy.state, 'home');
  assert.equal(m.score[p.team], 1);
  assert.equal(p.stats.caps, 1);
});
