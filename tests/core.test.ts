import { describe, expect, it } from 'vitest';
import {
  Graph, allowable, analyse, buildSdf, buildSdfGrid, components, crossLink, defaultRecipe, dropFloating, edgeFrame, generate,
  polylines, profiles, pruneTwigs, shapeStruts, sdfAt, sdfLayers, sdfToJSON, sdfVolume, strutVolume, toJSON, toOBJ, uniformSections,
  validate, weld, FLAG,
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

describe('flock weave', () => {
  const quick = (over: Record<string, number> = {}, structure: Record<string, number> = { analyse: 0 }) => {
    const r = defaultRecipe();
    Object.assign(r.params, over);
    Object.assign(r.structure, structure);
    return r;
  };
  const r = generate(quick());
  it('grows one interconnected structure rooted on the plate', () => {
    const m = r.validation.metrics;
    expect(m.edges).toBeGreaterThan(500);
    expect(m.components).toBe(1);
    expect(m.plateContacts).toBeGreaterThan(0);
    expect(m.loops).toBeGreaterThan(50);
  });
  it('stays inside its envelope', () => {
    const [x, y, z] = r.validation.metrics.size;
    expect(x).toBeLessThanOrEqual(80.5);
    expect(y).toBeLessThanOrEqual(80.5);
    expect(z).toBeLessThanOrEqual(120.5);
  });
  it('is reproducible from its seed and changes with it', () => {
    const again = generate(quick());
    expect(again.graph.nodes).toEqual(r.graph.nodes);
    expect(again.graph.edges).toEqual(r.graph.edges);
    const other = generate({ ...quick(), seed: 8 });
    expect(other.graph.nodes).not.toEqual(r.graph.nodes);
  });
  it('holds the self-supporting angle as a constraint', () => {
    const shallow = (res: typeof r) => res.validation.edgeAngle.filter((a) => a < 45 - 1e-3).length;
    const unwelded = quick();
    unwelded.post.weld = 0; // welding nudges node positions, so check the constraint on the raw weave
    expect(shallow(generate(unwelded))).toBe(0);
    expect(shallow(r)).toBeLessThan(5);
    expect(r.validation.issues.find((i) => i.code === 'support')!.severity).toBe('pass');
    expect(shallow(generate(quick({ holdAngle: 0, climb: 0.3, swirl: 1.6 })))).toBeGreaterThan(50);
  });
  it('keeps every node out of keep-out zones', () => {
    const rec = quick();
    rec.constraints.keepOut.push({ x: 0, y: 0, z: 60, r: 22 });
    const g = generate(rec).graph;
    const inside = g.nodes.filter((p) => Math.hypot(p[0], p[1], p[2] - 60) < 22 - 1e-6);
    expect(inside.length).toBe(0);
    expect(g.edges.length).toBeGreaterThan(500);
  });
  it('pulls strands toward attractors', () => {
    const near = (rec: ReturnType<typeof quick>) => generate(rec).graph.nodes.filter((p) => Math.hypot(p[0] - 25, p[1], p[2] - 70) < 12).length;
    const rec = quick();
    rec.constraints.attractors.push({ x: 25, y: 0, z: 70, reach: 45, strength: 4 });
    expect(near(rec)).toBeGreaterThan(near(quick()) * 1.5);
  });
  it('repeats under rotational symmetry', () => {
    const g = generate(quick({ symmetry: 4, agents: 32, seeding: 1 })).raw;
    // Every node should have a partner a quarter turn away.
    const key = (x: number, y: number, z: number) => `${Math.round(x * 20)},${Math.round(y * 20)},${Math.round(z * 20)}`;
    const set = new Set(g.nodes.map((p) => key(p[0], p[1], p[2])));
    const matched = g.nodes.filter((p) => set.has(key(-p[1], p[0], p[2]))).length;
    expect(matched / g.nodes.length).toBeGreaterThan(0.95);
  });
  it('lets a variable change the weave through the height', () => {
    const spread = (g: Graph, lo: number, hi: number) => {
      const band = g.nodes.filter((p) => p[2] >= lo && p[2] < hi);
      return band.reduce((s, p) => s + Math.hypot(p[0], p[1]), 0) / band.length;
    };
    const flat = generate(quick({ seeding: 1, ring: 0.5, cohesion: 1.2, wander: 0 })).graph;
    const varied = generate(quick({ seeding: 1, ring: 0.5, cohesion: 1.2, wander: 0, cohVar: -1, sepVar: 1 })).graph;
    expect(spread(varied, 80, 110)).toBeGreaterThan(spread(flat, 80, 110));
  });
  it('exports OBJ and JSON with sections', () => {
    const obj = toOBJ(r.graph);
    expect(obj.match(/^v /gm)!.length).toBe(r.graph.nodes.length);
    expect(obj.match(/^l /gm)!.length).toBe(r.validation.metrics.polylines);
    const json = JSON.parse(toJSON(r.graph, r.shaped.sections));
    expect(json.edges.length).toBe(r.graph.edges.length);
    expect(json.sections.a.length).toBe(r.graph.nodes.length);
  });
});

describe('frame analysis', () => {
  /** A vertical cantilever, 100 mm tall, 2 mm round. */
  const column = () => {
    const g = new Graph();
    let prev = g.addNode([0, 0, 0]);
    for (let i = 1; i <= 20; i++) prev = (g.addEdge(prev, g.addNode([0, 0, i * 5])), g.nodes.length - 1);
    return g;
  };
  const d = 2, E = 3300, L = 100, I = (Math.PI * d ** 4) / 64, A = (Math.PI * d * d) / 4;
  const mat = { E, density: 1.24 };
  it('matches beam theory for a tip load', () => {
    const g = column();
    const a = analyse(g, uniformSections(g, d), mat, { vertical: 0, lateral: 1, lateralAngle: 0, selfWeight: false }, undefined, 1e-8);
    expect(a.converged).toBe(true);
    expect(a.u[20 * 6]).toBeCloseTo(L ** 3 / (3 * E * I), 3);
    expect(Math.abs(a.stress[0])).toBeCloseTo((97.5 * (d / 2)) / I + 0, -1);
  });
  it('matches axial theory for a compressive load', () => {
    const g = column();
    const a = analyse(g, uniformSections(g, d), mat, { vertical: 10, lateral: 0, lateralAngle: 0, selfWeight: false }, undefined, 1e-8);
    expect(a.u[20 * 6 + 2]).toBeCloseTo((-10 * L) / (E * A), 6);
    expect(a.axial[3]).toBeCloseTo(-10, 4);
    expect(a.stress[3]).toBeCloseTo(-10 / A, 4);
  });
  it('is stiffer when an elliptical section is turned into the load', () => {
    const tip = (axis: [number, number, number]) => {
      const g = column(), s = uniformSections(g, d);
      s.a.fill(2);
      s.b.fill(0.5);
      s.axis = g.nodes.map(() => axis);
      return analyse(g, s, mat, { vertical: 0, lateral: 1, lateralAngle: 0, selfWeight: false }, undefined, 1e-8).u[20 * 6];
    };
    expect(tip([0, 1, 0]) / tip([1, 0, 0])).toBeCloseTo(16, 1); // I ∝ a³b vs ab³ → (2/0.5)²
  });
});

describe('strut shaping', () => {
  const fdmStrength = { strength: 50, zStrength: 0.5 };
  it('allows less stress along the build direction', () => {
    expect(allowable(fdmStrength, 2, 0)).toBeCloseTo(25);
    expect(allowable(fdmStrength, 2, 90)).toBeCloseTo(12.5);
    expect(allowable({ strength: 50, zStrength: 1 }, 2, 90)).toBeCloseTo(25);
  });
  it('flattens a bending strut into the plane of bending and tapers it toward the tip', () => {
    const g = new Graph();
    let prev = g.addNode([0, 0, 0]);
    for (let i = 1; i <= 20; i++) prev = (g.addEdge(prev, g.addNode([0, 0, i * 5])), g.nodes.length - 1);
    const p = { analyse: 1, vertical: 0, lateral: 2, lateralAngle: 0, selfWeight: 0, shape: 1, dMin: 0.8, dMax: 8, maxAspect: 3, safety: 2, passes: 2, smooth: 0 };
    const { sections: s, utilisation } = shapeStruts(g, p, 1.2, { E: 3300, density: 1.24 }, fdmStrength);
    expect(s.a[1]).toBeGreaterThan(s.a[18]); // continuous taper: thick at the root, thin at the tip
    expect(s.a[1] / s.b[1]).toBeGreaterThan(1.5); // a blade, not a rod
    const { e1 } = edgeFrame(g, 0, s);
    expect(Math.abs(e1[0])).toBeGreaterThan(0.99); // major axis lies along the load (X)
    expect(Math.max(...utilisation)).toBeLessThanOrEqual(1.001);
  });
  it('brings an overstressed weave within its allowable stress and reports it', () => {
    const r = defaultRecipe();
    const round = generate({ ...r, structure: { ...r.structure, shape: 0 } });
    const shaped = generate(r);
    expect(round.validation.metrics.maxUtilisation!).toBeGreaterThan(2);
    expect(shaped.validation.metrics.maxUtilisation!).toBeLessThan(1.1);
    expect(shaped.validation.metrics.widest).toBeGreaterThan(shaped.validation.metrics.thinnest * 1.5);
    expect(shaped.shaped.analysis!.converged).toBe(true);
  }, 60000);
});

describe('distance field', () => {
  const rod = (d: number, top: [number, number, number] = [0, 0, 30]) => {
    const g = new Graph();
    g.addEdge(g.addNode([0, 0, 0]), g.addNode(top));
    return { g, s: uniformSections(g, d) };
  };
  it('reproduces the volume of a round strut and stays within -1..1', () => {
    const { g, s } = rod(4);
    const f = buildSdfGrid(g, s, { voxel: 0.4, band: 3, blend: 0, offset: 0, exponent: 2, scale: 1 });
    const want = strutVolume(g, s) + (4 / 3) * Math.PI * 2 ** 3; // cylinder plus two rounded caps
    expect(sdfVolume(f) / want).toBeGreaterThan(0.95);
    expect(sdfVolume(f) / want).toBeLessThan(1.05);
    expect(Math.min(...f.values)).toBe(-1);
    expect(Math.max(...f.values)).toBe(1);
  });
  it('is sparse: only leaves near the surface are stored', () => {
    const { g, s } = rod(2, [30, 30, 30]);
    const f = buildSdfGrid(g, s, { voxel: 0.4, band: 3, blend: 0, offset: 0, exponent: 2, scale: 1 });
    expect(f.leafCount * 512).toBeLessThan(0.1 * f.dims[0] * f.dims[1] * f.dims[2]);
    // On the axis the field is negative; far from it, background.
    const at = (p: number[]) => sdfAt(f, ...(p.map((c, k) => Math.round((c - f.origin[k]) / f.voxel)) as [number, number, number]));
    expect(at([15, 15, 15])).toBeLessThan(0);
    expect(at([28, 2, 2])).toBe(1);
  });
  it('lets the field reshape sections: squarer, scaled and offset profiles hold more material', () => {
    const { g, s } = rod(4);
    const base = { voxel: 0.4, band: 3, blend: 0, offset: 0, exponent: 2, scale: 1 };
    const v = (p: object) => sdfVolume(buildSdfGrid(g, s, { ...base, ...p }));
    const round = v({});
    expect(v({ exponent: 6 }) / round).toBeGreaterThan(1.1);
    expect(v({ exponent: 6 }) / round).toBeLessThan(4 / Math.PI + 0.05);
    expect(v({ scale: 1.5 }) / round).toBeGreaterThan(1.9);
    expect(v({ offset: 0.5 })).toBeGreaterThan(round * 1.3);
  });
  it('reads overhangs off the field: a flat strut overhangs, a steep one does not', () => {
    const share = (top: [number, number, number]) => {
      const g = new Graph();
      const a = g.addNode([0, 0, 0]), b = g.addNode([0, 0, 15]);
      g.addEdge(a, b);
      g.addEdge(b, g.addNode(top));
      const f = buildSdfGrid(g, uniformSections(g, 2), { voxel: 0.4, band: 3, blend: 0, offset: 0, exponent: 2, scale: 1 });
      const l = sdfLayers(f, 45);
      const sum = (x: Float32Array) => x.reduce((p, q) => p + q, 0);
      return sum(l.overhang) / sum(l.surface);
    };
    expect(share([20, 0, 16])).toBeGreaterThan(0.08);
    expect(share([8, 0, 30])).toBeLessThan(0.01);
  });
  it('builds from a grown weave and exports', () => {
    const r = defaultRecipe();
    r.structure.analyse = 0;
    r.params.agents = 12;
    r.sdf.voxel = 1;
    const { grid, volume, layers } = buildSdf(r, generate(r));
    expect(grid.leafCount).toBeGreaterThan(100);
    expect(volume).toBeGreaterThan(0);
    expect(layers.area.length).toBe(grid.dims[2]);
    expect(layers.mask.length).toBe(grid.values.length);
    const json = JSON.parse(sdfToJSON(grid));
    expect(json.leaves.length).toBe(grid.leafCount * 3);
    expect(atob(json.data).length).toBe(grid.leafCount * 512);
  });
});
