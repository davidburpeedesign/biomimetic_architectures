import { polylines, type Graph } from './graph';
import { edgeFrame, type Sections } from './sections';
import type { ParamSpec, Params } from './types';

export const sdfParams: ParamSpec[] = [
  { key: 'voxel', label: 'Voxel size', min: 0.25, max: 2, step: 0.05, value: 0.6, unit: 'mm', hint: 'Smaller resolves thinner struts and takes longer.' },
  { key: 'band', label: 'Band half-width', min: 2, max: 8, step: 0.5, value: 3, unit: 'voxels', hint: 'Distance stored either side of the surface. The field runs from −1 to 1 across it.' },
  { key: 'exponent', label: 'Section shape', min: 2, max: 8, step: 0.5, value: 2, hint: '2 is an ellipse; higher squares the section toward a rectangle.' },
  { key: 'scale', label: 'Section scale', min: 0.5, max: 2, step: 0.05, value: 1, unit: '×', hint: 'Scales every section in the field without re-running the analysis.' },
  { key: 'blend', label: 'Joint blend', min: 0, max: 4, step: 0.1, value: 1, unit: 'mm', hint: 'Fillets struts into each other where they meet.' },
  { key: 'offset', label: 'Skin offset', min: -0.5, max: 2, step: 0.05, value: 0, unit: 'mm', hint: 'Moves the whole surface out or in.' },
];

/** Leaf edge in voxels. */
export const LEAF = 8;
const LEAF3 = LEAF * LEAF * LEAF;

/**
 * A sparse narrow-band signed distance field, organised like a VDB: space is cut into 8³ leaves
 * and only leaves near the surface are stored. Values are distance ÷ band, clamped to −1…1:
 * negative inside the material, 0 on the surface, and 1 (the background) everywhere not stored.
 */
export interface SdfGrid {
  /** Position of voxel (0,0,0), mm. */
  origin: [number, number, number];
  /** Voxel edge, mm (raised if the request would exceed the voxel budget). */
  voxel: number;
  /** Size in voxels; each a multiple of LEAF. */
  dims: [number, number, number];
  /** Band half-width, mm: the distance a value of 1 stands for. */
  band: number;
  /** For each leaf slot, the index of its stored leaf, or −1 for background. */
  leafIndex: Int32Array;
  leafCount: number;
  /** leafCount × 512 normalised distances, x fastest. */
  values: Float32Array;
  /** leafCount × 512: the strut nearest each voxel (−1 for none). Carries per-strut data into the field. */
  owner: Int32Array;
}

const MAX_VOXELS = 14e6;
const FAR = 1e3;

/**
 * Rasterise the beam graph and its varying sections into a sparse distance field. Each strut is a
 * tapered rod whose section runs from the ellipse at one node to the ellipse at the other; rods
 * are unioned along a polyline and polylines are blended into each other, so joints fillet.
 */
export function buildSdfGrid(g: Graph, s: Sections, p: Params): SdfGrid {
  const blend = Math.max(0, p.blend ?? 0), offset = p.offset ?? 0, n = Math.max(2, p.exponent ?? 2), scale = p.scale ?? 1;
  /** Sections never go thinner than this half-width, whatever the scale: the process minimum. */
  const floor = Math.max(0, p.minHalf ?? 0);
  const sz = (v: number) => Math.max(floor, v * scale);
  let h = Math.max(0.05, p.voxel);
  let pad = 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const [i, j] of g.edges)
    for (const k of [i, j]) {
      pad = Math.max(pad, sz(s.a[k]));
      for (let c = 0; c < 3; c++) (lo[c] = Math.min(lo[c], g.nodes[k][c])), (hi[c] = Math.max(hi[c], g.nodes[k][c]));
    }
  if (!g.edges.length) return { origin: [0, 0, 0], voxel: h, dims: [LEAF, LEAF, LEAF], band: h * 3, leafIndex: new Int32Array(1).fill(-1), leafCount: 0, values: new Float32Array(0), owner: new Int32Array(0) };
  const bandOf = (hh: number) => Math.max(2, p.band ?? 3) * hh;
  const size = (hh: number) => [0, 1, 2].map((c) => LEAF * Math.ceil(((hi[c] - lo[c] + 2 * (pad + Math.max(0, offset) + bandOf(hh))) / hh + 3) / LEAF));
  while (size(h).reduce((a, b) => a * b, 1) > MAX_VOXELS) h *= 1.1;
  const band = bandOf(h);
  const dims = size(h) as [number, number, number];
  const origin = [0, 1, 2].map((c) => (lo[c] + hi[c]) / 2 - ((dims[c] - 1) * h) / 2) as [number, number, number];
  const [lx, ly, lz] = dims.map((d) => d / LEAF);
  /** Anything closer than this can still end up inside the band once blended and offset. */
  const keep = band + blend + Math.max(0, offset);

  // Two pools of leaves: the field itself, and a scratch set holding the polyline being stamped.
  const pool = () => ({ index: new Int32Array(lx * ly * lz).fill(-1), count: 0, d: new Float32Array(LEAF3 * 256), own: new Int32Array(LEAF3 * 256) });
  const main = pool(), scratch = pool();
  const leaf = (q: ReturnType<typeof pool>, slot: number) => {
    let at = q.index[slot];
    if (at >= 0) return at;
    at = q.index[slot] = q.count++;
    if (q.count * LEAF3 > q.d.length) {
      const d = new Float32Array(q.d.length * 2), own = new Int32Array(q.d.length * 2);
      d.set(q.d);
      own.set(q.own);
      (q.d = d), (q.own = own);
    }
    q.d.fill(FAR, at * LEAF3, (at + 1) * LEAF3);
    q.own.fill(-1, at * LEAF3, (at + 1) * LEAF3);
    return at;
  };
  const touched: number[] = [];

  for (const line of polylines(g)) {
    touched.length = 0;
    scratch.count = 0;
    for (let k = 1; k < line.length; k++) {
      const e = g.edgeIndex(line[k - 1], line[k]);
      const [i, j] = g.edges[e];
      const A = g.nodes[i], B = g.nodes[j];
      const { t, e1, e2 } = edgeFrame(g, e, s);
      const L = g.edgeLength(e);
      const ai = sz(s.a[i]), aj = sz(s.a[j]), bi = sz(s.b[i]), bj = sz(s.b[j]);
      const reach = Math.max(ai, aj) + keep + h;
      const i0 = [0, 1, 2].map((c) => Math.max(0, Math.floor((Math.min(A[c], B[c]) - reach - origin[c]) / h)));
      const i1 = [0, 1, 2].map((c) => Math.min(dims[c] - 1, Math.ceil((Math.max(A[c], B[c]) + reach - origin[c]) / h)));
      for (let z = i0[2]; z <= i1[2]; z++)
        for (let y = i0[1]; y <= i1[1]; y++) {
          const row = lx * ((y >> 3) + ly * (z >> 3)), inLeaf = LEAF * ((y & 7) + LEAF * (z & 7));
          for (let x = i0[0]; x <= i1[0]; x++) {
            const px = origin[0] + x * h - A[0], py = origin[1] + y * h - A[1], pz = origin[2] + z * h - A[2];
            const along = px * t[0] + py * t[1] + pz * t[2];
            const u = L > 1e-9 ? Math.min(1, Math.max(0, along / L)) : 0;
            const a = ai + (aj - ai) * u, b = bi + (bj - bi) * u;
            // Section-frame coordinates; `w` is the overshoot past either end, which rounds the caps.
            const v1 = px * e1[0] + py * e1[1] + pz * e1[2], v2 = px * e2[0] + py * e2[1] + pz * e2[2], w = along - u * L;
            // Implicit k0 = 1 on the surface; distance ≈ (k0 − 1) / |∇k0|, first-order accurate near it.
            let d: number;
            if (n === 2) {
              const k0 = Math.hypot(v1 / a, v2 / b, w / b), k1 = Math.hypot(v1 / (a * a), v2 / (b * b), w / (b * b));
              d = k1 > 1e-12 ? (k0 * (k0 - 1)) / k1 : -b;
            } else {
              const q1 = Math.abs(v1) / a, q2 = Math.abs(v2) / b;
              const q = Math.pow(Math.pow(q1, n) + Math.pow(q2, n), 1 / n);
              const k0 = Math.hypot(q, w / b);
              if (k0 < 1e-6) d = -b;
              else {
                const dq = q > 1e-9 ? Math.pow(q, 1 - n) : 0;
                const g1 = (q * dq * Math.pow(q1, n - 1)) / a, g2 = (q * dq * Math.pow(q2, n - 1)) / b, g3 = w / (b * b);
                const grad = Math.hypot(g1, g2, g3) / k0;
                d = grad > 1e-9 ? (k0 - 1) / grad : -b;
              }
            }
            if (d >= keep) continue;
            const slot = (x >> 3) + row;
            if (scratch.index[slot] < 0) touched.push(slot);
            const at = leaf(scratch, slot) * LEAF3 + (x & 7) + inLeaf;
            if (d < scratch.d[at]) (scratch.d[at] = d), (scratch.own[at] = e);
          }
        }
    }
    for (const slot of touched) {
      const from = scratch.index[slot] * LEAF3, to = leaf(main, slot) * LEAF3;
      scratch.index[slot] = -1;
      for (let c = 0; c < LEAF3; c++) {
        const d = scratch.d[from + c];
        if (d >= FAR) continue;
        const cur = main.d[to + c];
        if (d < cur) main.own[to + c] = scratch.own[from + c];
        if (blend > 0 && cur < FAR) {
          const m = Math.max(blend - Math.abs(cur - d), 0) / blend;
          main.d[to + c] = Math.min(cur, d) - (m * m * blend) / 4;
        } else if (d < cur) main.d[to + c] = d;
      }
    }
  }

  // Normalise to −1…1 and keep only leaves the band actually reaches.
  const leafIndex = new Int32Array(lx * ly * lz).fill(-1);
  let leafCount = 0;
  for (let slot = 0; slot < leafIndex.length; slot++) {
    const at = main.index[slot];
    if (at < 0) continue;
    let used = false;
    for (let c = at * LEAF3; c < (at + 1) * LEAF3; c++) {
      const v = Math.max(-1, Math.min(1, (main.d[c] - offset) / band));
      main.d[c] = v;
      if (v < 1) used = true;
      else main.own[c] = -1;
    }
    if (!used) continue;
    leafIndex[slot] = leafCount++;
  }
  const values = new Float32Array(leafCount * LEAF3), owner = new Int32Array(leafCount * LEAF3);
  for (let slot = 0; slot < leafIndex.length; slot++) {
    const to = leafIndex[slot];
    if (to < 0) continue;
    const from = main.index[slot] * LEAF3;
    values.set(main.d.subarray(from, from + LEAF3), to * LEAF3);
    owner.set(main.own.subarray(from, from + LEAF3), to * LEAF3);
  }
  return { origin, voxel: h, dims, band, leafIndex, leafCount, values, owner };
}

/** Field value at a voxel: −1…1, or 1 outside the stored band and outside the grid. */
export function sdfAt(f: SdfGrid, x: number, y: number, z: number): number {
  const [nx, ny, nz] = f.dims;
  if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return 1;
  const at = f.leafIndex[(x >> 3) + (nx / LEAF) * ((y >> 3) + (ny / LEAF) * (z >> 3))];
  return at < 0 ? 1 : f.values[at * LEAF3 + (x & 7) + LEAF * ((y & 7) + LEAF * (z & 7))];
}

/** Material volume in mm³: voxels inside, with partial credit across the surface. */
export function sdfVolume(f: SdfGrid): number {
  let v = 0;
  const k = f.band / f.voxel;
  for (let c = 0; c < f.values.length; c++) v += Math.min(1, Math.max(0, 0.5 - f.values[c] * k));
  return v * f.voxel ** 3;
}

export interface LayerStats {
  /** Material cross-section of each voxel layer, mm². */
  area: Float32Array;
  /** Surface in each layer, mm² (surface voxels × voxel face). */
  surface: Float32Array;
  /** Downward-facing surface shallower than the self-supporting angle, mm². */
  overhang: Float32Array;
  /** Per stored voxel, aligned with `values`: 1 where the surface overhangs. */
  mask: Uint8Array;
}

/**
 * Read printability straight off the field, layer by layer. A surface voxel overhangs when the
 * field's gradient (the outward normal) points down more steeply than the self-supporting angle
 * allows: the same rule as for struts, but it also sees joints, blends and caps.
 */
export function sdfLayers(f: SdfGrid, minAngleDeg: number): LayerStats {
  const nz = f.dims[2], h = f.voxel;
  const area = new Float32Array(nz), surface = new Float32Array(nz), overhang = new Float32Array(nz);
  const mask = new Uint8Array(f.values.length);
  const k = f.band / h, limit = -Math.cos((minAngleDeg * Math.PI) / 180);
  eachLeaf(f, (at, x0, y0, z0) => {
    for (let c = 0; c < LEAF3; c++) {
      const v = f.values[at + c];
      if (v >= 1) continue;
      const z = z0 + (c >> 6);
      area[z] += Math.min(1, Math.max(0, 0.5 - v * k));
      if (Math.abs(v * k) > 0.5) continue; // not a surface voxel
      surface[z]++;
      // The first layer sits on the plate.
      if (f.origin[2] + z * h < h) continue;
      const x = x0 + (c & 7), y = y0 + ((c >> 3) & 7);
      const gx = sdfAt(f, x + 1, y, z) - sdfAt(f, x - 1, y, z), gy = sdfAt(f, x, y + 1, z) - sdfAt(f, x, y - 1, z), gz = sdfAt(f, x, y, z + 1) - sdfAt(f, x, y, z - 1);
      const l = Math.hypot(gx, gy, gz);
      if (l > 1e-6 && gz / l < limit) (overhang[z]++, (mask[at + c] = 1));
    }
  });
  for (let z = 0; z < nz; z++) (area[z] *= h * h), (surface[z] *= h * h), (overhang[z] *= h * h);
  return { area, surface, overhang, mask };
}

/** The whole grid as bytes for display: 0 = −1 (deep inside), 255 = 1 (background). */
export function sdfDense(f: SdfGrid): Uint8Array {
  const [nx, ny, nz] = f.dims;
  const out = new Uint8Array(nx * ny * nz).fill(255);
  eachLeaf(f, (at, x0, y0, z0) => {
    for (let c = 0; c < LEAF3; c++) out[x0 + (c & 7) + nx * (y0 + ((c >> 3) & 7) + ny * (z0 + (c >> 6)))] = Math.round((f.values[at + c] * 0.5 + 0.5) * 255);
  });
  return out;
}
/** Visit stored leaves with their data offset and voxel origin. */
export function eachLeaf(f: SdfGrid, fn: (at: number, x0: number, y0: number, z0: number) => void) {
  const lxn = f.dims[0] / LEAF, lyn = f.dims[1] / LEAF;
  for (let slot = 0; slot < f.leafIndex.length; slot++) {
    const at = f.leafIndex[slot];
    if (at >= 0) fn(at * LEAF3, (slot % lxn) * LEAF, (Math.floor(slot / lxn) % lyn) * LEAF, Math.floor(slot / (lxn * lyn)) * LEAF);
  }
}
