import { Graph } from '../graph';
import { SpatialHash } from '../spatial';
import type { AlgorithmDef, Simulation } from '../types';
import { add, addScaled, cross, dist, dot, norm, scale, sub, type Vec3 } from '../vec';

interface Forager {
  pos: Vec3;
  dir: Vec3;
  node: number;
  prev: number;
  age: number;
  /** Index of the food source this forager is heading for, or -1. */
  goal: number;
}

/**
 * Stigmergic trail network in the spirit of Physarum polycephalum (Jones 2010): agents sense
 * trail ahead of them through a cone of sensors, steer toward the strongest signal, and lay
 * trail as they go. Agents that reach an existing trail merge into it, so popular routes
 * collect traffic. Tubes that carry too little traffic are dropped at the end.
 */
export const stigmergy: AlgorithmDef = {
  id: 'stigmergy',
  name: 'Slime trails',
  model: 'Physarum slime mould, ant trails',
  summary:
    'Foragers leave the plate for food sources higher up, sensing trail ahead and merging into paths others have laid. Routes that carry traffic survive; little-used tubes are pruned, leaving a looped transport network.',
  maxSteps: 260,
  pace: 70,
  params: [
    { key: 'agents', label: 'Foragers', min: 5, max: 300, step: 5, value: 70 },
    { key: 'nests', label: 'Nests on plate', min: 1, max: 16, step: 1, value: 6 },
    { key: 'food', label: 'Food sources', min: 0, max: 200, step: 1, value: 50 },
    { key: 'step', label: 'Segment length', min: 1.5, max: 8, step: 0.25, value: 3.5, unit: 'mm' },
    { key: 'sensorDist', label: 'Sensor distance', min: 3, max: 30, step: 0.5, value: 10, unit: 'mm' },
    { key: 'sensorAngle', label: 'Sensor angle', min: 10, max: 80, step: 1, value: 38, unit: '°' },
    { key: 'trail', label: 'Trail attraction', min: 0, max: 3, step: 0.05, value: 0.7, hint: 'Higher values collapse routes into fewer, busier tubes.' },
    { key: 'foodPull', label: 'Food attraction', min: 0, max: 3, step: 0.05, value: 1 },
    { key: 'climb', label: 'Climb bias', min: 0, max: 2, step: 0.05, value: 0.2 },
    { key: 'wander', label: 'Wander', min: 0, max: 1.5, step: 0.05, value: 0.35 },
    { key: 'life', label: 'Forager lifetime', min: 10, max: 200, step: 5, value: 60, unit: 'steps' },
    { key: 'minTraffic', label: 'Keep tubes used', min: 1, max: 10, step: 1, value: 3, unit: '× or more' },
  ],
  create({ domain, rng, params: p }): Simulation {
    const g = new Graph();
    const merge = p.step * 0.85;
    const hash = new SpatialHash(Math.max(p.sensorDist * 0.6, merge, 1), g.nodes);
    const traffic: number[] = [];
    const nests: number[] = [];
    for (let i = 0; i < p.nests; i++) {
      const n = g.addNode(domain.sampleBase(rng));
      hash.insert(n);
      nests.push(n);
    }
    const food: Vec3[] = [];
    for (let i = 0; i < p.food; i++) food.push(domain.sample(rng));
    /** Next food to visit: one higher up, so routes keep rising off the plate. */
    const nextGoal = (from: Vec3): number => {
      for (let k = 0; k < 12 && food.length; k++) {
        const f = rng.int(food.length);
        if (food[f][2] > from[2] + p.step) return f;
      }
      return -1;
    };

    const spawn = (): Forager => {
      const node = rng.pick(nests);
      return { pos: g.nodes[node], dir: norm([rng.range(-0.6, 0.6), rng.range(-0.6, 0.6), 1]), node, prev: -1, age: 0, goal: nextGoal(g.nodes[node]) };
    };
    const agents: Forager[] = [];
    for (let i = 0; i < p.agents; i++) agents.push(spawn());

    const sense = (at: Vec3): number => p.trail * Math.min(hash.count(at, p.sensorDist * 0.6), 6);
    const tan = Math.tan((p.sensorAngle * Math.PI) / 180);

    const live = (final: boolean): Graph =>
      final && p.minTraffic > 1 ? g.filterEdges((i) => traffic[i] >= p.minTraffic) : g;

    return {
      graph: () => live(false),
      finalize: () => live(true),
      agents: () => agents.map((a) => a.pos),
      markers: () => food,
      step() {
        for (let i = 0; i < agents.length; i++) {
          const a = agents[i];
          // Sensor cone: straight ahead plus four tilted probes.
          const up: Vec3 = Math.abs(a.dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
          const u = norm(cross(a.dir, up)), v = cross(a.dir, u);
          const probes: Vec3[] = [a.dir];
          for (const [cu, cv] of [[1, 0], [-1, 0], [0, 1], [0, -1]])
            probes.push(norm(add(a.dir, add(scale(u, cu * tan), scale(v, cv * tan)))));
          if (a.goal >= 0 && dist(a.pos, food[a.goal]) < p.step * 1.5) a.goal = nextGoal(a.pos);
          const want: Vec3 = a.goal >= 0 ? norm(sub(food[a.goal], a.pos)) : [0, 0, 0];
          let best = a.dir, bs = -Infinity;
          for (const d of probes) {
            const s = sense(addScaled(a.pos, d, p.sensorDist)) + p.foodPull * 6 * dot(d, want) + p.climb * 4 * d[2] + rng.next() * p.wander * 4;
            if (s > bs) (bs = s), (best = d);
          }
          let dir = norm(add(add(a.dir, best), scale(rng.dir(), p.wander * 0.3)));
          let next = addScaled(a.pos, dir, p.step);
          for (let k = 0; k < 4 && !domain.contains(next); k++) {
            dir = norm(add(scale(domain.inward(next), 1), rng.dir()));
            next = addScaled(a.pos, dir, p.step);
          }
          if (!domain.contains(next) || ++a.age > p.life || (a.goal < 0 && food.length > 0)) {
            agents[i] = spawn();
            continue;
          }
          // Merge into an existing trail if one is within reach, otherwise lay new trail.
          let node = hash.nearest(next, merge, (id) => id === a.node || id === a.prev);
          if (node >= 0 && dist(g.nodes[node], a.pos) > p.step * 1.8) node = -1;
          if (node < 0) {
            node = g.addNode(next);
            hash.insert(node);
          }
          let e = g.addEdge(a.node, node);
          if (e < 0) e = g.edgeIndex(a.node, node);
          if (e < 0) continue;
          traffic[e] = (traffic[e] ?? 0) + 1;
          a.prev = a.node;
          a.node = node;
          a.pos = g.nodes[node];
          a.dir = dir;
        }
        return false;
      },
    };
  },
};
