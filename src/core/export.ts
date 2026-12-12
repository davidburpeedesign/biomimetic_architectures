import { Graph, polylines } from './graph';
import type { Sections } from './sections';
import type { Mesh } from './solid';

const f = (n: number) => +n.toFixed(4);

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

/** Binary STL from an indexed triangle mesh (a swept preview or a voxel solid). */
export function toSTL(m: Mesh): ArrayBuffer {
  const count = m.indices.length / 3, p = m.positions;
  const buf = new ArrayBuffer(84 + count * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, count, true);
  for (let t = 0; t < count; t++) {
    const o = 84 + t * 50;
    const a = m.indices[t * 3] * 3, b = m.indices[t * 3 + 1] * 3, c = m.indices[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    (nx /= l), (ny /= l), (nz /= l);
    dv.setFloat32(o, nx, true);
    dv.setFloat32(o + 4, ny, true);
    dv.setFloat32(o + 8, nz, true);
    [a, b, c].forEach((v, k) => {
      for (let i = 0; i < 3; i++) dv.setFloat32(o + 12 + k * 12 + i * 4, p[v + i], true);
    });
  }
  return buf;
}
