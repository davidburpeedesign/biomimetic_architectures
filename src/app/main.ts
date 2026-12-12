import './style.css';
import {
  algorithmById, algorithms, defaultPost, defaultRecipe, defaults, finish, postParams, profiles, startSimulation,
  toJSON, toOBJ, toSTL, FLAG,
  type DomainShape, type ParamSpec, type Recipe, type Result, type Simulation,
} from '../core';
import { Viewer, type ColorMode } from './viewer';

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
let recipe: Recipe = defaultRecipe('venation');
let sim: Simulation | null = null;
let steps = 0;
let result: Result | null = null;
let animate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let paused = false;
let elapsed = 0;
const viewer = new Viewer($('view') as HTMLCanvasElement);

// ---------------------------------------------------------------- run loop
function present() {
  if (!result) return;
  viewer.minAngle = recipe.profile.minAngle;
  viewer.setGraph(result.graph, result.validation, recipe.profile.diameter);
  renderReport();
  if (viewer.mode === 'angle') renderBar();
  const m = result.validation.metrics;
  $('status').textContent = `${fmt(result.steps)} steps · ${fmt(m.nodes)} nodes · ${fmt(m.polylines)} polylines · ${fmt(elapsed)} ms`;
}
function complete() {
  if (!sim) return;
  const raw = sim.finalize ? sim.finalize() : sim.graph();
  result = finish(recipe, raw, steps);
  viewer.setPoints([], sim.markers?.() ?? []);
  sim = null;
  renderBar();
  present();
}
/** Re-run clean-up and validation on the grown graph without regrowing it. */
function reprocess() {
  if (!result) return;
  result = finish(recipe, result.raw, result.steps);
  present();
}
function grow(animated: boolean) {
  const t0 = performance.now();
  sim = startSimulation(recipe);
  steps = 0;
  paused = false;
  viewer.setStage(recipe.domain, recipe.profile.build);
  const max = algorithmById(recipe.algorithm).maxSteps;
  if (!animated) {
    while (steps < max && !(steps++, sim.step()));
    elapsed = performance.now() - t0;
    complete();
    return;
  }
  elapsed = 0;
  owed = 1;
  renderBar();
}
let owed = 0, lastFrame = 0;
function frame(now: number) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000 || 0);
  lastFrame = now;
  if (sim && !paused) {
    const algo = algorithmById(recipe.algorithm);
    owed += dt * algo.pace;
    const t0 = performance.now();
    let done = false, stepped = false;
    for (; owed >= 1 && !done; owed--) (stepped = true), (done = (steps++, sim.step()) || steps >= algo.maxSteps);
    elapsed += performance.now() - t0;
    if (done) complete();
    else if (stepped) {
      const g = sim.graph();
      viewer.setGraph(g, null, recipe.profile.diameter);
      viewer.setPoints(sim.agents?.() ?? [], sim.markers?.() ?? []);
      $('status').textContent = `growing · step ${steps} · ${fmt(g.nodes.length)} nodes`;
    }
  }
  requestAnimationFrame(frame);
}
let timer = 0;
const regrowSoon = () => {
  clearTimeout(timer);
  timer = window.setTimeout(() => grow(false), 120);
};
const reprocessSoon = () => {
  clearTimeout(timer);
  timer = window.setTimeout(reprocess, 60);
};

// ---------------------------------------------------------------- controls
function field(group: string, spec: ParamSpec, value: number, set: (v: number) => void): HTMLElement {
  const id = `f-${group}-${spec.key}`;
  if (spec.toggle) {
    const box = h('input', { type: 'checkbox', id, checked: value ? '' : false });
    box.addEventListener('change', () => set(box.checked ? 1 : 0));
    return h('div', { class: 'field toggle' }, box, h('label', { for: id }, spec.label));
  }
  const show = (v: number) => `${fmt(v, spec.step < 1 ? (spec.step < 0.1 ? 2 : 1) : 0)}${spec.unit ? ' ' + spec.unit : ''}`;
  const out = h('output', { for: id }, show(value));
  const range = h('input', { type: 'range', id, min: spec.min, max: spec.max, step: spec.step, value });
  range.addEventListener('input', () => {
    out.textContent = show(+range.value);
    set(+range.value);
  });
  return h('div', { class: 'field' }, h('label', { for: id }, spec.label), out, range, spec.hint ? h('span', { class: 'hint' }, spec.hint) : null);
}
const section = (title: string, open: boolean, ...kids: Child[]) =>
  h('details', open ? { open: '' } : {}, h('summary', {}, h('h2', {}, title)), h('div', { class: 'fields' }, ...kids));

const domainSpecs: ParamSpec[] = [
  { key: 'x', label: 'Width', min: 20, max: 250, step: 5, value: 80, unit: 'mm' },
  { key: 'y', label: 'Depth', min: 20, max: 250, step: 5, value: 80, unit: 'mm' },
  { key: 'z', label: 'Height', min: 20, max: 300, step: 5, value: 120, unit: 'mm' },
  { key: 'hollow', label: 'Hollow core', min: 0, max: 0.9, step: 0.05, value: 0, hint: 'Restricts growth to the outer shell of the envelope.' },
];

function renderDesign() {
  const algo = algorithmById(recipe.algorithm);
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
  $('design').replaceChildren(
    h('p', { class: 'lede' }, 'Grow interconnected polyline structures from multi-agent rules, then check them against the limits of a printing process.'),
    h('div', { class: 'tabs', role: 'group', 'aria-label': 'Algorithm' },
      ...algorithms.map((a) => h('button', {
        'aria-pressed': a.id === recipe.algorithm, onclick: () => {
          recipe.algorithm = a.id;
          recipe.params = defaults(a.params);
          recipe.post = defaultPost(a.id);
          renderDesign();
          grow(animate);
        },
      }, a.name))),
    h('div', {}, h('p', { class: 'model' }, algo.model), h('p', { class: 'lede' }, algo.summary)),
    h('div', { class: 'row' },
      h('label', { for: 'f-seed', style: 'flex:0 0 auto' }, 'Seed'), seed,
      h('button', { onclick: () => { recipe.seed = Math.floor(Math.random() * 9999); renderDesign(); grow(animate); } }, 'New seed')),
    section('Growth rules', true, ...algo.params.map((s) => field('p', s, recipe.params[s.key], (v) => { recipe.params[s.key] = v; regrowSoon(); }))),
    section('Envelope', false, shape,
      ...domainSpecs.map((s) => field('d', s, recipe.domain[s.key as 'x'], (v) => { recipe.domain[s.key as 'x'] = v; regrowSoon(); }))),
    section('Clean-up', false, ...postParams.map((s) => field('c', s, recipe.post[s.key], (v) => { recipe.post[s.key] = v; reprocessSoon(); }))),
  );
}

const modes: [ColorMode, string][] = [['status', 'Printability'], ['angle', 'Angle'], ['height', 'Height'], ['plain', 'Plain']];
function renderBar() {
  const growing = !!sim;
  const bar: (Node | null)[] = [
    h('button', { class: 'primary', onclick: () => grow(true) }, 'Grow'),
    growing ? h('button', { onclick: () => { paused = !paused; renderBar(); } }, paused ? 'Resume' : 'Pause') : null,
    growing ? h('button', { onclick: () => { const max = algorithmById(recipe.algorithm).maxSteps, t0 = performance.now(); while (sim && steps < max && !(steps++, sim.step())); elapsed += performance.now() - t0; complete(); } }, 'Skip to end') : null,
    h('div', { class: 'group', role: 'group', 'aria-label': 'Colour struts by' },
      ...modes.map(([m, label]) => h('button', { 'aria-pressed': viewer.mode === m, onclick: () => { viewer.mode = m; renderBar(); present(); } }, label))),
    h('button', { 'aria-pressed': viewer.showTubes, onclick: () => { viewer.showTubes = !viewer.showTubes; renderBar(); present(); } }, 'Struts at diameter'),
    h('span', { class: 'spacer' }),
    h('button', { onclick: () => viewer.frame(recipe.domain.z, Math.max(recipe.domain.x, recipe.domain.y)) }, 'Reset view'),
  ];
  $('bar').replaceChildren(...bar.filter((n): n is Node => !!n));
  const sw = (v: string, label: string) => h('span', {}, h('i', { style: `background:var(${v})` }), label);
  const ramp = (stops: string[], l: string, r: string) =>
    h('span', {}, l, h('i', { class: 'ramp', style: `background:linear-gradient(90deg,${stops.map((v) => `var(${v})`).join(',')})` }), r);
  $('legend').replaceChildren(...(
    viewer.mode === 'status' ? [sw('--mx-data-blue', 'prints as is'), sw('--mx-data-indigo', 'short bridge'), sw('--mx-data-salmon', 'too slender'), sw('--mx-data-blush', 'overhang or unsupported')]
    : viewer.mode === 'angle' ? [
        ramp(['--mx-data-blush', '--mx-data-salmon', '--mx-data-maroon'], '0°', `${recipe.profile.minAngle}°`),
        ramp(['--mx-data-indigo', '--mx-data-blue', '--mx-data-mint'], '', '90° from plate')]
    : viewer.mode === 'height' ? [ramp(['--mx-data-indigo', '--mx-data-blue', '--mx-data-mint'], 'plate', 'top')]
    : []));
}

// ---------------------------------------------------------------- report
const profileSpecs: ParamSpec[] = [
  { key: 'diameter', label: 'Strut diameter', min: 0.2, max: 5, step: 0.1, value: 1.2, unit: 'mm' },
  { key: 'minAngle', label: 'Self-supporting angle', min: 0, max: 75, step: 1, value: 45, unit: '°', hint: 'Shallowest strut that prints without support.' },
  { key: 'maxBridge', label: 'Bridge limit', min: 0, max: 40, step: 0.5, value: 8, unit: 'mm', hint: 'Shallower struts up to this length are allowed.' },
  { key: 'maxSlenderness', label: 'Slenderness limit', min: 5, max: 100, step: 1, value: 30, unit: '× dia', hint: 'Longest unbraced span as a multiple of diameter.' },
];
function renderProcess() {
  const select = h('select', { id: 'f-profile', 'aria-label': 'Printing process' },
    ...profiles.map((p) => h('option', { value: p.id, selected: p.id === recipe.profile.id ? '' : false }, `${p.name} · ${p.material}`)));
  select.addEventListener('change', () => {
    recipe.profile = { ...profiles.find((p) => p.id === select.value)! };
    renderProcess();
    grow(false);
  });
  $('process').replaceChildren(select,
    ...profileSpecs.map((s) => field('v', { ...s, max: s.key === 'maxBridge' ? Math.max(s.max, Math.min(recipe.profile.maxBridge, 1000)) : s.max }, recipe.profile[s.key as 'diameter'], (v) => { recipe.profile[s.key as 'diameter'] = v; reprocessSoon(); })));
}
function renderReport() {
  if (!result) return;
  const { validation: v, graph } = result;
  const m = v.metrics;
  // Share of strut length in each state, worst flag wins.
  const share = { ok: 0, bridge: 0, slender: 0, bad: 0 };
  for (let i = 0; i < graph.edges.length; i++) {
    const f = v.edgeFlags[i], l = graph.edgeLength(i);
    if (f & (FLAG.overhang | FLAG.unsupported)) share.bad += l;
    else if (f & FLAG.slender) share.slender += l;
    else if (f & FLAG.bridged) share.bridge += l;
    else share.ok += l;
  }
  const pct = (x: number) => (m.totalLength ? (x / m.totalLength) * 100 : 0);
  const word = { error: 'fail', warning: 'check', info: 'note', pass: 'pass' };
  const dd = (k: string, val: string) => [h('dt', {}, k), h('dd', {}, val)];
  $('verdict').replaceChildren(
    h('div', { class: 'score' },
      h('strong', {}, `${fmt(m.printable * 100, m.printable > 0.995 && m.printable < 1 ? 1 : 0)}%`),
      h('span', {}, `of strut length prints without support on ${recipe.profile.name}`),
      h('div', { class: 'meter', role: 'img', 'aria-label': `Prints as is ${fmt(pct(share.ok))}%, bridged ${fmt(pct(share.bridge))}%, too slender ${fmt(pct(share.slender))}%, overhang or unsupported ${fmt(pct(share.bad))}%` },
        h('i', { style: `width:${pct(share.ok)}%;background:var(--mx-data-blue)` }), h('i', { style: `width:${pct(share.bridge)}%;background:var(--mx-data-indigo)` }),
        h('i', { style: `width:${pct(share.slender)}%;background:var(--mx-data-salmon)` }), h('i', { style: `width:${pct(share.bad)}%;background:var(--mx-data-blush)` }))),
    h('ul', { class: 'issues' }, ...v.issues.map((i) => h('li', { class: i.severity }, h('b', {}, i.title, h('em', {}, word[i.severity])), h('p', {}, i.detail)))),
  );
  $('metrics').replaceChildren(
    ...dd('Polylines', fmt(m.polylines)), ...dd('Struts', fmt(m.edges)), ...dd('Nodes', fmt(m.nodes)),
    ...dd('Closed loops', fmt(m.loops)), ...dd('Dangling ends', fmt(m.danglingEnds)), ...dd('Plate contacts', fmt(m.plateContacts)),
    ...dd('Strut length', `${fmt(m.totalLength / 1000, 2)} m`), ...dd('Mean angle', `${fmt(m.meanAngle)}°`),
    ...dd('Size', `${m.size.map((s) => fmt(s)).join(' × ')} mm`),
    ...dd('Volume', `${fmt(m.volume / 1000, 2)} cm³`), ...dd(`Mass in ${recipe.profile.material}`, `${fmt(m.mass, 1)} g`),
    ...dd('Relative density', `${fmt(m.relativeDensity * 100, 2)}%`),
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
  const base = () => `${recipe.algorithm}-${recipe.seed}`;
  const need = (fn: (r: Result) => void) => () => (result && result.graph.edges.length ? fn(result) : note('Nothing to export yet.'));
  $('export').replaceChildren(
    h('div', { class: 'row' },
      h('button', { onclick: need((r) => save(base(), 'obj', toOBJ(r.graph, `${recipe.algorithm} seed ${recipe.seed}`))) }, 'OBJ polylines'),
      h('button', { onclick: need((r) => save(base(), 'stl', toSTL(r.graph, recipe.profile.diameter))) }, 'STL struts'),
      h('button', { onclick: need((r) => save(base(), 'json', toJSON(r.graph, { recipe, metrics: r.validation.metrics }))) }, 'JSON + recipe')),
    h('div', { class: 'row' },
      h('button', { onclick: need(async (r) => {
        const text = toOBJ(r.graph, `${recipe.algorithm} seed ${recipe.seed}`);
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
    h('p', { class: 'note', id: 'export-note' }, 'OBJ holds one polyline per chain between junctions, in mm with Z up. STL sweeps each strut at the set diameter.'),
  );
}

// ---------------------------------------------------------------- boot
$('report').replaceChildren(
  h('h2', {}, 'Printability'),
  h('div', { id: 'verdict', style: 'display:flex;flex-direction:column;gap:24px' }),
  section('Process limits', false, h('div', { id: 'process', class: 'fields', style: 'margin:0' })),
  section('Measurements', true, h('dl', { class: 'metrics', id: 'metrics' })),
  section('Export', true, h('div', { id: 'export', class: 'fields', style: 'margin:0' })),
  h('p', { class: 'note' }, 'Limits are rules of thumb for strut lattices. Calibrate them with test prints on your machine and material. No structural analysis is done yet.'),
);
renderDesign();
renderBar();
renderProcess();
renderExport();
viewer.frame(recipe.domain.z, Math.max(recipe.domain.x, recipe.domain.y));
grow(false);
requestAnimationFrame(frame);
(window as unknown as { claude?: { use(n: string): Promise<Saver | null> } }).claude?.use('downloads').then((d) => (hosted = d), () => {});
