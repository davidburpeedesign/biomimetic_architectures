import { algorithmById } from './algorithms';
import { Domain, type DomainSpec } from './domain';
import type { Graph } from './graph';
import { postParams, postProcess } from './postprocess';
import { Rng } from './rng';
import { defaults, type Params, type Simulation } from './types';
import { profiles, validate, type ProcessProfile, type Validation } from './validate';

/** Everything needed to reproduce a structure. */
export interface Recipe {
  algorithm: string;
  seed: number;
  domain: DomainSpec;
  params: Params;
  post: Params;
  profile: ProcessProfile;
}

export const defaultDomain: DomainSpec = { shape: 'cylinder', x: 80, y: 80, z: 120, hollow: 0 };

export const defaultPost = (algorithm: string): Params => ({ ...defaults(postParams), ...algorithmById(algorithm).post });

export function defaultRecipe(algorithm = 'venation', overrides: Partial<Recipe> = {}): Recipe {
  return {
    algorithm,
    seed: 7,
    domain: { ...defaultDomain },
    params: defaults(algorithmById(algorithm).params),
    post: defaultPost(algorithm),
    profile: { ...profiles[0] },
    ...overrides,
  };
}

export function startSimulation(r: Recipe): Simulation {
  return algorithmById(r.algorithm).create({
    domain: new Domain(r.domain),
    rng: new Rng(r.seed),
    params: r.params,
    minAngle: r.profile.minAngle,
  });
}

export interface Result {
  raw: Graph;
  graph: Graph;
  validation: Validation;
  steps: number;
}

export const finish = (r: Recipe, raw: Graph, steps: number): Result => {
  const graph = postProcess(raw, r.post, r.profile);
  return { raw, graph, validation: validate(graph, r.profile), steps };
};

/** Run a recipe to completion without a display. */
export function generate(r: Recipe): Result {
  const sim = startSimulation(r);
  const max = algorithmById(r.algorithm).maxSteps;
  let steps = 0;
  while (steps < max) {
    steps++;
    if (sim.step()) break;
  }
  return finish(r, sim.finalize ? sim.finalize() : sim.graph(), steps);
}
