import { Graph } from '../graph';
import { SpatialHash } from '../spatial';
import type { AlgorithmDef, Simulation } from '../types';
import { add, addScaled, dist, norm, sub, type Vec3 } from '../vec';

/**
 * Space colonisation (Runions et al.): growth tips compete for a cloud of attractors
 * ("auxin sources"). Each attractor pulls on its nearest node; nodes extend toward the
 * average pull; attractors die once a branch reaches them. Yields vein / root / coral-like trees.
 */
export const venation: AlgorithmDef = {
  id: 'venation',
  name: 'Venation',
  model: 'Leaf veins, roots, coral',
  summary:
    'Branch tips compete for attractors scattered through the envelope. Each tip grows toward the sources it is closest to and consumes them on arrival, so the tree fills space evenly.',
  maxSteps: 400,
  pace: 16,
  params: [
    { key: 'attractors', label: 'Attractors', min: 100, max: 4000, step: 50, value: 900, hint: 'More sources give a denser canopy.' },
    { key: 'roots', label: 'Roots on plate', min: 1, max: 16, step: 1, value: 5 },
    { key: 'influence', label: 'Influence radius', min: 6, max: 60, step: 1, value: 22, unit: 'mm', hint: 'How far a source can pull on a tip.' },
    { key: 'kill', label: 'Kill radius', min: 2, max: 20, step: 0.5, value: 6, unit: 'mm', hint: 'Sources this close to a branch are consumed. Sets branch spacing.' },
    { key: 'step', label: 'Segment length', min: 1, max: 8, step: 0.25, value: 3, unit: 'mm' },
    { key: 'climb', label: 'Climb bias', min: 0, max: 1.5, step: 0.05, value: 0.35, hint: 'Pushes growth upward, away from flat overhangs.' },
  ],
  create({ domain, rng, params: p }): Simulation {
    const g = new Graph();
    const hash = new SpatialHash(Math.max(p.influence, 1), g.nodes);
    for (let i = 0; i < p.roots; i++) hash.insert(g.addNode(domain.sampleBase(rng)));
    let sources: Vec3[] = [];
    for (let i = 0; i < p.attractors; i++) sources.push(domain.sample(rng));

    return {
      graph: () => g,
      markers: () => sources,
      step() {
        const pull = new Map<number, Vec3>();
        const live: Vec3[] = [];
        for (const s of sources) {
          const n = hash.nearest(s, p.influence);
          if (n < 0) {
            live.push(s); // out of reach for now
            continue;
          }
          if (dist(s, g.nodes[n]) < p.kill) continue; // consumed
          live.push(s);
          const d = norm(sub(s, g.nodes[n]));
          pull.set(n, add(pull.get(n) ?? [0, 0, 0], d));
        }
        sources = live;
        let grown = 0;
        for (const [n, v] of pull) {
          const d = norm(add(norm(v), [0, 0, p.climb]));
          const q = addScaled(g.nodes[n], d, p.step);
          if (q[2] < 0) q[2] = 0;
          // A tip pulled the same way twice would stack duplicate twigs.
          if (hash.nearest(q, p.step * 0.4) >= 0) continue;
          const m = g.addNode(q);
          hash.insert(m);
          g.addEdge(n, m);
          grown++;
        }
        return grown === 0;
      },
    };
  },
};
