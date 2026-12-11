import { dist2, type Vec3 } from './vec';

/** Uniform hash grid over a growing point list. Queries verify distance, so hash collisions are harmless. */
export class SpatialHash {
  private cells = new Map<number, number[]>();
  private inv: number;
  constructor(public readonly cell: number, private pts: Vec3[]) {
    this.inv = 1 / cell;
  }
  private key(ix: number, iy: number, iz: number): number {
    return ((ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)) | 0;
  }
  insert(id: number): void {
    const p = this.pts[id];
    const k = this.key(Math.floor(p[0] * this.inv), Math.floor(p[1] * this.inv), Math.floor(p[2] * this.inv));
    const c = this.cells.get(k);
    if (c) c.push(id);
    else this.cells.set(k, [id]);
  }
  /** Calls `fn(id, d2)` for every point within `r` of `p`. */
  query(p: Vec3, r: number, fn: (id: number, d2: number) => void): void {
    const r2 = r * r;
    const x0 = Math.floor((p[0] - r) * this.inv), x1 = Math.floor((p[0] + r) * this.inv);
    const y0 = Math.floor((p[1] - r) * this.inv), y1 = Math.floor((p[1] + r) * this.inv);
    const z0 = Math.floor((p[2] - r) * this.inv), z1 = Math.floor((p[2] + r) * this.inv);
    for (let ix = x0; ix <= x1; ix++)
      for (let iy = y0; iy <= y1; iy++)
        for (let iz = z0; iz <= z1; iz++) {
          const c = this.cells.get(this.key(ix, iy, iz));
          if (!c) continue;
          for (const id of c) {
            const d2 = dist2(p, this.pts[id]);
            if (d2 <= r2) fn(id, d2);
          }
        }
  }
  /** Nearest point within `r`, or -1. `skip` excludes ids. */
  nearest(p: Vec3, r: number, skip?: (id: number) => boolean): number {
    let best = -1, bd = Infinity;
    this.query(p, r, (id, d2) => {
      if (d2 < bd && !(skip && skip(id))) {
        bd = d2;
        best = id;
      }
    });
    return best;
  }
  count(p: Vec3, r: number): number {
    let n = 0;
    this.query(p, r, () => n++);
    return n;
  }
}
