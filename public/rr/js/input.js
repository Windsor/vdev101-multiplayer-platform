/**
 * Ridgerunners client — keyboard / mouse input and persistent settings.
 */
const { BTN } = window.RR.defs;

const SETTINGS_KEY = 'rr:settings';
const DEFAULT_SETTINGS = {
  sensitivity: 2.2,
  invertY: false,
  fov: 90,
  volume: 0.7,
  quality: 'high', // low | medium | high
  showNet: true,
  crosshair: '#8dffb0',
  thirdPerson: false,
  jetKey: 'mouse2', // mouse2 | shift | both
  viewBob: true,
};

export function loadSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

export const CONTROLS = [
  ['W A S D', 'Move'],
  ['Space (tap)', 'Jump'],
  ['Space (hold)', 'Ski — frictionless sliding'],
  ['Right mouse / Shift', 'Jetpack'],
  ['Left mouse', 'Fire'],
  ['1 – 6 / wheel', 'Select weapon'],
  ['Z', 'Previous weapon'],
  ['Q', 'Armor ability'],
  ['R', 'Use deploy pack (aim at the ground)'],
  ['E', 'Enter / leave vehicle, vehicle bay terminal'],
  ['Right mouse (dead)', 'Spawn at your team\'s rally beacon'],
  ['G', 'Throw grenade'],
  ['F', 'Deploy mine'],
  ['H', 'Use repair kit'],
  ['X', 'Toss the flag'],
  ['V', 'Quick chat menu'],
  ['T / Y', 'Chat all / team'],
  ['Tab', 'Scoreboard'],
  ['I', 'Loadout'],
  ['M', 'Tactical map'],
  ['C', 'Toggle third person'],
  ['K', 'Self-destruct'],
  ['F1', 'Field manual'],
  ['Esc', 'Menu / settings'],
];

export class Input {
  constructor(canvas, settings) {
    this.canvas = canvas;
    this.settings = settings;
    this.keys = new Set();
    this.mouse = { left: false, right: false };
    this.yaw = 0;
    this.pitch = 0;
    this.locked = false;
    this.enabled = true; // false while typing in chat / menus
    this.wheel = 0;
    this.pressedQueue = [];
    this.handlers = {};

    document.addEventListener('keydown', (e) => this.onKey(e, true));
    document.addEventListener('keyup', (e) => this.onKey(e, false));
    document.addEventListener('mousedown', (e) => this.onMouse(e, true));
    document.addEventListener('mouseup', (e) => this.onMouse(e, false));
    document.addEventListener('contextmenu', (e) => {
      if (this.locked) e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => this.onMove(e));
    document.addEventListener('wheel', (e) => {
      if (!this.locked) return;
      this.wheel += Math.sign(e.deltaY);
    }, { passive: true });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked) {
        this.mouse.left = this.mouse.right = false;
      }
      this.emit('lock', this.locked);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouse.left = this.mouse.right = false;
    });
  }

  on(name, fn) {
    this.handlers[name] = fn;
  }

  emit(name, arg) {
    if (this.handlers[name]) this.handlers[name](arg);
  }

  requestLock() {
    if (!this.locked && this.canvas.requestPointerLock) {
      try {
        const p = this.canvas.requestPointerLock({ unadjustedMovement: true });
        if (p && p.catch) p.catch(() => this.canvas.requestPointerLock());
      } catch {
        this.canvas.requestPointerLock();
      }
    }
  }

  releaseLock() {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  onKey(e, down) {
    const code = e.code;
    if (!this.enabled) {
      if (down) this.emit('textkey', e);
      return;
    }
    if (down) {
      if (['Tab', 'F1', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)) e.preventDefault();
      if (code === 'Escape' && !this.locked) {
        // pointer lock already released by the browser on Esc — still treat as menu toggle
      }
      if (!e.repeat) this.emit('key', code);
      this.keys.add(code);
    } else {
      this.keys.delete(code);
      this.emit('keyup', code);
    }
  }

  onMouse(e, down) {
    if (!this.locked) {
      if (down) this.emit('click', e);
      return;
    }
    if (e.button === 0) this.mouse.left = down;
    if (e.button === 2) this.mouse.right = down;
    if (down && e.button === 1) this.emit('key', 'MouseMiddle');
  }

  onMove(e) {
    if (!this.locked) return;
    const k = 0.0011 * this.settings.sensitivity;
    let dx = e.movementX || 0;
    let dy = e.movementY || 0;
    // guard against the occasional giant jump some browsers emit on lock
    if (Math.abs(dx) > 400 || Math.abs(dy) > 400) return;
    this.yaw -= dx * k;
    this.pitch -= dy * k * (this.settings.invertY ? -1 : 1);
    if (this.pitch > 1.55) this.pitch = 1.55;
    if (this.pitch < -1.55) this.pitch = -1.55;
    if (this.yaw > Math.PI) this.yaw -= Math.PI * 2;
    if (this.yaw < -Math.PI) this.yaw += Math.PI * 2;
  }

  down(code) {
    return this.enabled && this.keys.has(code);
  }

  /** Movement/fire buttons for the current tick. */
  buttons() {
    if (!this.enabled) return 0;
    let b = 0;
    const k = (c) => this.keys.has(c);
    if (k('KeyW') || k('ArrowUp')) b |= BTN.FWD;
    if (k('KeyS') || k('ArrowDown')) b |= BTN.BACK;
    if (k('KeyA') || k('ArrowLeft')) b |= BTN.LEFT;
    if (k('KeyD') || k('ArrowRight')) b |= BTN.RIGHT;
    if (k('Space')) b |= BTN.JUMP;
    const jk = this.settings.jetKey;
    if (((jk === 'mouse2' || jk === 'both') && this.mouse.right) || ((jk === 'shift' || jk === 'both' || jk === 'mouse2') && (k('ShiftLeft') || k('ShiftRight')))) b |= BTN.JET;
    if (this.mouse.left && this.locked) b |= BTN.FIRE;
    if (k('KeyG')) b |= BTN.GRENADE;
    if (k('KeyF')) b |= BTN.MINE;
    if (k('KeyH')) b |= BTN.USE;
    if (k('KeyX')) b |= BTN.DROP;
    if (k('KeyQ')) b |= BTN.ABILITY;
    if (k('KeyR')) b |= BTN.PACK;
    if (k('KeyE')) b |= BTN.ENTER;
    return b;
  }

  takeWheel() {
    const w = this.wheel;
    this.wheel = 0;
    return w;
  }
}
