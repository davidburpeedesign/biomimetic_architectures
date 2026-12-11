import { Graph } from '../graph';
import { SpatialHash } from '../spatial';
import type { AlgorithmDef, Simulation } from '../types';
import { add, addScaled, dist, elevation, norm, scale, sub, type Vec3 } from '../vec';

interface Boid {
  pos: Vec3;
  dir: Vec3;
  trail: number[];
  alive: boolean;
}

/**
 * Boids (Reynolds) climbing off the build plate. Each agent leaves its path behind as a
 * polyline; neighbours are periodically tied together with diagonal braces whose slope is
 * chosen to stay self-supporting. Yields woven, braided and twisted columns.
 */
export const flock: AlgorithmDef = {
  id: 'flock',
  name: 'Flock weave',
  model: 'Bird flocks, fish schools, weaver nests',
  summary:
    'Agents climb from the plate while steering by separation, alignment and cohesion. Their trails become strands, and neighbouring strands are braced diagonally at a printable slope.',
  maxSteps: 600,
  pace: 18,
  params: [
    { key: 'agents', label: 'Agents', min: 3, max: 120, step: 1, value: 32 },
    { key: 'step', label: 'Segment length', min: 1, max: 8, step: 0.25, value: 3, unit: 'mm' },
    { key: 'perception', label: 'Perception radius', min: 5, max: 60, step: 1, value: 22, unit: 'mm' },
    { key: 'separation', label: 'Separation', min: 0, max: 3, step: 0.05, value: 1.1, hint: 'Keeps strands apart.' },
    { key: 'alignment', label: 'Alignment', min: 0, max: 3, step: 0.05, value: 0.6, hint: 'Strands run parallel.' },
    { key: 'cohesion', label: 'Cohesion', min: 0, max: 3, step: 0.05, value: 0.45, hint: 'Strands bundle together.' },
    { key: 'climb', label: 'Climb', min: 0.2, max: 3, step: 0.05, value: 1.2, hint: 'Steeper strands print more reliably.' },
    { key: 'swirl', label: 'Swirl', min: -2, max: 2, step: 0.05, value: 0.7, hint: 'Twist around the vertical axis.' },
    { key: 'wander', label: 'Wander', min: 0, max: 1.5, step: 0.05, value: 0.25 },
    { key: 'braceEvery', label: 'Brace every', min: 1, max: 20, step: 1, value: 4, unit: 'steps' },
    { key: 'braceRadius', label: 'Brace reach', min: 0, max: 50, step: 1, value: 20, unit: 'mm', hint: '0 leaves strands unconnected.' },
  ],
  create({ domain, rng, params: p, minAngle }): Simulation {
    const g = new Graph();
    const hash = new SpatialHash(Math.max(p.braceRadius, p.step * 2, 1), g.nodes);
    const owner: number[] = [];
    const boids: Boid[] = [];
    for (let i = 0; i < p.agents; i++) {
      const pos = domain.sampleBase(rng);
      const n = g.addNode(pos);
      hash.insert(n);
      owner[n] = i;
      boids.push({ pos, dir: norm([rng.range(-0.3, 0.3), rng.range(-0.3, 0.3), 1]), trail: [n], alive: true });
    }
    const braceAngle = Math.max(minAngle, 20);
    let t = 0;

    /** Tie `b`'s head to the nearest node of another strand that sits low enough for a printable brace. */
    const brace = (i: number, reach: number) => {
      const head = boids[i].trail[boids[i].trail.length - 1];
      const hp = g.nodes[head];
      let best = -1, bd = Infinity;
      hash.query(hp, reach, (id, d2) => {
        if (owner[id] === i || d2 >= bd || d2 < 1e-6) return;
        const q = g.nodes[id];
        if (q[2] > hp[2] || elevation(q, hp) < braceAngle) return;
        bd = d2;
        best = id;
      });
      if (best >= 0) g.addEdge(best, head);
      return best >= 0;
    };

    return {
      graph: () => g,
      agents: () => boids.filter((b) => b.alive).map((b) => b.pos),
      step() {
        t++;
        let alive = 0;
        const snapshot = boids.map((b) => ({ pos: b.pos, dir: b.dir, alive: b.alive }));
        boids.forEach((b, i) => {
          if (!b.alive) return;
          let sep: Vec3 = [0, 0, 0], ali: Vec3 = [0, 0, 0], coh: Vec3 = [0, 0, 0], n = 0;
          for (let j = 0; j < snapshot.length; j++) {
            const o = snapshot[j];
            if (j === i || !o.alive) continue;
            const d = dist(b.pos, o.pos);
            if (d > p.perception || d < 1e-9) continue;
            sep = addScaled(sep, sub(b.pos, o.pos), (1 - d / p.perception) / d);
            ali = add(ali, o.dir);
            coh = add(coh, o.pos);
            n++;
          }
          let acc: Vec3 = [0, 0, p.climb];
          if (n) {
            acc = addScaled(acc, sep, p.separation);
            acc = addScaled(acc, norm(ali), p.alignment);
            acc = addScaled(acc, norm(sub(scale(coh, 1 / n), b.pos)), p.cohesion);
          }
          const h = Math.hypot(b.pos[0], b.pos[1]);
          if (h > 1e-6) acc = addScaled(acc, [-b.pos[1] / h, b.pos[0] / h, 0], p.swirl);
          acc = addScaled(acc, rng.dir(), p.wander);
          let dir = norm(add(scale(b.dir, 1.5), acc));
          let next = addScaled(b.pos, dir, p.step);
          if (!domain.contains(next)) {
            dir = norm(add(dir, scale(domain.inward(next), 1.5)));
            next = addScaled(b.pos, dir, p.step);
          }
          if (!domain.contains(next) || next[2] <= b.pos[2] - p.step * 0.5) {
            b.alive = false; // ran out of envelope: tie the loose end off
            brace(i, Math.max(p.braceRadius, p.step) * 1.5);
            return;
          }
          b.pos = next;
          b.dir = dir;
          const m = g.addNode(next);
          owner[m] = i;
          g.addEdge(b.trail[b.trail.length - 1], m);
          b.trail.push(m);
          alive++;
        });
        // Insert after the move so agents never brace to nodes laid this step.
        boids.forEach((b, i) => {
          if (!b.alive) return;
          hash.insert(b.trail[b.trail.length - 1]);
          if (p.braceRadius > 0 && (t + i) % p.braceEvery === 0) brace(i, p.braceRadius);
        });
        return alive === 0;
      },
    };
  },
};
