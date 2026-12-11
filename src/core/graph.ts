import { dist, type Vec3 } from './vec';

/** Nodes at or below this height (mm) are treated as touching the build plate. */
export const PLATE_EPS = 0.05;

/**
 * The shared geometry model: an undirected graph of points joined by straight struts.
 * Every algorithm grows one of these; polylines are derived by tracing chains between junctions.
 */
export class Graph {
  nodes: Vec3[] = [];
  edges: [number, number][] = [];
  private keys = new Map<number, number>();

  private static key(a: number, b: number): number {
    return a < b ? a * 67108864 + b : b * 67108864 + a;
  }
  addNode(p: Vec3): number {
    this.nodes.push(p);
    return this.nodes.length - 1;
  }
  hasEdge(a: number, b: number): boolean {
    return this.keys.has(Graph.key(a, b));
  }
  /** Adds an edge unless it is a self-loop or duplicate. Returns its index, or -1. */
  addEdge(a: number, b: number): number {
    if (a === b) return -1;
    const k = Graph.key(a, b);
    if (this.keys.has(k)) return -1;
    this.keys.set(k, this.edges.length);
    this.edges.push([a, b]);
    return this.edges.length - 1;
  }
  /** Index of the edge joining a and b, or -1. */
  edgeIndex(a: number, b: number): number {
    return this.keys.get(Graph.key(a, b)) ?? -1;
  }
  adjacency(): number[][] {
    const adj: number[][] = this.nodes.map(() => []);
    for (const [a, b] of this.edges) {
      adj[a].push(b);
      adj[b].push(a);
    }
    return adj;
  }
  edgeLength(i: number): number {
    const [a, b] = this.edges[i];
    return dist(this.nodes[a], this.nodes[b]);
  }
  totalLength(): number {
    let l = 0;
    for (let i = 0; i < this.edges.length; i++) l += this.edgeLength(i);
    return l;
  }
  clone(): Graph {
    const g = new Graph();
    g.nodes = this.nodes.map((p) => [p[0], p[1], p[2]] as Vec3);
    for (const [a, b] of this.edges) g.addEdge(a, b);
    return g;
  }
  /** New graph keeping only edges where `keep(i)` is true; unused nodes are dropped. */
  filterEdges(keep: (i: number) => boolean): Graph {
    const g = new Graph();
    const map = new Int32Array(this.nodes.length).fill(-1);
    const m = (i: number) => (map[i] >= 0 ? map[i] : (map[i] = g.addNode([...this.nodes[i]] as Vec3)));
    this.edges.forEach(([a, b], i) => {
      if (keep(i)) g.addEdge(m(a), m(b));
    });
    return g;
  }
}

/** Connected-component label per node, and the component count. Isolated nodes get their own label. */
export function components(g: Graph): { label: Int32Array; count: number } {
  const adj = g.adjacency();
  const label = new Int32Array(g.nodes.length).fill(-1);
  let count = 0;
  for (let s = 0; s < g.nodes.length; s++) {
    if (label[s] >= 0) continue;
    const stack = [s];
    label[s] = count;
    while (stack.length) {
      const u = stack.pop()!;
      for (const v of adj[u]) if (label[v] < 0) (label[v] = count), stack.push(v);
    }
    count++;
  }
  return { label, count };
}

/**
 * Trace the graph into polylines: maximal chains of degree-2 nodes running between
 * junctions (degree ≥ 3) and ends (degree 1). Closed rings with no junction become closed polylines.
 * Every edge belongs to exactly one polyline.
 */
export function polylines(g: Graph): number[][] {
  const adj = g.adjacency();
  const used = new Set<number>();
  const k = (a: number, b: number) => (a < b ? a * 67108864 + b : b * 67108864 + a);
  const out: number[][] = [];
  const walk = (start: number, next: number): number[] => {
    const line = [start, next];
    used.add(k(start, next));
    let prev = start, cur = next;
    while (adj[cur].length === 2 && cur !== start) {
      const nx = adj[cur][0] === prev ? adj[cur][1] : adj[cur][0];
      if (used.has(k(cur, nx))) break;
      used.add(k(cur, nx));
      line.push(nx);
      prev = cur;
      cur = nx;
    }
    return line;
  };
  for (let n = 0; n < adj.length; n++) {
    if (adj[n].length === 2 || adj[n].length === 0) continue;
    for (const m of adj[n]) if (!used.has(k(n, m))) out.push(walk(n, m));
  }
  for (let n = 0; n < adj.length; n++) {
    if (adj[n].length !== 2) continue;
    for (const m of adj[n]) if (!used.has(k(n, m))) out.push(walk(n, m));
  }
  return out;
}

/**
 * Which nodes can be built from the plate: reachable by a path that never drops by more than
 * `dip` mm between neighbours. Anything else would start printing in mid-air.
 */
export function supportedNodes(g: Graph, dip: number, adj = g.adjacency()): Uint8Array {
  const ok = new Uint8Array(g.nodes.length);
  const stack: number[] = [];
  for (let n = 0; n < g.nodes.length; n++) if (g.nodes[n][2] <= PLATE_EPS && adj[n].length) (ok[n] = 1), stack.push(n);
  while (stack.length) {
    const u = stack.pop()!;
    for (const v of adj[u]) if (!ok[v] && g.nodes[v][2] >= g.nodes[u][2] - dip) (ok[v] = 1), stack.push(v);
  }
  return ok;
}
