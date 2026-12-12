import { Domain, type DomainSpec } from './domain';
import { createFlock, flockParams, MAX_STEPS, type Constraints } from './flock';
import type { Graph } from './graph';
import { postParams, postProcess } from './postprocess';
import { Rng } from './rng';
import { uniformSections } from './sections';
import { shapeStruts, structureParams, type Shaped } from './shape';
import { buildSdfGrid, sdfLayers, sdfParams, sdfVolume, type LayerStats, type SdfGrid } from './sdf';
import { defaults, type Params, type Simulation } from './types';
import { profiles, validate, type ProcessProfile, type Validation } from './validate';

/** Everything needed to reproduce a structure. */
export interface Recipe {
  seed: number;
  domain: DomainSpec;
  /** Flock rules, variables and built-in constraints. */
  params: Params;
  /** Keep-out zones and attractors. */
  constraints: Constraints;
  post: Params;
  /** Load case and strut shaping. */
  structure: Params;
  /** Distance-field settings: resolution and how sections are realised in the field. */
  sdf: Params;
  profile: ProcessProfile;
}

export const defaultDomain: DomainSpec = { shape: 'cylinder', x: 80, y: 80, z: 120, hollow: 0 };

export function defaultRecipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    seed: 7,
    domain: { ...defaultDomain },
    params: defaults(flockParams),
    constraints: { keepOut: [], attractors: [] },
    post: defaults(postParams),
    structure: defaults(structureParams),
    sdf: defaults(sdfParams),
    profile: { ...profiles[0] },
    ...overrides,
  };
}

export function startSimulation(r: Recipe): Simulation {
  return createFlock({
    domain: new Domain(r.domain),
    rng: new Rng(r.seed),
    params: r.params,
    constraints: r.constraints,
    minAngle: r.profile.minAngle,
  });
}

export interface Result {
  /** The graph as grown, before clean-up. */
  raw: Graph;
  /** The cleaned graph: the polyline model. */
  graph: Graph;
  /** Sections, analysis and utilisation for every strut. */
  shaped: Shaped;
  validation: Validation;
  steps: number;
}

/** Weld, cross-link, prune and drop what cannot be built: the grown graph becomes the polyline model. */
export const cleanUp = (r: Recipe, raw: Graph): Graph => postProcess(raw, r.post, r.profile);

/** Analyse the model under the recipe's load case and give every strut its section. The slow step. */
export const shape = (r: Recipe, graph: Graph): Shaped => shapeStruts(graph, r.structure, r.profile.diameter, r.profile, r.profile);

/** Round struts at the nominal diameter, with no analysis: what is shown until shaping finishes. */
export const unshaped = (r: Recipe, graph: Graph): Shaped => ({ sections: uniformSections(graph, r.profile.diameter), analysis: null, utilisation: new Float32Array(0) });

export const assess = (r: Recipe, raw: Graph, graph: Graph, shaped: Shaped, steps: number): Result =>
  ({ raw, graph, shaped, validation: validate(graph, r.profile, shaped), steps });

/** Clean up a grown graph, shape its struts and validate it. */
export const finish = (r: Recipe, raw: Graph, steps: number): Result => {
  const graph = cleanUp(r, raw);
  return assess(r, raw, graph, shape(r, graph), steps);
};

/** Run a recipe to completion without a display. */
export function generate(r: Recipe): Result {
  const sim = startSimulation(r);
  let steps = 0;
  while (steps < MAX_STEPS) {
    steps++;
    if (sim.step()) break;
  }
  return finish(r, sim.graph(), steps);
}

export interface Sdf {
  grid: SdfGrid;
  /** mm³ */
  volume: number;
  layers: LayerStats;
}

/** Turn the beam graph and its sections into the sparse distance field: the geometry that gets made. */
export function buildSdf(r: Recipe, res: Pick<Result, 'graph' | 'shaped'>): Sdf {
  const grid = buildSdfGrid(res.graph, res.shaped.sections, { ...r.sdf, minHalf: r.profile.minDiameter / 2 });
  return { grid, volume: sdfVolume(grid), layers: sdfLayers(grid, r.profile.minAngle) };
}
