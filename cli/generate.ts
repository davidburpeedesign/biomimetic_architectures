/**
 * Headless generator.
 *   npm run generate -- --seed 12 --shape dome --profile fdm --set agents=48 --set counter=1 --sdf --out out/weave
 * Writes <out>.obj (polylines) and <out>.json (graph + sections + recipe), plus <out>-sdf.json
 * (the sparse distance field) with --sdf, and prints the validation report.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  buildSdf, defaultRecipe, flockParams, generate, postParams, profiles, sdfParams, sdfToJSON, structureParams,
  toJSON, toOBJ, type DomainShape,
} from '../src/core';

const args = process.argv.slice(2);
const get = (name: string, fallback?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const all = (name: string) => args.flatMap((a, i) => (a === `--${name}` ? [args[i + 1]] : []));
if (args.includes('--help') || args.includes('-h')) {
  const list = (title: string, specs: typeof flockParams) => console.log(`\n${title}\n  ` + specs.map((p) => `${p.key}=${p.value}`).join(' '));
  console.log(`Usage: npm run generate -- [options]
  --seed <n>             random seed (default 7)
  --shape <s>            box | cylinder | dome | ellipsoid
  --size <x,y,z>         envelope in mm (default 80,80,120)
  --hollow <0-0.95>      grow only in the outer shell
  --profile <id>         ${profiles.map((p) => p.id).join(' | ')}   (default fdm)
  --set k=v              override any parameter below (repeatable)
  --keepout x,y,z,r      add a keep-out sphere (repeatable)
  --attract x,y,z,reach,strength   add an attractor (repeatable)
  --sdf                  also build the distance field and write <out>-sdf.json
  --out <path>           output path without extension (default out/flock-<seed>)`);
  list('Flock rules, variables, constraints', flockParams);
  list('Clean-up', postParams);
  list('Load case and strut shaping', structureParams);
  list('Distance field', sdfParams);
  process.exit(0);
}

const recipe = defaultRecipe();
recipe.seed = Number(get('seed', '7'));
if (get('shape')) recipe.domain.shape = get('shape') as DomainShape;
if (get('size')) [recipe.domain.x, recipe.domain.y, recipe.domain.z] = get('size')!.split(',').map(Number);
if (get('hollow')) recipe.domain.hollow = Number(get('hollow'));
const profile = profiles.find((p) => p.id === get('profile', 'fdm'));
if (!profile) throw new Error(`Unknown profile. Available: ${profiles.map((p) => p.id).join(', ')}`);
recipe.profile = { ...profile };
for (const kv of all('set')) {
  const [k, v] = kv.split('=');
  const store = [recipe.params, recipe.post, recipe.structure, recipe.sdf, recipe.profile as unknown as Record<string, number>].find((s) => k in s);
  if (!store) throw new Error(`Unknown parameter "${k}". Run with --help for the list.`);
  store[k] = Number(v);
}
for (const s of all('keepout')) {
  const [x, y, z, r] = s.split(',').map(Number);
  recipe.constraints.keepOut.push({ x, y, z, r });
}
for (const s of all('attract')) {
  const [x, y, z, reach, strength] = s.split(',').map(Number);
  recipe.constraints.attractors.push({ x, y, z, reach, strength });
}

const t0 = performance.now();
const result = generate(recipe);
const { graph, shaped, validation, steps } = result;
const ms = performance.now() - t0;
const m = validation.metrics;
const out = get('out', `out/flock-${recipe.seed}`)!;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(`${out}.obj`, toOBJ(graph, `flock weave seed ${recipe.seed}`));
writeFileSync(`${out}.json`, toJSON(graph, shaped.sections, { recipe, metrics: m, issues: validation.issues }));
const wrote = [`${out}.obj`, `${out}.json`];

console.log(`flock weave · seed ${recipe.seed} · ${steps} steps · ${ms.toFixed(0)} ms`);
console.log(`${m.nodes} nodes, ${m.edges} struts, ${m.polylines} polylines, ${m.loops} loops, ${m.components} part(s)`);
console.log(`${(m.totalLength / 1000).toFixed(2)} m of strut, sections ${m.thinnest.toFixed(2)}–${m.widest.toFixed(2)} mm, ${m.mass.toFixed(1)} g ${recipe.profile.material}, ${m.size.map((s) => s.toFixed(0)).join(' × ')} mm`);
console.log(`Printable on ${recipe.profile.name}: ${(m.printable * 100).toFixed(1)}% of strut length`);
const mark = { error: '✗', warning: '!', info: '·', pass: '✓' };
for (const i of validation.issues) console.log(`  ${mark[i.severity]} ${i.title}: ${i.detail}`);
if (args.includes('--sdf')) {
  const t1 = performance.now();
  const { grid, volume, layers } = buildSdf(recipe, result);
  writeFileSync(`${out}-sdf.json`, sdfToJSON(grid, { recipe }));
  wrote.push(`${out}-sdf.json`);
  const sum = (a: Float32Array) => a.reduce((x, y) => x + y, 0);
  const dense = grid.dims[0] * grid.dims[1] * grid.dims[2];
  console.log(`Distance field: ${grid.dims.join(' × ')} voxels at ${grid.voxel.toFixed(2)} mm, ${grid.leafCount.toLocaleString('en-US')} leaves (${((grid.leafCount * 512 * 100) / dense).toFixed(1)}% of the box stored), ${(volume / 1000).toFixed(2)} cm³, ${((sum(layers.overhang) * 100) / sum(layers.surface)).toFixed(1)}% of surface overhangs, ${(performance.now() - t1).toFixed(0)} ms`);
}
console.log(`Wrote ${wrote.join(', ')}`);
