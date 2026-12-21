# VDev Arena — Multiplayer Game Platform

A complete, LAN-friendly real-time multiplayer party game platform built from `Windsor/vDev101/003-multiplayer`.

Two games are included:

- **Imposter Who?**: every player joins from their own device, receives private role information, gives clues in turn, votes, and sees server-authoritative results.
- **Ridgerunners**: a 3D jetpack-and-skiing team capture-the-flag shooter played in the browser. Up to 32 players share one match, and bots fill empty slots. See [Ridgerunners](#ridgerunners) below.

## Features

- Real-time WebSocket rooms with four-character join codes
- Server-authoritative game state and private per-player views
- Rejoin support after refresh via session storage
- Host-controlled lobby settings and round start
- One-tap SMS invite link from the lobby with room code and invite URL that pre-fills the join form
- Configurable clue rounds before voting, defaulting to 2 and capped at 3
- Automatic result resolution as soon as every player votes
- Mobile-friendly Nocturne-style dark technical UI
- Health endpoint at `/health`
- Automated unit tests plus a full multi-client smoke test
- Realtime game support (used by Ridgerunners): authoritative tick loop, own client page, join in progress

## Run locally

```bash
npm install
npm start
```

The server binds to `0.0.0.0` and prints both local and LAN URLs.

## Test

```bash
npm test
```

## Smoke test the full multiplayer flow

Terminal 1:

```bash
PORT=8765 npm start
```

Terminal 2:

```bash
PORT=8765 node smoke.js
```

## Game architecture

- `server.js`: Express static server + WebSocket room lifecycle
- `games/registry.js`: register available games
- `games/imposter.js`: server-side game definition, setup, phases, actions, private views
- `public/js/client.js`: generic client renderer for server-sent view sections
- `public/css/styles.css`: Nocturne-inspired visual system

To add another game, create a new module in `games/` with `setup`, `initialPhase`, `phases`, and `configSchema`, then add it to `games/registry.js`.

A game can instead set `realtime: true`, `clientUrl` and `createMatch(room)`. The platform then runs the lobby as usual. When the host starts, it hands every player to the game's own client page and routes all `rt-*` WebSocket messages to the match object. Ridgerunners works this way.

## Ridgerunners

An original sci-fi CTF shooter built around movement. Power armor has a jetpack that runs on a shared energy budget. Holding **Space** on the ground drops almost all friction, so you can ski down slopes and carry speed into the next jump. Projectiles inherit part of your velocity, so leading shots at speed is the core skill.

### Playing

1. `npm install && npm start`
2. Open the server URL, create a room, pick **Ridgerunners**, and choose the map, team size, bot skill, capture limit and time limit.
3. Others join with the room code, including after the match has started. Bots fill each team up to the team size and step aside when humans join.
4. The host presses Start. Everyone moves to `/rr/`. Click the view to lock the mouse.

Steal the enemy flag from its stand and touch it to your own flag while yours is at home. Destroying the enemy **generator** takes their turrets, inventory stations and sensor offline until someone repairs it.

| Key | Action |
| --- | --- |
| W A S D | Move |
| Space (tap / hold) | Jump / ski |
| Right mouse or Shift | Jetpack |
| Left mouse | Fire (hold to spin up or charge some weapons) |
| 1–8, wheel, Z | Select weapon / previous weapon |
| Q | Armor ability |
| R | Use deploy pack (aim at the ground within 7 m) |
| E | Board or leave a vehicle; open the vehicle bay menu at its terminal |
| G / F / H | Grenade / mine / repair kit |
| X | Toss the flag |
| V | Quick-chat menu (e.g. V → A → A) |
| T / Y | Chat to all / team |
| Tab, M, I | Scoreboard, tactical map, loadout |
| C, K | Third person, self-destruct |
| Right mouse while dead | Respawn at your team's Rally Beacon |
| F1, Esc | Field manual, menu and settings |

#### Armor and abilities

Every frame has its own ability on **Q**.

| Armor | Weapons | Ability | Role |
| --- | --- | --- | --- |
| Skimmer (light) | 3 | Blink Dash: burst of speed in the direction you are moving | Flag runner |
| Wisp (scout) | 2 | Phase Veil: toggle cloak; drains energy, breaks when you fire, get hit or take the flag | Infiltrator |
| Vanguard (medium) | 4 | Adrenal Surge: refill energy, then double regeneration | All-rounder |
| Striker (assault) | 4 | Overdrive: +35% weapon damage, +25% jet thrust | Aggressive medium |
| Artificer (engineer) | 3 | Nanite Cloud: heals allies, repairs structures and vehicles, cleanses burns and static | Builder: built-in Mender Beam, double deploy charges |
| Bastion (heavy) | 5 | Bulwark: 60% damage reduction for 4.5 s, slower movement | Walking artillery |
| Warden | 4 | Aegis Dome: bubble that destroys enemy projectiles for 6 s | Heavy support |
| Colossus (titan) | 6 | Siege Anchor: toggle root, +30% damage, −40% damage taken | Siege; cannot carry the flag or pilot |

#### Weapons

Some weapons are limited to certain frames; the loadout editor shows which.

- **Ripper Disc**: splash disc, the all-rounder, disc-jumps.
- **Rotary Gun**: spin-up chaingun.
- **Pulse Blaster**: energy sidearm whose shots ricochet once.
- **Lobber**: bouncing grenade launcher.
- **Plasma Caster**: tight, brutal blast.
- **Scattergun**: nine-pellet shotgun.
- **Needle Driver**: near-instant magnetic slugs for marksmen.
- **Breacher Rockets**: fast dumb-fire rockets.
- **Lance Rifle**: energy-scaled hitscan sniper.
- **Arc Caster**: lightning that chains to two more enemies and saps energy.
- **Siphon Beam**: drains an enemy's energy into yours and grounds jetters.
- **Pyre Projector**: flamethrower that sets targets alight.
- **Seeker Rack**: homing missiles that lock onto jetting or airborne players and vehicles. Targets see a lock warning, and decoy flares pull missiles away.
- **Limpet Launcher**: sticky charges that cling to players, vehicles and walls.
- **Static Cannon**: EMP shell that drains energy, stops regeneration and knocks deployables and vehicles offline.
- **Siege Mortar**: huge fusion blast.
- **Hailstorm Mortar**: shell that bursts into bouncing bomblets.
- **Sunhammer** (Colossus only): charge for 1.2 s, then a slow sun detonates in a massive blast.
- **Mender Beam**: repairs teammates, structures, deployables and vehicles.

#### Grenades and mines

Pick one grenade type and one mine type in the loadout editor.

- **Grenades:**
  - Frag
  - Concussion: huge knockback, knocks the flag loose
  - Decoy Flare: diverts missiles
  - Static: EMP
  - Incendiary: fire pool
  - Smoke: hides everyone inside from turrets, sensors and markers
- **Mines:**
  - Proximity
  - Leaper: springs to chest height
  - Static: drains energy
  - Cluster: scatters bomblets

#### Packs and deployables

**Packs:**
- **Capacitor**: faster energy.
- **Aegis**: energy absorbs damage.
- **Mender**: repair beam.
- **Munitions**: more ammo, grenades and mines.
- **Thruster**: stronger jets.
- **Ghost**: hidden from sensors and radar; turrets only see you up close.

**Deploy packs** carry a limited number of charges, restocked at inventory stations and depots. Each deployable has a team limit and can be destroyed, repaired or scrambled by EMP.
- **Sentry Turret**
- **Seeker Nest**: anti-air missiles.
- **Field Depot**: remote inventory station.
- **Watcher Pylon**: motion sensor that also sees cloaked enemies.
- **Hush Emitter**: jams enemy radar and turrets around teammates.
- **Barrier Field**: blocks enemies and their fire; teammates pass through.
- **Blast Wall**
- **Relay Pads**: a linked teleporter pair.
- **Launch Plate**
- **Rally Beacon**: forward spawn.

#### Vehicles

Each base has a vehicle bay. Press **E** at its terminal to buy a vehicle. It appears on the pad and you board as pilot. Bays have a cooldown and per-team limits, and go offline with the generator.

| Vehicle | Seats | Notes |
| --- | --- | --- |
| Gnat | 1 | Fast scout flyer, twin blasters |
| Talon | 2 | Gunship: pilot chain cannon, bombardier drops gravity bombs |
| Ferry | 5 | Armored transport; passengers fire their own weapons |
| Crawler | 2 | Hover tank: pilot chain cannon, gunner heavy cannon turret |

- **Controls:** jet boosts, and empty vehicles can be hijacked.
- **Hazards:** ramming hurts both sides, and EMP disables vehicles.
- **Destruction:** when a vehicle is destroyed, its crew are thrown clear and hurt.
- **Bots** use every armor, weapon, grenade, mine, ability and deployable, but do not drive vehicles.

**Maps:** Frostline Basin (snow, day), Cinder Reach (ash badlands, dusk), Verdant Divide (green hills, central ridge), Duskmoor (night moorland, mist).

You can change your loadout at any time with **I**. It applies at your next spawn or the next time you use an inventory station or field depot. Settings (sensitivity, FOV, invert Y, volume, quality, crosshair, view bob, jet key) persist in local storage.

### Architecture

- `public/rr/shared/`: UMD modules loaded by both server and browser. They hold the definitions (`defs.js`), heightmap and box collision world (`world.js`), player movement (`physics.js`), projectile simulation (`projectile.js`, including homing and sticky charges), vehicle flight and hover physics (`vehicle.js`) and quick-chat phrases.
- `games/ridgerunners/mapgen.js`: deterministic, seeded, point-symmetric terrain plus base, flag stand and structure layout.
- `games/ridgerunners/match.js`: authoritative 60 Hz simulation. It covers weapons, damage, splash and knockback, abilities, status effects (burn, EMP, cloak), flags, structures, deployables, vehicles, turrets, sensors, spawns and scoring, with 20 Hz snapshots.
- `games/ridgerunners/bots.js`: bot brains with offense, defense, midfield, raider and engineer roles, and four skill tiers. Bots ski, jet, lead their shots and run flags.
- `public/rr/js/`: three.js client.
  - Client-side prediction with server reconciliation, for both on-foot movement and the vehicle you pilot.
  - Interpolated remote players.
  - Predicted projectiles.
  - Procedural models, sky, terrain, particles and weather.
  - Synthesised positional audio.
  - Full HUD: radar, compass, markers, kill feed, scoreboard, loadout editor and tactical map.

All art and sound is generated in code, so the game ships with no asset files.

