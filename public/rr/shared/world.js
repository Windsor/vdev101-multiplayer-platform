/**
 * Ridgerunners — shared world queries.
 *
 * A World is a heightmap terrain plus a list of static axis-aligned boxes
 * (base buildings, platforms, towers). The server builds it in mapgen.js and
 * ships { heights (quantised), boxes, ... } to clients, which rebuild the same
 * World here so collision and prediction agree bit-for-bit on terrain.
 *
 * Terrain triangulation: each grid cell is split along the (i,j)→(i+1,j+1)
 * diagonal. The renderer builds its mesh with the identical split so what you
 * see is exactly what you collide with.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else (root.RR = root.RR || {}).world = mod;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const HEIGHT_QUANT = 0.05; // metres per unit when shipped as Int16 (+offset)
  const HEIGHT_OFFSET = 600; // stored = (h + offset) / quant

  class World {
    /**
     * @param {object} data { size, grid, heights:Float32Array|number[], boxes, missionHalf, ... }
     */
    constructor(data) {
      this.size = data.size;
      this.grid = data.grid;
      this.cell = data.size / data.grid;
      this.half = data.size / 2;
      this.stride = data.grid + 1;
      this.heights = data.heights instanceof Float32Array ? data.heights : Float32Array.from(data.heights);
      this.boxes = (data.boxes || []).map((b) => ({
        min: b.min.slice(),
        max: b.max.slice(),
        kind: b.kind || 'wall',
        team: b.team == null ? -1 : b.team,
        mat: b.mat || 'metal',
      }));
      this.dynById = new Map(); // runtime boxes (deployed walls / fields), keyed by id
      this.missionHalf = data.missionHalf || this.half * 0.7;
      this.meta = data.meta || {};
      this._buildBoxGrid();
    }

    /** Spatial hash for boxes (bases are dense; the rest of the map is empty). */
    _buildBoxGrid() {
      this.bcell = 32;
      this.bgrid = new Map();
      this.boxes.forEach((b, idx) => this._gridBox(b, idx, true));
    }

    _gridBox(b, idx, add) {
      const x0 = Math.floor(b.min[0] / this.bcell);
      const x1 = Math.floor(b.max[0] / this.bcell);
      const z0 = Math.floor(b.min[2] / this.bcell);
      const z1 = Math.floor(b.max[2] / this.bcell);
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const k = x * 73856093 ^ z * 19349663;
          let arr = this.bgrid.get(k);
          if (add) {
            if (!arr) this.bgrid.set(k, (arr = []));
            arr.push(idx);
          } else if (arr) {
            const i = arr.indexOf(idx);
            if (i >= 0) arr.splice(i, 1);
          }
        }
      }
    }

    /**
     * Add a runtime box (deployed wall or force field). `kind: 'field'` boxes
     * block only enemies of `team`. Returns the stored box.
     */
    addBox(id, b) {
      if (this.dynById.has(id)) this.removeBox(id);
      const box = {
        min: b.min.slice(),
        max: b.max.slice(),
        kind: b.kind || 'wall',
        team: b.team == null ? -1 : b.team,
        mat: b.mat || 'metal',
        dyn: id,
      };
      const idx = this.boxes.length;
      this.boxes.push(box);
      box.idx = idx;
      this._gridBox(box, idx, true);
      this.dynById.set(id, box);
      return box;
    }

    removeBox(id) {
      const box = this.dynById.get(id);
      if (!box) return;
      this._gridBox(box, box.idx, false);
      box.removed = true;
      this.dynById.delete(id);
    }

    /** True if box b blocks something belonging to `team` (fields let their own team through). */
    static blocks(b, team) {
      return !(b.kind === 'field' && team != null && team === b.team);
    }

    /** Boxes whose XZ footprint overlaps the given XZ rectangle. */
    boxesNear(minX, minZ, maxX, maxZ, out) {
      out = out || [];
      out.length = 0;
      const x0 = Math.floor(minX / this.bcell);
      const x1 = Math.floor(maxX / this.bcell);
      const z0 = Math.floor(minZ / this.bcell);
      const z1 = Math.floor(maxZ / this.bcell);
      const stamp = (this._stamp = (this._stamp || 0) + 1);
      if (!this._seen || this._seen.length < this.boxes.length) this._seen = new Uint32Array(this.boxes.length + 1);
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const arr = this.bgrid.get(x * 73856093 ^ z * 19349663);
          if (!arr) continue;
          for (let i = 0; i < arr.length; i++) {
            const idx = arr[i];
            if (this._seen[idx] === stamp) continue;
            this._seen[idx] = stamp;
            out.push(this.boxes[idx]);
          }
        }
      }
      return out;
    }

    hAt(i, j) {
      if (i < 0) i = 0;
      else if (i > this.grid) i = this.grid;
      if (j < 0) j = 0;
      else if (j > this.grid) j = this.grid;
      return this.heights[j * this.stride + i];
    }

    /** Terrain height at world (x, z). */
    heightAt(x, z) {
      const gx = (x + this.half) / this.cell;
      const gz = (z + this.half) / this.cell;
      let i = Math.floor(gx);
      let j = Math.floor(gz);
      if (i < 0) i = 0;
      if (j < 0) j = 0;
      if (i > this.grid - 1) i = this.grid - 1;
      if (j > this.grid - 1) j = this.grid - 1;
      let fx = gx - i;
      let fz = gz - j;
      if (fx < 0) fx = 0;
      else if (fx > 1) fx = 1;
      if (fz < 0) fz = 0;
      else if (fz > 1) fz = 1;
      const h00 = this.hAt(i, j);
      const h11 = this.hAt(i + 1, j + 1);
      if (fx >= fz) {
        const h10 = this.hAt(i + 1, j);
        return h00 + (h10 - h00) * fx + (h11 - h10) * fz;
      }
      const h01 = this.hAt(i, j + 1);
      return h00 + (h11 - h01) * fx + (h01 - h00) * fz;
    }

    /** Unit surface normal of the terrain triangle under (x, z). Writes into out[3]. */
    normalAt(x, z, out) {
      out = out || [0, 1, 0];
      const c = this.cell;
      const gx = (x + this.half) / c;
      const gz = (z + this.half) / c;
      let i = Math.floor(gx);
      let j = Math.floor(gz);
      if (i < 0) i = 0;
      if (j < 0) j = 0;
      if (i > this.grid - 1) i = this.grid - 1;
      if (j > this.grid - 1) j = this.grid - 1;
      const fx = gx - i;
      const fz = gz - j;
      const h00 = this.hAt(i, j);
      const h11 = this.hAt(i + 1, j + 1);
      let dhdx, dhdz;
      if (fx >= fz) {
        const h10 = this.hAt(i + 1, j);
        dhdx = (h10 - h00) / c;
        dhdz = (h11 - h10) / c;
      } else {
        const h01 = this.hAt(i, j + 1);
        dhdx = (h11 - h01) / c;
        dhdz = (h01 - h00) / c;
      }
      const inv = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
      out[0] = -dhdx * inv;
      out[1] = inv;
      out[2] = -dhdz * inv;
      return out;
    }

    /**
     * Highest walkable surface (terrain or box top) under a point, at or below y+maxUp.
     */
    groundAt(x, z, y, radius, maxUp, team) {
      let g = this.heightAt(x, z);
      const r = radius || 0;
      const near = this.boxesNear(x - r, z - r, x + r, z + r, this._tmpBoxes || (this._tmpBoxes = []));
      for (const b of near) {
        if (!World.blocks(b, team)) continue;
        if (x + r <= b.min[0] || x - r >= b.max[0] || z + r <= b.min[2] || z - r >= b.max[2]) continue;
        if (b.max[1] <= y + (maxUp || 0) && b.max[1] > g) g = b.max[1];
      }
      return g;
    }

    insideMission(x, z) {
      return Math.abs(x) <= this.missionHalf && Math.abs(z) <= this.missionHalf;
    }

    /**
     * Segment cast against terrain and boxes.
     * Returns { t, point:[x,y,z], normal:[x,y,z], what:'terrain'|'box', box } or null.
     * `radius` inflates boxes (cheap swept-sphere approximation for projectiles).
     */
    raycast(ax, ay, az, bx, by, bz, radius, team) {
      const dx = bx - ax;
      const dy = by - ay;
      const dz = bz - az;
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len < 1e-6) return null;
      let best = null;

      // --- boxes (slab test) ---
      const r = radius || 0;
      const near = this.boxesNear(
        Math.min(ax, bx) - r,
        Math.min(az, bz) - r,
        Math.max(ax, bx) + r,
        Math.max(az, bz) + r,
        this._tmpRay || (this._tmpRay = [])
      );
      for (const b of near) {
        if (team != null && !World.blocks(b, team)) continue;
        const hit = segBox(ax, ay, az, dx, dy, dz, b, r);
        if (hit && (!best || hit.t < best.t)) {
          best = hit;
          best.what = 'box';
          best.box = b;
        }
      }

      // --- terrain (march + bisection) ---
      const maxT = best ? best.t : 1;
      const step = Math.min(1, (this.cell * 0.5) / len);
      let prevT = 0;
      let prevAbove = ay - this.heightAt(ax, az);
      if (prevAbove < 0) {
        // starting under ground: report immediate hit
        const n = this.normalAt(ax, az);
        return { t: 0, point: [ax, this.heightAt(ax, az), az], normal: n, what: 'terrain' };
      }
      for (let t = step; prevT < maxT; t += step) {
        if (t > maxT) t = maxT;
        const x = ax + dx * t;
        const y = ay + dy * t;
        const z = az + dz * t;
        const above = y - this.heightAt(x, z);
        if (above < 0) {
          let lo = prevT;
          let hi = t;
          for (let k = 0; k < 10; k++) {
            const mid = (lo + hi) * 0.5;
            const mx = ax + dx * mid;
            const mz = az + dz * mid;
            if (ay + dy * mid - this.heightAt(mx, mz) < 0) hi = mid;
            else lo = mid;
          }
          const px = ax + dx * lo;
          const pz = az + dz * lo;
          return {
            t: lo,
            point: [px, ay + dy * lo, pz],
            normal: this.normalAt(px, pz),
            what: 'terrain',
          };
        }
        prevT = t;
        prevAbove = above;
        if (t >= maxT) break;
      }
      return best;
    }

    /** True if nothing blocks the segment. */
    lineOfSight(ax, ay, az, bx, by, bz) {
      return !this.raycast(ax, ay, az, bx, by, bz, 0);
    }

    /** Line of sight ignoring force fields (fields are see-through). */
    clearSight(ax, ay, az, bx, by, bz) {
      const h = this.raycast(ax, ay, az, bx, by, bz, 0);
      return !h || (h.box && h.box.kind === 'field' && this.clearSightFrom(h, ax, ay, az, bx, by, bz));
    }

    clearSightFrom(h, ax, ay, az, bx, by, bz) {
      // step just past the field and keep looking
      const dx = bx - ax, dy = by - ay, dz = bz - az;
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      const t = Math.min(1, h.t + 0.6 / len);
      if (t >= 1) return true;
      return this.clearSight(ax + dx * t, ay + dy * t, az + dz * t, bx, by, bz);
    }

    /** Serialisable form for the network. Heights quantised to Int16. */
    toNet() {
      const q = new Int16Array(this.heights.length);
      for (let i = 0; i < q.length; i++) {
        q[i] = Math.round((this.heights[i] + HEIGHT_OFFSET) / HEIGHT_QUANT) - 32768;
      }
      return {
        size: this.size,
        grid: this.grid,
        heightsB64: bytesToB64(new Uint8Array(q.buffer)),
        boxes: this.boxes.filter((b) => b.dyn == null),
        missionHalf: this.missionHalf,
        meta: this.meta,
      };
    }

    /** Snap heights to the network quantisation so server == client exactly. */
    quantize() {
      for (let i = 0; i < this.heights.length; i++) {
        const q = Math.round((this.heights[i] + HEIGHT_OFFSET) / HEIGHT_QUANT) - 32768;
        this.heights[i] = (q + 32768) * HEIGHT_QUANT - HEIGHT_OFFSET;
      }
    }

    static fromNet(net) {
      const bytes = b64ToBytes(net.heightsB64);
      const q = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
      const heights = new Float32Array(q.length);
      for (let i = 0; i < q.length; i++) heights[i] = (q[i] + 32768) * HEIGHT_QUANT - HEIGHT_OFFSET;
      return new World({
        size: net.size,
        grid: net.grid,
        heights,
        boxes: net.boxes,
        missionHalf: net.missionHalf,
        meta: net.meta,
      });
    }
  }

  function segBox(ax, ay, az, dx, dy, dz, b, r) {
    let tmin = 0;
    let tmax = 1;
    let axis = -1;
    let sign = 0;
    const o = [ax, ay, az];
    const d = [dx, dy, dz];
    for (let k = 0; k < 3; k++) {
      const mn = b.min[k] - r;
      const mx = b.max[k] + r;
      if (Math.abs(d[k]) < 1e-9) {
        if (o[k] < mn || o[k] > mx) return null;
        continue;
      }
      const inv = 1 / d[k];
      let t1 = (mn - o[k]) * inv;
      let t2 = (mx - o[k]) * inv;
      let s = -1;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
        s = 1;
      }
      if (t1 > tmin) {
        tmin = t1;
        axis = k;
        sign = s;
      }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return null;
    }
    if (axis < 0) {
      // started inside the box
      return { t: 0, point: [ax, ay, az], normal: [0, 1, 0] };
    }
    const normal = [0, 0, 0];
    normal[axis] = sign;
    return { t: tmin, point: [ax + dx * tmin, ay + dy * tmin, az + dz * tmin], normal };
  }

  function bytesToB64(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }

  function b64ToBytes(b64) {
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(b64, 'base64');
      const out = new Uint8Array(buf.length);
      out.set(buf);
      return out;
    }
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  return { World, segBox, HEIGHT_QUANT };
});
