# Biomimetic architectures

A prototype for exploring, designing, visualising and validating strut structures grown by a
flocking swarm, aimed at additive manufacturing.

There is one engine, the **flock weave**: agents climb off the build plate under boids rules and
their trails become strands, braced to their neighbours. The result is a graph of
**interconnected polylines** (millimetres, Z up) that regenerates in milliseconds. Two slower
layers sit on top of it: every strut is given a **continuously varying cross section** sized from
a frame analysis, and the whole thing can be turned into a **voxel solid** on demand.

```
recipe ──► flock ──► polylines ──► clean-up ──► strut shaping ──► validation ──► voxel solid
(seed, envelope,     (instant)     (weld, prune)  (frame analysis,   (print + stress   (on demand)
 rules, variables,                                 elliptical         checks)
 constraints, loads)                               sections)
```

## Run it

```bash
npm install
```

```bash
npm run dev
```

Opens the explorer: design controls on the left, the 3D view in the middle, the report on the
right. Sliders regrow the polylines instantly; strut shaping follows in the background (2–3 s for
the default). `Grow` replays the growth step by step.

```bash
npm run build
```

Writes a single self-contained `dist/index.html` that can be opened from disk or hosted anywhere.

```bash
npm test
```

### Headless

```bash
npm run generate -- --seed 12 --shape dome --profile fdm --set agents=48 --set counter=1 --keepout 0,0,60,18 --solid --out out/weave
```

Writes `out/weave.obj` (polylines), `.json` (graph, sections, recipe), `-profiles.stl` and, with
`--solid`, `-solid.stl`, and prints the report. `npm run generate -- --help` lists every parameter.

## The flock engine

**Rules** (boids, Reynolds): separation, alignment, cohesion, climb, swirl, wander, plus how often
and how far strands brace to their neighbours.

**Variables** let the rules change through the part. Pick a field (height or radius) and give
separation, cohesion, swirl, climb and bracing a shift across it, so a column can be open at the
base and dense at the top, or loose in the core and tight at the skin.

**Constraints** are embedded in the growth rather than checked afterwards:

- **Hold self-supporting angle**: no strand or brace is laid shallower than the process allows.
- **Minimum strand gap**, **rotational symmetry** (n-fold), **counter-rotating families**.
- **Seeding**: scattered, ring or double ring on the plate.
- **Keep-out zones**: spheres the strands flow around (bolt holes, channels, inserts).
- **Attractors**: points that pull strands towards them (load points, mounting bosses).

## Strut shaping

Each node carries an elliptical section: major and minor half-widths and the direction of the
major axis. Sections are interpolated along every strut, so a strand can run from a round rod into
a flat blade and back.

1. A 3D frame analysis (Euler–Bernoulli beams, rigid joints, plate nodes fixed) runs under the
   load case: a vertical and a lateral load shared over the top of the part, plus self-weight.
2. Each strut is sized to 75% of its allowable stress. Mostly axial struts stay round; struts in
   bending flatten, with the major axis turned into the plane of bending.
3. **Anisotropy**: the allowable stress falls towards the across-layer strength as a strut turns
   towards the build direction, so vertical struts come out thicker than the same force would
   need in-plane.
4. Analysis and sizing repeat, then overstressed struts are touched up.

Limits on thinnest and widest dimension, flattest aspect, safety factor and smoothing are controls.

## Voxel solid

The polylines and their sections are rasterised into a signed distance field and meshed with
surface nets into one closed body. Voxel size, joint blend (a smooth union between strands, so
junctions fillet) and a skin offset are controls. This is the layer for geometry that swept tubes
cannot express; further field operations (shells, textures, boolean with an imported part) belong here.

## Validation

Checks run against an editable process profile (FDM, SLA, SLS/MJF, metal LPBF):

- **Overhang**: struts shallower than the self-supporting angle, unless short enough to bridge.
- **Support from the plate**: every strut must be reachable from the plate by a rising path.
- **Slenderness**: unbraced polyline length against the minor section dimension.
- **Minimum feature**: sections thinner than the process resolves.
- **Stress under load**: peak utilisation against the direction-dependent allowable, and the
  deflection of the top.
- **Build volume**, **separate parts**, **crowded nodes**, loops and dangling ends.

It also reports length, volume, mass and relative density. The headline figure is the share of
strut length that passes every check.

The analysis is linear elastic with rigid joints and no buckling check beyond the slenderness
ratio. Material and process values are rules of thumb, not certifications: calibrate with test
prints before trusting a part.

## Visual language

The explorer follows the MORPHXGEN light-mode language: paper canvas, ink type, one coral accent
used like an indicator light, hard corners, no shadows. Tokens live in `src/app/tokens.css`.

- The 3D view is a render, so it sits in a void panel on a near-black ground.
- Struts, the legend and the printability meter are coloured only from the nine-stop data ramp:
  cool means fine, hot means a problem, hotter means worse. The angle view diverges about the
  self-supporting angle and skips the void stops so no strut disappears into the ground.
- Coral marks the primary action, the active view, attractors, failed checks and live agents.
- Only the light theme is specified so far, so the page stays light in dark hosts.

## Layout

```
src/core/            no DOM, runs in Node and the browser
  flock.ts           the engine: rules, variables, constraints
  graph.ts           Graph, polyline tracing, components, support reachability
  domain.ts          design envelope (box, cylinder, dome, ellipsoid, optional hollow core)
  postprocess.ts     weld, cross-link, prune, relax, drop floating / unsupported
  sections.ts        per-node elliptical sections and strut frames
  frame.ts           3D frame analysis (matrix-free conjugate gradient, two-level preconditioner)
  shape.ts           load case, anisotropic allowable, stress-driven sizing
  sweep.ts           swept profile mesh for preview and STL
  solid.ts           voxel distance field, surface nets
  validate.ts        process profiles, checks, metrics
  export.ts          OBJ polylines, JSON graph + sections, binary STL
  pipeline.ts        Recipe → Result
src/app/             three.js explorer; worker.ts runs shaping and voxels off the main thread
cli/generate.ts      headless generator
tests/               vitest
```

## Next steps

- Buckling: per-strut Euler check and a linear buckling analysis of the frame.
- More load cases, placed load and support points, and sizing to the envelope of several cases.
- Field-driven variables: painted or imported scalar fields in place of height and radius; stress
  fed back into the flock so strands follow load paths.
- Voxel operations: skins, boolean with imported parts, graded infill, non-elliptical sections.
- Imported meshes as envelopes and keep-outs.
- Toolpath output: continuous polyline G-code for robotic and spatial extrusion.
- Saved recipes and side-by-side comparison of variants.
