import { Graph, PLATE_EPS, components, polylines, supportedNodes } from './graph';
import { strutVolume, uniformSections, type Sections } from './sections';
import type { Shaped } from './shape';
import { dist, elevation } from './vec';

/**
 * Rule-of-thumb limits for one printing process. These are starting points for strut lattices,
 * not machine certifications: calibrate them against test prints for your printer and material.
 */
export interface ProcessProfile {
  id: string;
  name: string;
  material: string;
  /** Shallowest strut angle above the plate that prints without support, degrees. */
  minAngle: number;
  /** Longest strut that may fall below minAngle and still be bridged, mm. */
  maxBridge: number;
  /** Nominal strut diameter, mm: used as is when struts are not shaped to stress. */
  diameter: number;
  /** Thinnest strut the process resolves reliably, mm. */
  minDiameter: number;
  /** Largest unbraced length ÷ diameter before a strut is likely to wobble, sag or buckle. */
  maxSlenderness: number;
  /** Build volume X, Y, Z in mm. */
  build: [number, number, number];
  /** Material density, g/cm³. */
  density: number;
  /** Young's modulus, MPa. */
  E: number;
  /** Strength within a layer, MPa. */
  strength: number;
  /** Fraction of that strength available along the build direction (1 = isotropic). */
  zStrength: number;
}

export const profiles: ProcessProfile[] = [
  { id: 'fdm', name: 'FDM / FFF', material: 'PLA', minAngle: 45, maxBridge: 8, diameter: 1.2, minDiameter: 0.8, maxSlenderness: 30, build: [220, 220, 250], density: 1.24, E: 3300, strength: 50, zStrength: 0.5 },
  { id: 'sla', name: 'SLA / DLP', material: 'Standard resin', minAngle: 30, maxBridge: 3, diameter: 0.8, minDiameter: 0.4, maxSlenderness: 35, build: [145, 145, 175], density: 1.15, E: 2800, strength: 55, zStrength: 0.9 },
  { id: 'sls', name: 'SLS / MJF', material: 'PA12', minAngle: 0, maxBridge: 1000, diameter: 1.0, minDiameter: 0.7, maxSlenderness: 45, build: [300, 300, 300], density: 0.95, E: 1700, strength: 48, zStrength: 0.85 },
  { id: 'lpbf', name: 'Metal LPBF', material: 'Ti-6Al-4V', minAngle: 45, maxBridge: 2, diameter: 0.6, minDiameter: 0.3, maxSlenderness: 25, build: [250, 250, 300], density: 4.43, E: 110000, strength: 950, zStrength: 0.95 },
];

/** Per-edge flag bits. */
export const FLAG = { overhang: 1, unsupported: 2, slender: 4, bridged: 8, overstressed: 16, thin: 32 } as const;

export type Severity = 'error' | 'warning' | 'info' | 'pass';

export interface Issue {
  code: string;
  severity: Severity;
  title: string;
  detail: string;
  count: number;
}

export interface Metrics {
  nodes: number;
  edges: number;
  polylines: number;
  components: number;
  /** Independent closed loops (E − V + C). 0 means a pure tree with no redundancy. */
  loops: number;
  danglingEnds: number;
  plateContacts: number;
  /** mm */
  totalLength: number;
  /** mm³, integrating each strut's section; overlap at nodes ignored. */
  volume: number;
  /** g */
  mass: number;
  /** [x, y, z] extent, mm */
  size: [number, number, number];
  /** Strut volume ÷ bounding-box volume. */
  relativeDensity: number;
  meanAngle: number;
  /** Smallest and largest section dimension anywhere, mm. */
  thinnest: number;
  widest: number;
  /** Peak stress ÷ allowable, or null without an analysis. */
  maxUtilisation: number | null;
  /** Largest node displacement under the load case, mm, or null. */
  maxDisplacement: number | null;
  /** Share of strut length that passes every check, 0–1. */
  printable: number;
}

export interface Validation {
  edgeFlags: Uint8Array;
  edgeAngle: Float32Array;
  nodeSupported: Uint8Array;
  issues: Issue[];
  metrics: Metrics;
  lines: number[][];
}

export function validate(g: Graph, profile: ProcessProfile, shaped?: Shaped): Validation {
  const sec: Sections = shaped?.sections ?? uniformSections(g, profile.diameter);
  const E = g.edges.length, V = g.nodes.length;
  const edgeFlags = new Uint8Array(E);
  const edgeAngle = new Float32Array(E);
  const lengths = new Float64Array(E);
  const adj = g.adjacency();
  const issues: Issue[] = [];
  const add = (code: string, severity: Severity, title: string, detail: string, count = 0) =>
    issues.push({ code, severity, title, detail, count });

  // 1. Overhang: struts shallower than the self-supporting angle, unless short enough to bridge.
  let overhang = 0, bridged = 0, total = 0, angleSum = 0;
  for (let i = 0; i < E; i++) {
    const [a, b] = g.edges[i];
    const l = dist(g.nodes[a], g.nodes[b]);
    lengths[i] = l;
    total += l;
    edgeAngle[i] = elevation(g.nodes[a], g.nodes[b]);
    angleSum += edgeAngle[i] * l;
    if (edgeAngle[i] < profile.minAngle) {
      if (l > profile.maxBridge) (edgeFlags[i] |= FLAG.overhang), overhang++;
      else (edgeFlags[i] |= FLAG.bridged), bridged++;
    }
  }

  // 2. Support: a node is buildable if a path from the plate reaches it without ever dropping
  //    by more than a strut radius. Anything else would start printing in mid-air.
  let thinnest = Infinity, widest = 0;
  for (const [a, b] of g.edges) for (const n of [a, b]) (thinnest = Math.min(thinnest, 2 * sec.b[n])), (widest = Math.max(widest, 2 * sec.a[n]));
  if (!E) thinnest = widest = profile.diameter;
  const supported = supportedNodes(g, thinnest / 2, adj);
  let plateContacts = 0;
  for (let n = 0; n < V; n++) if (g.nodes[n][2] <= PLATE_EPS && adj[n].length) plateContacts++;
  let unsupported = 0;
  for (let i = 0; i < E; i++) {
    const [a, b] = g.edges[i];
    if (!supported[a] || !supported[b]) (edgeFlags[i] |= FLAG.unsupported), unsupported++;
  }

  // 3. Slenderness: unbraced length between junctions against strut diameter.
  const lines = polylines(g);
  let slender = 0;
  for (const line of lines) {
    let l = 0, d = 0;
    for (let k = 1; k < line.length; k++) {
      const seg = dist(g.nodes[line[k - 1]], g.nodes[line[k]]);
      l += seg;
      d += seg * (sec.b[line[k - 1]] + sec.b[line[k]]); // length-weighted minor diameter
    }
    if (l > 0 && l / (d / l) > profile.maxSlenderness) {
      slender++;
      for (let k = 1; k < line.length; k++) edgeFlags[g.edgeIndex(line[k - 1], line[k])] |= FLAG.slender;
    }
  }

  // 4. Minimum feature and stress.
  let thin = 0, over = 0, maxU = 0;
  for (let i = 0; i < E; i++) {
    const [a, b] = g.edges[i];
    if (2 * Math.min(sec.b[a], sec.b[b]) < profile.minDiameter - 1e-6) (edgeFlags[i] |= FLAG.thin), thin++;
    if (shaped?.analysis) {
      maxU = Math.max(maxU, shaped.utilisation[i]);
      // 2% covers the iterative solver's tolerance; sizing itself aims at 75% of allowable.
      if (shaped.utilisation[i] > 1.02) (edgeFlags[i] |= FLAG.overstressed), over++;
    }
  }

  // Topology and size.
  const comp = components(g);
  const used = adj.reduce((n, a) => n + (a.length ? 1 : 0), 0);
  const usedComponents = new Set<number>();
  adj.forEach((a, i) => a.length && usedComponents.add(comp.label[i]));
  const C = usedComponents.size;
  const loops = E - used + C;
  let dangling = 0, crowded = 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  adj.forEach((a, i) => {
    if (!a.length) return;
    const p = g.nodes[i];
    if (a.length === 1 && p[2] > PLATE_EPS) dangling++;
    if (a.length > 6) crowded++;
    for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], p[k])), (hi[k] = Math.max(hi[k], p[k]));
  });
  const size: [number, number, number] = E ? [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]] : [0, 0, 0];
  const volume = strutVolume(g, sec);
  let good = 0;
  for (let i = 0; i < E; i++) if (!(edgeFlags[i] & (FLAG.overhang | FLAG.unsupported | FLAG.slender | FLAG.thin))) good += lengths[i];

  const deg = `${profile.minAngle}°`;
  if (!E) add('empty', 'error', 'No geometry', 'The run produced no struts. Loosen the parameters or enlarge the envelope.');
  else {
    if (!plateContacts) add('plate', 'error', 'Nothing touches the build plate', 'No strut starts at z = 0, so there is nothing to build from.');
    add('overhang', overhang ? 'error' : 'pass', 'Overhang',
      overhang ? `${overhang} struts lie below ${deg} and are longer than the ${profile.maxBridge} mm bridge limit.`
        : `Every strut is at least ${deg} from the plate or short enough to bridge${bridged ? ` (${bridged} bridged)` : ''}.`, overhang);
    add('support', unsupported ? 'error' : 'pass', 'Support from the plate',
      unsupported ? `${unsupported} struts cannot be reached from the plate by a rising path. They would start in mid-air and need support material.`
        : 'Every strut is reachable from the plate by a rising path.', unsupported);
    add('slender', slender ? 'warning' : 'pass', 'Slenderness',
      slender ? `${slender} unbraced spans exceed ${profile.maxSlenderness}× their thickness. Add braces or thicken the struts.`
        : `No unbraced span exceeds ${profile.maxSlenderness}× its thickness.`, slender);
    add('feature', thin ? 'error' : 'pass', 'Minimum feature',
      thin ? `${thin} struts are thinner than the ${profile.minDiameter} mm this process resolves.`
        : `The thinnest section is ${thinnest.toFixed(2)} mm; the process resolves ${profile.minDiameter} mm.`, thin);
    if (shaped?.analysis) {
      const a = shaped.analysis;
      add('stress', !a.converged ? 'warning' : over ? 'error' : 'pass', 'Stress under load',
        !a.converged ? 'The analysis did not settle; treat the stress figures as rough.'
          : over ? `${over} ${over === 1 ? 'strut exceeds its' : 'struts exceed their'} allowable stress (peak ${(maxU * 100).toFixed(0)}%). Raise the widest dimension, add strands, or lower the load.`
          : `Peak utilisation is ${(maxU * 100).toFixed(0)}% of allowable; the top moves ${a.maxDisplacement.toFixed(2)} mm.`, over);
    }
    const fit = size.map((s, k) => s + widest <= profile.build[k]);
    add('fit', fit.every(Boolean) ? 'pass' : 'error', 'Build volume',
      fit.every(Boolean) ? `Fits the ${profile.build.join(' × ')} mm build volume.`
        : `${size.map((s) => s.toFixed(0)).join(' × ')} mm exceeds the ${profile.build.join(' × ')} mm build volume.`);
    if (C > 1) add('parts', 'warning', 'Separate parts', `The structure is ${C} disconnected pieces.`, C);
    add('loops', loops ? 'pass' : 'info', 'Interconnection',
      loops ? `${loops} closed loops give alternative load paths${dangling ? `; ${dangling} dangling ends remain` : ''}.`
        : `A pure tree: no closed loops, ${dangling} dangling ends. Raise brace reach to tie strands together.`, loops);
    if (crowded) add('crowded', 'info', 'Crowded nodes', `${crowded} nodes join more than 6 struts, where material will pool.`, crowded);
  }

  return {
    edgeFlags, edgeAngle, nodeSupported: supported, issues, lines,
    metrics: {
      nodes: used, edges: E, polylines: lines.length, components: C, loops, danglingEnds: dangling, plateContacts,
      totalLength: total, volume, mass: (volume / 1000) * profile.density, size,
      relativeDensity: E && size[0] * size[1] * size[2] > 0 ? volume / (size[0] * size[1] * size[2]) : 0,
      meanAngle: total ? angleSum / total : 0,
      thinnest, widest,
      maxUtilisation: shaped?.analysis ? maxU : null,
      maxDisplacement: shaped?.analysis ? shaped.analysis.maxDisplacement : null,
      printable: total ? good / total : 0,
    },
  };
}
