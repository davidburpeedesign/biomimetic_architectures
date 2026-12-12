/// <reference lib="webworker" />
import { Graph, buildSdf, shape, type Recipe, type Sdf, type Shaped, type Vec3 } from '../core';

/** Heavy steps run here so the page stays responsive: structural shaping and the distance field. */
export type Job =
  | { id: number; kind: 'shape'; recipe: Recipe; nodes: Vec3[]; edges: [number, number][] }
  | { id: number; kind: 'sdf'; recipe: Recipe; nodes: Vec3[]; edges: [number, number][]; shaped: Shaped };
export type Done =
  | { id: number; kind: 'shape'; shaped: Shaped; ms: number }
  | { id: number; kind: 'sdf'; sdf: Sdf; ms: number };

export function run(job: Job): Done {
  const t0 = performance.now();
  const g = new Graph();
  g.nodes = job.nodes;
  for (const [a, b] of job.edges) g.addEdge(a, b);
  if (job.kind === 'shape') return { id: job.id, kind: 'shape', shaped: shape(job.recipe, g), ms: performance.now() - t0 };
  return { id: job.id, kind: 'sdf', sdf: buildSdf(job.recipe, { graph: g, shaped: job.shaped }), ms: performance.now() - t0 };
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope)
  self.onmessage = (e: MessageEvent<Job>) => {
    const done = run(e.data);
    const g = done.kind === 'sdf' ? done.sdf.grid : null;
    self.postMessage(done, g ? [g.leafIndex.buffer, g.values.buffer, g.owner.buffer] : []);
  };
