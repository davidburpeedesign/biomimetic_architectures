import { Graph, PLATE_EPS, components } from './graph';
import { edgeFrame, type Sections } from './sections';

/** Linear-elastic material. Units: MPa (N/mm²), g/cm³. */
export interface Material {
  E: number;
  density: number;
}
/** Loads applied to the nodes at the top of the structure, plus optional self-weight. Newtons. */
export interface LoadCase {
  /** Total downward force shared by the top nodes. */
  vertical: number;
  /** Total sideways force shared by the top nodes. */
  lateral: number;
  /** Direction of the sideways force in plan, degrees from +X. */
  lateralAngle: number;
  selfWeight: boolean;
}

export interface Analysis {
  /** Displacements, 6 per node: ux uy uz rx ry rz (mm, rad). */
  u: Float64Array;
  /** Axial force per strut, N. Positive is tension. */
  axial: Float32Array;
  /** Bending moment about the section's major axis (e1) and minor axis (e2) at the worse end, N·mm. */
  my: Float32Array;
  mz: Float32Array;
  /** Peak combined stress per strut, MPa, signed by the axial force (negative = compression). */
  stress: Float32Array;
  maxDisplacement: number;
  loadedNodes: number[];
  iterations: number;
  converged: boolean;
}

/**
 * 3D frame analysis: every strut is an Euler–Bernoulli beam with an elliptical section, nodes are
 * rigid joints, plate nodes are fully fixed. Solved matrix-free with preconditioned conjugate
 * gradients, so it scales to a few thousand struts in the browser.
 */
export function analyse(g: Graph, s: Sections, mat: Material, load: LoadCase, warm?: Float64Array, tolerance = 1e-3): Analysis {
  const N = g.nodes.length, E = g.edges.length, G = mat.E / 2.6;
  const ke = new Float64Array(E * 144);
  const rot = new Float64Array(E * 9);
  const prop = new Float64Array(E * 6); // L, EA, EIy, EIz, a, b
  const f = new Float64Array(N * 6);
  const diag = new Float64Array(N * 36); // 6×6 block per node, inverted below
  const k = new Float64Array(144), T = new Float64Array(144), kT = new Float64Array(144);
  const weight = mat.density * 9.81e-6; // N per mm³

  for (let e = 0; e < E; e++) {
    const [i, j] = g.edges[e];
    const L = Math.max(g.edgeLength(e), 1e-6);
    const a = (s.a[i] + s.a[j]) / 2, b = (s.b[i] + s.b[j]) / 2;
    const A = Math.PI * a * b;
    const Iy = (Math.PI * a * b ** 3) / 4; // about the major axis: the weak direction
    const Iz = (Math.PI * a ** 3 * b) / 4; // about the minor axis: the strong direction
    const J = (Math.PI * a ** 3 * b ** 3) / (a * a + b * b);
    const EA = mat.E * A, EIy = mat.E * Iy, EIz = mat.E * Iz, GJ = G * J;
    prop.set([L, EA, EIy, EIz, a, b], e * 6);
    const { t, e1, e2 } = edgeFrame(g, e, s);
    rot.set([...t, ...e1, ...e2], e * 9);

    k.fill(0);
    const set = (r: number, c: number, v: number) => (k[r * 12 + c] = k[c * 12 + r] = v);
    const L2 = L * L, L3 = L2 * L;
    set(0, 0, EA / L); set(0, 6, -EA / L); set(6, 6, EA / L);
    set(1, 1, (12 * EIz) / L3); set(1, 5, (6 * EIz) / L2); set(1, 7, (-12 * EIz) / L3); set(1, 11, (6 * EIz) / L2);
    set(2, 2, (12 * EIy) / L3); set(2, 4, (-6 * EIy) / L2); set(2, 8, (-12 * EIy) / L3); set(2, 10, (-6 * EIy) / L2);
    set(3, 3, GJ / L); set(3, 9, -GJ / L); set(9, 9, GJ / L);
    set(4, 4, (4 * EIy) / L); set(4, 8, (6 * EIy) / L2); set(4, 10, (2 * EIy) / L);
    set(5, 5, (4 * EIz) / L); set(5, 7, (-6 * EIz) / L2); set(5, 11, (2 * EIz) / L);
    set(7, 7, (12 * EIz) / L3); set(7, 11, (-6 * EIz) / L2);
    set(8, 8, (12 * EIy) / L3); set(8, 10, (6 * EIy) / L2);
    set(10, 10, (4 * EIy) / L); set(11, 11, (4 * EIz) / L);

    T.fill(0);
    for (let blk = 0; blk < 4; blk++)
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) T[(blk * 3 + r) * 12 + blk * 3 + c] = rot[e * 9 + r * 3 + c];
    // Ke = Tᵀ k T
    for (let r = 0; r < 12; r++)
      for (let c = 0; c < 12; c++) {
        let v = 0;
        for (let m = 0; m < 12; m++) v += k[r * 12 + m] * T[m * 12 + c];
        kT[r * 12 + c] = v;
      }
    const o = e * 144;
    for (let r = 0; r < 12; r++)
      for (let c = 0; c < 12; c++) {
        let v = 0;
        for (let m = 0; m < 12; m++) v += T[m * 12 + r] * kT[m * 12 + c];
        ke[o + r * 12 + c] = v;
      }
    for (let r = 0; r < 6; r++)
      for (let c = 0; c < 6; c++) {
        diag[i * 36 + r * 6 + c] += ke[o + r * 12 + c];
        diag[j * 36 + r * 6 + c] += ke[o + (r + 6) * 12 + c + 6];
      }
    if (load.selfWeight) {
      const w = (weight * A * L) / 2;
      f[i * 6 + 2] -= w;
      f[j * 6 + 2] -= w;
    }
  }

  // Supports: plate nodes are fixed; anything not connected to the plate is held too, so the system stays solvable.
  const comp = components(g);
  const grounded = new Uint8Array(comp.count);
  const used = new Uint8Array(N);
  for (const [i, j] of g.edges) used[i] = used[j] = 1;
  g.nodes.forEach((p, n) => {
    if (used[n] && p[2] <= PLATE_EPS) grounded[comp.label[n]] = 1;
  });
  const fixed = new Uint8Array(N * 6);
  let zTop = 0;
  for (let n = 0; n < N; n++) {
    const hold = !used[n] || g.nodes[n][2] <= PLATE_EPS || !grounded[comp.label[n]];
    if (hold) fixed.fill(1, n * 6, n * 6 + 6);
    else zTop = Math.max(zTop, g.nodes[n][2]);
  }
  const loadedNodes: number[] = [];
  const band = Math.max(1.5, zTop * 0.04);
  for (let n = 0; n < N; n++) if (!fixed[n * 6] && g.nodes[n][2] >= zTop - band) loadedNodes.push(n);
  if (loadedNodes.length) {
    const th = (load.lateralAngle * Math.PI) / 180, m = loadedNodes.length;
    for (const n of loadedNodes) {
      f[n * 6] += (load.lateral * Math.cos(th)) / m;
      f[n * 6 + 1] += (load.lateral * Math.sin(th)) / m;
      f[n * 6 + 2] -= load.vertical / m;
    }
  }

  const n6 = N * 6;
  const apply = (x: Float64Array, y: Float64Array) => {
    y.fill(0);
    for (let e = 0; e < E; e++) {
      const i6 = g.edges[e][0] * 6, j6 = g.edges[e][1] * 6, o = e * 144;
      for (let r = 0; r < 12; r++) {
        let v = 0;
        const row = o + r * 12;
        for (let c = 0; c < 6; c++) v += ke[row + c] * x[i6 + c] + ke[row + 6 + c] * x[j6 + c];
        y[(r < 6 ? i6 : j6 - 6) + r] += v;
      }
    }
    for (let d = 0; d < n6; d++) if (fixed[d]) y[d] = 0;
  };

  // Two-level preconditioner: Jacobi for local detail plus a coarse solve over rigid-body motions
  // of node clusters, which captures the whole-structure sway and bending modes that otherwise
  // make conjugate gradients crawl on slender lattices.
  const coarse = buildCoarse(g, ke, fixed);
  const u = new Float64Array(n6), r = new Float64Array(n6), z = new Float64Array(n6), p = new Float64Array(n6), q = new Float64Array(n6);
  // Invert each free node's 6×6 block (Gauss–Jordan; the blocks are small and well conditioned).
  const inv = new Float64Array(36), work = new Float64Array(36);
  for (let n = 0; n < N; n++) {
    if (fixed[n * 6]) continue;
    work.set(diag.subarray(n * 36, n * 36 + 36));
    inv.fill(0);
    for (let d = 0; d < 6; d++) inv[d * 7] = 1;
    for (let c = 0; c < 6; c++) {
      const piv = work[c * 7] || 1e-30;
      for (let k = 0; k < 6; k++) (work[c * 6 + k] /= piv), (inv[c * 6 + k] /= piv);
      for (let rr = 0; rr < 6; rr++) {
        if (rr === c) continue;
        const m = work[rr * 6 + c];
        if (m) for (let k = 0; k < 6; k++) (work[rr * 6 + k] -= m * work[c * 6 + k]), (inv[rr * 6 + k] -= m * inv[c * 6 + k]);
      }
    }
    diag.set(inv, n * 36);
  }
  const precondition = () => {
    for (let n = 0; n < N; n++) {
      const o = n * 6, b = n * 36;
      if (fixed[o]) {
        z.fill(0, o, o + 6);
        continue;
      }
      for (let rr = 0; rr < 6; rr++) {
        let v = 0;
        for (let c = 0; c < 6; c++) v += diag[b + rr * 6 + c] * r[o + c];
        z[o + rr] = v;
      }
    }
    coarse?.correct(r, z);
  };
  if (warm && warm.length === n6) u.set(warm);
  for (let d = 0; d < n6; d++) if (fixed[d]) (u[d] = 0), (f[d] = 0);
  apply(u, q);
  let rz = 0, fnorm = 0;
  for (let d = 0; d < n6; d++) (r[d] = f[d] - q[d]), (fnorm += f[d] * f[d]);
  precondition();
  for (let d = 0; d < n6; d++) (p[d] = z[d]), (rz += r[d] * z[d]);
  let it = 0, converged = fnorm === 0;
  const tol2 = (tolerance * tolerance) * fnorm, maxIt = Math.min(8000, 40 + n6);
  while (!converged && it < maxIt) {
    apply(p, q);
    let pq = 0;
    for (let d = 0; d < n6; d++) pq += p[d] * q[d];
    if (pq <= 0) break;
    const alpha = rz / pq;
    let rr = 0;
    for (let d = 0; d < n6; d++) {
      u[d] += alpha * p[d];
      r[d] -= alpha * q[d];
      rr += r[d] * r[d];
    }
    it++;
    if (rr <= tol2) converged = true;
    precondition();
    let rzNew = 0;
    for (let d = 0; d < n6; d++) rzNew += r[d] * z[d];
    const beta = rzNew / rz;
    rz = rzNew;
    for (let d = 0; d < n6; d++) p[d] = z[d] + beta * p[d];
  }

  // Recover member forces in each strut's own frame.
  const axial = new Float32Array(E), my = new Float32Array(E), mz = new Float32Array(E), stress = new Float32Array(E);
  const d = new Float64Array(12);
  for (let e = 0; e < E; e++) {
    const [i, j] = g.edges[e];
    const R = e * 9;
    for (let blk = 0; blk < 4; blk++) {
      const src = (blk < 2 ? i : j) * 6 + (blk % 2) * 3;
      for (let rr = 0; rr < 3; rr++) d[blk * 3 + rr] = rot[R + rr * 3] * u[src] + rot[R + rr * 3 + 1] * u[src + 1] + rot[R + rr * 3 + 2] * u[src + 2];
    }
    const L = prop[e * 6], EA = prop[e * 6 + 1], EIy = prop[e * 6 + 2], EIz = prop[e * 6 + 3], a = prop[e * 6 + 4], b = prop[e * 6 + 5];
    const Nf = (EA / L) * (d[6] - d[0]);
    const mz1 = (EIz / L) * ((6 / L) * (d[1] - d[7]) + 4 * d[5] + 2 * d[11]);
    const mz2 = (EIz / L) * ((6 / L) * (d[1] - d[7]) + 2 * d[5] + 4 * d[11]);
    const my1 = (EIy / L) * ((-6 / L) * (d[2] - d[8]) + 4 * d[4] + 2 * d[10]);
    const my2 = (EIy / L) * ((-6 / L) * (d[2] - d[8]) + 2 * d[4] + 4 * d[10]);
    const first = Math.hypot(my1, mz1) >= Math.hypot(my2, mz2);
    // Internal moment at end 1 is the negative of the nodal moment there; only direction matters downstream.
    my[e] = first ? -my1 : my2;
    mz[e] = first ? -mz1 : mz2;
    axial[e] = Nf;
    const A = Math.PI * a * b;
    const sig = Math.abs(Nf) / A + (Math.abs(my[e]) * 4) / (Math.PI * a * b * b) + (Math.abs(mz[e]) * 4) / (Math.PI * a * a * b);
    stress[e] = Nf < 0 ? -sig : sig;
  }
  let maxDisplacement = 0;
  for (let n = 0; n < N; n++) maxDisplacement = Math.max(maxDisplacement, Math.hypot(u[n * 6], u[n * 6 + 1], u[n * 6 + 2]));
  return { u, axial, my, mz, stress, maxDisplacement, loadedNodes, iterations: it, converged };
}

/**
 * Coarse space for the solver: free nodes are clustered on a grid, and each cluster contributes
 * its six rigid-body motions. Returns a function adding the coarse correction P·Kc⁻¹·Pᵀ·r to z.
 */
function buildCoarse(g: Graph, ke: Float64Array, fixed: Uint8Array): { correct(r: Float64Array, z: Float64Array): void } | null {
  const N = g.nodes.length;
  const free: number[] = [];
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let n = 0; n < N; n++) {
    if (fixed[n * 6]) continue;
    free.push(n);
    for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], g.nodes[n][k])), (hi[k] = Math.max(hi[k], g.nodes[n][k]));
  }
  if (free.length < 60) return null;
  // Shrink the grid cell until there are enough clusters to resolve the global modes.
  const agg = new Int32Array(N).fill(-1);
  let count = 0, cell = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2;
  const target = Math.min(60, Math.max(8, Math.floor(free.length / 10)));
  for (let tries = 0; tries < 12; tries++) {
    const ids = new Map<number, number>();
    for (const n of free) {
      const p = g.nodes[n];
      const key = Math.floor((p[0] - lo[0]) / cell) + 1024 * (Math.floor((p[1] - lo[1]) / cell) + 1024 * Math.floor((p[2] - lo[2]) / cell));
      let id = ids.get(key);
      if (id === undefined) ids.set(key, (id = ids.size));
      agg[n] = id;
    }
    count = ids.size;
    if (count >= target * 0.6) break;
    cell *= 0.8;
  }
  const cen = new Float64Array(count * 3), size = new Float64Array(count);
  for (const n of free) {
    size[agg[n]]++;
    for (let k = 0; k < 3; k++) cen[agg[n] * 3 + k] += g.nodes[n][k];
  }
  for (let a = 0; a < count; a++) for (let k = 0; k < 3; k++) cen[a * 3 + k] /= size[a];
  // Lever arm from each node to its cluster centre.
  const arm = new Float64Array(N * 3);
  for (const n of free) for (let k = 0; k < 3; k++) arm[n * 3 + k] = g.nodes[n][k] - cen[agg[n] * 3 + k];

  // Kc = Pᵀ K P, assembled strut by strut. P for a node is [[I, −[r]×], [0, I]].
  const m = count * 6;
  const Kc = new Float64Array(m * m);
  const P = (n: number, out: Float64Array) => {
    out.fill(0);
    for (let d = 0; d < 6; d++) out[d * 7] = 1;
    const x = arm[n * 3], y = arm[n * 3 + 1], zz = arm[n * 3 + 2];
    out[4] = zz; out[5] = -y; out[9] = -zz; out[11] = x; out[15] = y; out[16] = -x;
  };
  const Pa = new Float64Array(36), Pb = new Float64Array(36), tmp = new Float64Array(36);
  for (let e = 0; e < g.edges.length; e++) {
    const ends = g.edges[e];
    for (let s = 0; s < 2; s++) {
      const A = agg[ends[s]];
      if (A < 0) continue;
      P(ends[s], Pa);
      for (let t = 0; t < 2; t++) {
        const B = agg[ends[t]];
        if (B < 0) continue;
        P(ends[t], Pb);
        const o = e * 144 + s * 72 + t * 6; // 6×6 block (s, t) of the strut matrix
        for (let i = 0; i < 6; i++)
          for (let j = 0; j < 6; j++) {
            let v = 0;
            for (let k = 0; k < 6; k++) v += ke[o + i * 12 + k] * Pb[k * 6 + j];
            tmp[i * 6 + j] = v;
          }
        for (let i = 0; i < 6; i++)
          for (let j = 0; j < 6; j++) {
            let v = 0;
            for (let k = 0; k < 6; k++) v += Pa[k * 6 + i] * tmp[k * 6 + j];
            Kc[(A * 6 + i) * m + B * 6 + j] += v;
          }
      }
    }
  }
  // Dense Cholesky, in place (lower triangle).
  for (let j = 0; j < m; j++) {
    let d = Kc[j * m + j];
    for (let k = 0; k < j; k++) d -= Kc[j * m + k] ** 2;
    if (!(d > 1e-12 * Math.abs(Kc[j * m + j]) && d > 0)) return null; // a cluster has a free mechanism; fall back to Jacobi
    d = Math.sqrt(d);
    Kc[j * m + j] = d;
    for (let i = j + 1; i < m; i++) {
      let v = Kc[i * m + j];
      const ri = i * m, rj = j * m;
      for (let k = 0; k < j; k++) v -= Kc[ri + k] * Kc[rj + k];
      Kc[ri + j] = v / d;
    }
  }
  const rc = new Float64Array(m);
  return {
    correct(r, z) {
      rc.fill(0);
      for (const n of free) {
        const a = agg[n] * 6, o = n * 6, x = arm[n * 3], y = arm[n * 3 + 1], zz = arm[n * 3 + 2];
        const fx = r[o], fy = r[o + 1], fz = r[o + 2];
        rc[a] += fx; rc[a + 1] += fy; rc[a + 2] += fz;
        rc[a + 3] += r[o + 3] + y * fz - zz * fy;
        rc[a + 4] += r[o + 4] + zz * fx - x * fz;
        rc[a + 5] += r[o + 5] + x * fy - y * fx;
      }
      for (let i = 0; i < m; i++) {
        let v = rc[i];
        const ri = i * m;
        for (let k = 0; k < i; k++) v -= Kc[ri + k] * rc[k];
        rc[i] = v / Kc[ri + i];
      }
      for (let i = m - 1; i >= 0; i--) {
        let v = rc[i];
        for (let k = i + 1; k < m; k++) v -= Kc[k * m + i] * rc[k];
        rc[i] = v / Kc[i * m + i];
      }
      for (const n of free) {
        const a = agg[n] * 6, o = n * 6, x = arm[n * 3], y = arm[n * 3 + 1], zz = arm[n * 3 + 2];
        const tx = rc[a + 3], ty = rc[a + 4], tz = rc[a + 5];
        z[o] += rc[a] + ty * zz - tz * y;
        z[o + 1] += rc[a + 1] + tz * x - tx * zz;
        z[o + 2] += rc[a + 2] + tx * y - ty * x;
        z[o + 3] += tx; z[o + 4] += ty; z[o + 5] += tz;
      }
    },
  };
}
