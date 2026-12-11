import type { Domain } from './domain';
import type { Graph } from './graph';
import type { Rng } from './rng';
import type { Vec3 } from './vec';

export interface ParamSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  unit?: string;
  /** One line on what the parameter does to the form. */
  hint?: string;
  toggle?: boolean;
}

export type Params = Record<string, number>;

export interface SimContext {
  domain: Domain;
  rng: Rng;
  params: Params;
  /** Self-supporting angle of the target process, so growth rules can respect it. */
  minAngle: number;
}

/** A running growth process. `step` advances one iteration and returns true when finished. */
export interface Simulation {
  step(): boolean;
  /** Live geometry, safe to read between steps. */
  graph(): Graph;
  /** Optional clean-up once growth stops (e.g. dropping weakly used tubes). */
  finalize?(): Graph;
  /** Current agent positions, for display. */
  agents?(): Vec3[];
  /** Remaining attractors / food / targets, for display. */
  markers?(): Vec3[];
}

export interface AlgorithmDef {
  id: string;
  name: string;
  /** The organism or behaviour the rule set is borrowed from. */
  model: string;
  summary: string;
  maxSteps: number;
  /** Steps per second when growth is replayed on screen. */
  pace: number;
  params: ParamSpec[];
  /** Clean-up defaults that suit this algorithm better than the shared ones. */
  post?: Params;
  create(ctx: SimContext): Simulation;
}

export const defaults = (specs: ParamSpec[]): Params =>
  Object.fromEntries(specs.map((s) => [s.key, s.value]));
