# Biomimetic architectures

A prototype for exploring, designing, visualising and validating strut structures grown by a
flocking swarm, aimed at additive manufacturing.

There is one engine, the **flock weave**: agents climb off the build plate under boids rules and
their trails become strands, braced to their neighbours. There are two geometry types, and no
meshes:

- **Beam graph**: nodes, struts and traced polylines (millimetres, Z up), with an elliptical
  section at every node. It regenerates in milliseconds and is what the frame analysis runs on.
- **Signed distance field**: a sparse, VDB-style narrow-band grid that the beam graph and its
  sections are rasterised into. It is the geometry that gets made: it realises the variable
  profiles, blends joints, and is where printability is read layer by layer.

Meshing is left downstream: the field exports as sparse leaves ready for OpenVDB or any mesher.

```
recipe ──► flock ──► beam graph ──► clean-up ──► strut shaping ──► validation
(seed, envelope,     (instant)      (weld, prune)  (frame analysis,   (strut checks)
 rules, variables,                                  elliptical             │
 constraints, loads)                                sections)              ▼
                                                              distance field ──► layers, overhangs, volume
```

## Run it

```bash
npm install
```

```bash
npm run dev
```

Opens the explorer: design controls on the left, the 3D view in the middle, the report on the
right. Sliders regrow the beam graph instantly; strut shaping (2–3 s for the default) and then the
distance field (about 1 s) follow in the background. `Grow` replays the growth step by step.

```bash
npm run build
```

Writes a single self-contained `dist/index.html` that can be opened from disk or hosted anywhere.

```bash
npm test
```

### Headless

```bash
npm run generate -- --seed 12 --shape dome --profile fdm --set agents=48 --set counter=1 --keepout 0,0,60,18 --sdf --out out/weave
```

Writes `out/weave.obj` (polylines) and `.json` (graph, sections, recipe) and, with `--sdf`,
`-sdf.json` (the sparse field), and prints the report. `npm run generate -- --help` lists every parameter.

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

## Distance field

The field is stored like a VDB: space is cut into 8³ leaves and only leaves within the narrow
band of the surface exist. Values are signed distance divided by the band half-width, clamped
to −1…1: negative inside, 0 on the surface, +1 for everything not stored.

Each strut is rasterised as a tapered rod whose section runs from the ellipse at one node to the
ellipse at the other. Rods are unioned along a polyline (so a strand stays smooth) and polylines
are blended into each other (so joints fillet). The field controls the profiles beyond what the
analysis sized:

- **Section shape**: a superellipse exponent, from elliptical (2) towards rectangular.
- **Section scale** and **skin offset**: thicken or thin everything without re-analysing.
- **Joint blend**: the fillet radius where strands meet.
- **Process minimum**: no section is ever thinner than the smallest printable feature.
- **Voxel size** and **band half-width**.

Every stored voxel also remembers its nearest strut, so per-strut data (status, angle, stress)
colours the field.

Printability is read straight off the field: a surface voxel overhangs when the field's gradient
points down more steeply than the self-supporting angle allows. Unlike the strut check, this
sees joints, blends and caps. The report gives overhanging surface, the worst layer, and material
area per layer.

In the explorer the field is raymarched in a shader, never meshed:

- **SDF surface**: sphere-traced zero level, coloured by the nearest strut.
- **SDF volume**: the whole band, coloured by the data ramp from −1 (inside) to +1 (outside).
- **Slice**: the part below a cutting height, and the field on the cut, ramp-coloured, with the
  printed perimeter as a hairline and overhanging perimeter marked. Drag to step through layers.

## Validation

Strut checks run on the beam graph against an editable process profile (FDM, SLA, SLS/MJF, metal LPBF):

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
  sdf.ts             sparse narrow-band distance field, layer and overhang reading
  validate.ts        process profiles, checks, metrics
  export.ts          OBJ polylines, JSON graph + sections, sparse SDF JSON
  pipeline.ts        Recipe → Result
src/app/             three.js explorer; field-shader.ts raymarches the field; worker.ts runs shaping
                     and the field off the main thread
cli/generate.ts      headless generator
tests/               vitest
```

## Next steps

- Buckling: per-strut Euler check and a linear buckling analysis of the frame.
- More load cases, placed load and support points, and sizing to the envelope of several cases.
- Field-driven variables: painted or imported scalar fields in place of height and radius; stress
  fed back into the flock so strands follow load paths.
- Field operations: skins, booleans with imported parts, graded infill, textures; sections that
  vary in shape (not just size) with stress.
- OpenVDB (.vdb) export and downstream meshing for slicers that need STL.
- Speed: rasterise leaves in parallel workers; update only the leaves a change touches.
- Imported meshes as envelopes and keep-outs.
- Toolpath output: continuous polyline G-code for robotic and spatial extrusion.
- Saved recipes and side-by-side comparison of variants.
