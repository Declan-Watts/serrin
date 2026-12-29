import { Color } from 'three';
import type { State } from '../types';
import { ANCHORS, buildHouse, EXTENT, FLOORS, ROOMS, STUDIO } from './house';
import { Kit } from './kit';
import { TEXTURE_SIZE, type TextureSheet } from './textures';

interface Point { x: number; z: number }
export interface PlanRoom {
  id: string; x0: number; z0: number; x1: number; z1: number;
  outline?: readonly Point[]; anchor?: Point; name?: string;
}

function contains(r: PlanRoom, x: number, z: number): boolean {
  if (x < r.x0 || x > r.x1 || z < r.z0 || z > r.z1) return false;
  const points = r.outline;
  if (!points) return true;
  let inside = false, a = points[points.length - 1]!;
  for (const b of points) {
    if ((a.z > z) !== (b.z > z) && x < a.x + (b.x - a.x) * (z - a.z) / (b.z - a.z)) inside = !inside;
    a = b;
  }
  return inside;
}

function floorArea(r: PlanRoom): number {
  if (!r.outline) return (r.x1 - r.x0) * (r.z1 - r.z0);
  let sum = 0, a = r.outline[r.outline.length - 1]!;
  for (const b of r.outline) { sum += a.x * b.z - b.x * a.z; a = b; }
  return Math.abs(sum) / 2;
}

/** When the middle falls outside a concave room, try the spans between successive corners. */
function centre(r: PlanRoom): Point {
  if (r.anchor && contains(r, r.anchor.x, r.anchor.z)) return r.anchor;
  let best = { x: (r.x0 + r.x1) / 2, z: (r.z0 + r.z1) / 2 };
  if (!r.outline || contains(r, best.x, best.z)) return best;
  const rows = [...new Set(r.outline.map((p) => p.z))].sort((a, b) => a - b);
  let score = 0;
  for (let i = 1; i < rows.length; i++) {
    const z = (rows[i - 1]! + rows[i]!) / 2, xs: number[] = [];
    let a = r.outline[r.outline.length - 1]!;
    for (const b of r.outline) {
      if ((a.z > z) !== (b.z > z)) xs.push(a.x + (b.x - a.x) * (z - a.z) / (b.z - a.z));
      a = b;
    }
    xs.sort((a, b) => a - b);
    for (let j = 1; j < xs.length; j += 2) {
      const area = (xs[j]! - xs[j - 1]!) * (rows[i]! - rows[i - 1]!);
      if (area > score) { score = area; best = { x: (xs[j]! + xs[j - 1]!) / 2, z }; }
    }
  }
  return best;
}

/** Test the horizontal label against each wall in screen axes, including re-entrant corners. */
function fits(points: readonly Point[], at: Point, w: number, h: number, c: number, s: number): boolean {
  const last = points[points.length - 1]!;
  let x = (last.x - at.x) * c - (last.z - at.z) * s, y = (last.x - at.x) * s + (last.z - at.z) * c;
  for (const p of points) {
    const u = (p.x - at.x) * c - (p.z - at.z) * s, v = (p.x - at.x) * s + (p.z - at.z) * c;
    if (Math.min(x, u) <= w && Math.max(x, u) >= -w && Math.min(y, v) <= h && Math.max(y, v) >= -h &&
        Math.abs(x * v - y * u) <= w * Math.abs(v - y) + h * Math.abs(u - x)) return false;
    x = u; y = v;
  }
  return true;
}

/**
 * The floor plan used when there is no 3D. The built-in house is drawn from above by a small
 * software renderer, once, with a height map for the shadows. Rooms are then lit with 2D canvas.
 */
export class FloorPlan {
  readonly canvas = document.createElement('canvas');
  private readonly rooms: PlanRoom[]; private art: HTMLCanvasElement | null = null;
  private readonly traced: boolean;
  private readonly labelWidths = new Map<string, number>();
  private readonly lit = new Set<string>();
  private state: State | null = null; private width = 1; private height = 1; private left = 0; private ratio = 1;
  private size = 1; private x = 0; private y = 0; private turned = 0; private over: string | null = null;
  private readonly area: { x0: number; z0: number; x1: number; z1: number };

  constructor(private readonly own: PlanRoom[] | null, state: State, sheet: TextureSheet | null) {
    this.traced = !!own?.some((r) => r.outline?.length);
    this.rooms = this.traced ? own!.map((r) => ({ ...r, anchor: centre(r) })).sort((a, b) => floorArea(a) - floorArea(b)) : own ?? [];
    if (own?.length) { const a = { x0: Math.min(...own.map((r) => r.x0)), z0: Math.min(...own.map((r) => r.z0)), x1: Math.max(...own.map((r) => r.x1)), z1: Math.max(...own.map((r) => r.z1)) }, m = Math.max(a.x1 - a.x0, a.z1 - a.z0) * 0.04; this.area = { x0: a.x0 - m, z0: a.z0 - m, x1: a.x1 + m, z1: a.z1 + m }; }
    else { this.area = { x0: EXTENT.x0, z0: EXTENT.z0, x1: EXTENT.x1, z1: EXTENT.z1 }; if (sheet) this.art = paint(sheet); }
    this.apply(state);
  }

  apply(state: State): void {
    this.state = state;
    if (this.traced) {
      this.lit.clear();
      for (const room of state.rooms) if (room.light) this.lit.add(room.id);
    }
    if (!this.own) { this.rooms.length = 0; for (const [at, x0, z0, x1, z1] of FLOORS) { const r = state.rooms.find((q) => q.mesh === ROOMS[at] || q.id === ROOMS[at]); if (r) this.rooms.push({ id: r.id, x0, z0, x1, z1 }); } }
    this.draw();
  }
  hover(id: string | null): void { if (id !== this.over) { this.over = id; this.draw(); } }
  /** Call when the font has arrived. */
  relabel(): void { this.labelWidths.clear(); this.draw(); }
  /** `left` is the width of whatever stands over the left edge, which the rooms keep clear of until they are moved. */
  resize(w: number, h: number, left = 0): void { this.left = left; this.width = Math.max(1, w); this.height = Math.max(1, h); this.ratio = Math.min(2, devicePixelRatio || 1); this.canvas.width = Math.round(this.width * this.ratio); this.canvas.height = Math.round(this.height * this.ratio); this.draw(); }
  fit(): void { this.size = 1; this.x = this.y = 0; this.turned = 0; this.draw(); }
  zoom(k: number, px = this.middle, py = this.height / 2): void { const next = Math.min(5, Math.max(0.6, this.size * k)), f = next / this.size; this.x = (this.x - (px - this.middle)) * f + px - this.middle; this.y = (this.y - (py - this.height / 2)) * f + py - this.height / 2; this.size = next; this.bound(); this.draw(); }
  slide(dx: number, dy: number): void { this.x += dx; this.y += dy; this.bound(); this.draw(); }
  /** Two fingers. The floor under their middle stays under it. */
  pinch(factor: number, radians: number, from: { x: number; y: number }, to: { x: number; y: number }): void {
    const old = this.view(), a = from.x - this.middle - this.x, b = from.y - this.height / 2 - this.y, x = (a * old.c + b * old.s) / old.k + old.cx, z = (b * old.c - a * old.s) / old.k + old.cz;
    this.size = Math.min(5, Math.max(0.6, this.size * factor)); this.turned += radians;
    const now = this.project(x, z); this.x += to.x - now.x; this.y += to.y - now.y; this.bound(); this.draw();
  }
  rotate(radians: number): void { this.turned += radians; this.draw(); }
  private get middle(): number { return (this.width + this.left) / 2; }
  private bound(): void { const m = this.size * 0.45; this.x = Math.max(-this.width * m, Math.min(this.width * m, this.x)); this.y = Math.max(-this.height * m, Math.min(this.height * m, this.y)); }

  private view(): { k: number; cx: number; cz: number; c: number; s: number } {
    const a = this.area, w = a.x1 - a.x0, h = a.z1 - a.z0, c = Math.cos(this.turned), s = Math.sin(this.turned);
    const k = Math.min((this.width - this.left) * 0.94 / (Math.abs(c) * w + Math.abs(s) * h), this.height * 0.94 / (Math.abs(s) * w + Math.abs(c) * h)) * this.size; return { k, cx: (a.x0 + a.x1) / 2, cz: (a.z0 + a.z1) / 2, c, s };
  }
  project(x: number, z: number): { x: number; y: number } { const v = this.view(), a = (x - v.cx) * v.k, b = (z - v.cz) * v.k; return { x: this.middle + this.x + a * v.c - b * v.s, y: this.height / 2 + this.y + a * v.s + b * v.c }; }
  place(x: number, z: number): { x: number; y: number } { return this.project(x, z); }
  roomAt(px: number, py: number): string | null { const v = this.view(), a = px - this.middle - this.x, b = py - this.height / 2 - this.y, x = (a * v.c + b * v.s) / v.k + v.cx, z = (b * v.c - a * v.s) / v.k + v.cz; return this.rooms.find((r) => contains(r, x, z))?.id ?? null; }
  anchor(id: string): { x: number; y: number } | null {
    const r = this.rooms.find((q) => q.id === id); if (!r) return null;
    if (r.anchor) return this.place(r.anchor.x, r.anchor.z);
    const at = this.own ? -1 : ROOMS.findIndex((m) => m === id || m === this.state?.rooms.find((q) => q.id === id)?.mesh); return at >= 0 ? this.project(ANCHORS[at]![0], ANCHORS[at]![2] + (at === STUDIO ? 0.4 : 0)) : this.project((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2);
  }

  private drawRooms(g: CanvasRenderingContext2D, night: boolean, k: number, c: number, s: number): void {
    g.lineJoin = 'round'; g.lineWidth = 2.5 / k;
    g.font = '600 12px "DM Sans", system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    // Draw the smallest rooms last, in the same order a tap would find them.
    for (let i = this.rooms.length - 1; i >= 0; i--) {
      const r = this.rooms[i]!, on = this.lit.has(r.id), over = r.id === this.over;
      g.beginPath();
      if (r.outline) {
        for (const p of r.outline) g.lineTo(p.x, p.z);
        g.closePath();
      } else g.rect(r.x0, r.z0, r.x1 - r.x0, r.z1 - r.z0);
      g.fillStyle = on ? (night ? '#f0bc79' : '#ffdda2') : (night ? '#1f2223' : '#fffffd');
      g.fill();
      g.strokeStyle = over ? (night ? '#86dfc8' : '#0b7a6c') : (night ? '#737b78' : '#848c88');
      g.stroke();
      if (!r.name || !r.outline || !r.anchor) continue;
      let width = this.labelWidths.get(r.name);
      if (width === undefined) { width = g.measureText(r.name).width; this.labelWidths.set(r.name, width); }
      if (!fits(r.outline, r.anchor, (width / 2 + 6) / k, 11 / k, c, s)) continue;
      g.save(); g.translate(r.anchor.x, r.anchor.z); g.transform(c / k, -s / k, s / k, c / k, 0, 0);
      g.fillStyle = on ? '#493118' : (night ? '#b9c0bd' : '#5a615e');
      g.fillText(r.name, 0, 0); g.restore();
    }
  }

  draw(): void {
    const g = this.canvas.getContext('2d'), s = this.state; if (!g || !s) return;
    const v = this.view(), a = this.area; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const q = v.k * this.ratio; g.setTransform(q * v.c, q * v.s, -q * v.s, q * v.c, (this.middle + this.x) * this.ratio, (this.height / 2 + this.y) * this.ratio); g.translate(-v.cx, -v.cz);
    if (this.traced) { this.drawRooms(g, s.night, v.k, v.c, v.s); return; }
    if (this.art) { g.imageSmoothingQuality = 'high'; g.drawImage(this.art, a.x0, a.z0, a.x1 - a.x0, a.z1 - a.z0); } else { g.fillStyle = '#2a2e48'; g.beginPath(); g.roundRect(a.x0, a.z0, a.x1 - a.x0, a.z1 - a.z0, (a.x1 - a.x0) * 0.02); g.fill(); }
    g.globalCompositeOperation = 'source-atop';
    if (this.art) { g.fillStyle = s.night ? 'rgba(16,20,58,.7)' : 'rgba(16,20,58,.06)'; g.fillRect(a.x0, a.z0, a.x1 - a.x0, a.z1 - a.z0); }
    for (const r of this.rooms) {
      const room = s.rooms.find((n) => n.id === r.id), level = room?.light ? 0.25 + 0.75 * (room.brightness / 100) : 0, w = r.x1 - r.x0, h = r.z1 - r.z0;
      g.save(); g.beginPath(); g.rect(r.x0, r.z0, w, h); g.clip();
      if (!this.art) { g.fillStyle = room?.light ? '#f0c98d' : '#4a4f70'; g.fillRect(r.x0, r.z0, w, h); }
      if (level > 0 && this.art) {
        // Lit rooms get the bright drawing back, warmed from the middle outwards.
        const main = this.rooms.find((q) => q.id === r.id)!, x = (main.x0 + main.x1) / 2, z = (main.z0 + main.z1) / 2, glow = g.createRadialGradient(x, z, 0, x, z, Math.hypot(main.x1 - main.x0, main.z1 - main.z0) * 0.62);
        g.globalAlpha = s.night ? 0.25 + 0.75 * level : 0.5 * level; g.drawImage(this.art, a.x0, a.z0, a.x1 - a.x0, a.z1 - a.z0);
        g.globalCompositeOperation = s.night ? 'multiply' : 'soft-light'; glow.addColorStop(0, s.night ? '#ffeccb' : '#ffe2a6'); glow.addColorStop(1, s.night ? '#c98f68' : '#f0b070'); g.fillStyle = glow; g.fillRect(r.x0, r.z0, w, h); g.globalAlpha = 1;
      }
      if (this.over === r.id) { g.globalCompositeOperation = 'source-atop'; g.fillStyle = 'rgba(255,244,223,.1)'; g.fillRect(r.x0, r.z0, w, h); }
      if (!this.art) { g.globalCompositeOperation = 'source-over'; g.strokeStyle = '#fff4df'; g.lineWidth = 2.5 / v.k; g.strokeRect(r.x0, r.z0, w, h); }
      g.restore();
    }
    g.globalCompositeOperation = 'source-over';
  }
}

/** Renders the house from straight above on the CPU: colour, height, then shadow and shade. */
function paint(sheet: TextureSheet): HTMLCanvasElement {
  const kit = new Kit(); buildHouse(kit); const g = kit.finish(2048);
  const at = (n: string): ArrayLike<number> => g.getAttribute(n).array, pos = at('position'), nor = at('normal'), col = at('aColor'), uv = at('uv'), mat = at('aMat'), cut = at('aCut'), index = g.index!.array, end = g.userData.solid as number;
  const W = 1280, scale = W / (EXTENT.x1 - EXTENT.x0), H = Math.round((EXTENT.z1 - EXTENT.z0) * scale), high = new Float32Array(W * H).fill(-9), rgb = new Float32Array(W * H * 3), slope = new Float32Array(W * H), S = TEXTURE_SIZE, lin = new Float32Array(256), c = new Color();
  for (let i = 0; i < 256; i++) lin[i] = c.setRGB(i / 255, 0, 0, 'srgb').r;
  for (let t = 0; t < end; t += 3) {
    const a = index[t]!, b = index[t + 1]!, d = index[t + 2]!; const ny = (nor[a * 3 + 1]! + nor[b * 3 + 1]! + nor[d * 3 + 1]!) / 3; if (ny < 0.05) continue;
    const wall = cut[a * 2]! > 0; if (wall && cut[a * 2 + 1]! > 0.95) continue;
    const x = [a, b, d].map((i) => (pos[i * 3]! - EXTENT.x0) * scale), z = [a, b, d].map((i) => (pos[i * 3 + 2]! - EXTENT.z0) * scale), area = (x[1]! - x[0]!) * (z[2]! - z[0]!) - (x[2]! - x[0]!) * (z[1]! - z[0]!); if (Math.abs(area) < 1e-7) continue;
    const layer = mat[a * 4]! * S * S * 4;
    for (let py = Math.max(0, Math.ceil(Math.min(...z) - 0.5)); py <= Math.min(H - 1, Math.floor(Math.max(...z) - 0.5)); py++) for (let px = Math.max(0, Math.ceil(Math.min(...x) - 0.5)); px <= Math.min(W - 1, Math.floor(Math.max(...x) - 0.5)); px++) {
      const u = ((px + 0.5 - x[0]!) * (z[2]! - z[0]!) - (x[2]! - x[0]!) * (py + 0.5 - z[0]!)) / area, v = ((x[1]! - x[0]!) * (py + 0.5 - z[0]!) - (px + 0.5 - x[0]!) * (z[1]! - z[0]!)) / area, w = 1 - u - v; if (u < -1e-4 || v < -1e-4 || w < -1e-4) continue;
      let y = w * pos[a * 3 + 1]! + u * pos[b * 3 + 1]! + v * pos[d * 3 + 1]!; if (wall) { if (cut[a * 2 + 1]! < 0 && y > 0.95) continue; y = Math.min(y, 0.95); }
      const p = py * W + px; if (y <= high[p]!) continue; high[p] = y; slope[p] = ny;
      const s = w * uv[a * 2]! + u * uv[b * 2]! + v * uv[d * 2]!, r = w * uv[a * 2 + 1]! + u * uv[b * 2 + 1]! + v * uv[d * 2 + 1]!, q = layer + (Math.min(S - 1, Math.floor((r - Math.floor(r)) * S)) * S + Math.min(S - 1, Math.floor((s - Math.floor(s)) * S))) * 4;
      for (let k = 0; k < 3; k++) rgb[p * 3 + k] = col[a * 3 + k]! * lin[sheet.data[q + k]!]!;
    }
  }
  const image = new ImageData(W, H), ring = Array.from({ length: 10 }, (_, i) => [Math.cos(i * 2.4) * (3 + i * 2.6), Math.sin(i * 2.4) * (3 + i * 2.6), (3 + i * 2.6) / scale] as const);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x, h = high[p]!; if (h < -5) continue;
    let sun = 1, open = 0;
    for (let i = 1; i < 22; i++) { const d = i * i * 0.18 + i, sx = Math.round(x - d * 0.84), sy = Math.round(y + d * 0.54); if (sx < 0 || sy >= H) break; const over = high[sy * W + sx]! - h - d / scale * 0.95; if (over > 0.01) sun = Math.min(sun, 1 - Math.min(1, over * 9)); }
    for (const [ox, oy, d] of ring) { const sx = Math.min(W - 1, Math.max(0, Math.round(x + ox))), sy = Math.min(H - 1, Math.max(0, Math.round(y + oy))); open += Math.min(1, Math.max(0, (high[sy * W + sx]! - h) / d)); }
    const ao = 1 - open / ring.length, n = 0.55 + 0.45 * slope[p]!;
    for (let k = 0; k < 3; k++) { const light = (([0.5, 0.52, 0.6][k]!) * ao + ([0.62, 0.5, 0.36][k]!) * sun) * n; image.data[p * 4 + k] = 255 * Math.pow(Math.min(1, rgb[p * 3 + k]! * light), 1 / 2.2); }
    image.data[p * 4 + 3] = 255;
  }
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H; canvas.getContext('2d')?.putImageData(image, 0, 0); g.dispose(); return canvas;
}
