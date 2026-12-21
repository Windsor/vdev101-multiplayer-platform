/**
 * Ridgerunners client — procedural audio.
 *
 * Every sound is synthesised at runtime with WebAudio: filtered noise for
 * jets, skis, wind and explosions; oscillator sweeps for weapons; short
 * melodic stingers for flag events. Positional sounds use PannerNodes driven
 * by the camera as the listener.
 */
export class Audio {
  constructor(settings) {
    this.settings = settings;
    this.ctx = null;
    this.loops = {};
    this.remoteJets = new Map();
    this.lastPlay = {};
  }

  /** Must be called from a user gesture. */
  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -16;
    this.comp.ratio.value = 4;
    this.master = ctx.createGain();
    this.master.gain.value = this.settings.volume;
    this.master.connect(this.comp);
    this.comp.connect(ctx.destination);
    this.sfx = ctx.createGain();
    this.sfx.connect(this.master);
    this.ui = ctx.createGain();
    this.ui.gain.value = 0.8;
    this.ui.connect(this.master);

    // shared noise buffers
    this.noise = this.makeNoise(2, 'white');
    this.brown = this.makeNoise(2, 'brown');

    // continuous loops for the local player
    this.loops.jet = this.makeLoop(this.brown, 'lowpass', 900, 0.8, this.sfx);
    this.loops.jetHiss = this.makeLoop(this.noise, 'bandpass', 2400, 1.2, this.sfx);
    this.loops.ski = this.makeLoop(this.noise, 'bandpass', 3800, 2.2, this.sfx);
    this.loops.wind = this.makeLoop(this.noise, 'bandpass', 500, 0.6, this.sfx);
    this.loops.spin = this.makeOscLoop('sawtooth', 120, this.sfx, 'lowpass', 1400);
    this.loops.repair = this.makeOscLoop('sine', 520, this.sfx, 'lowpass', 3000);
    this.loops.ambient = this.makeLoop(this.brown, 'lowpass', 220, 0.5, this.sfx);
    this.loops.engine = this.makeOscLoop('sawtooth', 70, this.sfx, 'lowpass', 600);
    this.loops.engineHiss = this.makeLoop(this.noise, 'bandpass', 1200, 0.8, this.sfx);
    this.loops.burn = this.makeLoop(this.brown, 'lowpass', 700, 0.7, this.sfx);
    this.loops.stream = this.makeOscLoop('sine', 300, this.sfx, 'lowpass', 2000);
    this.loops.ambient.gain.gain.value = 0.05;
  }

  setVolume(v) {
    this.settings.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  makeNoise(seconds, kind) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (kind === 'brown') {
        last = (last + 0.02 * w) / 1.02;
        d[i] = last * 3.5;
      } else d[i] = w;
    }
    return buf;
  }

  makeLoop(buffer, type, freq, q, dest) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.loopStart = Math.random();
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = 0;
    src.connect(f).connect(g).connect(dest);
    src.start(0, Math.random() * buffer.duration);
    return { src, filter: f, gain: g };
  }

  makeOscLoop(type, freq, dest, ftype, ffreq) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const f = ctx.createBiquadFilter();
    f.type = ftype;
    f.frequency.value = ffreq;
    const g = ctx.createGain();
    g.gain.value = 0;
    osc.connect(f).connect(g).connect(dest);
    osc.start();
    return { osc, filter: f, gain: g };
  }

  setLoop(name, gain, freq, rate) {
    const l = this.loops[name];
    if (!l) return;
    const t = this.ctx.currentTime;
    l.gain.gain.setTargetAtTime(gain, t, 0.05);
    if (freq != null) {
      if (l.filter && l.src) l.filter.frequency.setTargetAtTime(freq, t, 0.08);
      if (l.osc) l.osc.frequency.setTargetAtTime(freq, t, 0.05);
    }
    if (rate != null && l.src) l.src.playbackRate.setTargetAtTime(rate, t, 0.1);
  }

  /** Update the listener from the camera. */
  setListener(pos, fwd, up) {
    if (!this.ctx) return;
    const L = this.ctx.listener;
    const t = this.ctx.currentTime;
    if (L.positionX) {
      L.positionX.setValueAtTime(pos.x, t);
      L.positionY.setValueAtTime(pos.y, t);
      L.positionZ.setValueAtTime(pos.z, t);
      L.forwardX.setValueAtTime(fwd.x, t);
      L.forwardY.setValueAtTime(fwd.y, t);
      L.forwardZ.setValueAtTime(fwd.z, t);
      L.upX.setValueAtTime(up.x, t);
      L.upY.setValueAtTime(up.y, t);
      L.upZ.setValueAtTime(up.z, t);
    } else {
      L.setPosition(pos.x, pos.y, pos.z);
      L.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z);
    }
  }

  /** Destination node for a sound at a world position (or non-positional if pos is null). */
  out(pos, ref = 12, max = 900) {
    if (!pos) return this.sfx;
    const p = this.ctx.createPanner();
    p.panningModel = 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = ref;
    p.maxDistance = max;
    p.rolloffFactor = 1.1;
    if (p.positionX) {
      p.positionX.value = pos[0];
      p.positionY.value = pos[1];
      p.positionZ.value = pos[2];
    } else p.setPosition(pos[0], pos[1], pos[2]);
    p.connect(this.sfx);
    return p;
  }

  // ---------------------------------------------------------------- voices
  noiseBurst(dest, { t = 0, dur = 0.3, type = 'lowpass', f0 = 2000, f1 = 200, q = 1, gain = 0.8, attack = 0.002, buffer } = {}) {
    const ctx = this.ctx;
    const now = ctx.currentTime + t;
    const src = ctx.createBufferSource();
    src.buffer = buffer || this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, now);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), now + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(gain, now + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(f).connect(g).connect(dest);
    src.start(now, Math.random() * 1.5);
    src.stop(now + dur + 0.05);
  }

  tone(dest, { t = 0, type = 'sine', f0 = 440, f1 = null, dur = 0.2, gain = 0.4, attack = 0.005, filter = null } = {}) {
    const ctx = this.ctx;
    const now = ctx.currentTime + t;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, now);
    if (f1) o.frequency.exponentialRampToValueAtTime(Math.max(10, f1), now + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(gain, now + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    let node = o;
    if (filter) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = filter;
      o.connect(f);
      node = f;
    }
    node.connect(g).connect(dest);
    o.start(now);
    o.stop(now + dur + 0.05);
  }

  throttle(key, ms) {
    const now = performance.now();
    if (this.lastPlay[key] && now - this.lastPlay[key] < ms) return false;
    this.lastPlay[key] = now;
    return true;
  }

  // ------------------------------------------------------------ catalogue
  play(name, pos, intensity = 1) {
    if (!this.ctx) return;
    const near = pos ? this.out(pos) : this.sfx;
    switch (name) {
      case 'fire-ripper':
        this.tone(near, { type: 'sine', f0: 180, f1: 60, dur: 0.25, gain: 0.7 });
        this.noiseBurst(near, { dur: 0.18, f0: 3000, f1: 400, gain: 0.35, type: 'bandpass', q: 0.8 });
        this.tone(near, { type: 'triangle', f0: 900, f1: 1400, dur: 0.12, gain: 0.12, t: 0.02 });
        break;
      case 'fire-rotary':
        if (!this.throttle('rot' + (pos ? 'r' : 'l'), 50)) return;
        this.noiseBurst(near, { dur: 0.06, f0: 5000, f1: 900, gain: 0.35, type: 'bandpass', q: 1.2 });
        this.tone(near, { type: 'square', f0: 220, f1: 110, dur: 0.05, gain: 0.12 });
        break;
      case 'fire-blaster':
        this.tone(near, { type: 'square', f0: 1400, f1: 300, dur: 0.16, gain: 0.25, filter: 3000 });
        this.tone(near, { type: 'sine', f0: 2200, f1: 600, dur: 0.1, gain: 0.15 });
        break;
      case 'fire-lobber':
        this.tone(near, { type: 'sine', f0: 140, f1: 70, dur: 0.18, gain: 0.6 });
        this.noiseBurst(near, { dur: 0.12, f0: 1200, f1: 300, gain: 0.3 });
        break;
      case 'fire-plasma':
        this.noiseBurst(near, { dur: 0.35, f0: 600, f1: 2400, gain: 0.45, type: 'bandpass', q: 2 });
        this.tone(near, { type: 'sawtooth', f0: 90, f1: 180, dur: 0.3, gain: 0.2, filter: 800 });
        break;
      case 'fire-lance':
        this.tone(near, { type: 'sawtooth', f0: 3000, f1: 200, dur: 0.45, gain: 0.3, filter: 6000 });
        this.tone(near, { type: 'sine', f0: 6000, f1: 1200, dur: 0.25, gain: 0.15 });
        this.noiseBurst(near, { dur: 0.3, f0: 8000, f1: 2000, gain: 0.15, type: 'highpass' });
        break;
      case 'fire-mortar':
        this.tone(near, { type: 'sine', f0: 90, f1: 35, dur: 0.6, gain: 0.9 });
        this.noiseBurst(near, { dur: 0.4, f0: 900, f1: 100, gain: 0.5, buffer: this.brown });
        this.tone(near, { type: 'triangle', f0: 400, f1: 900, dur: 0.4, gain: 0.08, t: 0.05 });
        break;
      case 'fire-turret':
        this.tone(near, { type: 'square', f0: 600, f1: 120, dur: 0.22, gain: 0.3, filter: 2000 });
        this.noiseBurst(near, { dur: 0.15, f0: 2500, f1: 600, gain: 0.2 });
        break;
      case 'throw':
        this.noiseBurst(near, { dur: 0.2, f0: 400, f1: 1600, gain: 0.25, type: 'bandpass', q: 3 });
        break;
      case 'mine-arm':
        this.tone(near, { type: 'square', f0: 1800, dur: 0.06, gain: 0.15 });
        this.tone(near, { type: 'square', f0: 2400, dur: 0.06, gain: 0.15, t: 0.1 });
        break;
      case 'explode': {
        const big = intensity;
        const out = pos ? this.out(pos, 25 * big, 1600) : this.sfx;
        this.noiseBurst(out, { dur: 0.5 + big * 0.7, f0: 1800 + 1200 * big, f1: 60, gain: 0.9, buffer: this.brown, attack: 0.003 });
        this.noiseBurst(out, { dur: 0.25 + 0.3 * big, f0: 5000, f1: 300, gain: 0.45, type: 'bandpass', q: 0.7 });
        this.tone(out, { type: 'sine', f0: 110 * (1.3 - big * 0.4), f1: 30, dur: 0.6 + big * 0.6, gain: 0.8 });
        break;
      }
      case 'zap':
        this.noiseBurst(near, { dur: 0.12, f0: 6000, f1: 1500, gain: 0.25, type: 'bandpass', q: 2 });
        break;
      case 'ricochet':
        this.tone(near, { type: 'sine', f0: 2600, f1: 1200, dur: 0.15, gain: 0.12 });
        break;
      case 'bounce':
        this.tone(near, { type: 'triangle', f0: 700, f1: 350, dur: 0.08, gain: 0.2 });
        break;
      case 'impact':
        this.noiseBurst(near, { dur: 0.25, f0: 500, f1: 60, gain: 0.5 + 0.4 * intensity, buffer: this.brown });
        this.tone(near, { type: 'sine', f0: 90, f1: 40, dur: 0.2, gain: 0.5 });
        break;
      case 'land':
        this.noiseBurst(near, { dur: 0.1, f0: 900, f1: 120, gain: 0.18 * intensity, buffer: this.brown });
        break;
      case 'jump':
        this.noiseBurst(near, { dur: 0.08, f0: 1200, f1: 400, gain: 0.08 });
        break;
      case 'step':
        this.noiseBurst(near, { dur: 0.05, f0: 1400, f1: 300, gain: 0.05 * intensity, type: 'bandpass', q: 1.5 });
        break;
      case 'hit':
        this.tone(this.ui, { type: 'square', f0: 1900, dur: 0.05, gain: 0.12 });
        break;
      case 'kill':
        this.tone(this.ui, { type: 'square', f0: 1300, dur: 0.07, gain: 0.14 });
        this.tone(this.ui, { type: 'square', f0: 2000, dur: 0.1, gain: 0.14, t: 0.07 });
        break;
      case 'hurt':
        if (!this.throttle('hurt', 120)) return;
        this.noiseBurst(this.ui, { dur: 0.18, f0: 700, f1: 120, gain: 0.3 * intensity, buffer: this.brown });
        this.tone(this.ui, { type: 'sine', f0: 160, f1: 90, dur: 0.15, gain: 0.2 * intensity });
        break;
      case 'death':
        this.tone(this.ui, { type: 'sawtooth', f0: 400, f1: 60, dur: 0.9, gain: 0.25, filter: 900 });
        this.noiseBurst(this.ui, { dur: 0.6, f0: 1200, f1: 80, gain: 0.35, buffer: this.brown });
        break;
      case 'spawn':
        [0, 0.07, 0.14, 0.21].forEach((t, i) => this.tone(pos ? near : this.ui, { type: 'sine', f0: 600 + i * 220, dur: 0.18, gain: 0.12, t }));
        break;
      case 'dryfire':
        this.tone(this.ui, { type: 'square', f0: 300, dur: 0.03, gain: 0.1 });
        break;
      case 'switch':
        this.noiseBurst(this.ui, { dur: 0.05, f0: 3000, f1: 1500, gain: 0.12, type: 'bandpass', q: 3 });
        this.tone(this.ui, { type: 'triangle', f0: 500, dur: 0.04, gain: 0.08, t: 0.04 });
        break;
      case 'station':
        [0, 0.08, 0.16].forEach((t, i) => this.tone(near, { type: 'triangle', f0: 440 * [1, 1.25, 1.5][i], dur: 0.25, gain: 0.18, t }));
        break;
      case 'repairkit':
        this.tone(near, { type: 'sine', f0: 400, f1: 900, dur: 0.4, gain: 0.2 });
        break;
      case 'lowenergy':
        if (!this.throttle('lowe', 900)) return;
        this.tone(this.ui, { type: 'square', f0: 880, dur: 0.06, gain: 0.06 });
        break;
      case 'heartbeat':
        if (!this.throttle('hb', 850)) return;
        this.tone(this.ui, { type: 'sine', f0: 70, f1: 50, dur: 0.12, gain: 0.35 });
        this.tone(this.ui, { type: 'sine', f0: 65, f1: 45, dur: 0.12, gain: 0.25, t: 0.18 });
        break;
      case 'chat':
        this.tone(this.ui, { type: 'sine', f0: 1200, dur: 0.06, gain: 0.08 });
        break;
      case 'qc':
        // radio chirp: squelch + two blips
        this.noiseBurst(this.ui, { dur: 0.08, f0: 3000, f1: 2000, gain: 0.12, type: 'bandpass', q: 4 });
        this.tone(this.ui, { type: 'square', f0: 1046, dur: 0.06, gain: 0.07, t: 0.08, filter: 2500 });
        this.tone(this.ui, { type: 'square', f0: 1568, dur: 0.08, gain: 0.07, t: 0.15, filter: 2500 });
        break;
      case 'flag-grab-us': // our team grabbed the enemy flag
        this.arp([523, 659, 784, 1046], 0.08, 'triangle', 0.22);
        break;
      case 'flag-grab-them': // our flag was taken
        this.arp([784, 622, 523, 392], 0.11, 'sawtooth', 0.16, 1800);
        this.tone(this.ui, { type: 'sine', f0: 196, dur: 0.6, gain: 0.2, t: 0.44 });
        break;
      case 'flag-cap-us':
        this.arp([523, 659, 784], 0.1, 'triangle', 0.22);
        [523, 659, 784, 1046].forEach((f) => this.tone(this.ui, { type: 'triangle', f0: f, dur: 1.2, gain: 0.12, t: 0.32 }));
        break;
      case 'flag-cap-them':
        this.arp([466, 392, 311], 0.14, 'sawtooth', 0.15, 1500);
        [233, 277, 349].forEach((f) => this.tone(this.ui, { type: 'sawtooth', f0: f, dur: 1.0, gain: 0.07, t: 0.42, filter: 1200 }));
        break;
      case 'flag-return':
        this.arp([1046, 784, 659], 0.07, 'sine', 0.2);
        break;
      case 'flag-drop':
        this.arp([659, 523], 0.12, 'square', 0.1, 2000);
        break;
      case 'alarm':
        for (let i = 0; i < 3; i++) {
          this.tone(this.ui, { type: 'square', f0: 880, f1: 660, dur: 0.25, gain: 0.08, t: i * 0.3, filter: 2000 });
        }
        break;
      case 'power-on':
        this.tone(this.ui, { type: 'sawtooth', f0: 80, f1: 400, dur: 0.8, gain: 0.12, filter: 1200 });
        break;
      case 'countdown':
        this.tone(this.ui, { type: 'sine', f0: 880, dur: 0.12, gain: 0.15 });
        break;
      case 'go':
        this.tone(this.ui, { type: 'sine', f0: 1320, dur: 0.4, gain: 0.18 });
        break;
      case 'click':
        this.tone(this.ui, { type: 'triangle', f0: 1500, dur: 0.03, gain: 0.08 });
        break;
      // ---- expanded arsenal
      case 'fire-scatter':
        this.noiseBurst(near, { dur: 0.3, f0: 2600, f1: 200, gain: 0.7, attack: 0.001 });
        this.tone(near, { type: 'sine', f0: 140, f1: 45, dur: 0.3, gain: 0.6 });
        break;
      case 'fire-seeker':
      case 'fire-nest':
      case 'fire-breacher':
        this.noiseBurst(near, { dur: 0.7, f0: 400, f1: 2400, gain: 0.45, type: 'bandpass', q: 1 });
        this.tone(near, { type: 'sawtooth', f0: 70, f1: 140, dur: 0.4, gain: 0.18, filter: 600 });
        break;
      case 'fire-flamer':
        if (!this.throttle('flm' + (pos ? 'r' : 'l'), 90)) return;
        this.noiseBurst(near, { dur: 0.16, f0: 700, f1: 400, gain: 0.3, buffer: this.brown });
        break;
      case 'fire-arc':
        this.noiseBurst(near, { dur: 0.25, f0: 7000, f1: 1200, gain: 0.4, type: 'bandpass', q: 3 });
        this.tone(near, { type: 'square', f0: 120, f1: 60, dur: 0.2, gain: 0.2, filter: 1500 });
        break;
      case 'fire-needle':
        this.tone(near, { type: 'sawtooth', f0: 4200, f1: 800, dur: 0.18, gain: 0.22, filter: 7000 });
        this.noiseBurst(near, { dur: 0.08, f0: 9000, f1: 3000, gain: 0.2, type: 'highpass' });
        break;
      case 'fire-hailstorm':
        this.tone(near, { type: 'sine', f0: 80, f1: 30, dur: 0.6, gain: 0.9 });
        this.noiseBurst(near, { dur: 0.35, f0: 700, f1: 100, gain: 0.5, buffer: this.brown });
        break;
      case 'fire-static':
        this.tone(near, { type: 'sine', f0: 300, f1: 2200, dur: 0.25, gain: 0.25 });
        this.noiseBurst(near, { dur: 0.2, f0: 5000, f1: 1500, gain: 0.25, type: 'bandpass', q: 4 });
        break;
      case 'fire-sunhammer':
        this.tone(near, { type: 'sine', f0: 60, f1: 25, dur: 1.2, gain: 1.0 });
        this.tone(near, { type: 'sawtooth', f0: 1800, f1: 200, dur: 0.8, gain: 0.2, filter: 3000 });
        this.noiseBurst(near, { dur: 0.9, f0: 1200, f1: 80, gain: 0.6, buffer: this.brown });
        break;
      case 'fire-limpet':
        this.tone(near, { type: 'sine', f0: 220, f1: 110, dur: 0.14, gain: 0.5 });
        this.noiseBurst(near, { dur: 0.1, f0: 1500, f1: 400, gain: 0.25 });
        break;
      case 'fire-sentry':
        this.tone(near, { type: 'square', f0: 900, f1: 200, dur: 0.12, gain: 0.2, filter: 2500 });
        break;
      case 'fire-vbolt':
        this.tone(near, { type: 'square', f0: 1100, f1: 250, dur: 0.12, gain: 0.25, filter: 3500 });
        break;
      case 'fire-vchain':
        if (!this.throttle('vch' + (pos ? 'r' : 'l'), 60)) return;
        this.noiseBurst(near, { dur: 0.08, f0: 4000, f1: 700, gain: 0.4, type: 'bandpass', q: 1 });
        this.tone(near, { type: 'square', f0: 160, f1: 80, dur: 0.06, gain: 0.18 });
        break;
      case 'fire-vbomb':
        this.tone(near, { type: 'sine', f0: 900, f1: 300, dur: 0.8, gain: 0.1 });
        break;
      case 'fire-vshell':
        this.tone(near, { type: 'sine', f0: 100, f1: 35, dur: 0.6, gain: 0.9 });
        this.noiseBurst(near, { dur: 0.35, f0: 1600, f1: 120, gain: 0.6, buffer: this.brown });
        break;
      case 'charge':
        this.tone(near, { type: 'sawtooth', f0: 120, f1: 900, dur: 1.15, gain: 0.12, filter: 2000 });
        break;
      case 'stick':
        this.tone(near, { type: 'square', f0: 2000, dur: 0.05, gain: 0.15 });
        this.tone(near, { type: 'square', f0: 2000, dur: 0.05, gain: 0.15, t: 0.25 });
        break;
      case 'emp':
        this.tone(near, { type: 'sawtooth', f0: 1500, f1: 60, dur: 0.6, gain: 0.3, filter: 4000 });
        this.noiseBurst(near, { dur: 0.5, f0: 6000, f1: 800, gain: 0.3, type: 'bandpass', q: 3 });
        break;
      case 'lock':
        if (!this.throttle('lock', 400)) return;
        this.tone(this.ui, { type: 'square', f0: 1800, dur: 0.07, gain: 0.12 });
        this.tone(this.ui, { type: 'square', f0: 1800, dur: 0.07, gain: 0.12, t: 0.12 });
        this.tone(this.ui, { type: 'square', f0: 1800, dur: 0.07, gain: 0.12, t: 0.24 });
        break;
      case 'denied':
        this.tone(this.ui, { type: 'square', f0: 220, dur: 0.15, gain: 0.12, filter: 1200 });
        break;
      case 'deploy':
        this.tone(near, { type: 'triangle', f0: 300, f1: 900, dur: 0.35, gain: 0.25 });
        this.noiseBurst(near, { dur: 0.25, f0: 1500, f1: 500, gain: 0.2 });
        break;
      case 'teleport':
        this.tone(near, { type: 'sine', f0: 200, f1: 1600, dur: 0.4, gain: 0.3 });
        this.tone(near, { type: 'sine', f0: 1600, f1: 400, dur: 0.3, gain: 0.15, t: 0.3 });
        break;
      case 'launch':
        this.noiseBurst(near, { dur: 0.5, f0: 300, f1: 3000, gain: 0.5, type: 'bandpass', q: 1.5 });
        this.tone(near, { type: 'sine', f0: 100, f1: 400, dur: 0.35, gain: 0.4 });
        break;
      case 'mine-leap':
        this.tone(near, { type: 'sine', f0: 400, f1: 1200, dur: 0.2, gain: 0.3 });
        break;
      case 'ab-blink':
        this.noiseBurst(near, { dur: 0.3, f0: 600, f1: 3000, gain: 0.35, type: 'bandpass', q: 2 });
        break;
      case 'ab-on':
        this.tone(near, { type: 'triangle', f0: 400, f1: 1200, dur: 0.3, gain: 0.25 });
        this.tone(near, { type: 'sine', f0: 800, f1: 1600, dur: 0.25, gain: 0.12, t: 0.08 });
        break;
      case 'ab-off':
        this.tone(near, { type: 'triangle', f0: 1000, f1: 300, dur: 0.25, gain: 0.18 });
        break;
      case 'dome':
        this.tone(near, { type: 'sine', f0: 180, f1: 360, dur: 0.8, gain: 0.35 });
        this.noiseBurst(near, { dur: 0.6, f0: 3000, f1: 1000, gain: 0.15, type: 'bandpass', q: 2 });
        break;
      case 'absorb':
        this.tone(near, { type: 'sine', f0: 900, f1: 400, dur: 0.15, gain: 0.2 });
        break;
      case 'vspawn':
        this.tone(near, { type: 'sawtooth', f0: 80, f1: 300, dur: 1.0, gain: 0.25, filter: 900 });
        this.noiseBurst(near, { dur: 0.8, f0: 400, f1: 2000, gain: 0.25, type: 'bandpass', q: 1 });
        break;
      case 'venter':
        this.tone(near, { type: 'square', f0: 500, f1: 800, dur: 0.1, gain: 0.12, filter: 2000 });
        this.noiseBurst(near, { dur: 0.3, f0: 2000, f1: 600, gain: 0.15 });
        break;
      case 'vcrash':
        this.noiseBurst(near, { dur: 0.4 + intensity * 0.4, f0: 1500, f1: 100, gain: 0.5 + intensity * 0.4, buffer: this.brown });
        this.tone(near, { type: 'square', f0: 300, f1: 60, dur: 0.3, gain: 0.25 * intensity, filter: 1200 });
        break;
      default:
        break;
    }
  }

  arp(freqs, step, type, gain, filter) {
    freqs.forEach((f, i) => this.tone(this.ui, { type, f0: f, dur: step * 2.2, gain, t: i * step, filter }));
  }

  /** Positional jet loop for another player (created lazily). */
  remoteJet(id, pos, on) {
    if (!this.ctx) return;
    let j = this.remoteJets.get(id);
    if (!j) {
      if (!on) return;
      const panner = this.out(pos, 10, 500);
      const l = this.makeLoop(this.brown, 'lowpass', 1100, 0.7, panner);
      j = { panner, l };
      this.remoteJets.set(id, j);
    }
    const p = j.panner;
    if (p.positionX) {
      p.positionX.value = pos[0];
      p.positionY.value = pos[1];
      p.positionZ.value = pos[2];
    } else p.setPosition(pos[0], pos[1], pos[2]);
    j.l.gain.gain.setTargetAtTime(on ? 0.5 : 0, this.ctx.currentTime, 0.06);
  }

  dropRemote(id) {
    const j = this.remoteJets.get(id);
    if (!j) return;
    try {
      j.l.src.stop();
      j.panner.disconnect();
    } catch {
      /* ignore */
    }
    this.remoteJets.delete(id);
  }
}
