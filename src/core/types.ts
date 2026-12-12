import type { Graph } from './graph';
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
  /** Named choices; the value is the index. */
  options?: string[];
  /** Which panel section the control belongs to. */
  group?: string;
}

export type Params = Record<string, number>;

/** A running growth process. `step` advances one iteration and returns true when finished. */
export interface Simulation {
  step(): boolean;
  /** Live geometry, safe to read between steps. */
  graph(): Graph;
  /** Current agent positions, for display. */
  agents(): Vec3[];
}

export const defaults = (specs: ParamSpec[]): Params =>
  Object.fromEntries(specs.map((s) => [s.key, s.value]));
