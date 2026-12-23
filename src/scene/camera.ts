import { Matrix4, PerspectiveCamera, Ray, Vector2, Vector3 } from 'three';
import { ease, type View } from './view';

const FOV = 21, UP = Math.PI / 2;
export interface Insets { top: number; right: number; bottom: number; left: number }

/** An isometric-feeling long lens that circles the house. */
export class Rig {
  readonly camera = new PerspectiveCamera(FOV, 1, 1, 400);
  private az = 0; private el = 0.7; private size = 1;
  private goalAz = 0; private goalEl = 0.7; private goalSize = 1;
  private readonly pan = new Vector3(); private readonly goalPan = new Vector3();
  private readonly shift = new Vector2(); private readonly goalShift = new Vector2(); private dist = 40; private goalDist = 40;
  private before: { az: number; el: number } | null = null;
  private width = 1; private height = 1;
  private touched = false;
  insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private readonly right = new Vector3(); private readonly up = new Vector3(); private readonly back = new Vector3();

  constructor(private view: View) { this.home(); this.jump(); }

  get top(): boolean { return this.before !== null; }

  use(view: View): void { this.view = view; this.home(); this.frame(); this.jump(); }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width); this.height = Math.max(1, height); this.camera.aspect = this.width / this.height; this.camera.updateProjectionMatrix();
    if (!this.touched && !this.top) this.home();
    this.frame(); this.shift.copy(this.goalShift); this.dist = this.goalDist;
    if (!this.touched) { this.az = this.goalAz; this.el = this.goalEl; }
  }

  /** The resting angle. Tall screens look along the house, so it fills them. */
  private home(): void { const tall = this.width / this.height < 0.9; this.goalAz = this.nearest(tall ? 1.22 : 0.66); this.goalEl = tall ? 0.94 : 0.76; }
  private nearest(a: number): number { return a + Math.round((this.az - a) / (2 * Math.PI)) * 2 * Math.PI; }

  fit(): void { this.touched = false; this.goalSize = 1; this.goalPan.set(0, 0, 0); if (this.before) this.goalAz = this.nearest(0); else this.home(); this.frame(); }
  rotate(radians: number): void { this.touched = true; this.goalAz += radians; this.frame(); }
  orbit(dx: number, dy: number): void {
    this.touched = true;
    if (this.before) { this.slide(dx, dy); return; }
    this.goalAz -= dx * 0.0062; this.goalEl = Math.min(1.42, Math.max(0.36, this.goalEl + dy * 0.005)); this.az = this.goalAz; this.el = this.goalEl; this.frame();
  }
  zoom(factor: number, x?: number, y?: number): void {
    const next = Math.min(5, Math.max(0.6, this.goalSize * factor)), k = next / this.goalSize; if (k === 1) return;
    this.touched = true;
    if (x !== undefined && y !== undefined) { const g = this.ground(x, y); if (g) { const c = this.view.centre.clone().add(this.goalPan); this.goalPan.addScaledVector(g.sub(c).setY(0), 1 - 1 / k); this.bound(); } }
    this.goalSize = next;
  }
  slide(dx: number, dy: number): void {
    this.touched = true; this.basis(this.goalAz, this.goalEl);
    const k = (2 * this.goalDist / this.goalSize * Math.tan(FOV * Math.PI / 360)) / this.height, f = new Vector3(Math.sin(this.goalAz), 0, Math.cos(this.goalAz));
    this.goalPan.addScaledVector(this.right, -dx * k).addScaledVector(f, -dy * k / Math.max(0.35, Math.sin(this.goalEl))); this.bound(); this.pan.copy(this.goalPan);
  }
  private bound(): void { const r = this.goalDist * 0.24; if (this.goalPan.length() > r) this.goalPan.setLength(r); }

  plan(on: boolean): void {
    if (on === this.top) return;
    if (on) { this.before = { az: this.goalAz, el: this.goalEl }; this.goalEl = UP; this.goalAz = this.nearest(0); } else { this.goalEl = this.before!.el; this.goalAz = this.nearest(this.before!.az); this.before = null; }
    this.goalPan.set(0, 0, 0); this.goalSize = 1; this.frame();
  }

  private basis(az: number, el: number): void {
    this.back.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)); this.right.set(Math.cos(az), 0, -Math.sin(az)); this.up.crossVectors(this.back, this.right);
  }

  /** Finds the distance and offset that put the whole outline inside the frame. */
  private frame(): void {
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
  }

  /** Eases towards the goal. Returns true while moving. */
  tick(dt: number, still: boolean): boolean {
    if (still) this.jump();
    const r = 9;
    const next = [ease(this.az, this.goalAz, dt, r), ease(this.el, this.goalEl, dt, r), ease(this.size, this.goalSize, dt, 11), ease(this.dist, this.goalDist, dt, r), ease(this.shift.x, this.goalShift.x, dt, r), ease(this.shift.y, this.goalShift.y, dt, r), ease(this.pan.x, this.goalPan.x, dt, 11), ease(this.pan.z, this.goalPan.z, dt, 11)] as const;
    const was = [this.az, this.el, this.size, this.dist, this.shift.x, this.shift.y, this.pan.x, this.pan.z]; const moving = next.some((v, i) => v !== was[i]);
    [this.az, this.el, this.size, this.dist, this.shift.x, this.shift.y, this.pan.x, this.pan.z] = next; this.place(); return moving;
  }
  jump(): void { this.az = this.goalAz; this.el = this.goalEl; this.size = this.goalSize; this.dist = this.goalDist; this.shift.copy(this.goalShift); this.pan.copy(this.goalPan); this.place(); }

  private readonly m = new Matrix4();
  private place(): void {
    this.basis(this.az, this.el); const c = this.camera, z = 1 / this.size;
    c.position.copy(this.view.centre).add(this.pan).addScaledVector(this.right, this.shift.x * z).addScaledVector(this.up, this.shift.y * z).addScaledVector(this.back, this.dist * z);
    c.quaternion.setFromRotationMatrix(this.m.makeBasis(this.right, this.up, this.back)); c.near = Math.max(0.05, this.dist * z * 0.25); c.far = this.dist * z + this.dist * 2; c.updateProjectionMatrix(); c.updateMatrixWorld();
  }

  ray(x: number, y: number): Ray {
    const near = new Vector3(2 * x / this.width - 1, 1 - 2 * y / this.height, 0.5).unproject(this.camera); return new Ray(this.camera.position.clone(), near.sub(this.camera.position).normalize());
  }
  private ground(x: number, y: number): Vector3 | null { const r = this.ray(x, y), t = -r.origin.y / r.direction.y; return t > 0 && Number.isFinite(t) ? r.at(t, new Vector3()) : null; }
  project(p: Vector3): Vector2 { const q = p.clone().project(this.camera); return new Vector2((q.x + 1) / 2 * this.width, (1 - q.y) / 2 * this.height); }
}
