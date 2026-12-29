import { Matrix4, PerspectiveCamera, Ray, Vector2, Vector3 } from 'three';
import { ease, type View } from './view';

interface Point { x: number; y: number }
const FOV = 21, UP = Math.PI / 2;
export interface Insets { top: number; right: number; bottom: number; left: number }
/** The clear area the home is fitted to, placed within the whole canvas. Everything is in CSS pixels. */
export interface Frame { x: number; y: number; width: number; height: number; canvasWidth: number; canvasHeight: number }

/** An isometric-feeling long lens that circles the house. */
export class Rig {
  readonly camera = new PerspectiveCamera(FOV, 1, 1, 400);
  private az = 0; private el = 0.7; private size = 1;
  private goalAz = 0; private goalEl = 0.7; private goalSize = 1;
  private readonly pan = new Vector3(); private readonly goalPan = new Vector3();
  private readonly shift = new Vector2(); private readonly goalShift = new Vector2(); private dist = 40; private goalDist = 40;
  private before: { az: number; el: number } | null = null;
  private width = 1; private height = 1; private canvasWidth = 1; private canvasHeight = 1;
  private touched = false; private refit = false;
  /** Set by two fingers, which leave the lens where they put it. Turning it further by hand keeps that size until the home is fitted again. */
  private loose = false;
  /** What `tick` last reported. Gestures move the lens between ticks, so comparing with it a moment ago would miss them. */
  private seen: readonly number[] = [];
  insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private readonly right = new Vector3(); private readonly up = new Vector3(); private readonly back = new Vector3();

  constructor(private view: View) { this.home(); this.jump(); }

  get top(): boolean { return this.before !== null; }

  use(view: View): void { this.view = view; this.home(); this.frame(); this.jump(); }

  /**
   * Fits the home to the clear area, then carries the same picture on to the edges of the canvas.
   * The lens stays centred on the clear area, so the home looks the same however large the canvas is.
   */
  resize({ x, y, width, height, canvasWidth, canvasHeight }: Frame): void {
    this.width = Math.max(1, width); this.height = Math.max(1, height); this.canvasWidth = Math.max(1, canvasWidth); this.canvasHeight = Math.max(1, canvasHeight);
    const w = this.canvasWidth, h = this.canvasHeight;
    // The field of view belongs to the whole canvas, because views size thin lines from it.
    this.camera.fov = Math.atan(Math.tan(FOV * Math.PI / 360) * h / this.height) * 360 / Math.PI;
    this.camera.setViewOffset(w, h, w / 2 - x - this.width / 2, h / 2 - y - this.height / 2, w, h);
    if (!this.touched && !this.top) this.home();
    this.frame(); this.shift.copy(this.goalShift); this.dist = this.goalDist;
    if (!this.touched) { this.az = this.goalAz; this.el = this.goalEl; }
  }

  /** The resting angle. Tall screens look along the house, so it fills them. */
  private home(): void { const tall = this.width / this.height < 0.9; this.goalAz = this.nearest(this.view.home?.az ?? (tall ? 1.22 : 0.66)); this.goalEl = this.view.home?.el ?? (tall ? 0.94 : 0.76); }
  private nearest(a: number): number { return a + Math.round((this.az - a) / (2 * Math.PI)) * 2 * Math.PI; }

  fit(): void { this.touched = false; this.goalSize = 1; this.goalPan.set(0, 0, 0); if (this.before) this.goalAz = this.nearest(0); else this.home(); this.frame(); }
  rotate(radians: number): void { this.touched = true; this.goalAz += radians; this.frame(); }
  /**
   * Two fingers, by how much they spread and turned since the last event and where their middle went.
   * The floor under the middle stays under it, as on a map, and nothing is left to ease afterwards.
   */
  pinch(factor: number, radians: number, from: Point, to: Point): void {
    this.touched = this.loose = true; this.refit = false;
    // The fingers take hold of what is on screen. Anything still on its way somewhere else stops here.
    this.goalAz = this.az; this.goalSize = this.size; this.goalDist = this.dist; this.goalPan.copy(this.pan); this.goalShift.copy(this.shift);  if (!this.before) this.goalEl = this.el;
    this.follow(from, to, () => {
      // A floor plan is only right from straight above, so a tilt towards it is finished at once.
      this.el = this.goalEl;
      const k = Math.min(5, Math.max(0.6, this.goalSize * factor)) / this.goalSize; this.goalSize *= k; this.size *= k;
      this.az += radians; this.goalAz += radians;
    });
  }
  /** Changes the lens, then moves it so the floor that was at `from` is at `to`. */
  private follow(from: Point, to: Point, change?: () => void): void {
    const held = this.ground(from.x, from.y); change?.(); this.place();
    const now = held && this.ground(to.x, to.y); if (!now) return;
    const was = this.goalPan.clone(); this.goalPan.add(held).sub(now); this.bound();
    this.pan.add(this.goalPan).sub(was); this.place();
  }
  orbit(dx: number, dy: number): void {
    this.touched = true;
    if (this.before) { this.slide({ x: this.canvasWidth / 2, y: this.canvasHeight / 2 }, { x: this.canvasWidth / 2 + dx, y: this.canvasHeight / 2 + dy }); return; }
    // Turn by the same amount as the goal. Snapping to it would skip the rest of a turn that is still easing.
    const el = Math.min(1.42, Math.max(0.36, this.goalEl + dy * 0.005));
    this.az -= dx * 0.0062; this.el = Math.min(UP, Math.max(0.36, this.el + el - this.goalEl)); this.goalAz -= dx * 0.0062; this.goalEl = el; this.refit = !this.loose;
  }
  zoom(factor: number, x?: number, y?: number): void {
    const next = Math.min(5, Math.max(0.6, this.goalSize * factor)), k = next / this.goalSize; if (k === 1) return;
    this.touched = true;
    if (x !== undefined && y !== undefined) { const g = this.ground(x, y); if (g) { const c = this.view.centre.clone().add(this.goalPan); this.goalPan.addScaledVector(g.sub(c).setY(0), 1 - 1 / k); this.bound(); } }
    this.goalSize = next;
  }
  slide(from: Point, to: Point): void { this.touched = true; this.follow(from, to); }
  private bound(): void { const r = this.goalDist * 0.24; if (this.goalPan.length() > r) this.goalPan.setLength(r); }

  plan(on: boolean): void {
    if (on === this.top) return;
    if (on) { this.before = { az: this.goalAz, el: this.goalEl }; this.goalEl = UP; this.goalAz = this.nearest(0); } else { this.goalEl = this.before!.el; this.goalAz = this.nearest(this.before!.az); this.before = null; }
    this.goalPan.set(0, 0, 0); this.goalSize = 1; this.frame();
  }

  private basis(az: number, el: number): void {
    this.back.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)); this.right.set(Math.cos(az), 0, -Math.sin(az)); this.up.crossVectors(this.back, this.right);
  }

  /** Finds the distance and offset that put the whole outline inside the frame. `now` moves by the same amount at once, for a lens under a finger. */
  private frame(now = false): void {
    this.refit = this.loose = false; const was = this.goalDist, { x: wasX, y: wasY } = this.goalShift;
    this.basis(this.goalAz, this.goalEl);
    const i = this.insets, w = this.width, h = this.height, pad = Math.min(w, h) * 0.035, ty = Math.tan(FOV * Math.PI / 360), tx = ty * w / h;
    const left = -1 + 2 * (i.left + pad) / w, right = 1 - 2 * (i.right + pad) / w, low = -1 + 2 * (i.bottom + pad) / h, high = 1 - 2 * (i.top + pad) / h;
    const p = this.view.outline.map((q) => { const d = q.clone().sub(this.view.centre); return [d.dot(this.right), d.dot(this.up), d.dot(this.back)] as const; });
    let dist = 40, ox = 0, oy = 0;
    for (let n = 0; n < 14; n++) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const [x, y, z] of p) { const s = 1 / Math.max(1, dist - z); const u = (x - ox) * s / tx, v = (y - oy) * s / ty; x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
      const k = Math.max((x1 - x0) / Math.max(0.1, right - left), (y1 - y0) / Math.max(0.1, high - low));
      ox += ((x0 + x1) / 2 - (left + right) / 2 * k) * dist * tx * 0.9; oy += ((y0 + y1) / 2 - (low + high) / 2 * k) * dist * ty * 0.9; dist *= 1 + (k - 1) * 0.95;
    }
    this.goalDist = dist; this.goalShift.set(ox, oy);
    if (now) { this.dist += dist - was; this.shift.x += ox - wasX; this.shift.y += oy - wasY; }
  }

  /** Eases towards the goal. Returns true if the picture has moved since the last call, by itself or by a gesture. */
  tick(dt: number, still: boolean): boolean {
    if (this.refit) this.frame(true);
    if (still) this.jump();
    const r = 9;
    const next = [ease(this.az, this.goalAz, dt, r), ease(this.el, this.goalEl, dt, r), ease(this.size, this.goalSize, dt, 11), ease(this.dist, this.goalDist, dt, r), ease(this.shift.x, this.goalShift.x, dt, r), ease(this.shift.y, this.goalShift.y, dt, r), ease(this.pan.x, this.goalPan.x, dt, 11), ease(this.pan.z, this.goalPan.z, dt, 11)] as const;
    const moving = next.some((v, i) => v !== this.seen[i]); this.seen = next;
    [this.az, this.el, this.size, this.dist, this.shift.x, this.shift.y, this.pan.x, this.pan.z] = next; this.place(); return moving;
  }
  jump(): void { this.az = this.goalAz; this.el = this.goalEl; this.size = this.goalSize; this.dist = this.goalDist; this.shift.copy(this.goalShift); this.pan.copy(this.goalPan); this.place(); }

  private readonly m = new Matrix4();
  private place(): void {
    this.basis(this.az, this.el); const c = this.camera, z = 1 / this.size;
    c.position.copy(this.view.centre).add(this.pan).addScaledVector(this.right, this.shift.x * z).addScaledVector(this.up, this.shift.y * z).addScaledVector(this.back, this.dist * z);
    c.quaternion.setFromRotationMatrix(this.m.makeBasis(this.right, this.up, this.back)); c.near = Math.max(0.05, this.dist * z * 0.25); c.far = this.dist * z + this.dist * 2; c.updateProjectionMatrix(); c.updateMatrixWorld();
  }

  /** Takes a point on the canvas, as `project` returns one. */
  ray(x: number, y: number): Ray {
    const near = new Vector3(2 * x / this.canvasWidth - 1, 1 - 2 * y / this.canvasHeight, 0.5).unproject(this.camera); return new Ray(this.camera.position.clone(), near.sub(this.camera.position).normalize());
  }
  private ground(x: number, y: number): Vector3 | null { const r = this.ray(x, y), t = -r.origin.y / r.direction.y; return t > 0 && Number.isFinite(t) ? r.at(t, new Vector3()) : null; }
  project(p: Vector3): Vector2 { const q = p.clone().project(this.camera); return new Vector2((q.x + 1) / 2 * this.canvasWidth, (1 - q.y) / 2 * this.canvasHeight); }
}
