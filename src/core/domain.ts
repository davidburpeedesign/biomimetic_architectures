import type { Rng } from './rng';
import type { Vec3 } from './vec';

export type DomainShape = 'box' | 'cylinder' | 'dome' | 'ellipsoid';

export interface DomainSpec {
  shape: DomainShape;
  /** Envelope size in mm. The envelope sits on the build plate (z = 0), centred on the origin. */
  x: number;
  y: number;
  z: number;
  /** 0 = solid envelope; 0.8 = only the outer 20% shell is available to grow in. */
  hollow: number;
}

/** The design envelope agents grow inside. */
export class Domain {
  constructor(public readonly spec: DomainSpec) {}

  /** Normalised radius: 0 at the core, 1 on the envelope surface. */
  rho(p: Vec3): number {
    const { shape, x, y, z } = this.spec;
    const u = p[0] / (x / 2), v = p[1] / (y / 2);
    switch (shape) {
      case 'box':
        return Math.max(Math.abs(u), Math.abs(v), Math.abs((2 * p[2]) / z - 1));
      case 'cylinder':
        return Math.hypot(u, v);
      case 'dome':
        return Math.hypot(u, v, p[2] / z);
      case 'ellipsoid':
        return Math.hypot(u, v, (2 * p[2]) / z - 1);
    }
  }
  contains(p: Vec3): boolean {
    if (p[2] < -1e-9 || p[2] > this.spec.z + 1e-9) return false;
    const r = this.rho(p);
    return r <= 1 + 1e-9 && r >= this.spec.hollow;
  }
  /** Uniform random point inside the envelope. */
  sample(rng: Rng): Vec3 {
    const { x, y, z } = this.spec;
    for (let i = 0; i < 500; i++) {
      const p: Vec3 = [rng.range(-x / 2, x / 2), rng.range(-y / 2, y / 2), rng.range(0, z)];
      if (this.contains(p)) return p;
    }
    return [0, 0, z / 2];
  }
  /** Random point on the build plate under the envelope: where structures are rooted. */
  sampleBase(rng: Rng): Vec3 {
    const { shape, x, y, hollow } = this.spec;
    if (shape === 'ellipsoid') {
      const a = rng.range(0, Math.PI * 2), r = 0.22 * Math.sqrt(rng.next());
      return [(Math.cos(a) * r * x) / 2, (Math.sin(a) * r * y) / 2, 0];
    }
    for (let i = 0; i < 500; i++) {
      const u = rng.range(-1, 1), v = rng.range(-1, 1);
      const r = shape === 'box' ? Math.max(Math.abs(u), Math.abs(v)) : Math.hypot(u, v);
      const inner = shape === 'box' ? 0 : hollow;
      if (r <= 1 && r >= inner) return [(u * x) / 2, (v * y) / 2, 0];
    }
    return [0, 0, 0];
  }
  /** Unit-ish horizontal direction that leads back into the envelope from `p`. */
  inward(p: Vec3): Vec3 {
    const r = this.rho(p);
    const h = Math.hypot(p[0], p[1]) || 1;
    const s = r < this.spec.hollow ? 1 : -1;
    return [(s * p[0]) / h, (s * p[1]) / h, 0];
  }
}
