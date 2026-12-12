import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { DomainSpec, Graph, Validation, Vec3 } from '../core';
import { FLAG } from '../core';

export type ColorMode = 'status' | 'angle' | 'height' | 'plain';

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** three.js viewport: build plate, envelope, struts as lines or tubes, agents and markers. Z is up. */
export class Viewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
  private controls: OrbitControls;
  private lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true }));
  private tubes: THREE.InstancedMesh | null = null;
  private agents = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 5, sizeAttenuation: false }));
  private markers = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 2.5, sizeAttenuation: false, transparent: true, opacity: 0.4 }));
  private plate = new THREE.Group();
  private envelope = new THREE.Group();
  private light = new THREE.DirectionalLight(0xffffff, 2.2);
  private dirty = true;
  /** Data-ramp stops, coolest (mint) to hottest (blush); struts are coloured only from these. */
  private ramp = ['mint', 'blue', 'indigo', 'violet', 'void', 'maroon-deep', 'maroon', 'salmon', 'blush'].map(() => new THREE.Color());
  private palette = { line: new THREE.Color(), accent: new THREE.Color(), grid: new THREE.Color(), envelope: new THREE.Color() };
  /** Self-supporting angle, which splits the angle view into its cool and hot halves. */
  minAngle = 45;
  mode: ColorMode = 'status';
  showTubes = false;
  private last: { g: Graph; v: Validation | null; d: number } | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(190, -230, 150);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 0, 55);
    this.controls.enableDamping = true;
    this.controls.addEventListener('change', () => (this.dirty = true));
    this.light.position.set(120, -160, 300);
    this.scene.add(this.plate, this.envelope, this.lines, this.agents, this.markers, this.light, new THREE.HemisphereLight(0xffffff, 0x666666, 1.6));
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
    ['mint', 'blue', 'indigo', 'violet', 'void', 'maroon-deep', 'maroon', 'salmon', 'blush'].forEach((n, i) => this.ramp[i].set(css(`--mx-data-${n}`)));
    this.palette.line.set(css('--bg'));
    this.palette.accent.set(css('--accent'));
    // Hairlines are paper at low alpha; three.js lines take the blended colour.
    const ground = new THREE.Color(css('--void-ground'));
    this.palette.grid.copy(ground).lerp(this.palette.line, 0.1);
    this.palette.envelope.copy(ground).lerp(this.palette.line, 0.38);
    this.scene.background = ground;
    (this.agents.material as THREE.PointsMaterial).color.copy(this.palette.accent);
    (this.markers.material as THREE.PointsMaterial).color.copy(this.palette.line);
  }
  /** Sample between ramp stops `from` and `to` (indices into the 9-stop ramp) at t in 0–1. */
  private sample(from: number, to: number, t: number, out: THREE.Color) {
    const x = from + (to - from) * Math.min(1, Math.max(0, t));
    const i = Math.min(Math.floor(x), 7);
    return out.copy(this.ramp[i]).lerp(this.ramp[i + 1], x - i);
  }
  private retheme() {
    this.readTheme();
    if (this.lastPlate) this.setStage(...this.lastPlate);
    if (this.last) this.setGraph(this.last.g, this.last.v, this.last.d);
    this.dirty = true;
  }
  private resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas.parentElement!;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private lastPlate: [DomainSpec, [number, number, number]] | null = null;
  /** Draw the build plate for the process and the design envelope. */
  setStage(domain: DomainSpec, build: [number, number, number]) {
    this.lastPlate = [domain, build];
    this.plate.clear();
    this.envelope.clear();
    const mat = new THREE.LineBasicMaterial({ color: this.palette.grid });
    const pts: number[] = [];
    const [bx, by] = build;
    for (let x = -bx / 2; x <= bx / 2 + 1e-6; x += 10) pts.push(x, -by / 2, 0, x, by / 2, 0);
    for (let y = -by / 2; y <= by / 2 + 1e-6; y += 10) pts.push(-bx / 2, y, 0, bx / 2, y, 0);
    const grid = new THREE.BufferGeometry();
    grid.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.plate.add(new THREE.LineSegments(grid, mat));

    const env = new THREE.LineBasicMaterial({ color: this.palette.envelope });
    const { shape, x, y, z } = domain;
    const loop = (h: number, s: number) => {
      const p: THREE.Vector3[] = [];
      for (let i = 0; i <= 72; i++) {
        const a = (i / 72) * Math.PI * 2;
        p.push(new THREE.Vector3((Math.cos(a) * x * s) / 2, (Math.sin(a) * y * s) / 2, h));
      }
      this.envelope.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(p), env));
    };
    const arc = (a: number, f: (t: number) => [number, number]) => {
      const p: THREE.Vector3[] = [];
      for (let i = 0; i <= 48; i++) {
        const [s, h] = f(i / 48);
        p.push(new THREE.Vector3((Math.cos(a) * x * s) / 2, (Math.sin(a) * y * s) / 2, h));
      }
      this.envelope.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(p), env));
    };
    if (shape === 'box') {
      const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(x, y, z)), env);
      box.position.z = z / 2;
      this.envelope.add(box);
    } else if (shape === 'cylinder') {
      loop(0, 1);
      loop(z, 1);
      for (let k = 0; k < 4; k++) arc((k * Math.PI) / 2, (t) => [1, t * z]);
    } else if (shape === 'dome') {
      loop(0, 1);
      for (let k = 0; k < 4; k++) arc((k * Math.PI) / 2, (t) => [Math.cos((t * Math.PI) / 2), Math.sin((t * Math.PI) / 2) * z]);
    } else {
      loop(z / 2, 1);
      for (let k = 0; k < 4; k++) arc((k * Math.PI) / 2, (t) => [Math.sin(t * Math.PI), (z / 2) * (1 - Math.cos(t * Math.PI))]);
    }
    this.controls.target.set(0, 0, z * 0.45);
    this.dirty = true;
  }

  private edgeColor(i: number, g: Graph, v: Validation | null, zMax: number, out: THREE.Color) {
    if (this.mode === 'plain' || !v) return out.copy(this.palette.line);
    if (this.mode === 'status') {
      // Cool = fine, hot = problem, hotter = worse.
      const f = v.edgeFlags[i];
      return out.copy(this.ramp[f & FLAG.unsupported || f & FLAG.overhang ? 8 : f & FLAG.slender ? 7 : f & FLAG.bridged ? 2 : 1]);
    }
    if (this.mode === 'angle') {
      // Diverging about the self-supporting angle, skipping the void stops so no strut vanishes.
      const a = v.edgeAngle[i], lim = this.minAngle;
      return a >= lim ? this.sample(2, 0, (a - lim) / Math.max(90 - lim, 1e-6), out) : this.sample(6, 8, (lim - a) / Math.max(lim, 1e-6), out);
    }
    const [a, b] = g.edges[i];
    return this.sample(2, 0, (g.nodes[a][2] + g.nodes[b][2]) / 2 / (zMax || 1), out);
  }

  /** Show a graph. With a validation, struts are coloured by the current mode. */
  setGraph(g: Graph, v: Validation | null, diameter: number) {
    this.last = { g, v, d: diameter };
    const E = g.edges.length;
    const pos = new Float32Array(E * 6), col = new Float32Array(E * 6);
    const c = new THREE.Color();
    let zMax = 0;
    for (const n of g.nodes) zMax = Math.max(zMax, n[2]);
    const colors: THREE.Color[] = [];
    for (let i = 0; i < E; i++) {
      const [a, b] = g.edges[i];
      pos.set(g.nodes[a], i * 6);
      pos.set(g.nodes[b], i * 6 + 3);
      this.edgeColor(i, g, v, zMax, c);
      col.set([c.r, c.g, c.b, c.r, c.g, c.b], i * 6);
      if (this.showTubes) colors.push(c.clone());
    }
    this.lines.geometry.dispose();
    this.lines.geometry = new THREE.BufferGeometry();
    this.lines.geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.lines.geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.lines.visible = !this.showTubes;

    if (this.tubes) {
      this.scene.remove(this.tubes);
      this.tubes.geometry.dispose();
      (this.tubes.material as THREE.Material).dispose();
      this.tubes = null;
    }
    if (this.showTubes && E) {
      const geo = new THREE.CylinderGeometry(diameter / 2, diameter / 2, 1, 7, 1, false);
      const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.65, metalness: 0.05 }), E);
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
      const A = new THREE.Vector3(), B = new THREE.Vector3(), d = new THREE.Vector3();
      for (let i = 0; i < E; i++) {
        const [a, b] = g.edges[i];
        A.fromArray(g.nodes[a]);
        B.fromArray(g.nodes[b]);
        d.subVectors(B, A);
        const l = d.length() || 1e-6;
        q.setFromUnitVectors(up, d.divideScalar(l));
        m.compose(A.add(B).multiplyScalar(0.5), q, new THREE.Vector3(1, l + diameter * 0.3, 1));
        mesh.setMatrixAt(i, m);
        mesh.setColorAt(i, colors[i]);
      }
      this.tubes = mesh;
      this.scene.add(mesh);
    }
    this.dirty = true;
  }

  setPoints(agents: Vec3[], markers: Vec3[]) {
    const set = (obj: THREE.Points, pts: Vec3[]) => {
      obj.geometry.dispose();
      obj.geometry = new THREE.BufferGeometry();
      obj.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts.flat(), 3));
    };
    set(this.agents, agents);
    set(this.markers, markers);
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
