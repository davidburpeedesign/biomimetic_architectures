import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Constraints, DomainSpec, Graph, LayerStats, SdfGrid, Shaped, Validation, Vec3 } from '../core';
import { FLAG, expandConstraints, sdfDense, eachLeaf } from '../core';
import { fieldShader } from './field-shader';

export type ColorMode = 'status' | 'angle' | 'stress' | 'plain';
/** Beam graph as lines, or the distance field rendered as its surface, as a volume, or cut at a layer. */
export type Geometry = 'graph' | 'surface' | 'volume' | 'slice';

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const STOPS = ['mint', 'blue', 'indigo', 'violet', 'void', 'maroon-deep', 'maroon', 'salmon', 'blush'];

/** three.js viewport: build plate, envelope, constraints, and the structure as a beam graph or a raymarched distance field. Z is up. */
export class Viewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
  private controls: OrbitControls;
  private lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true }));
  /** A box around the field; its fragment shader marches rays through the 3D textures. No mesh of the part exists. */
  private field = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.ShaderMaterial({ ...fieldShader(), side: THREE.BackSide }));
  private fieldTex: THREE.Data3DTexture | null = null;
  private infoTex: THREE.Data3DTexture | null = null;
  private grid: SdfGrid | null = null;
  private layers: LayerStats | null = null;
  private agents = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 5, sizeAttenuation: false }));
  private stage = new THREE.Group();
  private dirty = true;
  /** Data-ramp stops, coolest (mint) to hottest (blush); the structure is coloured only from these. */
  private ramp = STOPS.map(() => new THREE.Color());
  private palette = { line: new THREE.Color(), accent: new THREE.Color(), grid: new THREE.Color(), envelope: new THREE.Color() };
  /** Self-supporting angle, which splits the angle view into its cool and hot halves. */
  minAngle = 45;
  mode: ColorMode = 'status';
  geometry: Geometry = 'graph';
  /** Height of the slice, mm. */
  sliceZ = 60;
  private model: { g: Graph; v: Validation | null; s: Shaped | null } | null = null;
  private stageArgs: [DomainSpec, [number, number, number], Constraints, number] | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.addEventListener('change', () => (this.dirty = true));
    const key = new THREE.DirectionalLight(0xffffff, 2.4), fill = new THREE.DirectionalLight(0xffffff, 0.8);
    key.position.set(120, -160, 300);
    fill.position.set(-200, 120, 60);
    this.field.renderOrder = 2;
    this.field.onBeforeRender = (_r, _s, cam) => {
      const u = (this.field.material as THREE.ShaderMaterial).uniforms;
      u.viewProj.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    };
    this.scene.add(this.stage, this.lines, this.field, this.agents, key, fill, new THREE.HemisphereLight(0xffffff, 0x555555, 1.5));
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
    new MutationObserver(() => this.retheme()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    this.readTheme();
    this.resize();
    const tick = () => {
      this.controls.update();
      if (this.dirty) {
        this.renderer.render(this.scene, this.camera);
        this.dirty = false;
      }
      requestAnimationFrame(tick);
    };
    tick();
  }

  private readTheme() {
    STOPS.forEach((n, i) => this.ramp[i].set(css(`--mx-data-${n}`)));
    this.palette.line.set(css('--bg'));
    this.palette.accent.set(css('--accent'));
    // Hairlines are paper at low alpha; three.js lines take the blended colour.
    const ground = new THREE.Color(css('--void-ground'));
    this.palette.grid.copy(ground).lerp(this.palette.line, 0.1);
    this.palette.envelope.copy(ground).lerp(this.palette.line, 0.38);
    this.scene.background = ground;
    (this.agents.material as THREE.PointsMaterial).color.copy(this.palette.accent);
    const u = (this.field.material as THREE.ShaderMaterial).uniforms;
    u.ramp.value = this.ramp.map((c) => new THREE.Vector3(c.r, c.g, c.b));
    u.paper.value.set(this.palette.line.r, this.palette.line.g, this.palette.line.b);
    u.accent.value.set(this.palette.accent.r, this.palette.accent.g, this.palette.accent.b);
  }
  private retheme() {
    this.readTheme();
    if (this.stageArgs) this.setStage(...this.stageArgs);
    this.refresh();
  }
  private resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas.parentElement!;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }
  /** Sample between ramp stops `from` and `to` (indices into the 9-stop ramp) at t in 0–1. */
  private sample(from: number, to: number, t: number, out: THREE.Color) {
    const x = from + (to - from) * Math.min(1, Math.max(0, t));
    const i = Math.min(Math.floor(x), 7);
    return out.copy(this.ramp[i]).lerp(this.ramp[i + 1], x - i);
  }

  /** Draw the build plate, the design envelope, keep-out zones and attractors. */
  setStage(domain: DomainSpec, build: [number, number, number], constraints: Constraints, symmetry: number) {
    this.stageArgs = [domain, build, constraints, symmetry];
    for (const o of this.stage.children) (o as THREE.Line).geometry?.dispose();
    this.stage.clear();
    const pts: number[] = [];
    const [bx, by] = build;
    for (let x = -bx / 2; x <= bx / 2 + 1e-6; x += 10) pts.push(x, -by / 2, 0, x, by / 2, 0);
    for (let y = -by / 2; y <= by / 2 + 1e-6; y += 10) pts.push(-bx / 2, y, 0, bx / 2, y, 0);
    const grid = new THREE.BufferGeometry();
    grid.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.stage.add(new THREE.LineSegments(grid, new THREE.LineBasicMaterial({ color: this.palette.grid })));

    const env = new THREE.LineBasicMaterial({ color: this.palette.envelope });
    const { shape, x, y, z } = domain;
    const curve = (f: (t: number) => [number, number, number], n = 72) => {
      const p: THREE.Vector3[] = [];
      for (let i = 0; i <= n; i++) p.push(new THREE.Vector3(...f(i / n)));
      this.stage.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(p), env));
    };
    const loop = (h: number) => curve((t) => [(Math.cos(t * 2 * Math.PI) * x) / 2, (Math.sin(t * 2 * Math.PI) * y) / 2, h]);
    const rib = (a: number, f: (t: number) => [number, number]) => curve((t) => {
      const [s, h] = f(t);
      return [(Math.cos(a) * x * s) / 2, (Math.sin(a) * y * s) / 2, h];
    }, 48);
    if (shape === 'box') {
      const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(x, y, z)), env);
      box.position.z = z / 2;
      this.stage.add(box);
    } else if (shape === 'cylinder') {
      loop(0);
      loop(z);
      for (let k = 0; k < 4; k++) rib((k * Math.PI) / 2, (t) => [1, t * z]);
    } else if (shape === 'dome') {
      loop(0);
      for (let k = 0; k < 4; k++) rib((k * Math.PI) / 2, (t) => [Math.cos((t * Math.PI) / 2), Math.sin((t * Math.PI) / 2) * z]);
    } else {
      loop(z / 2);
      for (let k = 0; k < 4; k++) rib((k * Math.PI) / 2, (t) => [Math.sin(t * Math.PI), (z / 2) * (1 - Math.cos(t * Math.PI))]);
    }

    // Constraints: keep-outs as wire spheres, attractors as coral markers with their reach.
    const c = expandConstraints(constraints, symmetry);
    const wire = new THREE.LineBasicMaterial({ color: this.palette.envelope });
    const mark = new THREE.LineBasicMaterial({ color: this.palette.accent });
    for (const k of c.keepOut) {
      const s = new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.SphereGeometry(k.r, 12, 8)), wire);
      s.position.set(k.x, k.y, k.z);
      s.rotation.x = Math.PI / 2;
      this.stage.add(s);
    }
    for (const a of c.attractors) {
      const s = new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.OctahedronGeometry(2.5)), mark);
      s.position.set(a.x, a.y, a.z);
      this.stage.add(s);
    }
    this.dirty = true;
  }

  private edgeColor(i: number, out: THREE.Color) {
    const { v, s } = this.model!;
    if (this.mode === 'plain' || !v) return out.copy(this.palette.line);
    if (this.mode === 'status') {
      // Cool = fine, hot = problem, hotter = worse.
      const f = v.edgeFlags[i];
      return out.copy(this.ramp[f & (FLAG.unsupported | FLAG.overhang | FLAG.overstressed) ? 8 : f & (FLAG.slender | FLAG.thin) ? 7 : f & FLAG.bridged ? 2 : 1]);
    }
    if (this.mode === 'angle') {
      // Diverging about the self-supporting angle, skipping the void stops so no strut vanishes.
      const a = v.edgeAngle[i], lim = this.minAngle;
      return a >= lim ? this.sample(2, 0, (a - lim) / Math.max(90 - lim, 1e-6), out) : this.sample(6, 8, (lim - a) / Math.max(lim, 1e-6), out);
    }
    // Stress: compression on the cool side, tension on the hot side, brighter as it nears the allowable.
    if (!s?.analysis) return out.copy(this.palette.line);
    const u = 0.12 + 0.88 * Math.min(1, s.utilisation[i]);
    return s.analysis.stress[i] < 0 ? this.sample(3.4, 0, u, out) : this.sample(4.6, 8, u, out);
  }

  /** Show the polyline model. With a validation, struts are coloured by the current mode. */
  setModel(g: Graph, v: Validation | null, s: Shaped | null) {
    this.model = { g, v, s };
    this.refresh();
  }
  /** Show (or clear) the distance field. Uploads it as a 3D texture; per-strut data rides in a second one. */
  setField(grid: SdfGrid | null, layers: LayerStats | null) {
    this.fieldTex?.dispose();
    this.infoTex?.dispose();
    this.fieldTex = this.infoTex = null;
    this.grid = grid;
    this.layers = layers;
    if (grid) {
      const [nx, ny, nz] = grid.dims;
      const tex = (data: Uint8Array, format: THREE.PixelFormat, filter: THREE.MagnificationTextureFilter) => {
        const t = new THREE.Data3DTexture(data, nx, ny, nz);
        t.format = format;
        t.type = THREE.UnsignedByteType;
        t.minFilter = t.magFilter = filter;
        t.unpackAlignment = 1;
        t.needsUpdate = true;
        return t;
      };
      this.fieldTex = tex(sdfDense(grid), THREE.RedFormat, THREE.LinearFilter);
      this.infoTex = tex(new Uint8Array(nx * ny * nz * 4), THREE.RGBAFormat, THREE.NearestFilter);
      const u = (this.field.material as THREE.ShaderMaterial).uniforms;
      u.field.value = this.fieldTex;
      u.info.value = this.infoTex;
      u.dims.value.set(nx, ny, nz);
      u.origin.value.set(...grid.origin);
      u.voxel.value = grid.voxel;
      u.band.value = grid.band;
      // The box spans voxel centres ± half a voxel.
      const size = new THREE.Vector3(nx, ny, nz).multiplyScalar(grid.voxel);
      this.field.scale.copy(size);
      this.field.position.set(...grid.origin).addScaledVector(new THREE.Vector3(nx - 1, ny - 1, nz - 1), grid.voxel / 2);
    }
    this.refresh();
  }
  /** The layer the slice sits in, with what the field says about it. */
  layerAt(z: number) {
    if (!this.grid || !this.layers) return null;
    const i = Math.round((z - this.grid.origin[2]) / this.grid.voxel);
    if (i < 0 || i >= this.layers.area.length) return { index: i, area: 0, overhang: 0, surface: 0 };
    return { index: i, area: this.layers.area[i], overhang: this.layers.overhang[i], surface: this.layers.surface[i] };
  }
  get hasField() {
    return !!this.grid;
  }
  refresh() {
    if (!this.model) return;
    const { g } = this.model;
    const E = g.edges.length;
    const c = new THREE.Color();
    const showField = this.geometry !== 'graph' && !!this.grid;
    this.field.visible = showField;
    this.lines.visible = !showField;

    const edgeRGB = new Float32Array(E * 3);
    for (let i = 0; i < E; i++) {
      this.edgeColor(i, c);
      edgeRGB.set([c.r, c.g, c.b], i * 3);
    }
    if (this.lines.visible) {
      const pos = new Float32Array(E * 6), col = new Float32Array(E * 6);
      for (let i = 0; i < E; i++) {
        const [a, b] = g.edges[i];
        pos.set(g.nodes[a], i * 6);
        pos.set(g.nodes[b], i * 6 + 3);
        col.set(edgeRGB.subarray(i * 3, i * 3 + 3), i * 6);
        col.set(edgeRGB.subarray(i * 3, i * 3 + 3), i * 6 + 3);
      }
      this.lines.geometry.dispose();
      this.lines.geometry = new THREE.BufferGeometry();
      this.lines.geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      this.lines.geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
    }
    if (showField && this.grid && this.infoTex && this.layers && E === this.model.g.edges.length) {
      // Paint each stored voxel with its nearest strut's colour; alpha marks overhanging surface.
      const grid = this.grid, layers = this.layers;
      const [nx, ny] = grid.dims;
      const out = this.infoTex.image.data as Uint8Array;
      out.fill(0);
      const plain = this.mode === 'plain';
      eachLeaf(grid, (at, x0, y0, z0) => {
        for (let k = 0; k < 512; k++) {
          const e = grid.owner[at + k];
          if (e < 0 && !layers.mask[at + k]) continue;
          const o = 4 * (x0 + (k & 7) + nx * (y0 + ((k >> 3) & 7) + ny * (z0 + (k >> 6))));
          if (e >= 0 && e < E && !plain) (out[o] = edgeRGB[e * 3] * 255), (out[o + 1] = edgeRGB[e * 3 + 1] * 255), (out[o + 2] = edgeRGB[e * 3 + 2] * 255);
          else (out[o] = this.palette.line.r * 255), (out[o + 1] = this.palette.line.g * 255), (out[o + 2] = this.palette.line.b * 255);
          out[o + 3] = layers.mask[at + k] ? 255 : 0;
        }
      });
      this.infoTex.needsUpdate = true;
      const u = (this.field.material as THREE.ShaderMaterial).uniforms;
      u.mode.value = this.geometry === 'volume' ? 1 : 0;
      u.slicing.value = this.geometry === 'slice';
      u.zCut.value = this.geometry === 'slice' ? this.sliceZ : 1e6;
      u.marks.value = this.mode === 'status';
    }
    this.dirty = true;
  }
  /** Move the slice without repainting the field. */
  setSlice(z: number) {
    this.sliceZ = z;
    const u = (this.field.material as THREE.ShaderMaterial).uniforms;
    if (this.geometry === 'slice') u.zCut.value = z;
    this.dirty = true;
  }

  setAgents(agents: Vec3[]) {
    this.agents.geometry.dispose();
    this.agents.geometry = new THREE.BufferGeometry();
    this.agents.geometry.setAttribute('position', new THREE.Float32BufferAttribute(agents.flat(), 3));
    this.dirty = true;
  }

  frame(height: number, width: number) {
    const r = Math.max(height, width) * 1.9 + 60;
    const dir = new THREE.Vector3(0.62, -0.75, 0.42).normalize();
    this.controls.target.set(0, 0, height * 0.45);
    this.camera.position.copy(this.controls.target).addScaledVector(dir, r);
    this.dirty = true;
  }
}
