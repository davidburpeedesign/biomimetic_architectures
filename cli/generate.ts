/**
 * Headless generator.
 *   npm run generate -- --algo flock --seed 12 --shape dome --profile fdm --set agents=48 --out out/flock
 * Writes <out>.obj, <out>.json and <out>.stl and prints the validation report.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { algorithms, defaultRecipe, generate, profiles, toJSON, toOBJ, toSTL, type DomainShape } from '../src/core';

const args = process.argv.slice(2);
const get = (name: string, fallback?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
if (args.includes('--help') || args.includes('-h')) {
  console.log(`Usage: npm run generate -- [options]
  --algo <id>       ${algorithms.map((a) => a.id).join(' | ')}   (default venation)
  --seed <n>        random seed (default 7)
  --shape <s>       box | cylinder | dome | ellipsoid
  --size <x,y,z>    envelope in mm (default 80,80,120)
  --hollow <0-0.95> grow only in the outer shell
  --profile <id>    ${profiles.map((p) => p.id).join(' | ')}   (default fdm)
  --diameter <mm>   strut diameter
  --set k=v         override an algorithm or post-process parameter (repeatable)
  --out <path>      output path without extension (default out/<algo>-<seed>)`);
  for (const a of algorithms) console.log(`\n${a.id}: ` + a.params.map((p) => `${p.key}=${p.value}`).join(' '));
  process.exit(0);
}

const recipe = defaultRecipe(get('algo', 'venation'));
recipe.seed = Number(get('seed', '7'));
if (get('shape')) recipe.domain.shape = get('shape') as DomainShape;
if (get('size')) [recipe.domain.x, recipe.domain.y, recipe.domain.z] = get('size')!.split(',').map(Number);
if (get('hollow')) recipe.domain.hollow = Number(get('hollow'));
const profile = profiles.find((p) => p.id === get('profile', 'fdm'));
if (!profile) throw new Error(`Unknown profile. Available: ${profiles.map((p) => p.id).join(', ')}`);
recipe.profile = { ...profile };
if (get('diameter')) recipe.profile.diameter = Number(get('diameter'));
args.forEach((a, i) => {
  if (a !== '--set') return;
  const [k, v] = args[i + 1].split('=');
  if (k in recipe.params) recipe.params[k] = Number(v);
  else if (k in recipe.post) recipe.post[k] = Number(v);
  else throw new Error(`Unknown parameter "${k}" for ${recipe.algorithm}`);
});

const t0 = performance.now();
const { graph, validation, steps } = generate(recipe);
const ms = performance.now() - t0;
const m = validation.metrics;
const out = get('out', `out/${recipe.algorithm}-${recipe.seed}`)!;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(`${out}.obj`, toOBJ(graph, `${recipe.algorithm} seed ${recipe.seed}`));
writeFileSync(`${out}.json`, toJSON(graph, { recipe, metrics: m, issues: validation.issues }));
writeFileSync(`${out}.stl`, Buffer.from(toSTL(graph, recipe.profile.diameter)));

console.log(`${recipe.algorithm} · seed ${recipe.seed} · ${steps} steps · ${ms.toFixed(0)} ms`);
console.log(`${m.nodes} nodes, ${m.edges} struts, ${m.polylines} polylines, ${m.loops} loops, ${m.components} part(s)`);
console.log(`${(m.totalLength / 1000).toFixed(2)} m of strut, ${m.mass.toFixed(1)} g ${recipe.profile.material}, ${m.size.map((s) => s.toFixed(0)).join(' × ')} mm`);
console.log(`Printable on ${recipe.profile.name}: ${(m.printable * 100).toFixed(1)}% of strut length`);
const mark = { error: '✗', warning: '!', info: '·', pass: '✓' };
for (const i of validation.issues) console.log(`  ${mark[i.severity]} ${i.title}: ${i.detail}`);
console.log(`Wrote ${out}.obj, ${out}.json, ${out}.stl`);
