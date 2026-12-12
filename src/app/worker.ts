/// <reference lib="webworker" />
import { Graph, buildSolid, shape, type Recipe, type Result, type Shaped, type Vec3 } from '../core';

/** Heavy steps run here so the page stays responsive: structural shaping and the voxel solid. */
export type Job =
  | { id: number; kind: 'shape'; recipe: Recipe; nodes: Vec3[]; edges: [number, number][] }
  | { id: number; kind: 'solid'; recipe: Recipe; nodes: Vec3[]; edges: [number, number][]; shaped: Shaped };
export type Done =
  | { id: number; kind: 'shape'; shaped: Shaped; ms: number }
  | { id: number; kind: 'solid'; positions: Float32Array; indices: Uint32Array; volume: number; h: number; dims: [number, number, number]; ms: number };

export function run(job: Job): Done {
  const t0 = performance.now();
  const g = new Graph();
  g.nodes = job.nodes;
  for (const [a, b] of job.edges) g.addEdge(a, b);
  if (job.kind === 'shape') return { id: job.id, kind: 'shape', shaped: shape(job.recipe, g), ms: performance.now() - t0 };
  const s = buildSolid(job.recipe, { graph: g, shaped: job.shaped } as Result);
  return { id: job.id, kind: 'solid', positions: s.mesh.positions, indices: s.mesh.indices, volume: s.volume, h: s.field.h, dims: s.field.dims, ms: performance.now() - t0 };
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope)
  self.onmessage = (e: MessageEvent<Job>) => {
    const done = run(e.data);
    self.postMessage(done, done.kind === 'solid' ? [done.positions.buffer, done.indices.buffer] : []);
  };
