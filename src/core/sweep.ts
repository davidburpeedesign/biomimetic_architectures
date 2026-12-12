import type { Graph } from './graph';
import type { Mesh } from './solid';
import { edgeFrame, type Sections } from './sections';

export interface SweptMesh extends Mesh {
  normals: Float32Array;
  /** Strut index for each vertex; joint balls carry −(node + 1) instead. */
  strut: Int32Array;
}

/**
 * Fast preview geometry: each strut swept as a tapering elliptical tube between the sections at
 * its ends, with a small ball at every node to close the joints. Shells overlap rather than
 * merge; use the voxel solid for a single clean body.
 */
export function sweep(g: Graph, s: Sections, sides = 10): SweptMesh {
  const pos: number[] = [], nor: number[] = [], idx: number[] = [], strut: number[] = [];
  const cs = Array.from({ length: sides }, (_, k) => [Math.cos((k / sides) * 2 * Math.PI), Math.sin((k / sides) * 2 * Math.PI)]);
  for (let e = 0; e < g.edges.length; e++) {
    const { e1, e2 } = edgeFrame(g, e, s);
    const base = pos.length / 3;
    for (const n of g.edges[e]) {
      const c = g.nodes[n], a = s.a[n], b = s.b[n];
      for (const [cu, cv] of cs) {
        pos.push(c[0] + e1[0] * a * cu + e2[0] * b * cv, c[1] + e1[1] * a * cu + e2[1] * b * cv, c[2] + e1[2] * a * cu + e2[2] * b * cv);
        // Ellipse normal: gradient of (x/a)² + (y/b)².
        const nu = cu / a, nv = cv / b, l = Math.hypot(nu, nv);
        nor.push((e1[0] * nu + e2[0] * nv) / l, (e1[1] * nu + e2[1] * nv) / l, (e1[2] * nu + e2[2] * nv) / l);
        strut.push(e);
      }
    }
    for (let k = 0; k < sides; k++) {
      const n = (k + 1) % sides;
      idx.push(base + k, base + n, base + sides + n, base + k, base + sides + n, base + sides + k);
    }
  }
  const used = new Uint8Array(g.nodes.length);
  for (const [i, j] of g.edges) used[i] = used[j] = 1;
  const stacks = 4, ring = 8;
  g.nodes.forEach((c, n) => {
    if (!used[n]) return;
    const r = s.b[n], base = pos.length / 3;
    for (let i = 0; i <= stacks; i++)
      for (let k = 0; k < ring; k++) {
        const phi = (i / stacks) * Math.PI, th = (k / ring) * 2 * Math.PI;
        const d = [Math.sin(phi) * Math.cos(th), Math.sin(phi) * Math.sin(th), Math.cos(phi)];
        pos.push(c[0] + d[0] * r, c[1] + d[1] * r, c[2] + d[2] * r);
        nor.push(d[0], d[1], d[2]);
        strut.push(-(n + 1));
      }
    for (let i = 0; i < stacks; i++)
      for (let k = 0; k < ring; k++) {
        const p0 = base + i * ring + k, p1 = base + i * ring + ((k + 1) % ring), q0 = p0 + ring, q1 = p1 + ring;
        idx.push(p0, q0, p1, p1, q0, q1);
      }
  });
  return { positions: new Float32Array(pos), normals: new Float32Array(nor), indices: new Uint32Array(idx), strut: new Int32Array(strut) };
}
