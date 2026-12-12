# Biomimetic architectures

A prototype for exploring, designing, visualising and validating strut structures grown by
swarm-intelligence and multi-agent algorithms, aimed at additive manufacturing.

Every algorithm grows the same thing: a graph of nodes joined by straight struts, standing on a
build plate (millimetres, Z up). The graph is traced into **interconnected polylines**, cleaned
up, checked against the limits of a printing process, and exported.

```
recipe ──► swarm simulation ──► raw graph ──► clean-up ──► validation ──► OBJ / STL / JSON
(algorithm, seed,               (nodes +      (weld, cross-link,   (overhang, support,
 envelope, parameters)           struts)       prune, relax)        slenderness, fit)
```

## Run it

```bash
npm install
```

```bash
npm run dev
```

Opens the explorer: parameters on the left, the 3D view in the middle, the printability report
on the right. `Grow` replays the growth step by step; sliders regenerate instantly.

```bash
npm run build
```

Writes a single self-contained `dist/index.html` that can be opened from disk or hosted anywhere.

```bash
npm test
```

### Headless

```bash
npm run generate -- --algo flock --seed 12 --shape dome --profile fdm --set agents=48 --out out/flock
```

Writes `out/flock.obj`, `.stl` and `.json` and prints the validation report.
`npm run generate -- --help` lists every algorithm and parameter.

## Algorithms

| id | Borrowed from | What the agents do | Character |
| --- | --- | --- | --- |
| `venation` | Leaf veins, roots, coral (space colonisation, Runions et al.) | Branch tips compete for attractors and consume them on arrival | Space-filling trees |
| `flock` | Bird flocks, fish schools (boids, Reynolds) | Agents climb off the plate under separation, alignment and cohesion; trails become strands, braced diagonally to neighbours | Woven and twisted columns |
| `stigmergy` | Physarum slime mould, ant trails | Foragers sense trail ahead and merge into paths others laid; low-traffic tubes are pruned | Looped transport networks |
| `ants` | Foraging ants (ant colony optimisation, Dorigo) | Ants find routes from plate to targets over a scaffold of candidate struts; pheromone keeps the short ones | Braided load-path trusses |

`flock` and `ants` are manufacturing-aware while they grow: braces and candidate struts are only
accepted at or above the self-supporting angle of the selected process.

## Validation

Checks run against an editable process profile (FDM, SLA, SLS/MJF, metal LPBF):

- **Overhang**: struts shallower than the self-supporting angle, unless short enough to bridge.
- **Support from the plate**: every strut must be reachable from the plate by a path that never
  drops by more than a strut radius. Anything else would start printing in mid-air.
- **Slenderness**: unbraced polyline length between junctions against strut diameter.
- **Build volume**, **minimum strut diameter**, **separate parts**, **crowded nodes**.
- **Interconnection**: independent closed loops (E − V + C) and dangling ends.

It also reports strut length, volume, mass and relative density. The headline figure is the share
of strut length that passes every check.

The profile values are rules of thumb for strut lattices, not machine certifications. Calibrate
them with test prints. There is no structural analysis yet.

## Visual language

The explorer follows the MORPHXGEN light-mode language: paper canvas, ink type, one coral accent
used like an indicator light, hard corners, no shadows. Tokens live in `src/app/tokens.css`.

- The 3D view is a render, so it sits in a void panel on a near-black ground.
- Struts, the legend and the printability meter are coloured only from the nine-stop data ramp:
  cool means fine, hot means a problem, hotter means worse. The angle view diverges about the
  self-supporting angle and skips the void stops so no strut disappears into the ground.
- Coral marks the primary action, the active algorithm, failed checks and live agents.
- Only the light theme is specified so far, so the page stays light in dark hosts.

## Layout

```
src/core/            no DOM, runs in Node and the browser
  graph.ts           Graph, polyline tracing, components, support reachability
  domain.ts          design envelope (box, cylinder, dome, ellipsoid, optional hollow core)
  algorithms/        one file per algorithm + registry
  postprocess.ts     weld, cross-link, prune, relax, drop floating / unsupported
  validate.ts        process profiles, checks, metrics
  export.ts          OBJ polylines, binary STL struts, JSON
  pipeline.ts        Recipe → Result
src/app/             three.js explorer (tokens.css holds the visual language)
cli/generate.ts      headless generator
tests/               vitest
```

### Adding an algorithm

Implement `AlgorithmDef` (`src/core/types.ts`): declare the parameters and a `create(ctx)` that
returns a `Simulation` with `step()` and `graph()`. Add it to `src/core/algorithms/index.ts`. The
explorer builds its controls from the parameter list, and the CLI and tests pick it up
automatically. Use `ctx.rng` for all randomness so results stay reproducible from the seed.

## Next steps

- Structural validation: frame analysis under self-weight and applied loads; stress-driven strut diameter.
- Per-strut diameter from traffic or pheromone (Murray's-law style tapering).
- Design inputs: imported meshes as envelopes, painted attractor fields, load and support points.
- Toolpath output: continuous polyline G-code for robotic and spatial extrusion.
- More behaviours: differential growth, termite construction, reaction–diffusion fields as attractors.
- Saved recipes and side-by-side comparison of variants.
