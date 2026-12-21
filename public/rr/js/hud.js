/**
 * Ridgerunners client — HUD and menus (DOM + 2D canvas overlays).
 */
import { CONTROLS } from './input.js';

const D = window.RR.defs;
const { ARMORS, WEAPONS, WEAPON_ORDER, PACKS, PACK_ORDER, DEFAULT_LOADOUTS, sanitizeLoadout, TEAMS, MAPS } = D;
const { ABILITIES, GRENADES, GRENADE_ORDER, MINES, MINE_ORDER, DEPLOYABLES, VEHICLES, VEHICLE_ORDER, ARMOR_ORDER, ammoFor } = D;
const QC = window.RR.quickchat;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const WEAPON_LABEL = {
  ripper: 'Ripper', rotary: 'Rotary', blaster: 'Blaster', lobber: 'Lobber', plasma: 'Plasma', lance: 'Lance', mortar: 'Mortar', mender: 'Mender',
  turret: 'Turret', grenade: 'Grenade', mine: 'Mine', impact: 'Impact', oob: 'Out of bounds', suicide: 'Self-destruct', switch: 'Team switch',
  burn: 'Burned', ram: 'Run down', crash: 'Crash', vehicle: 'Vehicle explosion', bomblet: 'Bomblets',
};
for (const id of Object.keys(WEAPONS)) if (!WEAPON_LABEL[id]) WEAPON_LABEL[id] = WEAPONS[id].name;
for (const id of Object.keys(GRENADES)) if (id !== 'grenade') WEAPON_LABEL[id] = GRENADES[id].name;
for (const id of Object.keys(MINES)) if (id !== 'mine') WEAPON_LABEL[id] = MINES[id].name;
const STATUS_LABEL = [
  [512, 'CLOAKED', '#c8a0ff'], [1024, 'BURNING', '#ff8a3a'], [2048, 'SHIELDED', '#8adcff'], [4096, 'STATIC — NO REGEN', '#6ab8ff'],
  [8192, 'OVERDRIVE', '#ffcf4a'], [16384, 'ANCHORED', '#8dffb0'], [32768, 'IN SMOKE', '#c0c4c8'],
];

export class HUD {
  constructor(settings) {
    this.settings = settings;
    this.overlay = $('overlay');
    this.octx = this.overlay.getContext('2d');
    this.compass = $('compass').getContext('2d');
    this.radar = $('radar').getContext('2d');
    this.kills = [];
    this.chatLines = [];
    this.damageArcs = [];
    this.qcState = null;
    this.centerTimer = 0;
    this.bigTimer = 0;
    this.roster = [];
    this.lastWeaponsKey = '';
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.buildHelp();
    this.setCrosshair('ripper');
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.overlay.width = Math.floor(window.innerWidth * dpr);
    this.overlay.height = Math.floor(window.innerHeight * dpr);
    this.dpr = dpr;
  }

  show(id, on = true) {
    $(id).classList.toggle('hidden', !on);
  }

  isOpen(id) {
    return !$(id).classList.contains('hidden');
  }

  setTeams(teams) {
    this.teams = teams;
    $('tname0').textContent = teams[0].short;
    $('tname1').textContent = teams[1].short;
  }

  // -------------------------------------------------------------- loading
  loading(text, mapInfo) {
    this.show('loading', true);
    $('loadstatus').textContent = text;
    if (mapInfo) $('loadmap').innerHTML = `<h2>${esc(mapInfo.name)}</h2><p class="hint">${esc(mapInfo.blurb || '')}</p>`;
  }

  clickToPlay(mapInfo, team) {
    this.show('loading', false);
    this.show('clicktoplay', true);
    $('ctpmap').textContent = mapInfo.name;
    $('ctpblurb').textContent = mapInfo.blurb || '';
    const t = $('ctpteam');
    t.textContent = TEAMS[team].name;
    t.className = `c${team}`;
  }

  // ----------------------------------------------------------- crosshair
  setCrosshair(wid) {
    if (this.xhFor === wid) return;
    this.xhFor = wid;
    const el = $('crosshair');
    el.style.setProperty('--xh', this.settings.crosshair);
    const L = (x, y, w, h) => `<i style="left:${x}px;top:${y}px;width:${w}px;height:${h}px"></i>`;
    let html = '';
    switch (wid) {
      case 'rotary':
        html = L(-1, -14, 2, 7) + L(-1, 7, 2, 7) + L(-14, -1, 7, 2) + L(7, -1, 7, 2);
        break;
      case 'lance':
        html = L(-1, -24, 2, 18) + L(-1, 6, 2, 18) + L(-24, -1, 18, 2) + L(6, -1, 18, 2) + L(-1, -1, 2, 2);
        break;
      case 'mortar':
      case 'lobber':
        html = L(-12, -1, 24, 2) + L(-1, -1, 2, 14) + L(-8, 8, 16, 2) + L(-5, 16, 10, 2);
        break;
      case 'mender':
      case 'siphon':
        html = L(-1, -8, 2, 16) + L(-8, -1, 16, 2);
        break;
      case 'scatter':
      case 'flamer':
        html = L(-22, -1, 8, 2) + L(14, -1, 8, 2) + L(-1, -22, 2, 8) + L(-1, 14, 2, 8) + L(-1, -1, 2, 2);
        break;
      case 'seeker':
        html = L(-14, -14, 28, 2) + L(-14, 12, 28, 2) + L(-14, -14, 2, 28) + L(12, -14, 2, 28) + L(-1, -1, 2, 2);
        break;
      case 'needle':
        html = L(-1, -30, 2, 24) + L(-1, 6, 2, 24) + L(-30, -1, 24, 2) + L(6, -1, 24, 2);
        break;
      case 'hailstorm':
      case 'sunhammer':
        html = L(-16, -1, 32, 2) + L(-1, -1, 2, 18) + L(-10, 10, 20, 2) + L(-6, 20, 12, 2);
        break;
      default:
        html = L(-1, -10, 2, 6) + L(-1, 4, 2, 6) + L(-10, -1, 6, 2) + L(4, -1, 6, 2) + L(-1, -1, 2, 2);
    }
    el.innerHTML = html;
  }

  hitMarker(kill) {
    const el = $('hitmarker');
    el.classList.remove('show', 'kill');
    void el.offsetWidth;
    el.classList.add('show');
    if (kill) el.classList.add('kill');
  }

  damage(amount, dirAngle) {
    const f = $('damageflash');
    f.style.opacity = Math.min(0.9, 0.25 + amount / 60);
    clearTimeout(this.dmgT);
    this.dmgT = setTimeout(() => (f.style.opacity = 0), 120);
    if (dirAngle != null) this.damageArcs.push({ a: dirAngle, t: 1.2, w: Math.min(1, 0.3 + amount / 50) });
  }

  // ------------------------------------------------------------- messages
  center(text, secs = 2.5) {
    $('centermsg').textContent = text;
    this.centerTimer = secs;
  }

  big(text, color, secs = 3) {
    const el = $('bigmsg');
    el.textContent = text;
    el.style.color = color || '#fff';
    el.classList.remove('pulse');
    void el.offsetWidth;
    el.classList.add('pulse');
    this.bigTimer = secs;
  }

  killFeed(killer, victim, cause, mineId, carrier) {
    const el = document.createElement('div');
    el.className = 'kf';
    const name = (p) => (p ? `<span class="c${p.team}">${esc(p.name)}</span>` : '');
    const w = WEAPON_LABEL[cause] || cause;
    if (killer && victim && killer.id !== victim.id) {
      el.innerHTML = `${name(killer)}<span class="w">${esc(w)}${carrier ? ' · flag carrier' : ''}</span>${name(victim)}`;
    } else if (victim) {
      el.innerHTML = `${name(victim)}<span class="w">${esc(w)}</span>`;
    }
    if ((killer && killer.id === mineId) || (victim && victim.id === mineId)) el.classList.add('mine');
    $('killfeed').prepend(el);
    while ($('killfeed').children.length > 6) $('killfeed').lastChild.remove();
    setTimeout(() => el.remove(), 7000);
  }

  chat(from, text, teamOnly, qc, system) {
    const el = document.createElement('div');
    el.className = 'cl' + (teamOnly ? ' team' : '') + (qc ? ' qc' : '') + (system ? ' sys' : '');
    if (system) el.textContent = text;
    else el.innerHTML = `${teamOnly ? '<span class="tag">[TEAM]</span>' : ''}<span class="who c${from ? from.team : 's'}">${esc(from ? from.name : '???')}:</span><span class="txt">${esc(text)}</span>`;
    $('chatlog').append(el);
    while ($('chatlog').children.length > 9) $('chatlog').firstChild.remove();
    setTimeout(() => el.classList.add('old'), 9000);
    setTimeout(() => el.remove(), 10500);
  }

  openChat(team) {
    this.show('chatform', true);
    $('chatmode').textContent = team ? 'TEAM' : 'ALL';
    $('chatmode').style.color = team ? 'var(--mine)' : '#fff';
    const input = $('chatinput');
    input.value = '';
    input.focus();
    document.querySelectorAll('#chatlog .cl').forEach((c) => c.classList.remove('old'));
  }

  closeChat() {
    this.show('chatform', false);
    $('chatinput').blur();
  }

  // ------------------------------------------------------------ quick chat
  qcOpen() {
    this.qcState = 'root';
    this.renderQc();
  }

  qcClose() {
    this.qcState = null;
    this.show('qcmenu', false);
  }

  /** Feed a key while the menu is open. Returns a phrase id when complete. */
  qcKey(code) {
    if (!this.qcState) return null;
    if (code === 'Escape' || code === 'KeyV') {
      this.qcClose();
      return null;
    }
    const letter = code.startsWith('Key') ? code.slice(3) : null;
    if (!letter) return null;
    if (this.qcState === 'root') {
      const cat = QC.MENU.find((c) => c.key === letter);
      if (cat) {
        this.qcState = cat;
        this.renderQc();
      }
      return null;
    }
    const it = this.qcState.items.find((i) => i.key === letter);
    if (it) {
      this.qcClose();
      return it.id;
    }
    return null;
  }

  renderQc() {
    const el = $('qcmenu');
    if (this.qcState === 'root') {
      el.innerHTML = `<h4>Quick chat</h4>${QC.MENU.map((c) => `<div><b>${c.key}</b>${esc(c.label)}</div>`).join('')}<div class="hint">Esc to cancel</div>`;
    } else {
      el.innerHTML = `<h4>${esc(this.qcState.label)}</h4>${this.qcState.items.map((i) => `<div><b>${i.key}</b>${esc(i.text)}${i.team ? '' : ' <span class="hint">(all)</span>'}</div>`).join('')}`;
    }
    this.show('qcmenu', true);
  }

  // ------------------------------------------------------------ per-frame
  updateVitals(me, armorId, packId, speed, energyMax) {
    const a = ARMORS[armorId];
    const hpFrac = Math.max(0, me.hp / a.health);
    const hpbar = $('hpbar');
    hpbar.style.width = `${hpFrac * 100}%`;
    hpbar.className = 'fill hp' + (hpFrac < 0.25 ? ' low' : hpFrac < 0.5 ? ' mid' : '');
    $('hptext').textContent = Math.ceil(me.hp);
    $('enbar').style.width = `${Math.max(0, (me.e / energyMax) * 100)}%`;
    $('entext').textContent = Math.floor(me.e);
    $('armorname').textContent = a.name;
    $('packname').textContent = PACKS[packId] ? PACKS[packId].name : '';
    $('speed').textContent = Math.round(speed * 3.6);
    this.show('lowenergy', me.e < energyMax * 0.12 && me.alive);
  }

  updateWeapons(me) {
    const key = JSON.stringify([me.weapons, me.wi, me.ammo, me.gr, me.mi, me.rk, me.gt, me.mt, me.pc, me.pack]);
    if (key === this.lastWeaponsKey) return;
    this.lastWeaponsKey = key;
    $('weaponlist').innerHTML = me.weapons
      .map((w, i) => {
        const def = WEAPONS[w];
        const ammo = def.ammo ? me.ammo[w] || 0 : def.kind === 'beam' || def.kind === 'stream' || def.energyCost ? 'EN' : '∞';
        const empty = def.ammo && !me.ammo[w];
        return `<li class="${i === me.wi ? 'on' : ''}${empty ? ' empty' : ''}"><span><span class="k">${i + 1}</span>${esc(def.name)}</span><span class="a">${ammo}</span></li>`;
      })
      .join('');
    const gs = (GRENADES[me.gt] || GRENADES.grenade).short;
    const ms = (MINES[me.mt] || MINES.mine).short;
    const pk = PACKS[me.pack];
    const dep = pk && pk.deploy ? `<span title="${esc(pk.name)}">R ${esc(DEPLOYABLES[pk.deploy].name.toUpperCase())} <b>${me.pc}</b></span>` : '';
    $('items').innerHTML = `<span>G ${esc(gs)} <b>${me.gr}</b></span><span>F ${esc(ms)} <b>${me.mi}</b></span><span>KIT <b>${me.rk}</b></span>${dep}`;
    this.setCrosshair(me.weapons[me.wi]);
  }

  /** Ability cooldown bar. ab = [id, cooldownLeft, active] where active < 0 means a toggle that is on. */
  updateAbility(ab) {
    if (!ab) return;
    const def = ABILITIES[ab[0]];
    if (!def) return;
    const [, cd, active] = ab;
    const bar = $('abbar');
    let frac;
    let label;
    if (active < 0) {
      frac = 1;
      label = `${def.name} ON`;
      bar.className = 'fill ab active';
    } else if (active > 0) {
      frac = def.duration ? active / def.duration : 1;
      label = `${def.name} ${active.toFixed(1)}s`;
      bar.className = 'fill ab active';
    } else if (cd > 0) {
      frac = 1 - cd / def.cooldown;
      label = `${def.name} ${Math.ceil(cd)}s`;
      bar.className = 'fill ab';
    } else {
      frac = 1;
      label = `${def.name}${def.cost ? ` · ${def.cost} EN` : ''}`;
      bar.className = 'fill ab ready';
    }
    bar.style.width = `${Math.max(0, Math.min(1, frac)) * 100}%`;
    $('abname').textContent = label;
  }

  /** Vehicle hull / energy bars; info = null when on foot. */
  updateVehicle(info) {
    this.show('vehrow', !!info);
    this.show('vehenrow', !!(info && info.e != null));
    if (!info) return;
    $('vhpbar').style.width = `${Math.max(0, info.hp) * 100}%`;
    $('vhpbar').className = 'fill hp' + (info.hp < 0.25 ? ' low' : info.hp < 0.5 ? ' mid' : '');
    $('vhptext').textContent = Math.round(info.hp * 100);
    if (info.e != null) {
      $('venbar').style.width = `${Math.max(0, info.e) * 100}%`;
      $('ventext').textContent = Math.round(info.e * 100);
    }
  }

  updateStatus(flags, lockT) {
    const parts = [];
    for (const [bit, text, color] of STATUS_LABEL) if (flags & bit) parts.push(`<span style="color:${color}">${text}</span>`);
    const html = parts.join(' · ');
    if (html !== this.lastStatus) {
      this.lastStatus = html;
      $('status').innerHTML = html;
    }
    this.show('lockwarn', lockT > 0 && Math.floor(lockT * 6) % 2 === 0);
  }

  prompt(text) {
    if (text === this.lastPrompt) return;
    this.lastPrompt = text;
    $('prompt').textContent = text || '';
    this.show('prompt', !!text);
  }

  /** Vehicle bay purchase menu. */
  openVbay(info, onBuy) {
    const { counts, cooldown, online } = info;
    const rows = VEHICLE_ORDER.map((k) => {
      const v = VEHICLES[k];
      const n = counts[k] || 0;
      const full = n >= v.limit;
      const seats = v.seats.length === 1 ? 'Pilot only' : `${v.seats.length} seats`;
      const dis = full || !online || cooldown > 0;
      return `<button class="btn lo-opt ${dis ? 'locked' : ''}" data-veh="${k}" ${dis ? 'disabled' : ''}><b>${esc(v.name)}</b><small>${esc(v.blurb)}</small><div class="lo-stats">${v.type === 'fly' ? 'Flyer' : 'Hover'} · hull ${v.health} · ${seats} · ${Math.round(v.maxSpeed * 3.6)} km/h · ${n}/${v.limit} in service</div></button>`;
    }).join('');
    const note = !online ? '<p class="warn">The bay is offline — repair it or restore base power.</p>' : cooldown > 0 ? `<p class="warn">Recharging: ${Math.ceil(cooldown)} s</p>` : '<p class="hint">Pick a vehicle. It is assembled on the launch pad and you board it as pilot. E enters and leaves vehicles.</p>';
    $('vbaybody').innerHTML = `${note}<div class="lo-col">${rows}</div>`;
    $('vbaybody').querySelectorAll('[data-veh]').forEach((b) => b.addEventListener('click', () => {
      onBuy(b.dataset.veh);
      this.show('vbay', false);
    }));
    this.show('vbay', true);
  }

  updateScore(score, timeLeft, state, stateTime) {
    $('score0').textContent = score[0];
    $('score1').textContent = score[1];
    let t = timeLeft;
    if (state === 'warmup') t = Math.max(0, 6 - stateTime);
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    $('clock').textContent = state === 'warmup' ? `0:${String(Math.ceil(t)).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
    $('clock').style.color = state === 'playing' && t < 60 ? 'var(--warn)' : '#fff';
  }

  updateFlags(flags, myTeam, nameOf) {
    const parts = [];
    flags.forEach((f, i) => {
      const el = $(`flag${i}`);
      el.className = 'flagicon' + (f[0] === 1 ? ' taken' : f[0] === 2 ? ' dropped' : '');
      if (f[0] === 1) {
        const who = nameOf(f[4]);
        parts.push(i === myTeam ? `Our flag taken by ${who}` : `${who} has the enemy flag`);
      } else if (f[0] === 2) {
        parts.push(i === myTeam ? `Our flag dropped — returns in ${f[5]}s` : `Enemy flag dropped (${f[5]}s)`);
      }
    });
    $('flagstatus').textContent = parts.join('   ·   ');
  }

  updateCenterWidgets(me, dt, extra) {
    if (this.centerTimer > 0) {
      this.centerTimer -= dt;
      if (this.centerTimer <= 0) $('centermsg').textContent = '';
    }
    if (this.bigTimer > 0) {
      this.bigTimer -= dt;
      if (this.bigTimer <= 0) $('bigmsg').textContent = '';
    }
    const ring = $('stationring');
    if (me.st > 0 && me.alive) {
      ring.classList.remove('hidden');
      ring.style.setProperty('--p', Math.min(1, me.st));
    } else ring.classList.add('hidden');
    this.show('oob', me.oob > 0 && me.alive);
    if (this.settings.showNet && extra) {
      $('netinfo').textContent = `${extra.fps} fps\n${extra.ping} ms\n${extra.kbps} kB/s`;
    } else $('netinfo').textContent = '';
  }

  drawCompass(yaw, markers) {
    const g = this.compass;
    const W = 640;
    const H = 38;
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(8,14,22,.55)';
    g.fillRect(0, 8, W, 22);
    const fov = Math.PI * 0.75; // degrees visible across the strip
    const head = -yaw; // heading clockwise from north (-Z)
    g.font = '11px Consolas, monospace';
    g.textAlign = 'center';
    for (let d = 0; d < 360; d += 15) {
      const a = (d * Math.PI) / 180;
      let diff = a - head;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) > fov / 2) continue;
      const x = W / 2 + (diff / (fov / 2)) * (W / 2);
      const major = d % 45 === 0;
      g.fillStyle = 'rgba(207,232,255,.75)';
      g.fillRect(x - 0.5, major ? 10 : 14, 1, major ? 8 : 4);
      if (major) {
        const label = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' }[d];
        g.fillStyle = d === 0 ? '#ffcf4a' : '#cfe8ff';
        g.fillText(label, x, 28);
      }
    }
    for (const m of markers) {
      let diff = m.bearing - head;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      const clamped = Math.max(-fov / 2, Math.min(fov / 2, diff));
      const x = W / 2 + (clamped / (fov / 2)) * (W / 2);
      g.fillStyle = m.color;
      g.beginPath();
      g.moveTo(x, 8);
      g.lineTo(x - 5, 0);
      g.lineTo(x + 5, 0);
      g.closePath();
      g.fill();
      if (Math.abs(diff) > fov / 2) g.globalAlpha = 0.5;
      g.globalAlpha = 1;
    }
    g.fillStyle = '#fff';
    g.fillRect(W / 2 - 1, 6, 2, 26);
  }

  drawRadar(me, yaw, blips, range = 260) {
    const g = this.radar;
    const S = 200;
    const R = S / 2;
    g.clearRect(0, 0, S, S);
    g.save();
    g.beginPath();
    g.arc(R, R, R - 1, 0, Math.PI * 2);
    g.clip();
    g.strokeStyle = 'rgba(140,200,255,.18)';
    for (const r of [0.33, 0.66]) {
      g.beginPath();
      g.arc(R, R, R * r, 0, Math.PI * 2);
      g.stroke();
    }
    g.beginPath();
    g.moveTo(R, 0); g.lineTo(R, S); g.moveTo(0, R); g.lineTo(S, R);
    g.stroke();
    // sweep
    const sweep = (performance.now() / 1000) % 3 / 3 * Math.PI * 2;
    const grd = g.createConicGradient ? g.createConicGradient(sweep, R, R) : null;
    if (grd) {
      grd.addColorStop(0, 'rgba(120,255,170,.18)');
      grd.addColorStop(0.08, 'rgba(120,255,170,0)');
      grd.addColorStop(1, 'rgba(120,255,170,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, S, S);
    }
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    for (const b of blips) {
      const dx = b.x - me.x;
      const dz = b.z - me.z;
      // rotate so forward is up
      const rx = dx * cos - dz * sin;
      const rz = dx * sin + dz * cos;
      let px = R + (rx / range) * R;
      let py = R + (rz / range) * R;
      const d = Math.hypot(px - R, py - R);
      if (d > R - 6) {
        if (!b.edge) continue;
        px = R + ((px - R) / d) * (R - 6);
        py = R + ((py - R) / d) * (R - 6);
      }
      g.fillStyle = b.color;
      if (b.shape === 'flag') {
        g.fillRect(px - 1, py - 7, 2, 10);
        g.beginPath();
        g.moveTo(px + 1, py - 7);
        g.lineTo(px + 8, py - 5);
        g.lineTo(px + 1, py - 2);
        g.fill();
      } else if (b.shape === 'square') {
        g.fillRect(px - 3, py - 3, 6, 6);
      } else if (b.shape === 'tri') {
        g.beginPath();
        g.moveTo(px, py - 5);
        g.lineTo(px - 4, py + 3);
        g.lineTo(px + 4, py + 3);
        g.fill();
      } else {
        g.beginPath();
        g.arc(px, py, b.size || 3, 0, Math.PI * 2);
        g.fill();
      }
      if (b.dy) {
        g.fillStyle = 'rgba(255,255,255,.7)';
        g.fillRect(px - 2, b.dy > 0 ? py - 7 : py + 5, 4, 1);
      }
    }
    g.restore();
    // self
    g.fillStyle = '#fff';
    g.beginPath();
    g.moveTo(R, R - 7);
    g.lineTo(R - 5, R + 5);
    g.lineTo(R, R + 2);
    g.lineTo(R + 5, R + 5);
    g.closePath();
    g.fill();
  }

  /**
   * In-world markers: list of { x, y (screen px), label, sub, color, kind, behind }
   * and damage direction arcs.
   */
  drawOverlay(markers, dt) {
    const g = this.octx;
    const dpr = this.dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, window.innerWidth, window.innerHeight);
    g.textAlign = 'center';
    for (const m of markers) {
      g.globalAlpha = m.alpha == null ? 1 : m.alpha;
      if (m.kind === 'flag') {
        const s = 9;
        g.strokeStyle = m.color;
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(m.x, m.y - s);
        g.lineTo(m.x + s, m.y);
        g.lineTo(m.x, m.y + s);
        g.lineTo(m.x - s, m.y);
        g.closePath();
        g.stroke();
        g.fillStyle = m.color;
        g.font = '700 12px Segoe UI, Arial';
        g.fillText(m.label, m.x, m.y - 14);
        g.font = '11px Consolas, monospace';
        g.fillStyle = '#fff';
        g.fillText(m.sub, m.x, m.y + 22);
      } else if (m.kind === 'name') {
        g.font = '600 12px Segoe UI, Arial';
        g.fillStyle = 'rgba(0,0,0,.5)';
        g.fillText(m.label, m.x + 1, m.y + 1);
        g.fillStyle = m.color;
        g.fillText(m.label, m.x, m.y);
        if (m.hp != null) {
          g.fillStyle = 'rgba(0,0,0,.5)';
          g.fillRect(m.x - 18, m.y + 4, 36, 4);
          g.fillStyle = m.hp > 0.5 ? '#6f6' : m.hp > 0.25 ? '#fd4' : '#f55';
          g.fillRect(m.x - 18, m.y + 4, 36 * m.hp, 4);
        }
        if (m.flag) {
          g.fillStyle = m.flagColor;
          g.fillRect(m.x - 1, m.y - 26, 2, 12);
          g.beginPath();
          g.moveTo(m.x + 1, m.y - 26);
          g.lineTo(m.x + 10, m.y - 23);
          g.lineTo(m.x + 1, m.y - 20);
          g.fill();
        }
      } else if (m.kind === 'struct') {
        g.font = '11px Segoe UI, Arial';
        g.fillStyle = m.color;
        g.fillText(m.label, m.x, m.y - 8);
        g.fillStyle = 'rgba(0,0,0,.5)';
        g.fillRect(m.x - 22, m.y - 4, 44, 4);
        g.fillStyle = m.hp > 0.5 ? '#6f6' : m.hp > 0.25 ? '#fd4' : '#f55';
        g.fillRect(m.x - 22, m.y - 4, 44 * m.hp, 4);
      } else if (m.kind === 'dot') {
        g.fillStyle = m.color;
        g.beginPath();
        g.arc(m.x, m.y, 3, 0, Math.PI * 2);
        g.fill();
      }
    }
    g.globalAlpha = 1;
    // damage arcs around the crosshair
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    for (let i = this.damageArcs.length - 1; i >= 0; i--) {
      const a = this.damageArcs[i];
      a.t -= dt;
      if (a.t <= 0) {
        this.damageArcs.splice(i, 1);
        continue;
      }
      g.strokeStyle = `rgba(255,40,40,${Math.min(1, a.t) * 0.8})`;
      g.lineWidth = 6 * a.w + 2;
      g.beginPath();
      const ang = a.a - Math.PI / 2;
      g.arc(cx, cy, 90, ang - 0.35, ang + 0.35);
      g.stroke();
    }
  }

  // -------------------------------------------------------------- screens
  deathScreen(show, killerName, cause, respawnIn) {
    this.show('death', show);
    if (!show) return;
    $('deathby').textContent = killerName ? `${killerName} — ${WEAPON_LABEL[cause] || cause}` : WEAPON_LABEL[cause] || '';
    $('respawnhint').textContent = respawnIn > 0 ? `Respawn in ${respawnIn.toFixed(1)}s` : 'Click to respawn';
  }

  scoreboard(show, roster, myId, score, mapName, timeText) {
    this.show('scoreboard', show);
    if (!show) return;
    $('sbhead').innerHTML = `<span>${esc(mapName)}</span><span>Capture the flag</span><span>${esc(timeText)}</span>`;
    const teamHtml = (t) => {
      const list = roster.filter((p) => p.team === t).sort((a, b) => b.score - a.score);
      const rows = list
        .map((p) => `<tr class="${p.id === myId ? 'me' : ''}${p.alive ? '' : ' dead'}"><td><span class="c${t}">${esc(p.name)}</span>${p.bot ? '<span class="bot">BOT</span>' : ''}</td><td>${ARMORS[p.armor] ? ARMORS[p.armor].name[0] : ''}</td><td>${p.score}</td><td>${p.kills}</td><td>${p.deaths}</td><td>${p.caps}</td><td>${p.grabs}</td><td>${p.returns}</td><td>${p.bot ? '–' : p.ping}</td></tr>`)
        .join('');
      return `<div class="sbteam"><h3 class="c${t}"><span>${esc(TEAMS[t].name)}</span><span>${score[t]}</span></h3><table><thead><tr><th>Name</th><th>Arm</th><th>Score</th><th>K</th><th>D</th><th>Caps</th><th>Grabs</th><th>Ret</th><th>Ping</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    };
    $('sbteams').innerHTML = teamHtml(0) + teamHtml(1);
  }

  endScreen(show, info) {
    this.show('endscreen', show);
    if (!show) return;
    const { winner, mvp, nextName, secs, roster, score } = info;
    $('endtitle').textContent = 'Match over';
    $('endnext').textContent = `Next map: ${nextName} in ${Math.ceil(secs)}s`;
    const win = winner < 0 ? '<div class="endwin">Draw</div>' : `<div class="endwin c${winner}">${esc(TEAMS[winner].name)} wins</div>`;
    const mvpHtml = mvp ? `<p style="text-align:center">MVP: <b class="c${mvp.team}">${esc(mvp.name)}</b> — ${mvp.score} pts, ${mvp.caps} caps, ${mvp.kills} kills</p>` : '';
    const top = (key, label) => {
      const best = roster.slice().sort((a, b) => b[key] - a[key])[0];
      return best && best[key] > 0 ? `<span>${label}: <b class="c${best.team}">${esc(best.name)}</b> (${best[key]})</span>` : '';
    };
    $('endbody').innerHTML = `${win}<p style="text-align:center;font-size:28px;font-family:var(--mono)">${score[0]} — ${score[1]}</p>${mvpHtml}<div class="menubtns" style="justify-content:center;gap:24px">${top('caps', 'Most caps')}${top('kills', 'Most kills')}${top('returns', 'Most returns')}</div>`;
  }

  // -------------------------------------------------------------- loadout
  openLoadout(current, onSave) {
    this.loState = JSON.parse(JSON.stringify(current));
    this.loSave = onSave;
    this.renderLoadout();
    this.show('loadout', true);
  }

  renderLoadout() {
    const lo = this.loState;
    lo.grenade = lo.grenade || 'grenade';
    lo.mine = lo.mine || 'mine';
    const armor = ARMORS[lo.armor];
    const weaponsChosen = lo.weapons.filter((w) => w !== 'mender');
    const ab = ABILITIES[armor.ability];
    const armorsHtml = ARMOR_ORDER.map((id) => {
      const a = ARMORS[id];
      const abl = ABILITIES[a.ability];
      const notes = [!a.canPilot ? 'cannot pilot' : '', !a.canCarryFlag ? 'cannot carry flag' : ''].filter(Boolean).join(' · ');
      return `<button class="btn lo-opt ${lo.armor === a.id ? 'on' : ''}" data-armor="${a.id}"><b>${esc(a.name)}</b><small>${esc(a.blurb)}</small><div class="lo-stats">HP ${a.health} · EN ${a.energy} · RUN ${a.runSpeed} · WPN ${a.maxWeapons} · Q: ${esc(abl.name)}${notes ? ` · ${notes}` : ''}</div></button>`;
    }).join('');
    const weaponsHtml = WEAPON_ORDER.filter((w) => WEAPONS[w].kind !== 'repair' && !WEAPONS[w].hidden)
      .map((w) => {
        const d = WEAPONS[w];
        const allowed = d.armors.includes(lo.armor);
        const on = weaponsChosen.includes(w);
        const n = ammoFor(w, lo.armor, lo.pack);
        const ammo = n != null ? `ammo ${n}` : 'energy';
        const dmg = d.damage ? `dmg ${d.damage}${d.pellets ? `×${d.pellets}` : ''}${d.radius ? ` · blast ${d.radius}m` : ''} · ` : '';
        return `<button class="btn lo-opt ${on ? 'on' : ''} ${allowed ? '' : 'locked'}" data-weapon="${w}" ${allowed ? '' : 'disabled'}><b>${esc(d.name)}</b><small>${esc(d.desc)}</small><div class="lo-stats">${dmg}${ammo}${allowed ? '' : ` · ${d.armors.map((a) => ARMORS[a].name).join('/')} only`}</div></button>`;
      })
      .join('');
    const packsHtml = PACK_ORDER.map((p) => {
      const pk = PACKS[p];
      const allowed = !pk.armors || pk.armors.includes(lo.armor);
      const extra = pk.deploy ? `<div class="lo-stats">${pk.charges * (lo.armor === 'engineer' ? 2 : 1)} charge(s) · team limit ${DEPLOYABLES[pk.deploy].limit}${allowed ? '' : ' · not for this armor'}</div>` : '';
      return `<button class="btn lo-opt ${lo.pack === p ? 'on' : ''} ${allowed ? '' : 'locked'}" data-pack="${p}" ${allowed ? '' : 'disabled'}><b>${esc(pk.name)}</b><small>${esc(pk.desc)}</small>${extra}</button>`;
    }).join('');
    const chip = (kind, id, def, on) => `<button class="btn chip ${on ? 'on' : ''}" data-${kind}="${id}" title="${esc(def.desc)}">${esc(def.name)}</button>`;
    const grenHtml = GRENADE_ORDER.map((g) => chip('gren', g, GRENADES[g], lo.grenade === g)).join('');
    const mineHtml = MINE_ORDER.map((m) => chip('minet', m, MINES[m], lo.mine === m)).join('');
    $('loadoutbody').innerHTML = `
      <div class="lo-grid">
        <div class="lo-col"><h4>Armor</h4>${armorsHtml}</div>
        <div class="lo-col"><h4>Weapons <span class="lo-count">${weaponsChosen.length}/${armor.maxWeapons}</span></h4>${weaponsHtml}</div>
        <div class="lo-col"><h4>Pack</h4>${packsHtml}</div>
      </div>
      <div class="lo-items">
        <div><h4>Ability (Q): ${esc(ab.name)}</h4><small>${esc(ab.desc)}</small></div>
        <div><h4>Grenades ×${armor.grenades + (lo.pack === 'munitions' ? 2 : 0)}</h4>${grenHtml}<small>${esc(GRENADES[lo.grenade].desc)}</small></div>
        <div><h4>Mines ×${armor.mines + (lo.pack === 'munitions' ? 1 : 0)}</h4>${mineHtml}<small>${esc(MINES[lo.mine].desc)}</small></div>
      </div>
      <div class="lo-presets">
        <button class="btn" data-preset="light">Capper</button>
        <button class="btn" data-preset="scout">Infiltrator</button>
        <button class="btn" data-preset="medium">Midfield</button>
        <button class="btn" data-preset="assault">Assault</button>
        <button class="btn" data-preset="heavy">Heavy defense</button>
        <button class="btn" data-preset="warden">Warden</button>
        <button class="btn" data-preset="engineer">Engineer</button>
        <button class="btn" data-preset="titan">Colossus</button>
        <button class="btn" data-preset="sniper">Lance sniper</button>
        <span style="flex:1"></span>
        <button class="btn primary" data-save>Save loadout</button>
      </div>`;
    const body = $('loadoutbody');
    const refresh = () => {
      const fixed = sanitizeLoadout(lo);
      lo.weapons = fixed.weapons;
      lo.pack = fixed.pack;
      this.renderLoadout();
    };
    body.querySelectorAll('[data-armor]').forEach((b) => b.addEventListener('click', () => {
      lo.armor = b.dataset.armor;
      refresh();
    }));
    body.querySelectorAll('[data-weapon]').forEach((b) => b.addEventListener('click', () => {
      const w = b.dataset.weapon;
      let list = lo.weapons.filter((x) => x !== 'mender');
      if (list.includes(w)) list = list.filter((x) => x !== w);
      else if (list.length < armor.maxWeapons) list.push(w);
      else {
        list.shift();
        list.push(w);
      }
      lo.weapons = list;
      this.renderLoadout();
    }));
    body.querySelectorAll('[data-pack]').forEach((b) => b.addEventListener('click', () => {
      lo.pack = b.dataset.pack;
      refresh();
    }));
    body.querySelectorAll('[data-gren]').forEach((b) => b.addEventListener('click', () => {
      lo.grenade = b.dataset.gren;
      this.renderLoadout();
    }));
    body.querySelectorAll('[data-minet]').forEach((b) => b.addEventListener('click', () => {
      lo.mine = b.dataset.minet;
      this.renderLoadout();
    }));
    const presets = {
      ...DEFAULT_LOADOUTS,
      sniper: { armor: 'light', weapons: ['lance', 'ripper', 'rotary'], pack: 'capacitor', grenade: 'flare', mine: 'mine' },
    };
    body.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
      this.loState = JSON.parse(JSON.stringify(presets[b.dataset.preset]));
      this.renderLoadout();
    }));
    body.querySelector('[data-save]').addEventListener('click', () => {
      const clean = sanitizeLoadout(this.loState);
      this.loSave(clean);
      this.show('loadout', false);
    });
  }

  // ------------------------------------------------------------- big map
  drawBigMap(world, mapImage, blips, me) {
    const c = $('bigmapcanvas');
    const g = c.getContext('2d');
    const S = c.width;
    g.drawImage(mapImage, 0, 0, S, S);
    const toPx = (x, z) => [((x + world.half) / world.size) * S, ((z + world.half) / world.size) * S];
    // mission area
    const m = world.missionHalf;
    const [ax, ay] = toPx(-m, -m);
    const [bx, by] = toPx(m, m);
    g.strokeStyle = 'rgba(255,60,60,.7)';
    g.setLineDash([8, 6]);
    g.strokeRect(ax, ay, bx - ax, by - ay);
    g.setLineDash([]);
    for (const b of blips) {
      const [px, py] = toPx(b.x, b.z);
      g.fillStyle = b.color;
      if (b.shape === 'flag') {
        g.fillRect(px - 1.5, py - 12, 3, 16);
        g.beginPath();
        g.moveTo(px + 1.5, py - 12);
        g.lineTo(px + 13, py - 8);
        g.lineTo(px + 1.5, py - 4);
        g.fill();
      } else if (b.shape === 'square') {
        g.fillRect(px - 4, py - 4, 8, 8);
      } else {
        g.beginPath();
        g.arc(px, py, b.size || 4, 0, Math.PI * 2);
        g.fill();
      }
      if (b.label) {
        g.font = '12px Segoe UI, Arial';
        g.fillStyle = '#fff';
        g.fillText(b.label, px + 7, py + 4);
      }
    }
    if (me) {
      const [px, py] = toPx(me.x, me.z);
      g.save();
      g.translate(px, py);
      g.rotate(-me.yaw);
      g.fillStyle = '#fff';
      g.beginPath();
      g.moveTo(0, -10);
      g.lineTo(-7, 7);
      g.lineTo(0, 3);
      g.lineTo(7, 7);
      g.closePath();
      g.fill();
      g.restore();
    }
  }

  // ---------------------------------------------------------------- menus
  buildHelp() {
    const keys = CONTROLS.map(([k, v]) => `<div><span>${esc(v)}</span><kbd>${esc(k)}</kbd></div>`).join('');
    const weapons = WEAPON_ORDER.map((w) => `<b>${esc(WEAPONS[w].name)}</b> — ${esc(WEAPONS[w].desc)}`).join('<br>');
    const armors = ARMOR_ORDER.map((a) => `<b>${esc(ARMORS[a].name)}</b> — ${esc(ARMORS[a].blurb)} <i>Q: ${esc(ABILITIES[ARMORS[a].ability].name)}</i> — ${esc(ABILITIES[ARMORS[a].ability].desc)}`).join('<br>');
    const items = [...GRENADE_ORDER.map((g) => GRENADES[g]), ...MINE_ORDER.map((m) => MINES[m])].map((d) => `<b>${esc(d.name)}</b> — ${esc(d.desc)}`).join('<br>');
    const deps = Object.values(DEPLOYABLES).map((d) => `<b>${esc(d.name)}</b> — ${esc(d.desc)}`).join('<br>');
    const vehs = VEHICLE_ORDER.map((k) => `<b>${esc(VEHICLES[k].name)}</b> — ${esc(VEHICLES[k].blurb)}`).join('<br>');
    $('helpbody').innerHTML = `
      <div class="helpgrid">${keys}</div>
      <div class="helptext">
        <h3>Capture the flag</h3>
        Grab the enemy flag from its stand and touch your own flag while it is home to capture. If a carrier dies, the flag drops
        with the carrier's momentum — teammates touch a dropped flag to return it, enemies touch it to pick it up. Dropped flags return on their own after 40 seconds.
        Press <kbd>X</kbd> to toss the flag to a teammate.
        <h3>Skiing and jetting</h3>
        Hold <kbd>Space</kbd> on the ground to ski: friction disappears and gravity accelerates you down slopes. Ski down one hill and up the next to
        keep your speed; crest a ridge and you launch. Your jetpack burns energy — use short bursts to clear ridges and keep momentum, then glide.
        Projectiles inherit part of your velocity, so lead your shots and account for your own speed. Landing hard against a slope hurts.
        <h3>Bases</h3>
        Each base has a generator powering its turrets, inventory stations and sensor pylon. Destroy the enemy generator to shut them down;
        repair your own with the Mender Pack. Step onto a powered inventory station to equip your saved loadout and resupply.
        Sensor pylons reveal enemies on your team's radar.
        <h3>Armor frames and abilities</h3>${armors}
        <h3>Weapons</h3>${weapons}
        <h3>Grenades and mines</h3>Choose one grenade type and one mine type in the loadout screen.<br>${items}
        <h3>Deployables</h3>
        Deploy packs carry one or more devices (engineers carry double). Aim at flat ground within 7 m and press <kbd>R</kbd>.
        Walls face across your view. Each team has a limit per device type; static weapons knock devices offline for a few seconds.<br>${deps}
        <h3>Vehicles</h3>
        Walk up to your base's vehicle bay terminal and press <kbd>E</kbd> to order a vehicle; it is assembled on the launch pad.
        Press <kbd>E</kbd> near a vehicle to board (pilot seat first if your armor can fly), and again to bail out. Pilots steer with the mouse,
        thrust with <kbd>W</kbd>/<kbd>S</kbd>, strafe with <kbd>A</kbd>/<kbd>D</kbd>, climb with <kbd>Space</kbd> and boost with the jet key.
        Gunners aim their own turret. Empty vehicles self-destruct after two minutes. Crashing hurts the hull and everyone inside.<br>${vehs}
      </div>`;
  }

  buildMenu(state, handlers) {
    const s = this.settings;
    const opts = (list, val) => list.map(([v, l]) => `<option value="${v}" ${String(val) === String(v) ? 'selected' : ''}>${l}</option>`).join('');
    $('menubody').innerHTML = `
      <div class="setrow"><span>Mouse sensitivity</span><input type="range" min="0.3" max="6" step="0.1" value="${s.sensitivity}" data-set="sensitivity"><span id="sensval">${s.sensitivity}</span></div>
      <div class="setrow"><span>Field of view</span><input type="range" min="70" max="120" step="1" value="${s.fov}" data-set="fov"><span id="fovval">${s.fov}</span></div>
      <div class="setrow"><span>Volume</span><input type="range" min="0" max="1" step="0.05" value="${s.volume}" data-set="volume"></div>
      <div class="setrow"><span>Invert mouse Y</span><select data-set="invertY">${opts([['false', 'Off'], ['true', 'On']], s.invertY)}</select></div>
      <div class="setrow"><span>Jet key</span><select data-set="jetKey">${opts([['mouse2', 'Right mouse + Shift'], ['shift', 'Shift only'], ['both', 'Both']], s.jetKey)}</select></div>
      <div class="setrow"><span>Graphics quality (reload)</span><select data-set="quality">${opts([['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], s.quality)}</select></div>
      <div class="setrow"><span>Crosshair colour</span><select data-set="crosshair">${opts([['#8dffb0', 'Green'], ['#ffffff', 'White'], ['#ffd54a', 'Yellow'], ['#ff5a8a', 'Pink'], ['#4cc3ff', 'Cyan']], s.crosshair)}</select></div>
      <div class="setrow"><span>View bob</span><select data-set="viewBob">${opts([['true', 'On'], ['false', 'Off']], s.viewBob)}</select></div>
      <div class="setrow"><span>Show FPS / ping</span><select data-set="showNet">${opts([['true', 'On'], ['false', 'Off']], s.showNet)}</select></div>
      <div class="menubtns">
        <button class="btn" data-act="loadout">Loadout</button>
        <button class="btn" data-act="team">Switch team</button>
        <button class="btn" data-act="help">Field manual</button>
        <button class="btn danger" data-act="suicide">Self-destruct</button>
        ${state.isHost ? '<button class="btn danger" data-act="lobby">End match → lobby</button>' : ''}
        <button class="btn danger" data-act="leave">Leave game</button>
      </div>`;
    $('menubody').querySelectorAll('[data-set]').forEach((el) => {
      el.addEventListener('input', () => {
        const k = el.dataset.set;
        let v = el.value;
        if (['sensitivity', 'fov', 'volume'].includes(k)) v = parseFloat(v);
        if (['invertY', 'showNet', 'viewBob'].includes(k)) v = v === 'true';
        if (k === 'sensitivity') $('sensval').textContent = v;
        if (k === 'fov') $('fovval').textContent = v;
        handlers.setting(k, v);
      });
    });
    $('menubody').querySelectorAll('[data-act]').forEach((el) => el.addEventListener('click', () => handlers.action(el.dataset.act)));
  }
}
