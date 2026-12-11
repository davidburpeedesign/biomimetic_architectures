import { Graph } from '../graph';
import { SpatialHash } from '../spatial';
import type { AlgorithmDef, Simulation } from '../types';
import { dist, elevation, type Vec3 } from '../vec';

/**
 * Ant colony optimisation (Dorigo) on a random scaffold of candidate struts. Ants walk from
 * nests on the plate to targets in the envelope, choosing struts by pheromone and by progress
 * toward the target; short successful routes are reinforced and unused struts evaporate.
 * With "printable struts only", ants may only climb at or above the self-supporting angle,
 * so every surviving route is buildable from the plate up.
 */
export const ants: AlgorithmDef = {
  id: 'ants',
  name: 'Ant paths',
  model: 'Foraging ants, termite galleries',
  summary:
    'Ants search a scaffold of candidate struts for routes from the plate to targets. Pheromone reinforces short routes and evaporates elsewhere, condensing the scaffold into a braided load-path network.',
  maxSteps: 140,
  pace: 35,
  // Relaxing would tilt struts the ants chose for their slope.
  post: { relax: 0, link: 16, linkGap: 2, dropUnsupported: 1 },
  params: [
    { key: 'spacing', label: 'Scaffold spacing', min: 4, max: 20, step: 0.5, value: 7, unit: 'mm', hint: 'Distance between candidate nodes.' },
    { key: 'nests', label: 'Nests on plate', min: 1, max: 24, step: 1, value: 10 },
    { key: 'targets', label: 'Targets', min: 1, max: 120, step: 1, value: 60 },
    { key: 'targetHeight', label: 'Targets above', min: 0, max: 0.95, step: 0.05, value: 0.4, unit: '× height' },
    { key: 'ants', label: 'Ants per round', min: 5, max: 300, step: 5, value: 120 },
    { key: 'alpha', label: 'Pheromone weight', min: 0, max: 4, step: 0.1, value: 1, hint: 'Higher values make ants follow each other.' },
    { key: 'beta', label: 'Directness weight', min: 0, max: 8, step: 0.1, value: 2.2, hint: 'Higher values make routes straighter.' },
    { key: 'evaporation', label: 'Evaporation', min: 0.01, max: 0.5, step: 0.01, value: 0.1 },
    { key: 'threshold', label: 'Keep struts above', min: 0.01, max: 0.9, step: 0.01, value: 0.04, unit: '× peak', hint: 'Lower values keep more secondary routes.' },
    { key: 'printable', label: 'Printable struts only', min: 0, max: 1, step: 1, value: 1, toggle: true },
  ],
  create({ domain, rng, params: p, minAngle }): Simulation {
    const pts: Vec3[] = [];
    const hash = new SpatialHash(p.spacing * 2.3, pts);
    const put = (q: Vec3) => (pts.push(q), hash.insert(pts.length - 1), pts.length - 1);
    const nests: number[] = [];
    for (let i = 0; i < p.nests; i++) nests.push(put(domain.sampleBase(rng)));
    // Dart-throwing for an even scaffold.
    const { x, y, z } = domain.spec;
    const tries = Math.min(60000, Math.ceil(((x * y * z) / p.spacing ** 3) * 12));
    for (let i = 0; i < tries; i++) {
      const q = domain.sample(rng);
      if (hash.nearest(q, p.spacing) < 0) put(q);
    }
    // With printable struts, a node can only be reached from inside the cone below it.
    const slope = Math.tan((minAngle * Math.PI) / 180);
    const feasible = (from: number, to: number): boolean => {
      if (!p.printable || from === to) return true;
      const a = pts[from], b = pts[to];
      return b[2] > a[2] && Math.hypot(b[0] - a[0], b[1] - a[1]) * slope <= (b[2] - a[2]) * 0.92;
    };
    const targets: number[] = [];
    const homes: number[][] = [];
    for (let i = 0; i < p.targets * 40 && targets.length < p.targets; i++) {
      const n = rng.int(pts.length);
      if (pts[n][2] < p.targetHeight * z || targets.includes(n)) continue;
      const from = nests.filter((s) => feasible(s, n));
      if (from.length) targets.push(n), homes.push(from);
    }

    // Directed candidate struts: out[u] lists [v, edgeIndex].
    const reach = p.spacing * 2.3;
    const ends: [number, number][] = [];
    const out: [number, number][][] = pts.map(() => []);
    const tau: number[] = [];
    for (let u = 0; u < pts.length; u++) {
      hash.query(pts[u], reach, (v) => {
        if (v <= u) return;
        const lo = pts[u][2] <= pts[v][2] ? u : v, hi = lo === u ? v : u;
        const ok = !p.printable || elevation(pts[lo], pts[hi]) >= minAngle;
        if (!ok) return;
        const e = ends.push([lo, hi]) - 1;
        tau.push(1);
        out[lo].push([hi, e]);
        if (!p.printable) out[hi].push([lo, e]);
      });
    }

    const view = (): Graph => {
      const peak = tau.reduce((m, t) => Math.max(m, t), 0) || 1;
      const g = new Graph();
      const map = new Map<number, number>();
      const m = (i: number) => map.get(i) ?? (map.set(i, g.addNode([...pts[i]] as Vec3)), map.get(i)!);
      ends.forEach(([a, b], e) => {
        if (tau[e] >= p.threshold * peak) g.addEdge(m(a), m(b));
      });
      return g;
    };
    let cache: Graph | null = null;
    const maxHops = Math.ceil((z / p.spacing) * 6) + 20;

    return {
      graph: () => (cache ??= view()),
      markers: () => targets.map((t) => pts[t]),
      step() {
        if (!targets.length || !ends.length) return true;
        const deposits: [number[], number][] = [];
        for (let a = 0; a < p.ants; a++) {
          const ti = rng.int(targets.length), goal = targets[ti], gp = pts[goal];
          let u = rng.pick(homes[ti]);
          const start = u;
          const visited = new Set<number>([u]);
          const path: number[] = [];
          let length = 0;
          for (let hop = 0; hop < maxHops && u !== goal; hop++) {
            let total = 0;
            const w: number[] = [];
            for (const [v, e] of out[u]) {
              const wt = visited.has(v) || !feasible(v, goal) ? 0 : tau[e] ** p.alpha / (dist(pts[v], gp) + p.spacing * 0.25) ** p.beta;
              w.push(wt);
              total += wt;
            }
            if (total <= 0) break;
            let r = rng.next() * total, k = 0;
            while (k < w.length - 1 && (r -= w[k]) > 0) k++;
            const [v, e] = out[u][k];
            length += dist(pts[u], pts[v]);
            path.push(e);
            visited.add(v);
            u = v;
          }
          if (u === goal) deposits.push([path, dist(pts[start], gp) / length]);
        }
        for (let e = 0; e < tau.length; e++) tau[e] *= 1 - p.evaporation;
        for (const [path, q] of deposits) for (const e of path) tau[e] += q;
        cache = null;
        return false;
      },
    };
  },
};
