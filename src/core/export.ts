import { Graph, polylines } from './graph';
import { cross, norm, sub, type Vec3 } from './vec';

const f = (n: number) => +n.toFixed(4);

/** Wavefront OBJ with one `l` polyline element per chain. Opens as curves in Rhino, Blender, Houdini. */
export function toOBJ(g: Graph, title = 'biomimetic structure'): string {
  const out = [`# ${title}`, '# units: mm, Z up', ...g.nodes.map((p) => `v ${f(p[0])} ${f(p[1])} ${f(p[2])}`)];
  for (const line of polylines(g)) out.push('l ' + line.map((i) => i + 1).join(' '));
  return out.join('\n') + '\n';
}

/** Plain JSON: nodes, edges and traced polylines plus whatever recipe produced them. */
export function toJSON(g: Graph, meta: Record<string, unknown> = {}): string {
  return JSON.stringify({
    format: 'biomimetic-architectures/graph@1',
    units: 'mm',
    up: 'z',
    ...meta,
    nodes: g.nodes.map((p) => p.map(f)),
    edges: g.edges,
    polylines: polylines(g),
  });
}

/**
 * Binary STL of the struts as cylinders with a sphere at every node. Shells overlap at the
 * nodes rather than being booleaned together; slicers union overlapping shells on import.
 */
export function toSTL(g: Graph, diameter: number, sides = 8): ArrayBuffer {
  const r = diameter / 2;
  const tris: number[] = [];
  const tri = (a: Vec3, b: Vec3, c: Vec3) => tris.push(...a, ...b, ...c);
  const ring = (c: Vec3, u: Vec3, v: Vec3): Vec3[] =>
    Array.from({ length: sides }, (_, k) => {
      const t = (k / sides) * Math.PI * 2, cu = Math.cos(t) * r, cv = Math.sin(t) * r;
      return [c[0] + u[0] * cu + v[0] * cv, c[1] + u[1] * cu + v[1] * cv, c[2] + u[2] * cu + v[2] * cv];
    });
  for (const [a, b] of g.edges) {
    const A = g.nodes[a], B = g.nodes[b];
    const d = norm(sub(B, A));
    if (!d[0] && !d[1] && !d[2]) continue;
    const u = norm(cross(d, Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), v = cross(d, u);
    const ra = ring(A, u, v), rb = ring(B, u, v);
    for (let k = 0; k < sides; k++) {
      const n = (k + 1) % sides;
      tri(ra[k], ra[n], rb[n]);
      tri(ra[k], rb[n], rb[k]);
    }
  }
  const used = new Uint8Array(g.nodes.length);
  for (const [a, b] of g.edges) used[a] = used[b] = 1;
  const stacks = 4;
  const sp = (c: Vec3, i: number, k: number): Vec3 => {
    const phi = (i / stacks) * Math.PI, th = (k / sides) * Math.PI * 2;
    return [c[0] + r * Math.sin(phi) * Math.cos(th), c[1] + r * Math.sin(phi) * Math.sin(th), c[2] + r * Math.cos(phi)];
  };
  g.nodes.forEach((c, n) => {
    if (!used[n]) return;
    for (let i = 0; i < stacks; i++)
      for (let k = 0; k < sides; k++) {
        const p00 = sp(c, i, k), p01 = sp(c, i, k + 1), p10 = sp(c, i + 1, k), p11 = sp(c, i + 1, k + 1);
        if (i > 0) tri(p00, p10, p01);
        if (i < stacks - 1) tri(p01, p10, p11);
      }
  });
  const count = tris.length / 9;
  const buf = new ArrayBuffer(84 + count * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, count, true);
  for (let t = 0; t < count; t++) {
    const o = 84 + t * 50, s = t * 9;
    const a: Vec3 = [tris[s], tris[s + 1], tris[s + 2]], b: Vec3 = [tris[s + 3], tris[s + 4], tris[s + 5]], c: Vec3 = [tris[s + 6], tris[s + 7], tris[s + 8]];
    const n = norm(cross(sub(b, a), sub(c, a)));
    for (let k = 0; k < 3; k++) dv.setFloat32(o + k * 4, n[k], true);
    for (let k = 0; k < 9; k++) dv.setFloat32(o + 12 + k * 4, tris[s + k], true);
  }
  return buf;
}
