import { Graph, PLATE_EPS, components, supportedNodes } from './graph';
import { SpatialHash } from './spatial';
import type { ParamSpec, Params } from './types';
import { dist, elevation, type Vec3 } from './vec';

/** Shared clean-up applied to whatever an algorithm grew. Order: weld → cross-link → prune → relax → drop floating → drop unsupported. */
export const postParams: ParamSpec[] = [
  { key: 'weld', label: 'Weld distance', min: 0, max: 6, step: 0.1, value: 1, unit: 'mm', hint: 'Merges nodes closer than this.' },
  { key: 'link', label: 'Cross-link reach', min: 0, max: 40, step: 0.5, value: 0, unit: 'mm', hint: 'Adds extra links between nearby strands after growth. 0 turns it off.' },
  { key: 'linkGap', label: 'Cross-link gap', min: 1, max: 12, step: 1, value: 4, unit: 'nodes', hint: 'Minimum spacing between links along a branch.' },
  { key: 'linkPrintable', label: 'Printable links only', min: 0, max: 1, step: 1, value: 1, toggle: true },
  { key: 'prune', label: 'Prune twigs under', min: 0, max: 40, step: 0.5, value: 6, unit: 'mm', hint: 'Removes short dangling ends.' },
  { key: 'relax', label: 'Relax passes', min: 0, max: 20, step: 1, value: 0, hint: 'Smooths kinks, but can tilt struts below the self-supporting angle.' },
  { key: 'dropFloating', label: 'Drop floating parts', min: 0, max: 1, step: 1, value: 1, toggle: true },
  { key: 'dropUnsupported', label: 'Drop struts that start in mid-air', min: 0, max: 1, step: 1, value: 0, toggle: true },
];

/** Merge nodes closer than `d`. */
export function weld(g: Graph, d: number): Graph {
  if (d <= 0) return g;
  const out = new Graph();
  const hash = new SpatialHash(d, out.nodes);
  const map = g.nodes.map((p) => {
    let n = hash.nearest(p, d);
    if (n < 0) {
      n = out.addNode([p[0], p[1], p[2]]);
      hash.insert(n);
    } else if (p[2] <= PLATE_EPS) out.nodes[n][2] = Math.min(out.nodes[n][2], p[2]);
    return n;
  });
  for (const [a, b] of g.edges) out.addEdge(map[a], map[b]);
  return out;
}

/**
 * Close the network: join nodes that are near in space but far apart along the graph.
 * Dangling ends are linked first. With `minAngle` > 0 only self-supporting links are made.
 */
export function crossLink(g: Graph, reach: number, gap: number, minAngle: number): Graph {
  if (reach <= 0 || g.nodes.length < 2) return g;
  const adj = g.adjacency();
  const hash = new SpatialHash(reach, g.nodes);
  g.nodes.forEach((_, i) => hash.insert(i));
  const blocked = new Uint8Array(g.nodes.length);
  const near = (s: number, hops: number): Set<number> => {
    const seen = new Set([s]);
    let frontier = [s];
    for (let h = 0; h < hops && frontier.length; h++) {
      const next: number[] = [];
      for (const u of frontier) for (const v of adj[u]) if (!seen.has(v)) seen.add(v), next.push(v);
      frontier = next;
    }
    return seen;
  };
  const order = g.nodes.map((_, i) => i).sort((a, b) => (adj[a].length === 1 ? 0 : 1) - (adj[b].length === 1 ? 0 : 1));
  for (const i of order) {
    if (blocked[i]) continue;
    const local = near(i, Math.max(gap * 2, 4));
    let best = -1, bd = Infinity;
    hash.query(g.nodes[i], reach, (j, d2) => {
      if (d2 >= bd || local.has(j) || (blocked[j] && adj[j].length > 1)) return;
      if (minAngle > 0 && elevation(g.nodes[i], g.nodes[j]) < minAngle) return;
      bd = d2;
      best = j;
    });
    if (best < 0) continue;
    g.addEdge(i, best);
    adj[i].push(best);
    adj[best].push(i);
    for (const n of near(i, gap)) blocked[n] = 1;
    for (const n of near(best, gap)) blocked[n] = 1;
  }
  return g;
}

/** Remove dangling chains shorter than `minLen` that do not stand on the plate. */
export function pruneTwigs(g: Graph, minLen: number): Graph {
  if (minLen <= 0) return g;
  let cur = g;
  for (let pass = 0; pass < 4; pass++) {
    const adj = cur.adjacency();
    const drop = new Set<number>();
    for (let n = 0; n < adj.length; n++) {
      if (adj[n].length !== 1 || cur.nodes[n][2] <= PLATE_EPS) continue;
      const chain: number[] = [];
      let prev = n, at = adj[n][0], l = dist(cur.nodes[n], cur.nodes[at]);
      chain.push(cur.edgeIndex(n, at));
      while (adj[at].length === 2 && l < minLen) {
        const nx = adj[at][0] === prev ? adj[at][1] : adj[at][0];
        l += dist(cur.nodes[at], cur.nodes[nx]);
        chain.push(cur.edgeIndex(at, nx));
        prev = at;
        at = nx;
      }
      if (l < minLen && adj[at].length !== 1) chain.forEach((e) => drop.add(e));
    }
    if (!drop.size) break;
    cur = cur.filterEdges((i) => !drop.has(i));
  }
  return cur;
}

/** Laplacian smoothing. Plate nodes and free ends stay put so the footprint and reach are kept. */
export function relax(g: Graph, passes: number, k = 0.35): Graph {
  if (passes <= 0) return g;
  const adj = g.adjacency();
  for (let it = 0; it < passes; it++) {
    const next = g.nodes.map((p, i): Vec3 => {
      if (adj[i].length < 2 || p[2] <= PLATE_EPS) return p;
      let x = 0, y = 0, z = 0;
      for (const j of adj[i]) (x += g.nodes[j][0]), (y += g.nodes[j][1]), (z += g.nodes[j][2]);
      const n = adj[i].length;
      return [p[0] + k * (x / n - p[0]), p[1] + k * (y / n - p[1]), Math.max(PLATE_EPS * 2, p[2] + k * (z / n - p[2]))];
    });
    next.forEach((p, i) => (g.nodes[i] = p));
  }
  return g;
}

/** Keep only components that touch the build plate. */
export function dropFloating(g: Graph): Graph {
  const { label, count } = components(g);
  const grounded = new Uint8Array(count);
  g.nodes.forEach((p, i) => {
    if (p[2] <= PLATE_EPS) grounded[label[i]] = 1;
  });
  return g.filterEdges((i) => grounded[label[g.edges[i][0]]] === 1);
}

/** Keep only struts whose both ends can be built up from the plate (see supportedNodes). */
export function dropUnsupported(g: Graph, dip: number): Graph {
  const ok = supportedNodes(g, dip);
  return g.filterEdges((i) => ok[g.edges[i][0]] === 1 && ok[g.edges[i][1]] === 1);
}

export function postProcess(raw: Graph, p: Params, limits: { minAngle: number; diameter: number }): Graph {
  let g = weld(raw.clone(), p.weld);
  g = crossLink(g, p.link, p.linkGap, p.linkPrintable ? limits.minAngle : 0);
  g = pruneTwigs(g, p.prune);
  g = relax(g, p.relax);
  if (p.dropFloating) g = dropFloating(g);
  if (p.dropUnsupported) g = pruneTwigs(dropUnsupported(g, limits.diameter / 2), p.prune);
  return g;
}
