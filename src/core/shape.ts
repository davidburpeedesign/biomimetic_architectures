import { analyse, type Analysis, type LoadCase, type Material } from './frame';
import type { Graph } from './graph';
import { edgeFrame, uniformSections, type Sections } from './sections';
import type { ParamSpec, Params } from './types';
import { elevation, type Vec3 } from './vec';

const LOAD = 'Load case', SHAPE = 'Strut shaping';

export const structureParams: ParamSpec[] = [
  { group: LOAD, key: 'analyse', label: 'Analyse structure', min: 0, max: 1, step: 1, value: 1, toggle: true },
  { group: LOAD, key: 'vertical', label: 'Vertical load on top', min: 0, max: 2000, step: 10, value: 40, unit: 'N', hint: 'Total downward force shared by the top nodes.' },
  { group: LOAD, key: 'lateral', label: 'Side load on top', min: 0, max: 500, step: 1, value: 4, unit: 'N' },
  { group: LOAD, key: 'lateralAngle', label: 'Side load direction', min: 0, max: 355, step: 5, value: 0, unit: '° from +X' },
  { group: LOAD, key: 'selfWeight', label: 'Include self-weight', min: 0, max: 1, step: 1, value: 1, toggle: true },

  { group: SHAPE, key: 'shape', label: 'Shape struts to stress', min: 0, max: 1, step: 1, value: 1, toggle: true, hint: 'Off keeps every strut round at the nominal diameter.' },
  { group: SHAPE, key: 'dMin', label: 'Thinnest dimension', min: 0.3, max: 3, step: 0.1, value: 0.8, unit: 'mm' },
  { group: SHAPE, key: 'dMax', label: 'Widest dimension', min: 1, max: 12, step: 0.25, value: 4, unit: 'mm' },
  { group: SHAPE, key: 'maxAspect', label: 'Flattest section', min: 1, max: 6, step: 0.25, value: 3, unit: ': 1', hint: '1 keeps sections round; higher lets bending struts become blades.' },
  { group: SHAPE, key: 'safety', label: 'Safety factor', min: 1, max: 6, step: 0.25, value: 2 },
  { group: SHAPE, key: 'passes', label: 'Resizing passes', min: 1, max: 5, step: 1, value: 2, hint: 'Forces shift as struts change size; more passes settle the result.' },
  { group: SHAPE, key: 'smooth', label: 'Blend along strands', min: 0, max: 6, step: 1, value: 2, unit: 'passes', hint: 'Evens out section changes between neighbouring nodes.' },
];

/** Strength of the printed material and how much of it survives across layer lines. */
export interface Strength {
  /** Strength within a layer, MPa. */
  strength: number;
  /** Fraction of that strength available along the build direction (1 = isotropic). */
  zStrength: number;
}

/**
 * Allowable stress for a strut. Printed parts are weaker across layer lines, so a strut loaded
 * along the build direction gets less: the allowable falls from the in-layer strength for a flat
 * strut to zStrength × that for a vertical one.
 */
export function allowable(st: Strength, safety: number, elevationDeg: number): number {
  const s = Math.sin((elevationDeg * Math.PI) / 180);
  return (st.strength / safety) * (1 - (1 - st.zStrength) * s * s);
}

/** Struts are sized to this share of their allowable stress, leaving room for forces to shift as sizes change. */
const MARGIN = 0.75;

export interface Shaped {
  sections: Sections;
  analysis: Analysis | null;
  /** Peak stress ÷ allowable stress per strut. Empty without an analysis. */
  utilisation: Float32Array;
}

/**
 * Give every strut its section. With shaping on this is a fully-stressed-design loop:
 * analyse → size each strut for its axial force and bending moment → repeat, because resizing
 * moves the forces. Bending struts are flattened into ellipses whose major axis lies in the
 * plane of bending; axial struts stay round.
 */
export function shapeStruts(g: Graph, p: Params, nominal: number, mat: Material, st: Strength): Shaped {
  let sections = uniformSections(g, nominal);
  const E = g.edges.length;
  if (!p.analyse || !E) return { sections, analysis: null, utilisation: new Float32Array(0) };
  const load: LoadCase = { vertical: p.vertical, lateral: p.lateral, lateralAngle: p.lateralAngle, selfWeight: !!p.selfWeight };
  const limit = new Float32Array(E);
  for (let e = 0; e < E; e++) limit[e] = allowable(st, p.safety, elevation(g.nodes[g.edges[e][0]], g.nodes[g.edges[e][1]]));

  let analysis = analyse(g, sections, mat, load);
  if (p.shape) {
    const bMin = p.dMin / 2, aMax = Math.max(p.dMax / 2, bMin);
    for (let pass = 0; pass < p.passes; pass++) {
      const N = g.nodes.length;
      const a = new Float32Array(N).fill(bMin), b = new Float32Array(N).fill(bMin);
      const axis: Vec3[] = g.nodes.map(() => [0, 0, 0] as Vec3);
      for (let e = 0; e < E; e++) {
        const [i, j] = g.edges[e];
        const { e1, e2 } = edgeFrame(g, e, sections);
        const F = Math.abs(analysis.axial[e]), M = Math.hypot(analysis.my[e], analysis.mz[e]);
        // Stress in an ellipse of minor b, aspect s, bent about its strong axis.
        const sigma = (bb: number, s: number) => F / (Math.PI * s * bb * bb) + (4 * M) / (Math.PI * s * s * bb ** 3);
        let s = 1, bb = bMin;
        const cap = limit[e] * MARGIN;
        if (sigma(bMin, 1) > cap) {
          // Flatten in proportion to how much of the stress is bending.
          const bend = (4 * M) / (Math.PI * bMin ** 3), ax = F / (Math.PI * bMin * bMin);
          s = 1 + (p.maxAspect - 1) * (bend / (bend + ax || 1));
          let lo = bMin, hi = Math.max(aMax / s, bMin);
          if (sigma(hi, s) > cap) {
            // The widest blade is not enough: hold the width and thicken until it is, up to round.
            bb = Math.min(aMax, Math.max(hi, (F / (Math.PI * aMax) + (4 * M) / (Math.PI * aMax * aMax)) / cap));
            s = aMax / bb;
          } else {
            for (let k = 0; k < 24; k++) {
              const mid = (lo + hi) / 2;
              if (sigma(mid, s) > cap) lo = mid;
              else hi = mid;
            }
            bb = hi;
          }
        }
        let aa = Math.min(aMax, s * bb);
        if (pass > 0) {
          // Later passes may trim a strut only a little, so the loop settles instead of chasing the forces.
          aa = Math.max(aa, 0.85 * Math.min(sections.a[i], sections.a[j]));
          bb = Math.max(bb, 0.85 * Math.min(sections.b[i], sections.b[j]));
        }
        // Deep direction = direction the bending stress varies in: t × M.
        const dm: Vec3 = [analysis.my[e] * e2[0] - analysis.mz[e] * e1[0], analysis.my[e] * e2[1] - analysis.mz[e] * e1[1], analysis.my[e] * e2[2] - analysis.mz[e] * e1[2]];
        for (const n of [i, j]) {
          a[n] = Math.max(a[n], aa);
          b[n] = Math.max(b[n], bb);
          const sign = axis[n][0] * dm[0] + axis[n][1] * dm[1] + axis[n][2] * dm[2] < 0 ? -1 : 1;
          axis[n] = [axis[n][0] + sign * dm[0], axis[n][1] + sign * dm[1], axis[n][2] + sign * dm[2]];
        }
      }
      // Blend along strands, never shrinking below what a node needs.
      const adj = g.adjacency();
      for (let k = 0; k < p.smooth; k++)
        for (const arr of [a, b]) {
          const next = arr.slice();
          for (let n = 0; n < N; n++) {
            if (!adj[n].length) continue;
            let sum = 0;
            for (const m of adj[n]) sum += arr[m];
            next[n] = Math.max(arr[n], 0.5 * arr[n] + (0.5 * sum) / adj[n].length);
          }
          arr.set(next);
        }
      for (let n = 0; n < N; n++) {
        const l = Math.hypot(...axis[n]);
        axis[n] = l > 1e-9 && a[n] > b[n] * 1.02 ? [axis[n][0] / l, axis[n][1] / l, axis[n][2] / l] : [0, 0, 0];
      }
      sections = { a, b, axis };
      analysis = analyse(g, sections, mat, load, analysis.u);
    }
  }
  const utilisation = new Float32Array(E);
  const rate = (an: Analysis) => {
    let peak = 0;
    for (let e = 0; e < E; e++) peak = Math.max(peak, (utilisation[e] = Math.abs(an.stress[e]) / limit[e]));
    return peak;
  };
  // Touch-up: resizing shifts forces, which can leave a few struts over. Thicken just those and re-check.
  for (let round = 0; p.shape && round < 3 && rate(analysis) > 1; round++) {
    const aMax = Math.max(p.dMax / 2, p.dMin / 2);
    const grow = new Float32Array(g.nodes.length).fill(1);
    for (let e = 0; e < E; e++) {
      if (utilisation[e] <= 1) continue;
      const k = Math.min(1.6, Math.cbrt(utilisation[e]) * 1.08);
      for (const n of g.edges[e]) grow[n] = Math.max(grow[n], k);
    }
    for (let n = 0; n < grow.length; n++) {
      sections.a[n] = Math.min(aMax, sections.a[n] * grow[n]);
      sections.b[n] = Math.min(sections.a[n], sections.b[n] * grow[n]);
    }
    analysis = analyse(g, sections, mat, load, analysis.u);
  }
  rate(analysis);
  return { sections, analysis, utilisation };
}
