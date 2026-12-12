import type { Domain } from './domain';
import { Graph } from './graph';
import type { Rng } from './rng';
import { SpatialHash } from './spatial';
import type { ParamSpec, Params, Simulation } from './types';
import { add, addScaled, dist, elevation, norm, scale, sub, type Vec3 } from './vec';

/** A spherical region strands must stay out of (a bolt hole, a channel, a clearance). */
export interface KeepOut {
  x: number;
  y: number;
  z: number;
  r: number;
}
/** A point that pulls strands toward it (a load point, a fixing, a feature to wrap). */
export interface Attractor {
  x: number;
  y: number;
  z: number;
  /** Distance over which the pull is felt, mm. */
  reach: number;
  strength: number;
}
export interface Constraints {
  keepOut: KeepOut[];
  attractors: Attractor[];
}

export const MAX_STEPS = 800;
/** Steps per second when growth is replayed on screen. */
export const PACE = 18;

const RULES = 'Flock rules', VARS = 'Variables', CONS = 'Constraints';

/**
 * Boids (Reynolds) climbing off the build plate. Each agent leaves its path behind as a strand;
 * neighbouring strands are tied together with diagonal braces at a self-supporting slope.
 *
 * Variables let a rule change through the envelope (by height or by radius).
 * Constraints are enforced while growing, not checked afterwards.
 */
export const flockParams: ParamSpec[] = [
  { group: RULES, key: 'agents', label: 'Agents', min: 3, max: 160, step: 1, value: 32 },
  { group: RULES, key: 'seeding', label: 'Start pattern', min: 0, max: 2, step: 1, value: 0, options: ['Scattered', 'Ring', 'Double ring'] },
  { group: RULES, key: 'ring', label: 'Ring radius', min: 0.1, max: 1, step: 0.05, value: 0.85, unit: '× footprint', hint: 'Used by the ring patterns.' },
  { group: RULES, key: 'step', label: 'Segment length', min: 1, max: 8, step: 0.25, value: 3, unit: 'mm' },
  { group: RULES, key: 'perception', label: 'Perception radius', min: 5, max: 60, step: 1, value: 22, unit: 'mm' },
  { group: RULES, key: 'separation', label: 'Separation', min: 0, max: 3, step: 0.05, value: 1.1, hint: 'Keeps strands apart.' },
  { group: RULES, key: 'alignment', label: 'Alignment', min: 0, max: 3, step: 0.05, value: 0.6, hint: 'Strands run parallel.' },
  { group: RULES, key: 'cohesion', label: 'Cohesion', min: 0, max: 3, step: 0.05, value: 0.45, hint: 'Strands bundle together.' },
  { group: RULES, key: 'climb', label: 'Climb', min: 0.2, max: 3, step: 0.05, value: 1.2, hint: 'Steeper strands print more reliably.' },
  { group: RULES, key: 'swirl', label: 'Swirl', min: -2, max: 2, step: 0.05, value: 0.7, hint: 'Twist around the vertical axis.' },
  { group: RULES, key: 'counter', label: 'Counter-rotating families', min: 0, max: 1, step: 1, value: 0, toggle: true, hint: 'Every other strand swirls the opposite way, weaving a diagrid.' },
  { group: RULES, key: 'wander', label: 'Wander', min: 0, max: 1.5, step: 0.05, value: 0.25 },
  { group: RULES, key: 'braceEvery', label: 'Brace every', min: 1, max: 20, step: 1, value: 4, unit: 'steps' },
  { group: RULES, key: 'braceRadius', label: 'Brace reach', min: 0, max: 50, step: 1, value: 20, unit: 'mm', hint: '0 leaves strands unconnected.' },

  { group: VARS, key: 'field', label: 'Vary rules by', min: 0, max: 1, step: 1, value: 0, options: ['Height', 'Radius'], hint: 'Each rule below shifts from one end of this field to the other. 0 keeps it constant.' },
  { group: VARS, key: 'sepVar', label: 'Separation shift', min: -1, max: 1, step: 0.05, value: 0, hint: 'Positive opens the weave toward the top or the outside.' },
  { group: VARS, key: 'cohVar', label: 'Cohesion shift', min: -1, max: 1, step: 0.05, value: 0 },
  { group: VARS, key: 'swirlVar', label: 'Swirl shift', min: -1, max: 1, step: 0.05, value: 0 },
  { group: VARS, key: 'climbVar', label: 'Climb shift', min: -1, max: 1, step: 0.05, value: 0 },
  { group: VARS, key: 'braceVar', label: 'Brace reach shift', min: -1, max: 1, step: 0.05, value: 0, hint: 'Positive braces more densely toward the top or the outside.' },

  { group: CONS, key: 'holdAngle', label: 'Hold the self-supporting angle', min: 0, max: 1, step: 1, value: 1, toggle: true, hint: 'Strands are never allowed to run shallower than the process prints.' },
  { group: CONS, key: 'gap', label: 'Minimum strand gap', min: 0, max: 12, step: 0.25, value: 2.5, unit: 'mm', hint: 'Agents closer than this are pushed apart hard.' },
  { group: CONS, key: 'symmetry', label: 'Rotational symmetry', min: 1, max: 12, step: 1, value: 1, unit: '-fold', hint: 'Agents, keep-outs and attractors repeat around the vertical axis.' },
];

const rotZ = (v: Vec3, a: number): Vec3 => {
  const c = Math.cos(a), s = Math.sin(a);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
};

/** Keep-outs and attractors as the simulation sees them: repeated around the axis under symmetry. */
export function expandConstraints(c: Constraints, symmetry: number): Constraints {
  const n = Math.max(1, Math.round(symmetry));
  const spin = <T extends { x: number; y: number; z: number }>(items: T[]): T[] =>
    items.flatMap((it) => Array.from({ length: n }, (_, k) => {
      const [x, y] = rotZ([it.x, it.y, 0], (k * 2 * Math.PI) / n);
      return { ...it, x, y };
    }));
  return { keepOut: spin(c.keepOut), attractors: spin(c.attractors) };
}

interface Boid {
  pos: Vec3;
  dir: Vec3;
  trail: number[];
  alive: boolean;
  /** Swirl direction: −1 for the counter-rotating family. */
  hand: number;
}

export interface FlockContext {
  domain: Domain;
  rng: Rng;
  params: Params;
  constraints: Constraints;
  /** Self-supporting angle of the target process, degrees. */
  minAngle: number;
}

export function createFlock({ domain, rng, params: p, constraints, minAngle }: FlockContext): Simulation {
  const g = new Graph();
  const hash = new SpatialHash(Math.max(p.braceRadius * 2, p.step * 2, 1), g.nodes);
  const owner: number[] = [];
  const boids: Boid[] = [];
  const sym = Math.max(1, Math.round(p.symmetry));
  const groups = Math.max(1, Math.round(p.agents / sym));
  const { keepOut, attractors } = expandConstraints(constraints, sym);
  const { x: X, y: Y, z: Z, shape } = domain.spec;
  const foot = shape === 'ellipsoid' ? 0.22 : 1;

  // Seed one agent per group, then its rotated copies.
  for (let gi = 0; gi < groups; gi++) {
    let seed: Vec3;
    if (p.seeding === 0) seed = domain.sampleBase(rng);
    else {
      const a = ((gi + 0.5) / groups) * ((2 * Math.PI) / sym);
      const r = p.ring * foot * (p.seeding === 2 && gi % 2 ? 0.55 : 1);
      seed = [(Math.cos(a) * r * X) / 2, (Math.sin(a) * r * Y) / 2, 0];
    }
    const lean: Vec3 = [rng.range(-0.3, 0.3), rng.range(-0.3, 0.3), 1];
    for (let k = 0; k < sym; k++) {
      const a = (k * 2 * Math.PI) / sym;
      const pos = rotZ(seed, a);
      const n = g.addNode(pos);
      hash.insert(n);
      owner[n] = boids.length;
      boids.push({ pos, dir: norm(rotZ(lean, a)), trail: [n], alive: true, hand: p.counter && gi % 2 ? -1 : 1 });
    }
  }

  const braceAngle = Math.max(minAngle, 20);
  const floor = Math.sin(((minAngle + 1) * Math.PI) / 180);
  /** Position in the chosen field, 0–1. */
  const fieldAt = (q: Vec3) => Math.min(1, Math.max(0, p.field === 0 ? q[2] / Z : Math.hypot(q[0] / (X / 2), q[1] / (Y / 2))));
  /** A rule's value at `f`: constant when shift is 0, otherwise scaled from (1 − shift) to (1 + shift). */
  const vary = (base: number, shift: number, f: number) => base * (1 + shift * (2 * f - 1));
  let t = 0;

  /** Tie agent i's head to the nearest lower node of another strand that gives a printable brace. */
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
  };

  /** Constraint: never run shallower than the self-supporting angle. */
  const holdAngle = (d: Vec3): Vec3 => {
    if (!p.holdAngle || d[2] >= floor) return d;
    const h = Math.hypot(d[0], d[1]);
    if (h < 1e-9) return [0, 0, 1];
    const c = Math.sqrt(1 - floor * floor) / h;
    return [d[0] * c, d[1] * c, floor];
  };
  /** Constraint: stay out of keep-out zones. Returns the corrected point, or null if it cannot be satisfied. */
  const clear = (from: Vec3, to: Vec3): Vec3 | null => {
    let q = to;
    for (const k of keepOut) {
      const c: Vec3 = [k.x, k.y, k.z];
      if (dist(q, c) >= k.r) continue;
      const out = norm(sub(q, c));
      q = addScaled(from, holdAngle(norm(sub(addScaled(c, out, k.r * 1.05), from))), p.step);
    }
    return keepOut.some((k) => dist(q, [k.x, k.y, k.z]) < k.r) ? null : q;
  };

  return {
    graph: () => g,
    agents: () => boids.filter((b) => b.alive).map((b) => b.pos),
    step() {
      t++;
      let alive = 0;
      const snapshot = boids.map((b) => ({ pos: b.pos, dir: b.dir, alive: b.alive }));
      // One wander impulse per symmetric group, rotated for each copy.
      const impulses: Vec3[] = Array.from({ length: groups }, () => rng.dir());
      boids.forEach((b, i) => {
        if (!b.alive) return;
        const f = fieldAt(b.pos);
        let sep: Vec3 = [0, 0, 0], ali: Vec3 = [0, 0, 0], coh: Vec3 = [0, 0, 0], n = 0;
        for (let j = 0; j < snapshot.length; j++) {
          const o = snapshot[j];
          if (j === i || !o.alive) continue;
          const d = dist(b.pos, o.pos);
          if (d > p.perception || d < 1e-9) continue;
          // Inside the minimum gap the push is much harder.
          sep = addScaled(sep, sub(b.pos, o.pos), ((1 - d / p.perception) / d) * (d < p.gap ? 6 : 1));
          ali = add(ali, o.dir);
          coh = add(coh, o.pos);
          n++;
        }
        let acc: Vec3 = [0, 0, vary(p.climb, p.climbVar, f)];
        if (n) {
          acc = addScaled(acc, sep, vary(p.separation, p.sepVar, f));
          acc = addScaled(acc, norm(ali), p.alignment);
          acc = addScaled(acc, norm(sub(scale(coh, 1 / n), b.pos)), vary(p.cohesion, p.cohVar, f));
        }
        const h = Math.hypot(b.pos[0], b.pos[1]);
        if (h > 1e-6) acc = addScaled(acc, [-b.pos[1] / h, b.pos[0] / h, 0], vary(p.swirl, p.swirlVar, f) * b.hand);
        for (const a of attractors) {
          const to = sub([a.x, a.y, a.z], b.pos), d = Math.hypot(to[0], to[1], to[2]);
          if (d < a.reach && d > 1e-6) acc = addScaled(acc, to, (a.strength * (1 - d / a.reach)) / d);
        }
        for (const k of keepOut) {
          const away = sub(b.pos, [k.x, k.y, k.z]), d = Math.hypot(away[0], away[1], away[2]);
          const margin = p.perception * 0.5;
          if (d < k.r + margin && d > 1e-6) acc = addScaled(acc, away, (3 * (1 - Math.max(0, d - k.r) / margin)) / d);
        }
        acc = addScaled(acc, rotZ(impulses[Math.floor(i / sym)], ((i % sym) * 2 * Math.PI) / sym), p.wander);

        let dir = holdAngle(norm(add(scale(b.dir, 1.5), acc)));
        let next = addScaled(b.pos, dir, p.step);
        if (!domain.contains(next)) {
          dir = holdAngle(norm(add(dir, scale(domain.inward(next), 1.5))));
          next = addScaled(b.pos, dir, p.step);
        }
        const cleared = clear(b.pos, next);
        if (!cleared || !domain.contains(cleared) || cleared[2] <= b.pos[2] - p.step * 0.5) {
          b.alive = false; // ran out of envelope: tie the loose end off
          brace(i, Math.max(p.braceRadius, p.step) * 1.5);
          return;
        }
        b.dir = norm(sub(cleared, b.pos));
        b.pos = cleared;
        const m = g.addNode(cleared);
        owner[m] = i;
        g.addEdge(b.trail[b.trail.length - 1], m);
        b.trail.push(m);
        alive++;
      });
      // Insert after the move so agents never brace to nodes laid this step.
      boids.forEach((b, i) => {
        if (!b.alive) return;
        const head = b.trail[b.trail.length - 1];
        hash.insert(head);
        const reach = vary(p.braceRadius, p.braceVar, fieldAt(b.pos));
        if (reach > 0 && (t + Math.floor(i / sym)) % p.braceEvery === 0) brace(i, reach);
      });
      return alive === 0;
    },
  };
}
