import type { AlgorithmDef } from '../types';
import { ants } from './ants';
import { flock } from './flock';
import { stigmergy } from './stigmergy';
import { venation } from './venation';

/** Registry. To add an algorithm, implement AlgorithmDef and list it here. */
export const algorithms: AlgorithmDef[] = [venation, flock, stigmergy, ants];

export const algorithmById = (id: string): AlgorithmDef => {
  const a = algorithms.find((x) => x.id === id);
  if (!a) throw new Error(`Unknown algorithm "${id}". Available: ${algorithms.map((x) => x.id).join(', ')}`);
  return a;
};
