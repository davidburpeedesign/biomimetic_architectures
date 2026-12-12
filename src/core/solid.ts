import { polylines, type Graph } from './graph';
import { edgeFrame, type Sections } from './sections';
import type { ParamSpec, Params } from './types';

export const solidParams: ParamSpec[] = [
  { key: 'voxel', label: 'Voxel size', min: 0.25, max: 2, step: 0.05, value: 0.6, unit: 'mm', hint: 'Smaller resolves thinner struts and takes longer.' },
  { key: 'blend', label: 'Joint blend', min: 0, max: 4, step: 0.1, value: 1, unit: 'mm', hint: 'Fillets struts into each other where they meet.' },
  { key: 'offset', label: 'Skin offset', min: -0.5, max: 2, step: 0.05, value: 0, unit: 'mm', hint: 'Thickens or thins the whole solid.' },
];

/** A signed distance field on a regular grid: negative inside the material, mm. */
export interface VoxelField {
  data: Float32Array;
  dims: [number, number, number];
  origin: [number, number, number];
  /** Voxel edge length actually used (raised if the request would exceed the voxel budget). */
  h: number;
}
export interface Mesh {
  positions: Float32Array;
  indices: Uint32Array;
}

const MAX_VOXELS = 14e6;

/**
 * Rasterise the struts and their varying elliptical sections into a distance field. Struts are
 * combined with a smooth union, so joints fillet into one continuous body instead of overlapping
 * shells. This is the layer for geometry the polyline model cannot express.
 */
export function voxelize(g: Graph, s: Sections, p: Params): VoxelField {
  const blend = Math.max(0, p.blend), offset = p.offset ?? 0;
  let pad = 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const [i, j] of g.edges)
    for (const n of [i, j]) {
      pad = Math.max(pad, s.a[n]);
      for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], g.nodes[n][k])), (hi[k] = Math.max(hi[k], g.nodes[n][k]));
    }
  if (!g.edges.length) return { data: new Float32Array(8).fill(1), dims: [2, 2, 2], origin: [0, 0, 0], h: 1 };
  let h = Math.max(0.05, p.voxel);
  const margin = pad + blend + Math.max(0, offset);
  const size = (hh: number) => [0, 1, 2].map((k) => Math.ceil((hi[k] - lo[k] + 2 * margin) / hh) + 5);
  while (size(h).reduce((a, b) => a * b, 1) > MAX_VOXELS) h *= 1.1;
  const dims = size(h) as [number, number, number];
  const origin = [0, 1, 2].map((k) => lo[k] - margin - 2 * h) as [number, number, number];
  const [nx, ny, nz] = dims;
  const data = new Float32Array(nx * ny * nz).fill(1e3);

  // Work one polyline at a time: within a polyline the segments are joined with a plain union
  // (so a strand stays smooth instead of beading at every node), and whole polylines are then
  // blended into the body, which fillets the joints where strands and braces meet.
  const own = new Float32Array(data.length);
  const stamp = new Int32Array(data.length).fill(-1);
  const touched: number[] = [];
  polylines(g).forEach((line, li) => {
    touched.length = 0;
    for (let k = 1; k < line.length; k++) {
      const e = g.edgeIndex(line[k - 1], line[k]);
      const [i, j] = g.edges[e];
      const A = g.nodes[i];
      const B = g.nodes[j];
      const { t, e1, e2 } = edgeFrame(g, e, s);
      const L = g.edgeLength(e);
      const reach = Math.max(s.a[i], s.a[j]) + blend + h;
      const i0 = [0, 1, 2].map((c) => Math.max(0, Math.floor((Math.min(A[c], B[c]) - reach - origin[c]) / h)));
      const i1 = [0, 1, 2].map((c) => Math.min(dims[c] - 1, Math.ceil((Math.max(A[c], B[c]) + reach - origin[c]) / h)));
      for (let z = i0[2]; z <= i1[2]; z++)
        for (let y = i0[1]; y <= i1[1]; y++)
          for (let x = i0[0]; x <= i1[0]; x++) {
            const px = origin[0] + x * h - A[0], py = origin[1] + y * h - A[1], pz = origin[2] + z * h - A[2];
            const along = px * t[0] + py * t[1] + pz * t[2];
            const u = L > 1e-9 ? Math.min(1, Math.max(0, along / L)) : 0;
            const a = s.a[i] + (s.a[j] - s.a[i]) * u, b = s.b[i] + (s.b[j] - s.b[i]) * u;
            // Coordinates in the section frame; `w` is the overshoot past either end, which rounds the caps.
            const v1 = px * e1[0] + py * e1[1] + pz * e1[2], v2 = px * e2[0] + py * e2[1] + pz * e2[2], w = along - u * L;
            // Distance to an ellipsoid with semi-axes (a, b, b), first-order accurate near the surface.
            const k0 = Math.hypot(v1 / a, v2 / b, w / b), k1 = Math.hypot(v1 / (a * a), v2 / (b * b), w / (b * b));
            const d = k1 > 1e-12 ? (k0 * (k0 - 1)) / k1 : -b;
            const idx = x + nx * (y + ny * z);
            if (stamp[idx] !== li) {
              stamp[idx] = li;
              own[idx] = d;
              touched.push(idx);
            } else if (d < own[idx]) own[idx] = d;
          }
    }
    for (const idx of touched) {
      const cur = data[idx], d = own[idx];
      if (blend > 0) {
        const m = Math.max(blend - Math.abs(cur - d), 0) / blend;
        data[idx] = Math.min(cur, d) - (m * m * blend) / 4;
      } else if (d < cur) data[idx] = d;
    }
  });
  if (offset) for (let n = 0; n < data.length; n++) data[n] -= offset;
  return { data, dims, origin, h };
}

/** Material volume in mm³: voxels inside, with partial credit across the surface. */
export function solidVolume(f: VoxelField): number {
  let v = 0;
  const h = f.h;
  for (let n = 0; n < f.data.length; n++) v += Math.min(1, Math.max(0, 0.5 - f.data[n] / h));
  return v * h * h * h;
}

/**
 * Surface nets: one vertex per grid cell the surface passes through, placed at the average of
 * its edge crossings, and one quad per grid edge that changes sign. Gives a smooth closed mesh.
 */
export function surfaceNets(f: VoxelField): Mesh {
  const [nx, ny, nz] = f.dims, d = f.data, h = f.h;
  const cell = new Int32Array(nx * ny * nz).fill(-1);
  const pos: number[] = [], idx: number[] = [];
  const at = (x: number, y: number, z: number) => d[x + nx * (y + ny * z)];
  const corner = new Float32Array(8);
  // Cube edges as pairs of corner indices (corner bit 0 = x, 1 = y, 2 = z).
  const EDGES = [0, 1, 0, 2, 0, 4, 1, 3, 1, 5, 2, 3, 2, 6, 3, 7, 4, 5, 4, 6, 5, 7, 6, 7];
  for (let z = 0; z < nz - 1; z++)
    for (let y = 0; y < ny - 1; y++)
      for (let x = 0; x < nx - 1; x++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const v = at(x + (c & 1), y + ((c >> 1) & 1), z + ((c >> 2) & 1));
          corner[c] = v;
          if (v < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        let sx = 0, sy = 0, sz = 0, n = 0;
        for (let k = 0; k < 24; k += 2) {
          const a = EDGES[k], b = EDGES[k + 1];
          if (corner[a] < 0 === corner[b] < 0) continue;
          const t = corner[a] / (corner[a] - corner[b]);
          sx += (a & 1) + t * ((b & 1) - (a & 1));
          sy += ((a >> 1) & 1) + t * (((b >> 1) & 1) - ((a >> 1) & 1));
          sz += ((a >> 2) & 1) + t * (((b >> 2) & 1) - ((a >> 2) & 1));
          n++;
        }
        cell[x + nx * (y + ny * z)] = pos.length / 3;
        pos.push(f.origin[0] + (x + sx / n) * h, f.origin[1] + (y + sy / n) * h, f.origin[2] + (z + sz / n) * h);
      }
  const quad = (a: number, b: number, c: number, e: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || e < 0) return;
    if (flip) idx.push(a, c, b, a, e, c);
    else idx.push(a, b, c, a, c, e);
  };
  const C = (x: number, y: number, z: number) => cell[x + nx * (y + ny * z)];
  for (let z = 1; z < nz - 1; z++)
    for (let y = 1; y < ny - 1; y++)
      for (let x = 1; x < nx - 1; x++) {
        const v = at(x, y, z) < 0;
        if (v !== at(x + 1, y, z) < 0) quad(C(x, y - 1, z - 1), C(x, y, z - 1), C(x, y, z), C(x, y - 1, z), !v);
        if (v !== at(x, y + 1, z) < 0) quad(C(x - 1, y, z - 1), C(x - 1, y, z), C(x, y, z), C(x, y, z - 1), !v);
        if (v !== at(x, y, z + 1) < 0) quad(C(x - 1, y - 1, z), C(x, y - 1, z), C(x, y, z), C(x - 1, y, z), !v);
      }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}
