import type { Graph } from './graph';
import { cross, dot, norm, sub, type Vec3 } from './vec';

/**
 * Cross-sections for a graph. Every node carries an ellipse: semi-major `a`, semi-minor `b` (mm)
 * and the direction its major axis prefers. A strut's section runs continuously from the ellipse
 * at one end to the ellipse at the other, so size, aspect and orientation all vary along it.
 */
export interface Sections {
  a: Float32Array;
  b: Float32Array;
  /** Preferred major-axis direction per node. [0,0,0] means "no preference". */
  axis: Vec3[];
}

export function uniformSections(g: Graph, diameter: number): Sections {
  const n = g.nodes.length;
  return { a: new Float32Array(n).fill(diameter / 2), b: new Float32Array(n).fill(diameter / 2), axis: g.nodes.map(() => [0, 0, 0] as Vec3) };
}

export interface Frame {
  /** Unit vector along the strut. */
  t: Vec3;
  /** Major axis of the section, perpendicular to t. */
  e1: Vec3;
  /** Minor axis: t × e1. */
  e2: Vec3;
}

/**
 * Local frame of a strut. The major axis follows the nodes' preference; with none, it lies in
 * the vertical plane through the strut, so shallow struts are taller than wide (they print and
 * carry self-weight better that way).
 */
export function edgeFrame(g: Graph, e: number, s: Sections): Frame {
  const [i, j] = g.edges[e];
  const t = norm(sub(g.nodes[j], g.nodes[i]));
  const p = s.axis[i], q = s.axis[j];
  const sign = dot(p, q) < 0 ? -1 : 1;
  let want: Vec3 = [p[0] + sign * q[0], p[1] + sign * q[1], p[2] + sign * q[2]];
  let e1 = perp(want, t);
  if (!e1) e1 = perp([0, 0, 1], t) ?? perp([g.nodes[i][0], g.nodes[i][1], 0], t) ?? perp([1, 0, 0], t) ?? [0, 1, 0];
  return { t, e1, e2: cross(t, e1) };
}
const perp = (v: Vec3, t: Vec3): Vec3 | null => {
  const d = dot(v, t);
  const w: Vec3 = [v[0] - d * t[0], v[1] - d * t[1], v[2] - d * t[2]];
  const l = Math.hypot(w[0], w[1], w[2]);
  return l > 1e-4 ? [w[0] / l, w[1] / l, w[2] / l] : null;
};

/** Strut volume in mm³, integrating the elliptical section along each strut. Overlap at nodes is ignored. */
export function strutVolume(g: Graph, s: Sections): number {
  let v = 0;
  for (let e = 0; e < g.edges.length; e++) {
    const [i, j] = g.edges[e];
    v += g.edgeLength(e) * Math.PI * ((s.a[i] * s.b[i] + s.a[j] * s.b[j]) / 3 + (s.a[i] * s.b[j] + s.a[j] * s.b[i]) / 6);
  }
  return v;
}
