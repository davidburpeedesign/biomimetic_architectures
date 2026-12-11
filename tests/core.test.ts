import { describe, expect, it } from 'vitest';
import {
  Graph, algorithms, components, crossLink, defaultRecipe, dropFloating, generate, polylines, profiles,
  pruneTwigs, toJSON, toOBJ, toSTL, validate, weld, FLAG,
} from '../src/core';

const fdm = profiles[0];

/** A "Y" standing on the plate: trunk 0-1-2, arms 2-3 and 2-4. */
function fork(): Graph {
  const g = new Graph();
  [[0, 0, 0], [0, 0, 5], [0, 0, 10], [4, 0, 15], [-4, 0, 15]].forEach((p) => g.addNode(p as [number, number, number]));
  [[0, 1], [1, 2], [2, 3], [2, 4]].forEach(([a, b]) => g.addEdge(a, b));
  return g;
}

describe('graph', () => {
  it('rejects duplicate and self edges', () => {
    const g = fork();
    expect(g.addEdge(1, 0)).toBe(-1);
    expect(g.addEdge(2, 2)).toBe(-1);
    expect(g.edges.length).toBe(4);
  });
  it('traces polylines between junctions, covering each edge once', () => {
    const lines = polylines(fork());
    expect(lines.length).toBe(3);
    expect(lines.reduce((n, l) => n + l.length - 1, 0)).toBe(4);
    expect(lines.find((l) => l.length === 3)).toBeTruthy();
  });
  it('traces a closed ring as one polyline', () => {
    const g = new Graph();
    for (let i = 0; i < 6; i++) g.addNode([Math.cos(i), Math.sin(i), 1]);
    for (let i = 0; i < 6; i++) g.addEdge(i, (i + 1) % 6);
    const lines = polylines(g);
    expect(lines.length).toBe(1);
    expect(lines[0].length).toBe(7);
  });
});

describe('post-processing', () => {
  it('welds coincident nodes', () => {
    const g = fork();
    const n = g.addNode([4.2, 0, 15]);
    g.addEdge(n, 1);
    expect(weld(g, 0.5).nodes.length).toBe(5);
  });
  /** Two columns 6 mm apart, joined only at a shared root: far along the graph, near in space. */
  const columns = () => {
    const g = new Graph();
    const root = g.addNode([3, 0, 0]);
    for (const x of [0, 6]) {
      let prev = root;
      for (let z = 4; z <= 40; z += 4) prev = (g.addEdge(prev, g.addNode([x, 0, z])), g.nodes.length - 1);
    }
    return g;
  };
  const loops = (g: Graph) => g.edges.length - g.nodes.length + components(g).count;
  it('cross-links nearby branches into loops', () => {
    expect(loops(columns())).toBe(0);
    expect(loops(crossLink(columns(), 10, 2, 0))).toBeGreaterThan(0);
  });
  it('makes only self-supporting cross-links when asked', () => {
    const g = crossLink(columns(), 10, 2, 45);
    expect(loops(g)).toBeGreaterThan(0);
    for (const [a, b] of g.edges.slice(20)) {
      const p = g.nodes[a], q = g.nodes[b];
      expect(Math.abs(p[2] - q[2])).toBeGreaterThanOrEqual(Math.hypot(p[0] - q[0], p[1] - q[1]) - 1e-9);
    }
  });
  it('prunes short twigs but keeps the trunk on the plate', () => {
    const g = pruneTwigs(fork(), 8);
    expect(g.edges.length).toBe(2);
  });
  it('drops parts that do not touch the plate', () => {
    const g = fork();
    const a = g.addNode([20, 0, 5]), b = g.addNode([20, 0, 9]);
    g.addEdge(a, b);
    expect(components(g).count).toBe(2);
    expect(dropFloating(g).edges.length).toBe(4);
  });
});

describe('validation', () => {
  it('passes a self-supporting fork', () => {
    const v = validate(fork(), fdm);
    expect(v.metrics.printable).toBe(1);
    expect(v.metrics.loops).toBe(0);
    expect(v.issues.filter((i) => i.severity === 'error')).toEqual([]);
  });
  it('flags a long flat strut as overhang and a short one as a bridge', () => {
    const g = fork();
    const far = g.addNode([30, 0, 15.5]), near = g.addNode([-8, 0, 15.2]);
    const long = g.addEdge(3, far), short = g.addEdge(4, near);
    const v = validate(g, fdm);
    expect(v.edgeFlags[long] & FLAG.overhang).toBeTruthy();
    expect(v.edgeFlags[short] & FLAG.bridged).toBeTruthy();
    expect(v.edgeFlags[short] & FLAG.overhang).toBeFalsy();
  });
  it('flags a branch that hangs downward as unsupported', () => {
    const g = fork();
    const tip = g.addNode([8, 0, 9]);
    const e = g.addEdge(3, tip);
    const v = validate(g, fdm);
    expect(v.edgeFlags[e] & FLAG.unsupported).toBeTruthy();
    expect(v.nodeSupported[tip]).toBe(0);
    expect(v.nodeSupported[3]).toBe(1);
  });
  it('flags spans that are too slender for their diameter', () => {
    const g = new Graph();
    g.addEdge(g.addNode([0, 0, 0]), g.addNode([0, 0, 60]));
    expect(validate(g, { ...fdm, diameter: 1 }).edgeFlags[0] & FLAG.slender).toBeTruthy();
    expect(validate(g, { ...fdm, diameter: 3 }).edgeFlags[0] & FLAG.slender).toBeFalsy();
  });
  it('reports mass from strut volume and density', () => {
    const g = new Graph();
    g.addEdge(g.addNode([0, 0, 0]), g.addNode([0, 0, 100]));
    const m = validate(g, { ...fdm, diameter: 2, density: 1 }).metrics;
    expect(m.volume).toBeCloseTo(Math.PI * 100, 6);
    expect(m.mass).toBeCloseTo(Math.PI / 10, 6);
  });
});

describe.each(algorithms.map((a) => [a.id]))('algorithm %s', (id) => {
  const r = generate(defaultRecipe(id));
  it('grows one interconnected structure rooted on the plate', () => {
    const m = r.validation.metrics;
    expect(m.edges).toBeGreaterThan(50);
    expect(m.components).toBe(1);
    expect(m.plateContacts).toBeGreaterThan(0);
    expect(m.loops).toBeGreaterThan(0);
  });
  it('stays inside its envelope', () => {
    const [x, y, z] = r.validation.metrics.size;
    expect(x).toBeLessThanOrEqual(80.5);
    expect(y).toBeLessThanOrEqual(80.5);
    expect(z).toBeLessThanOrEqual(120.5);
  });
  it('is reproducible from its seed and changes with it', () => {
    const again = generate(defaultRecipe(id));
    expect(again.graph.nodes).toEqual(r.graph.nodes);
    expect(again.graph.edges).toEqual(r.graph.edges);
    const other = generate(defaultRecipe(id, { seed: 8 }));
    expect(other.graph.nodes).not.toEqual(r.graph.nodes);
  });
  it('exports OBJ, JSON and STL', () => {
    const obj = toOBJ(r.graph);
    expect(obj.match(/^v /gm)!.length).toBe(r.graph.nodes.length);
    expect(obj.match(/^l /gm)!.length).toBe(r.validation.metrics.polylines);
    expect(JSON.parse(toJSON(r.graph)).edges.length).toBe(r.graph.edges.length);
    const stl = toSTL(r.graph, 1);
    expect(stl.byteLength).toBe(84 + new DataView(stl).getUint32(80, true) * 50);
  });
});

describe('ant paths', () => {
  it('with printable struts only, yields a structure that needs no support', () => {
    const v = generate(defaultRecipe('ants')).validation;
    expect(v.issues.find((i) => i.code === 'overhang')!.severity).toBe('pass');
    expect(v.issues.find((i) => i.code === 'support')!.severity).toBe('pass');
  });
});
