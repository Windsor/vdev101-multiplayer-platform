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
| Left mouse | Fire |
| 1–8, wheel, Q | Select weapon |
| G / F / H | Grenade / mine / repair kit |
| X | Toss the flag |
| V | Quick-chat menu (e.g. V → A → A) |
| T / Y | Chat to all / team |
| Tab, M, I | Scoreboard, tactical map, loadout |
| C, K | Third person, self-destruct |
| F1, Esc | Field manual, menu and settings |

**Armor:** Skimmer (light: fastest, 3 weapons, can carry the Lance Rifle), Vanguard (medium: 4 weapons), Bastion (heavy: 5 weapons, can carry the Siege Mortar).

**Weapons:** Ripper Disc (splash disc, the all-rounder), Rotary Gun (spin-up chaingun), Pulse Blaster (energy, ricochets), Lobber (bouncing grenades), Plasma Caster, Lance Rifle (energy-scaled hitscan sniper), Siege Mortar, and the Mender Beam (repairs players and structures).

**Packs:** Capacitor (faster energy), Aegis (energy absorbs damage), Mender (repair beam), Munitions (more ammo).

**Maps:** Frostline Basin (snow, day), Cinder Reach (ash badlands, dusk), Verdant Divide (green hills, central ridge), Duskmoor (night moorland, mist).

You can change your loadout at any time with **I**. It applies at your next spawn or the next time you use an inventory station. Settings (sensitivity, FOV, invert Y, volume, quality, crosshair, view bob, jet key) persist in local storage.

### Architecture

- `public/rr/shared/`: UMD modules loaded by both server and browser. They hold the definitions (`defs.js`), heightmap and box collision world (`world.js`), player movement (`physics.js`), projectile simulation (`projectile.js`) and quick-chat phrases.
- `games/ridgerunners/mapgen.js`: deterministic, seeded, point-symmetric terrain plus base, flag stand and structure layout.
- `games/ridgerunners/match.js`: authoritative 60 Hz simulation. It covers weapons, damage, splash and knockback, flags, structures, turrets, sensors, spawns and scoring, with 20 Hz snapshots.
- `games/ridgerunners/bots.js`: bot brains with offense, defense, midfield, raider and engineer roles, and four skill tiers. Bots ski, jet, lead their shots and run flags.
- `public/rr/js/`: three.js client.
  - Client-side prediction with server reconciliation.
  - Interpolated remote players.
  - Predicted projectiles.
  - Procedural models, sky, terrain, particles and weather.
  - Synthesised positional audio.
  - Full HUD: radar, compass, markers, kill feed, scoreboard, loadout editor and tactical map.

All art and sound is generated in code, so the game ships with no asset files.

