import { BufferAttribute, BufferGeometry, Color, Matrix4, Vector3 } from 'three';
import { TILE, Tex } from './textures';
import { seeded } from './rand';

/** What makes a surface glow. The shader keeps the same numbers. */
export const Glow = { none: 0, lamp: 1, tv: 2, playing: 3, monitor: 4, robot: 5 } as const;

export interface Look {
  color: number;
  tex?: number;
  rough?: number;
  metal?: number;
  glow?: number;
  /** Texture repeats per natural tile. 1 is life size. */
  scale?: number;
}

export interface BoxOptions {
  bevel?: number;
  /** Faces to leave out, for example 'yZ' for the bottom and the +z face. */
  skip?: string;
  under?: boolean;
  grain?: 'x' | 'y' | 'z';
  density?: number;
  steps?: number;
}

export interface Lamp { room: number; x: number; y: number; z: number; power: number; radius: number; halo: number }
export interface Collider { min: Vector3; max: Vector3; room: number; cut: number; threshold: number }
interface Chart { w: number; h: number; first: number; count: number; density: number; x: number; y: number }
interface Point { x: number; y: number; z: number; nx: number; ny: number; nz: number; s: number; t: number }

type Surface = (u: number, v: number, out: Point) => void;

/** A growing vertex buffer. */
class Soup {
  position: number[] = [];
  normal: number[] = [];
  uv: number[] = [];
  color: number[] = [];
  mat: number[] = [];
  room: number[] = [];
  cut: number[] = [];
  chart: number[] = [];
  slide: number[] = [];
  solid: number[] = [];
  soft: number[] = [];
  ground: number[] = [];
  get size(): number { return this.position.length / 3; }
}

const linear = (n: number): number[] => Array.from({ length: n + 1 }, (_, i) => i / n);

/**
 * Builds the whole house out of parametric patches. Every patch is also a rectangle in a light
 * atlas, which is what lets the lighting be worked out once and then mixed for free.
 */
export class Kit {
  room = 0;
  cut = 0;
  threshold = -1;
  /** Lamp shades and bulbs do not block light. */
  casts = true;
  /** Vertical travel for blind slats. */
  slide = 0;
  isGround = false;
  readonly lamps: Lamp[] = [];
  readonly colliders: Collider[] = [];
  readonly ghosts: number[] = [];
  readonly glass: { position: number[]; normal: number[]; cut: number[]; tint: number[]; index: number[] } =
    { position: [], normal: [], cut: [], tint: [], index: [] };
  private readonly soup = new Soup();
  private readonly charts: Chart[] = [];
  private stack: Matrix4[] = [new Matrix4()];
  private readonly rand = seeded(20);
  private readonly tint = new Color();
  private min = new Vector3();
  private max = new Vector3();

  private get matrix(): Matrix4 { return this.stack[this.stack.length - 1]!; }

  at(x: number, y: number, z: number, turn: number, build: () => void, tiltX = 0, tiltZ = 0, scale = 1): void {
    const m = new Matrix4().makeTranslation(x, y, z);
    if (turn) m.multiply(new Matrix4().makeRotationY(turn));
    if (tiltX) m.multiply(new Matrix4().makeRotationX(tiltX));
    if (tiltZ) m.multiply(new Matrix4().makeRotationZ(tiltZ));
    if (scale !== 1) m.multiply(new Matrix4().makeScale(scale, scale, scale));
    this.stack.push(new Matrix4().multiplyMatrices(this.matrix, m));
    build();
    this.stack.pop();
  }

  lamp(x: number, y: number, z: number, power: number, radius = 0.08, halo = 0.8): void {
    const p = new Vector3(x, y, z).applyMatrix4(this.matrix);
    this.lamps.push({ room: this.room, x: p.x, y: p.y, z: p.z, power, radius, halo });
  }

  random(low = 0, high = 1): number { return low + (high - low) * this.rand(); }

  /** Emits one patch. `us` and `vs` are the grid lines, both running 0 to 1. */
  patch(us: number[], vs: number[], w: number, h: number, look: Look, surface: Surface, density = 40): number {
    const s = this.soup, first = s.size, m = this.matrix, p = new Vector3(), n = new Vector3();
    const out: Point = { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, s: 0, t: 0 };
    const tile = (look.scale ?? 1) / TILE[look.tex ?? Tex.plain]!;
    this.tint.setHex(look.color);
    this.min.set(Infinity, Infinity, Infinity);
    this.max.set(-Infinity, -Infinity, -Infinity);
    for (const v of vs) for (const u of us) {
      surface(u, v, out);
      p.set(out.x, out.y, out.z).applyMatrix4(m);
      n.set(out.nx, out.ny, out.nz).transformDirection(m);
      this.min.min(p); this.max.max(p);
      s.position.push(p.x, p.y, p.z);
      s.normal.push(n.x, n.y, n.z);
      s.uv.push(out.s * tile, out.t * tile);
      s.color.push(this.tint.r, this.tint.g, this.tint.b);
      s.mat.push(look.tex ?? Tex.plain, look.rough ?? 0.7, look.metal ?? 0, look.glow ?? Glow.none);
      s.room.push(this.room);
      s.cut.push(this.cut, this.threshold);
      s.chart.push(u, v);
      s.slide.push(this.slide);
    }
    const index = this.isGround ? s.ground : this.casts ? s.solid : s.soft;
    const nu = us.length;
    for (let j = 0; j < vs.length - 1; j++) for (let i = 0; i < nu - 1; i++) {
      const a = first + j * nu + i, b = a + 1, c = a + nu, d = c + 1;
      this.triangle(index, a, b, d);
      this.triangle(index, a, d, c);
    }
    this.charts.push({ w, h, first, count: s.size - first, density, x: 0, y: 0 });
    if (!this.isGround) {
      this.colliders.push({ min: this.min.clone(), max: this.max.clone(), room: this.room, cut: this.cut, threshold: this.threshold });
    }
    return this.charts.length - 1;
  }

  /** Winds each triangle to agree with its normals. Empty ones stay: they still cover part of the light atlas. */
  private triangle(index: number[], a: number, b: number, c: number): void {
    const p = this.soup.position, n = this.soup.normal;
    const ax = p[a * 3]!, ay = p[a * 3 + 1]!, az = p[a * 3 + 2]!;
    const ux = p[b * 3]! - ax, uy = p[b * 3 + 1]! - ay, uz = p[b * 3 + 2]! - az;
    const vx = p[c * 3]! - ax, vy = p[c * 3 + 1]! - ay, vz = p[c * 3 + 2]! - az;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const facing = cx * (n[a * 3]! + n[b * 3]! + n[c * 3]!) + cy * (n[a * 3 + 1]! + n[b * 3 + 1]! + n[c * 3 + 1]!)
      + cz * (n[a * 3 + 2]! + n[b * 3 + 2]! + n[c * 3 + 2]!);
    if (facing >= 0) index.push(a, b, c); else index.push(a, c, b);
  }

  /** A soft-edged box, centred on x and z, standing on y. */
  box(x: number, y: number, z: number, w: number, h: number, d: number, look: Look, opt: BoxOptions = {}): void {
    const size = [w, h, d], origin = [x - w / 2, y, z - d / 2];
    const bevel = Math.min(opt.bevel ?? 0.012, w / 2, h / 2, d / 2);
    const steps = opt.steps ?? 1;
    const skip = opt.skip ?? '';
    const grain = opt.grain ? 'xyz'.indexOf(opt.grain) : size.indexOf(Math.max(...size));
    const ou = this.random(0, 5), ov = this.random(0, 5);
    const shade = look.tex === Tex.grain ? this.random(0.92, 1.06) : 1;
    const c = new Color(look.color).multiplyScalar(shade);
    const tone: Look = shade === 1 ? look : { ...look, color: c.getHex() };
    const lines = (len: number): number[] => {
      if (bevel <= 0) return [0, 1];
      const e: number[] = [];
      for (let i = 0; i <= steps; i++) e.push((bevel * (1 - Math.cos((i / steps) * Math.PI / 2 * 0.999))) / len);
      const list = [...e, ...e.map((k) => 1 - k).reverse()];
      return list.filter((k, i) => i === 0 || k - list[i - 1]! > 1e-6);
    };
    for (let axis = 0; axis < 3; axis++) for (const side of [0, 1]) {
      const key = side ? 'XYZ'[axis]! : 'xyz'[axis]!;
      if (skip.includes(key) || (key === 'y' && !opt.under)) continue;
      let a = (axis + 1) % 3, b = (axis + 2) % 3;
      if (b === grain) [a, b] = [b, a];
      // The lid of anything fixed to a wall rides down with the wall, so nothing looks hollow.
      if (key === 'Y' && this.cut) this.threshold = y;
      const la = size[a]!, lb = size[b]!;
      this.patch(lines(la), lines(lb), la, lb, tone, (u, v, o) => {
        const p = [0, 0, 0], n = [0, 0, 0];
        p[axis] = side ? size[axis]! : 0; p[a] = u * la; p[b] = v * lb;
        if (bevel > 0) {
          let len = 0;
          for (let i = 0; i < 3; i++) {
            const q = Math.min(Math.max(p[i]!, bevel), size[i]! - bevel);
            n[i] = p[i]! - q; len += n[i]! * n[i]!; p[i] = q;
          }
          len = Math.sqrt(len) || 1;
          for (let i = 0; i < 3; i++) { n[i]! /= len; p[i]! += n[i]! * bevel; }
        } else n[axis] = side ? 1 : -1;
        o.x = origin[0]! + p[0]!; o.y = origin[1]! + p[1]!; o.z = origin[2]! + p[2]!;
        o.nx = n[0]!; o.ny = n[1]!; o.nz = n[2]!;
        o.s = u * la + ou; o.t = v * lb + ov;
      }, opt.density);
      this.threshold = -1;
    }
  }

  /** Spins a profile of [radius, height] points around the y axis. Corners sharper than 40° stay crisp. */
  lathe(x: number, y: number, z: number, profile: [number, number][], look: Look, seg = 20): void {
    const runs: [number, number][][] = [[profile[0]!]], px = this.random(0, 3), pz = this.random(0, 3);
    for (let i = 1; i < profile.length; i++) {
      runs[runs.length - 1]!.push(profile[i]!);
      const a = profile[i - 1]!, b = profile[i]!, c = profile[i + 1];
      if (!c) continue;
      const t1 = Math.atan2(b[1] - a[1], b[0] - a[0]), t2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
      const turn = Math.abs(Math.atan2(Math.sin(t2 - t1), Math.cos(t2 - t1)));
      if (turn > 0.7) runs.push([b]);
    }
    for (const run of runs) {
      if (run.length < 2) continue;
      const lengths = [0];
      for (let i = 1; i < run.length; i++) lengths.push(lengths[i - 1]! + Math.hypot(run[i]![0] - run[i - 1]![0], run[i]![1] - run[i - 1]![1]));
      const total = lengths[lengths.length - 1]! || 1, radius = Math.max(...run.map((q) => q[0]));
      const normals = run.map((_, i) => {
        const a = run[Math.max(0, i - 1)]!, b = run[Math.min(run.length - 1, i + 1)]!;
        const dr = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dr, dy) || 1;
        return [dy / l, -dr / l] as const;
      });
      // Flat tops take straight grain, sides wrap around.
      const level = Math.abs(run[run.length - 1]![1] - run[0]![1]) < total * 0.3;
      this.patch(linear(seg), lengths.map((l) => l / total), radius * Math.PI * 2, total, look, (u, v, o) => {
        let i = lengths.findIndex((l) => Math.abs(l / total - v) < 1e-6);
        if (i < 0) i = 0;
        const [r, py] = run[i]!, [nr, ny] = normals[i]!, a = u * Math.PI * 2;
        o.x = x + Math.cos(a) * r; o.y = y + py; o.z = z + Math.sin(a) * r;
        o.nx = Math.cos(a) * nr; o.ny = ny; o.nz = Math.sin(a) * nr;
        if (level) { o.s = o.x + px; o.t = o.z + pz; } else { o.s = u * radius * Math.PI * 2; o.t = v * total; }
      });
    }
  }

  /** An upright cylinder or cone with a closed top. */
  cyl(x: number, y: number, z: number, r: number, h: number, look: Look, top = r, seg = 18): void {
    const b = Math.min(0.008, top / 3, h / 3);
    this.lathe(x, y, z, [[r, 0], [top, h - b], [top - b, h], [0, h]], look, seg);
  }

  ball(x: number, y: number, z: number, rx: number, ry: number, rz: number, look: Look, seg = 14): void {
    this.patch(linear(seg), linear(Math.max(5, seg >> 1)), rx * 5, ry * 3, look, (u, v, o) => {
      const a = u * Math.PI * 2, b = (v - 0.5) * Math.PI, c = Math.cos(b);
      const nx = Math.cos(a) * c, ny = Math.sin(b), nz = Math.sin(a) * c;
      o.x = x + nx * rx; o.y = y + ny * ry; o.z = z + nz * rz;
      const l = Math.hypot(nx / rx, ny / ry, nz / rz);
      o.nx = nx / rx / l; o.ny = ny / ry / l; o.nz = nz / rz / l;
      o.s = u * rx * 6; o.t = v * ry * 3;
    });
  }

  /** A cushion lying flat, centred, `h` thick in the middle. */
  pillow(x: number, y: number, z: number, w: number, h: number, d: number, look: Look): void {
    const lines = [0, 0.06, 0.16, 0.32, 0.5, 0.68, 0.84, 0.94, 1];
    const puff = (u: number, v: number): number => {
      const a = 1 - Math.pow(Math.abs(2 * u - 1), 3.2), b = 1 - Math.pow(Math.abs(2 * v - 1), 3.2);
      return Math.pow(Math.max(0, a * b), 0.55);
    };
    for (const side of [1, -1]) {
      this.patch(lines, lines, w, d, look, (u, v, o) => {
        const e = 0.01, k = h / 2;
        const pinch = 1 - 0.07 * (1 - Math.pow(Math.abs(2 * v - 1), 2)), pinch2 = 1 - 0.07 * (1 - Math.pow(Math.abs(2 * u - 1), 2));
        o.x = x + (u - 0.5) * w * pinch; o.z = z + (v - 0.5) * d * pinch2; o.y = y + h / 2 + side * k * puff(u, v);
        const du = (puff(Math.min(1, u + e), v) - puff(Math.max(0, u - e), v)) * k / (2 * e * w);
        const dv = (puff(u, Math.min(1, v + e)) - puff(u, Math.max(0, v - e))) * k / (2 * e * d);
        const l = Math.hypot(du, 1, dv);
        o.nx = -du / l; o.ny = side / l; o.nz = -dv / l;
        o.s = u * w; o.t = v * d;
      });
    }
  }

  /** A round bar following points. */
  tube(points: [number, number, number][], r: number, look: Look, seg = 7, taper = 1): void {
    const p = points.map((q) => new Vector3(...q));
    const lengths = [0];
    for (let i = 1; i < p.length; i++) lengths.push(lengths[i - 1]! + p[i]!.distanceTo(p[i - 1]!));
    const total = lengths[lengths.length - 1]! || 1;
    const frames: [Vector3, Vector3][] = [];
    let side = new Vector3();
    p.forEach((_, i) => {
      const t = p[Math.min(p.length - 1, i + 1)]!.clone().sub(p[Math.max(0, i - 1)]!).normalize();
      if (i === 0) side = Math.abs(t.y) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
      side.addScaledVector(t, -side.dot(t)).normalize();
      frames.push([side.clone(), t.clone().cross(side)]);
    });
    this.patch(linear(seg), lengths.map((l) => l / total), r * 6.3, total, look, (u, v, o) => {
      let i = lengths.findIndex((l) => Math.abs(l / total - v) < 1e-6);
      if (i < 0) i = 0;
      const a = u * Math.PI * 2, [e, f] = frames[i]!, q = p[i]!, rr = r * (1 + (taper - 1) * v);
      o.nx = e.x * Math.cos(a) + f.x * Math.sin(a); o.ny = e.y * Math.cos(a) + f.y * Math.sin(a); o.nz = e.z * Math.cos(a) + f.z * Math.sin(a);
      o.x = q.x + o.nx * rr; o.y = q.y + o.ny * rr; o.z = q.z + o.nz * rr;
      o.s = v * total; o.t = u * r * 6.3;
    });
  }

  /** A flat picture. Local x is right, local y is up, facing +z. `part` picks a cell of the texture. */
  picture(x: number, y: number, z: number, w: number, h: number, look: Look, part: [number, number, number, number] = [0, 0, 1, 1], density = 40): void {
    const k = TILE[look.tex ?? Tex.plain]! / (look.scale ?? 1);
    this.patch([0, 1], [0, 1], w, h, look, (u, v, o) => {
      o.x = x + (u - 0.5) * w; o.y = y + (v - 0.5) * h; o.z = z; o.nx = 0; o.ny = 0; o.nz = 1;
      o.s = (part[0] + u * part[2]) * k; o.t = (part[1] + (1 - v) * part[3]) * k;
    }, density);
  }

  /** A flat floor piece. `turn` rotates the pattern, `fit` stretches one texture across it. */
  floor(x0: number, z0: number, x1: number, z1: number, y: number, look: Look, opt: { turn?: number; fit?: boolean; density?: number } = {}): number {
    const w = x1 - x0, d = z1 - z0, c = Math.cos(opt.turn ?? 0), s = Math.sin(opt.turn ?? 0);
    const k = TILE[look.tex ?? Tex.plain]! / (look.scale ?? 1);
    return this.patch(linear(4), linear(4), w, d, look, (u, v, o) => {
      const px = x0 + u * w, pz = z0 + v * d;
      o.x = px; o.y = y; o.z = pz; o.nx = 0; o.ny = 1; o.nz = 0;
      if (opt.fit) { o.s = u * k; o.t = v * k; } else { o.s = px * c - pz * s; o.t = px * s + pz * c; }
    }, opt.density ?? 48);
  }

  /** A disc lying flat, textured edge to edge. */
  disc(x: number, y: number, z: number, r: number, look: Look, seg = 40): void {
    const k = TILE[look.tex ?? Tex.plain]! / (look.scale ?? 1);
    this.patch(linear(seg), [0, 0.5, 1], r * 6.28, r, look, (u, v, o) => {
      const a = u * Math.PI * 2;
      o.x = x + Math.cos(a) * r * v; o.y = y; o.z = z + Math.sin(a) * r * v; o.nx = 0; o.ny = 1; o.nz = 0;
      o.s = (0.5 + Math.cos(a) * v * 0.5) * k; o.t = (0.5 + Math.sin(a) * v * 0.5) * k;
    });
  }

  /** One leaf, seen from both sides, shaded with a soft outward normal. */
  leaf(x: number, y: number, z: number, dir: Vector3, up: Vector3, length: number, width: number, look: Look, droop = 0): void {
    const side = dir.clone().cross(up).normalize(), start = this.soup.size;
    const list = this.casts ? this.soup.solid : this.soup.soft, before = list.length;
    this.patch([0, 0.5, 1], [0, 0.3, 0.7, 1], width, length, look, (u, v, o) => {
      const half = width * Math.sin(Math.PI * Math.min(1, 0.06 + v * 0.94)) * 0.5, k = (u - 0.5) * 2;
      const fold = Math.abs(k) * width * 0.12, fall = -droop * v * v * length;
      o.x = x + dir.x * v * length + side.x * k * half + up.x * fold;
      o.y = y + dir.y * v * length + side.y * k * half + up.y * fold + fall;
      o.z = z + dir.z * v * length + side.z * k * half + up.z * fold;
      const nx = up.x + side.x * k * -0.35, ny = up.y + side.y * k * -0.35, nz = up.z + side.z * k * -0.35;
      const l = Math.hypot(nx, ny, nz) || 1;
      o.nx = nx / l; o.ny = ny / l; o.nz = nz / l; o.s = v * length; o.t = u * width;
    }, 24);
    if (start < this.soup.size) for (let i = before, n = list.length; i < n; i += 3) list.push(list[i]!, list[i + 2]!, list[i + 1]!);
  }

  /** A pane in the current transform, from corner to corner, between two directions. */
  pane(corners: [number, number, number][], normal: [number, number, number], tint = 0): void {
    const g = this.glass, first = g.position.length / 3, p = new Vector3(), n = new Vector3(...normal).transformDirection(this.matrix);
    corners.forEach((c, i) => {
      p.set(...c).applyMatrix4(this.matrix);
      g.position.push(p.x, p.y, p.z); g.normal.push(n.x, n.y, n.z); g.cut.push(this.cut, this.threshold);
      g.tint.push(tint, i === 1 || i === 2 ? 1 : 0, i > 1 ? 1 : 0);
    });
    g.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }

  /** Something that only blocks lamplight: the part of a wall above the section cut. */
  ghost(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void {
    const c = (i: number): [number, number, number] => [i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0];
    for (const [a, b, d, e] of [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]] as const) {
      this.ghosts.push(...c(a), ...c(b), ...c(d), ...c(a), ...c(d), ...c(e));
    }
  }

  /** Packs the light atlas and hands back finished geometry. */
  finish(size: number): BufferGeometry {
    const s = this.soup;
    const sorted = [...this.charts];
    let scale = 1.25;
    for (;;) {
      const width = (c: Chart): number => Math.max(1, Math.ceil(c.w * c.density * scale));
      const height = (c: Chart): number => Math.max(1, Math.ceil(c.h * c.density * scale));
      sorted.sort((a, b) => height(b) - height(a));
      let x = 0, y = 0, row = 0, fits = true;
      for (const c of sorted) {
        const w = Math.min(size, width(c)), h = height(c);
        if (x + w > size) { x = 0; y += row; row = 0; }
        if (y + h > size) { fits = false; break; }
        c.x = x; c.y = y; x += w; row = Math.max(row, h);
      }
      if (fits) break;
      scale *= 0.94;
    }
    const look = new Float32Array(s.size * 2), bake = new Float32Array(s.size * 2);
    for (const c of this.charts) {
      const w = Math.min(size, Math.max(1, Math.ceil(c.w * c.density * scale))), h = Math.max(1, Math.ceil(c.h * c.density * scale));
      for (let i = c.first; i < c.first + c.count; i++) {
        const u = s.chart[i * 2]!, v = s.chart[i * 2 + 1]!;
        look[i * 2] = (c.x + 0.5 + u * (w - 1)) / size; look[i * 2 + 1] = (c.y + 0.5 + v * (h - 1)) / size;
        bake[i * 2] = (c.x + u * w) / size; bake[i * 2 + 1] = (c.y + v * h) / size;
      }
    }
    this.look = look;
    const g = new BufferGeometry();
    const put = (name: string, data: number[] | Float32Array, n: number): void => { g.setAttribute(name, new BufferAttribute(data instanceof Float32Array ? data : new Float32Array(data), n)); };
    put('position', s.position, 3); put('normal', s.normal, 3); put('uv', s.uv, 2); put('aColor', s.color, 3);
    put('aMat', s.mat, 4); put('aRoom', s.room, 1); put('aCut', s.cut, 2); put('aSlide', s.slide, 1);
    put('aLook', look, 2); put('aBake', bake, 2);
    g.setIndex(new BufferAttribute(concat(s.solid, s.soft, s.ground), 1));
    g.userData = { solid: s.solid.length, soft: s.soft.length, ground: s.ground.length };
    return g;
  }

  private look = new Float32Array();
  /** Atlas position of the first and last vertex of a patch, for things that slide across it. */
  chartSpan(chart: number): [number, number, number, number] {
    const c = this.charts[chart]!, a = c.first * 2, b = (c.first + c.count - 1) * 2;
    return [this.look[a]!, this.look[a + 1]!, this.look[b]!, this.look[b + 1]!];
  }
}

function concat(...lists: number[][]): Uint32Array {
  const out = new Uint32Array(lists.reduce((n, l) => n + l.length, 0));
  let at = 0;
  for (const l of lists) { out.set(l, at); at += l.length; }
  return out;
}
