import { Graph, polylines } from './graph';
import type { Sections } from './sections';
import { LEAF, type SdfGrid } from './sdf';

const f = (n: number) => +n.toFixed(4);
const f4 = f;

/** Wavefront OBJ with one `l` polyline element per chain. Opens as curves in Rhino, Blender, Houdini. */
export function toOBJ(g: Graph, title = 'biomimetic structure'): string {
  const out = [`# ${title}`, '# units: mm, Z up', ...g.nodes.map((p) => `v ${f(p[0])} ${f(p[1])} ${f(p[2])}`)];
  for (const line of polylines(g)) out.push('l ' + line.map((i) => i + 1).join(' '));
  return out.join('\n') + '\n';
}

/**
 * Plain JSON: nodes, edges, traced polylines and, per node, the section ellipse
 * (semi-major a, semi-minor b, major-axis direction), plus whatever recipe produced them.
 */
export function toJSON(g: Graph, s: Sections | null, meta: Record<string, unknown> = {}): string {
  return JSON.stringify({
    format: 'biomimetic-architectures/graph@2',
    units: 'mm',
    up: 'z',
    ...meta,
    nodes: g.nodes.map((p) => p.map(f)),
    edges: g.edges,
    polylines: polylines(g),
    sections: s && { a: Array.from(s.a, f), b: Array.from(s.b, f), axis: s.axis.map((v) => v.map(f)) },
  });
}

/**
 * The sparse distance field as JSON: a header and the stored 8³ leaves, each value quantised to
 * int8 (value × 127) and the lot base64-encoded. Anything not listed is background (+1, outside).
 * Enough to rebuild the field or convert it to OpenVDB downstream.
 */
export function sdfToJSON(f: SdfGrid, meta: Record<string, unknown> = {}): string {
  const lx = f.dims[0] / LEAF, ly = f.dims[1] / LEAF;
  const leaves: number[] = new Array(f.leafCount * 3);
  for (let slot = 0; slot < f.leafIndex.length; slot++) {
    const at = f.leafIndex[slot];
    if (at >= 0) (leaves[at * 3] = slot % lx), (leaves[at * 3 + 1] = Math.floor(slot / lx) % ly), (leaves[at * 3 + 2] = Math.floor(slot / (lx * ly)));
  }
  const bytes = new Uint8Array(f.values.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.round(f.values[i] * 127) & 255;
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return JSON.stringify({
    format: 'biomimetic-architectures/sdf@1',
    units: 'mm',
    up: 'z',
    ...meta,
    origin: f.origin.map(f4),
    voxel: f.voxel,
    dims: f.dims,
    band: f.band,
    value: 'signed distance / band, clamped to -1..1; negative inside',
    background: 1,
    leaf: LEAF,
    encoding: 'int8 (value x 127), base64; within a leaf x runs fastest, then y, then z',
    leaves,
    data: btoa(bin),
  });
}
