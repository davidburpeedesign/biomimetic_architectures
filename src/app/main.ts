import './style.css';
import {
  MAX_STEPS, PACE, assess, cleanUp, defaultRecipe, flockParams, postParams, profiles, sdfParams, sdfToJSON, startSimulation,
  structureParams, toJSON, toOBJ, unshaped, FLAG,
  type DomainShape, type Graph, type ParamSpec, type Sdf, type Params, type Recipe, type Result, type Shaped, type Simulation,
} from '../core';
import { Viewer, type ColorMode, type Geometry } from './viewer';
import { run, type Done, type Job } from './worker';
import HeavyWorker from './worker?worker&inline';

type Child = Node | string | null | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (v !== false && v != null) el.setAttribute(k, String(v));
  }
  for (const kid of kids) if (kid) el.append(kid);
  return el;
}
const $ = (id: string) => document.getElementById(id)!;
const fmt = (n: number, d = 0) => n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });

// ---------------------------------------------------------------- state
const recipe: Recipe = defaultRecipe();
let sim: Simulation | null = null;
let steps = 0;
let result: Result | null = null;
/** The distance field for the current structure, once built. */
let field: { sdf: Sdf; ms: number } | null = null;
const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let paused = false;
let elapsed = 0;
/** What the worker is busy with, shown in the status line. */
let busy: '' | 'shaping' | 'field' = '';
let shapeMs = 0;
const viewer = new Viewer($('view') as HTMLCanvasElement);

// ---------------------------------------------------------------- heavy work, off the main thread
let worker: Worker | null = null;
let jobId = 0;
const waiting = new Map<number, (d: Done) => void>();
try {
  worker = new HeavyWorker();
  worker.onmessage = (e: MessageEvent<Done>) => {
    waiting.get(e.data.id)?.(e.data);
    waiting.delete(e.data.id);
  };
  worker.onerror = () => (worker = null);
} catch {
  worker = null;
}
type JobInput = Job extends infer J ? (J extends Job ? Omit<J, 'id'> : never) : never;
function submit(job: JobInput): Promise<Done> {
  const id = ++jobId;
  return new Promise((resolve) => {
    if (worker) {
      waiting.set(id, resolve);
      worker.postMessage({ ...job, id });
    } else setTimeout(() => resolve(run({ ...job, id } as Job)), 30); // no worker here: do it inline after a paint
  });
}
const plain = (g: Graph) => ({ nodes: g.nodes, edges: g.edges });

// ---------------------------------------------------------------- pipeline: grow → clean → (shape) → validate
function status() {
  if (!result) return;
  const m = result.validation.metrics;
  $('status').textContent = `${fmt(result.steps)} steps · ${fmt(m.nodes)} nodes · ${fmt(m.polylines)} polylines · grown in ${fmt(elapsed)} ms`
    + (busy === 'shaping' ? ' · shaping struts…' : result.shaped.analysis ? ` · shaped in ${fmt(shapeMs / 1000, 1)} s` : '')
    + (busy === 'field' ? ' · building distance field…' : field ? ` · field in ${fmt(field.ms / 1000, 1)} s` : '');
}
function present() {
  if (!result) return;
  viewer.minAngle = recipe.profile.minAngle;
  viewer.setModel(result.graph, result.validation, result.shaped);
  renderReport();
  renderBar();
  status();
}
let shapeToken = 0;
/** Clean up and validate at once with round struts, then shape them and build the field in the background. */
function settle(raw: Graph, stepCount: number) {
  const graph = cleanUp(recipe, raw);
  result = assess(recipe, raw, graph, unshaped(recipe, graph), stepCount);
  dropField();
  const token = ++shapeToken;
  const analyse = recipe.structure.analyse && graph.edges.length;
  busy = analyse ? 'shaping' : '';
  present();
  if (!analyse) return buildField();
  submit({ kind: 'shape', recipe: structuredClone(recipe), ...plain(graph) }).then((d) => {
    if (token !== shapeToken || d.kind !== 'shape' || !result) return; // superseded by a newer change
    busy = '';
    shapeMs = d.ms;
    result = assess(recipe, raw, graph, d.shaped as Shaped, stepCount);
    present();
    buildField();
  });
}
function dropField() {
  field = null;
  fieldToken++;
  viewer.setField(null, null);
  renderField();
}
let fieldToken = 0;
/** Rasterise the beam graph and its sections into the distance field. */
function buildField() {
  if (!result || !result.graph.edges.length || busy === 'shaping') return;
  const token = ++fieldToken, shaped = shapeToken;
  busy = 'field';
  status();
  renderField();
  submit({ kind: 'sdf', recipe: structuredClone(recipe), ...plain(result.graph), shaped: result.shaped }).then((d) => {
    if (token !== fieldToken || shaped !== shapeToken || d.kind !== 'sdf') return;
    busy = '';
    field = { sdf: d.sdf, ms: d.ms };
    const [, , nz] = d.sdf.grid.dims;
    const top = d.sdf.grid.origin[2] + (nz - 1) * d.sdf.grid.voxel;
    if (viewer.sliceZ > top) viewer.sliceZ = Math.round(top / 2);
    viewer.setField(d.sdf.grid, d.sdf.layers);
    renderField();
    renderReport();
    renderBar();
    status();
  });
}
const rebuildFieldSoon = (() => {
  let t = 0;
  return () => {
    clearTimeout(t);
    t = window.setTimeout(() => {
      if (busy === 'shaping') return;
      busy = '';
      buildField();
    }, 200);
  };
})();
function complete() {
  if (!sim) return;
  const raw = sim.graph();
  viewer.setAgents([]);
  sim = null;
  settle(raw, steps);
}
const stage = () => viewer.setStage(recipe.domain, recipe.profile.build, recipe.constraints, recipe.params.symmetry);
function grow(animated: boolean) {
  const t0 = performance.now();
  shapeToken++;
  busy = '';
  sim = startSimulation(recipe);
  steps = 0;
  paused = false;
  stage();
  if (!animated) {
    while (steps < MAX_STEPS && !(steps++, sim.step()));
    elapsed = performance.now() - t0;
    complete();
    return;
  }
  elapsed = 0;
  owed = 1;
  dropField();
  renderBar();
}
let owed = 0, lastFrame = 0;
function frame(now: number) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000 || 0);
  lastFrame = now;
  if (sim && !paused) {
    owed += dt * PACE;
    const t0 = performance.now();
    let done = false, stepped = false;
    for (; owed >= 1 && !done; owed--) (stepped = true), (done = (steps++, sim.step()) || steps >= MAX_STEPS);
    elapsed += performance.now() - t0;
    if (done) complete();
    else if (stepped) {
      const g = sim.graph();
      viewer.setModel(g, null, null);
      viewer.setAgents(sim.agents());
      $('status').textContent = `growing · step ${steps} · ${fmt(g.nodes.length)} nodes`;
    }
  }
  requestAnimationFrame(frame);
}
let timer = 0;
const soon = (fn: () => void, ms: number) => () => {
  clearTimeout(timer);
  timer = window.setTimeout(fn, ms);
};
const regrowSoon = soon(() => grow(false), 120);
/** Re-run clean-up, shaping and validation on the grown graph without regrowing it. */
const resettleSoon = soon(() => result && settle(result.raw, result.steps), 150);

// ---------------------------------------------------------------- controls
function field_(group: string, spec: ParamSpec, value: number, set: (v: number) => void): HTMLElement {
  const id = `f-${group}-${spec.key}`;
  const hint = spec.hint ? h('span', { class: 'hint' }, spec.hint) : null;
  if (spec.toggle) {
    const box = h('input', { type: 'checkbox', id, checked: value ? '' : false });
    box.addEventListener('change', () => set(box.checked ? 1 : 0));
    return h('div', { class: 'field toggle' }, box, h('label', { for: id }, spec.label), hint);
  }
  if (spec.options) {
    const sel = h('select', { id }, ...spec.options.map((o, i) => h('option', { value: i, selected: i === value ? '' : false }, o)));
    sel.addEventListener('change', () => set(+sel.value));
    return h('div', { class: 'field choice' }, h('label', { for: id }, spec.label), sel, hint);
  }
  const show = (v: number) => `${fmt(v, spec.step < 1 ? (spec.step < 0.1 ? 2 : spec.step === 0.25 || spec.step === 0.05 ? 2 : 1) : 0)}${spec.unit ? ' ' + spec.unit : ''}`;
  const out = h('output', { for: id }, show(value));
  const range = h('input', { type: 'range', id, min: spec.min, max: spec.max, step: spec.step, value });
  range.addEventListener('input', () => {
    out.textContent = show(+range.value);
    set(+range.value);
  });
  return h('div', { class: 'field' }, h('label', { for: id }, spec.label), out, range, hint);
}
const section = (title: string, open: boolean, ...kids: Child[]) =>
  h('details', open ? { open: '' } : {}, h('summary', {}, h('h2', {}, title)), h('div', { class: 'fields' }, ...kids));
const groupsOf = (specs: ParamSpec[]) => [...new Set(specs.map((s) => s.group ?? ''))];
const fieldsFor = (prefix: string, specs: ParamSpec[], group: string, store: Params, changed: () => void) =>
  specs.filter((s) => (s.group ?? '') === group).map((s) => field_(prefix, s, store[s.key], (v) => { store[s.key] = v; changed(); }));

/** Editable list of points with a few numeric properties: keep-out zones and attractors. */
function listEditor<T extends Record<string, number>>(id: string, title: string, items: T[], cols: [keyof T & string, string][], make: () => T, hint: string): HTMLElement {
  const wrap = h('div', { class: 'list', id });
  const draw = () => {
    wrap.replaceChildren(
      h('div', { class: 'list-head' }, h('span', {}, title), h('button', { onclick: () => { items.push(make()); draw(); stage(); grow(false); } }, 'Add')),
      items.length ? h('div', { class: 'list-cols', style: `--n:${cols.length}` }, ...cols.map(([, label]) => h('span', {}, label)), h('span', {})) : h('span', { class: 'hint' }, hint),
      ...items.map((it, i) => h('div', { class: 'list-row', style: `--n:${cols.length}` },
        ...cols.map(([k, label]) => {
          const input = h('input', { type: 'number', id: `${id}-${i}-${k}`, value: it[k], step: 1, 'aria-label': `${title} ${i + 1} ${label}` });
          input.addEventListener('change', () => { (it as Record<string, number>)[k] = +input.value || 0; stage(); regrowSoon(); });
          return input;
        }),
        h('button', { 'aria-label': `Remove ${title.toLowerCase()} ${i + 1}`, onclick: () => { items.splice(i, 1); draw(); stage(); grow(false); } }, '×'))),
    );
  };
  draw();
  return wrap;
}

const domainSpecs: ParamSpec[] = [
  { key: 'x', label: 'Width', min: 20, max: 250, step: 5, value: 80, unit: 'mm' },
  { key: 'y', label: 'Depth', min: 20, max: 250, step: 5, value: 80, unit: 'mm' },
  { key: 'z', label: 'Height', min: 20, max: 300, step: 5, value: 120, unit: 'mm' },
  { key: 'hollow', label: 'Hollow core', min: 0, max: 0.9, step: 0.05, value: 0, hint: 'Restricts growth to the outer shell of the envelope.' },
];

function renderDesign() {
  const seed = h('input', { type: 'number', id: 'f-seed', value: recipe.seed, min: 0, step: 1, 'aria-label': 'Seed' });
  seed.addEventListener('change', () => {
    recipe.seed = Math.max(0, Math.floor(+seed.value || 0));
    grow(animate);
  });
  const shape = h('select', { id: 'f-shape', 'aria-label': 'Envelope shape' },
    ...(['cylinder', 'box', 'dome', 'ellipsoid'] as DomainShape[]).map((s) => h('option', { value: s, selected: s === recipe.domain.shape ? '' : false }, s[0].toUpperCase() + s.slice(1))));
  shape.addEventListener('change', () => {
    recipe.domain.shape = shape.value as DomainShape;
    grow(animate);
  });
  const d = recipe.domain;
  $('design').replaceChildren(
    h('div', {},
      h('p', { class: 'model' }, 'Flock weave'),
      h('p', { class: 'lede' }, 'Agents climb from the plate, steering by separation, alignment and cohesion. Their trails become strands, braced diagonally to their neighbours. Variables bend the rules through the envelope; constraints are enforced while it grows.')),
    h('div', { class: 'row' },
      h('label', { for: 'f-seed', style: 'flex:0 0 auto' }, 'Seed'), seed,
      h('button', { onclick: () => { recipe.seed = Math.floor(Math.random() * 9999); renderDesign(); grow(animate); } }, 'New seed')),
    ...groupsOf(flockParams).map((grp, i) => section(grp, i === 0,
      ...fieldsFor('p', flockParams, grp, recipe.params, () => { stage(); regrowSoon(); }),
      ...(grp === 'Constraints' ? [
        listEditor('keepout', 'Keep-out zones', recipe.constraints.keepOut, [['x', 'X'], ['y', 'Y'], ['z', 'Z'], ['r', 'Radius']],
          () => ({ x: 0, y: 0, z: Math.round(d.z / 2), r: Math.round(Math.min(d.x, d.y) / 5) }), 'Spheres the strands must stay out of. Millimetres.'),
        listEditor('attract', 'Attractors', recipe.constraints.attractors, [['x', 'X'], ['y', 'Y'], ['z', 'Z'], ['reach', 'Reach'], ['strength', 'Pull']],
          () => ({ x: Math.round(d.x * 0.3), y: 0, z: Math.round(d.z * 0.6), reach: 40, strength: 2 }), 'Points that pull nearby strands toward them.'),
      ] : []))),
    section('Envelope', false, shape,
      ...domainSpecs.map((s) => field_('d', s, d[s.key as 'x'], (v) => { d[s.key as 'x'] = v; regrowSoon(); }))),
    section('Clean-up', false, ...fieldsFor('c', postParams, '', recipe.post, resettleSoon)),
  );
}

const geometries: [Geometry, string][] = [['graph', 'Beam graph'], ['surface', 'SDF surface'], ['volume', 'SDF volume'], ['slice', 'Slice']];
const modes: [ColorMode, string][] = [['status', 'Printability'], ['angle', 'Angle'], ['stress', 'Stress'], ['plain', 'Plain']];
function renderBar() {
  const growing = !!sim;
  const group = <T extends string>(label: string, items: [T, string][], current: T, pick: (v: T) => void) =>
    h('div', { class: 'group', role: 'group', 'aria-label': label }, ...items.map(([v, text]) => h('button', { 'aria-pressed': current === v, onclick: () => pick(v) }, text)));
  const bar: (Node | null)[] = [
    h('button', { class: 'primary', onclick: () => grow(true) }, 'Grow'),
    growing ? h('button', { onclick: () => { paused = !paused; renderBar(); } }, paused ? 'Resume' : 'Pause') : null,
    growing ? h('button', { onclick: () => { const t0 = performance.now(); while (sim && steps < MAX_STEPS && !(steps++, sim.step())); elapsed += performance.now() - t0; complete(); } }, 'Skip to end') : null,
    group('Show geometry as', geometries, viewer.geometry, (v) => {
      viewer.geometry = v;
      viewer.refresh();
      renderBar();
    }),
    viewer.geometry === 'volume' ? null : group('Colour struts by', modes, viewer.mode, (v) => { viewer.mode = v; viewer.refresh(); renderBar(); }),
    h('span', { class: 'spacer' }),
    h('button', { onclick: () => viewer.frame(recipe.domain.z, Math.max(recipe.domain.x, recipe.domain.y)) }, 'Reset view'),
  ];
  if (viewer.geometry === 'slice' && field) {
    const g = field.sdf.grid;
    const top = g.origin[2] + (g.dims[2] - 1) * g.voxel;
    const range = h('input', { type: 'range', id: 'f-slice', min: 0, max: +top.toFixed(2), step: g.voxel, value: viewer.sliceZ, 'aria-label': 'Slice height' });
    const out = h('output', { for: 'f-slice' });
    const show = () => {
      const l = viewer.layerAt(viewer.sliceZ);
      out.textContent = `${fmt(viewer.sliceZ, 1)} mm · layer ${l ? l.index : '–'}`;
      sliceNote();
    };
    range.addEventListener('input', () => {
      viewer.setSlice(+range.value);
      show();
    });
    bar.push(h('div', { class: 'slice' }, h('label', { for: 'f-slice' }, 'Slice'), range, out));
    queueMicrotask(show);
  }
  $('bar').replaceChildren(...bar.filter((n): n is Node => !!n));
  const sw = (v: string, label: string) => h('span', {}, h('i', { style: `background:var(${v})` }), label);
  const ramp = (stops: string[], l: string, r: string) =>
    h('span', {}, l, h('i', { class: 'ramp', style: `background:linear-gradient(90deg,${stops.map((v) => `var(${v})`).join(',')})` }), r);
  const rampAll = ['--mx-data-mint', '--mx-data-blue', '--mx-data-indigo', '--mx-data-violet', '--mx-data-void', '--mx-data-maroon-deep', '--mx-data-maroon', '--mx-data-salmon', '--mx-data-blush'];
  const fieldView = viewer.geometry !== 'graph';
  $('legend').replaceChildren(...(
    fieldView && !field ? [h('span', {}, busy ? 'building the distance field… showing the beam graph' : 'no field yet')]
    : viewer.geometry === 'volume' || viewer.geometry === 'slice' ? [
        ramp(rampAll, '−1 inside', `+1 outside · band ±${fmt(field!.sdf.grid.band, 1)} mm`),
        h('span', { id: 'slice-note' })]
    : viewer.mode === 'status' ? [sw('--mx-data-blue', 'prints as is'), sw('--mx-data-indigo', 'short bridge'), sw('--mx-data-salmon', 'too slender or thin'), sw('--mx-data-blush', 'overhang, unsupported or overstressed')]
    : viewer.mode === 'angle' ? [
        ramp(['--mx-data-blush', '--mx-data-salmon', '--mx-data-maroon'], '0°', `${recipe.profile.minAngle}°`),
        ramp(['--mx-data-indigo', '--mx-data-blue', '--mx-data-mint'], '', '90° from plate')]
    : viewer.mode === 'stress' ? (result?.shaped.analysis ? [
        ramp(['--mx-data-mint', '--mx-data-blue', '--mx-data-indigo', '--mx-data-violet'], 'compression at allowable', '0'),
        ramp(['--mx-data-maroon-deep', '--mx-data-maroon', '--mx-data-salmon', '--mx-data-blush'], '', 'tension at allowable')]
      : [h('span', {}, busy === 'shaping' ? 'analysing…' : 'turn on Analyse structure to see stress')])
    : []));
}

// ---------------------------------------------------------------- report
const profileSpecs: ParamSpec[] = [
  { key: 'diameter', label: 'Nominal strut diameter', min: 0.2, max: 5, step: 0.1, value: 1.2, unit: 'mm', hint: 'Used as is when struts are not shaped to stress.' },
  { key: 'minDiameter', label: 'Smallest printable feature', min: 0.1, max: 2, step: 0.05, value: 0.8, unit: 'mm' },
  { key: 'minAngle', label: 'Self-supporting angle', min: 0, max: 75, step: 1, value: 45, unit: '°', hint: 'Shallowest strut that prints without support.' },
  { key: 'maxBridge', label: 'Bridge limit', min: 0, max: 40, step: 0.5, value: 8, unit: 'mm', hint: 'Shallower struts up to this length are allowed.' },
  { key: 'maxSlenderness', label: 'Slenderness limit', min: 5, max: 100, step: 1, value: 30, unit: '× thickness', hint: 'Longest unbraced span as a multiple of thickness.' },
  { key: 'strength', label: 'Strength within a layer', min: 5, max: 1200, step: 5, value: 50, unit: 'MPa' },
  { key: 'zStrength', label: 'Strength across layers', min: 0.2, max: 1, step: 0.05, value: 0.5, unit: '× in-layer', hint: 'Print anisotropy. Lower values thicken struts that run along the build direction.' },
  { key: 'E', label: 'Stiffness', min: 500, max: 200000, step: 100, value: 3300, unit: 'MPa' },
];
function renderProcess() {
  const select = h('select', { id: 'f-profile', 'aria-label': 'Printing process' },
    ...profiles.map((p) => h('option', { value: p.id, selected: p.id === recipe.profile.id ? '' : false }, `${p.name} · ${p.material}`)));
  select.addEventListener('change', () => {
    recipe.profile = { ...profiles.find((p) => p.id === select.value)! };
    renderProcess();
    grow(false);
  });
  const store = recipe.profile as unknown as Params;
  $('process').replaceChildren(select,
    ...profileSpecs.map((s) => field_('v', { ...s, max: Math.max(s.max, Math.min(store[s.key], 1000)) }, store[s.key],
      (v) => { store[s.key] = v; (s.key === 'minAngle' ? regrowSoon : resettleSoon)(); })));
}
/** What the field says about the layer under the slice. */
function sliceNote() {
  const el = document.getElementById('slice-note');
  if (!el) return;
  const l = viewer.layerAt(viewer.sliceZ);
  el.textContent = viewer.geometry === 'slice' && l
    ? `layer ${l.index} · ${fmt(l.area)} mm² of material` + (l.overhang ? ` · ${fmt(l.overhang, 1)} mm² overhanging` : '')
    : '';
}
function renderReport() {
  if (!result) return;
  const { validation: v, graph } = result;
  const m = v.metrics;
  // Share of strut length in each state, worst flag wins.
  const share = { ok: 0, bridge: 0, slender: 0, bad: 0 };
  for (let i = 0; i < graph.edges.length; i++) {
    const f = v.edgeFlags[i], l = graph.edgeLength(i);
    if (f & (FLAG.overhang | FLAG.unsupported | FLAG.overstressed)) share.bad += l;
    else if (f & (FLAG.slender | FLAG.thin)) share.slender += l;
    else if (f & FLAG.bridged) share.bridge += l;
    else share.ok += l;
  }
  const pct = (x: number) => (m.totalLength ? (x / m.totalLength) * 100 : 0);
  const word = { error: 'fail', warning: 'check', info: 'note', pass: 'pass' };
  const dd = (k: string, val: string) => [h('dt', {}, k), h('dd', {}, val)];
  $('verdict').replaceChildren(
    h('div', { class: 'score' },
      h('strong', {}, `${fmt(Math.floor(m.printable * 1000) / 10, m.printable > 0.99 && m.printable < 1 ? 1 : 0)}%`),
      h('span', {}, `of strut length prints without support on ${recipe.profile.name}`),
      h('div', { class: 'meter', role: 'img', 'aria-label': `Prints as is ${fmt(pct(share.ok))}%, bridged ${fmt(pct(share.bridge))}%, too slender or thin ${fmt(pct(share.slender))}%, overhang, unsupported or overstressed ${fmt(pct(share.bad))}%` },
        h('i', { style: `width:${pct(share.ok)}%;background:var(--mx-data-blue)` }), h('i', { style: `width:${pct(share.bridge)}%;background:var(--mx-data-indigo)` }),
        h('i', { style: `width:${pct(share.slender)}%;background:var(--mx-data-salmon)` }), h('i', { style: `width:${pct(share.bad)}%;background:var(--mx-data-blush)` }))),
    h('ul', { class: 'issues' },
      ...v.issues.map((i) => h('li', { class: i.severity }, h('b', {}, i.title, h('em', {}, word[i.severity])), h('p', {}, i.detail))),
      busy === 'shaping' ? h('li', { class: 'info' }, h('b', {}, 'Stress under load', h('em', {}, 'working')), h('p', {}, 'Analysing the structure and shaping struts…')) : null),
  );
  $('metrics').replaceChildren(
    ...dd('Polylines', fmt(m.polylines)), ...dd('Struts', fmt(m.edges)), ...dd('Nodes', fmt(m.nodes)),
    ...dd('Closed loops', fmt(m.loops)), ...dd('Dangling ends', fmt(m.danglingEnds)), ...dd('Plate contacts', fmt(m.plateContacts)),
    ...dd('Strut length', `${fmt(m.totalLength / 1000, 2)} m`), ...dd('Mean angle', `${fmt(m.meanAngle)}°`),
    ...dd('Size', `${m.size.map((s) => fmt(s)).join(' × ')} mm`),
    ...dd('Section, thinnest', `${fmt(m.thinnest, 2)} mm`), ...dd('Section, widest', `${fmt(m.widest, 2)} mm`),
    ...(m.maxUtilisation != null ? [...dd('Peak stress', `${fmt(m.maxUtilisation * 100)}% of allowable`), ...dd('Deflection', `${fmt(m.maxDisplacement!, 2)} mm`)] : []),
    ...dd('Volume, struts', `${fmt(m.volume / 1000, 2)} cm³`),
    ...(field ? dd('Volume, field', `${fmt(field.sdf.volume / 1000, 2)} cm³`) : []),
    ...dd(`Mass in ${recipe.profile.material}`, `${fmt(((field ? field.sdf.volume : m.volume) / 1000) * recipe.profile.density, 1)} g`),
    ...dd('Relative density', `${fmt(m.relativeDensity * 100, 2)}%`),
  );
}
function renderField() {
  if (!document.getElementById('field')) return;
  const sum = (a: Float32Array) => a.reduce((x, y) => x + y, 0);
  let summary: Child = h('p', { class: 'note' }, busy === 'field' ? 'Building…' : 'Built automatically once the struts are shaped.');
  if (field) {
    const g = field.sdf.grid, l = field.sdf.layers;
    const stored = (g.leafCount * 512) / (g.dims[0] * g.dims[1] * g.dims[2]);
    const over = sum(l.overhang) / Math.max(sum(l.surface), 1e-9);
    let worst = 0;
    for (let z = 1; z < l.overhang.length; z++) if (l.overhang[z] > l.overhang[worst]) worst = z;
    summary = h('div', {},
      h('dl', { class: 'metrics' },
        h('dt', {}, 'Grid'), h('dd', {}, `${g.dims.join(' × ')} at ${fmt(g.voxel, 2)} mm`),
        h('dt', {}, 'Stored'), h('dd', {}, `${fmt(g.leafCount)} leaves · ${fmt(stored * 100)}% of the box`),
        h('dt', {}, 'Volume'), h('dd', {}, `${fmt(field.sdf.volume / 1000, 2)} cm³`),
        h('dt', {}, 'Overhanging surface'), h('dd', {}, `${fmt(over * 100, 1)}%`),
        ...(over > 0 ? [h('dt', {}, 'Worst layer'), h('dd', {}, `${worst} · ${fmt(g.origin[2] + worst * g.voxel, 1)} mm`)] : []),
        h('dt', {}, 'Built in'), h('dd', {}, `${fmt(field.ms / 1000, 1)} s`)),
      h('p', { class: 'note' }, 'Overhangs here are read off the field’s surface normal, so they include joints, blends and caps the strut check cannot see. Shown in blush on the surface and coral on the slice in the Printability colouring.'));
  }
  $('field').replaceChildren(
    ...sdfParams.map((s) => field_('s', s, recipe.sdf[s.key], (v) => { recipe.sdf[s.key] = v; rebuildFieldSoon(); })),
    summary,
  );
}

// ---------------------------------------------------------------- export
type Saver = { save(r: { filename: string; data: string | ArrayBuffer }): Promise<unknown> };
let hosted: Saver | null = null;
function note(text: string) {
  $('export-note').textContent = text;
}
async function save(base: string, ext: string, data: string | ArrayBuffer) {
  try {
    if (hosted) {
      // The hosted viewer only accepts certain extensions; OBJ is plain text.
      await hosted.save({ filename: ext === 'obj' ? `${base}-obj.txt` : `${base}.${ext}`, data });
      note(ext === 'obj' ? 'Saved. Rename the file to .obj to import it.' : 'Saved.');
      return;
    }
    const a = h('a', { href: URL.createObjectURL(new Blob([data])), download: `${base}.${ext}` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    note(`Saved ${base}.${ext}.`);
  } catch (e) {
    note((e as { code?: string }).code === 'declined' ? 'Save cancelled.' : 'This view could not save the file. Use Copy OBJ instead.');
  }
}
function renderExport() {
  const base = () => `flock-${recipe.seed}`;
  const need = (fn: (r: Result) => void) => () => (result && result.graph.edges.length ? fn(result) : note('Nothing to export yet.'));
  $('export').replaceChildren(
    h('div', { class: 'row' },
      h('button', { onclick: need((r) => save(base(), 'obj', toOBJ(r.graph, `flock weave seed ${recipe.seed}`))) }, 'OBJ polylines'),
      h('button', { onclick: need((r) => save(base(), 'json', toJSON(r.graph, r.shaped.sections, { recipe, metrics: r.validation.metrics }))) }, 'JSON + sections')),
    h('div', { class: 'row' },
      h('button', { onclick: need(() => (field ? save(`${base()}-sdf`, 'json', sdfToJSON(field.sdf.grid, { recipe })) : note('The distance field is still building.'))) }, 'SDF (sparse JSON)')),
    h('div', { class: 'row' },
      h('button', { onclick: need(async (r) => {
        const text = toOBJ(r.graph, `flock weave seed ${recipe.seed}`);
        try {
          await navigator.clipboard.writeText(text);
          note('OBJ copied. Paste it into a text file named .obj.');
        } catch {
          const box = h('textarea', { class: 'copybox', readonly: '', 'aria-label': 'OBJ text' });
          box.value = text;
          $('export-note').replaceChildren('Copying was blocked. Select the text below and copy it.', box);
          box.select();
        }
      }) }, 'Copy OBJ')),
    h('p', { class: 'note', id: 'export-note' }, 'OBJ holds one polyline per chain between junctions, in mm with Z up. JSON adds the section ellipse at every node. The SDF file holds the sparse field as 8³ leaves for conversion to OpenVDB or meshing downstream.'),
  );
}

// ---------------------------------------------------------------- boot
$('report').replaceChildren(
  h('h2', {}, 'Printability'),
  h('div', { id: 'verdict', style: 'display:flex;flex-direction:column;gap:24px' }),
  ...groupsOf(structureParams).map((grp) => section(grp, false, ...fieldsFor('t', structureParams, grp, recipe.structure, resettleSoon))),
  section('Process and material', false, h('div', { id: 'process', class: 'fields', style: 'margin:0' })),
  section('Measurements', true, h('dl', { class: 'metrics', id: 'metrics' })),
  section('Distance field', true, h('div', { id: 'field', class: 'fields', style: 'margin:0' })),
  section('Export', false, h('div', { id: 'export', class: 'fields', style: 'margin:0' })),
  h('p', { class: 'note' }, 'Process limits and material values are rules of thumb. The analysis is linear elastic with rigid joints and does not check buckling. Calibrate with test prints before relying on it.'),
);
viewer.geometry = 'surface';
renderDesign();
renderBar();
renderProcess();
renderField();
renderExport();
viewer.frame(recipe.domain.z, Math.max(recipe.domain.x, recipe.domain.y));
grow(false);
requestAnimationFrame(frame);
(window as unknown as { claude?: { use(n: string): Promise<Saver | null> } }).claude?.use('downloads').then((d) => (hosted = d), () => {});
