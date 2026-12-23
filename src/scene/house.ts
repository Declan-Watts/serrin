import { Vector3 } from 'three';
import { Glow, Kit, type BoxOptions, type Look } from './kit';
import { Tex } from './textures';

/**
 * The house. Metres, x runs east, z runs south, y is up. The plan is made up for Serrin and is
 * not based on any real home.
 *
 *        west                                   east
 *   z -4.9  ┌ kitchen ──────┬ bath ─┬ bedroom ───┐
 *           │               ├───────┤            │
 *   z -0.4  ├───   ─────────┘ hall  └────────────┤
 *           │ living                │ studio     │
 *   z  3.2  │                       ├────────────┘
 *   z  4.9  └───────────────────────┘ deck
 */
export const ROOMS = ['living', 'kitchen', 'bedroom', 'studio', 'bath'] as const;
export const LIVING = 0, KITCHEN = 1, BEDROOM = 2, STUDIO = 3, BATH = 4, OUTSIDE = 5;
export const WALL = 2.6, PARTITION = 0.95;
const TH = 0.2, GHOST = 0.004;
const A = -6.6, B = -1.2, C = 1.6, D = 6.6, E = 0.9, Z1 = -4.9, ZB = -1.55, Z2 = -0.4, Z3 = 3.2, Z4 = 4.9;

/** Where each room's label floats. */
export const ANCHORS: readonly [number, number, number][] = [[-3.5, 0.9, 2.4], [-3.7, 1.1, -2.6], [4.1, 0.9, -2.3], [3.9, 0.9, 1.5], [0.2, 0.9, -3.0]];
/** Floor areas, x0 z0 x1 z1, used to tell which room a bare spot belongs to. */
export const FLOORS: readonly [number, number, number, number, number][] = [
  [LIVING, A, Z2, E, Z4], [LIVING, B, ZB, C, Z2], [KITCHEN, A, Z1, B, Z2], [BEDROOM, C, Z1, D, Z2], [STUDIO, E, Z2, D, Z3], [BATH, B, Z1, C, ZB],
];
export const TV = { x: -4.7, y: 1.02, z: -0.14, w: 1.5, h: 0.84 };
export const BLINDS = { window: { dir: 3, z0: 0.95, z1: 4.15, y0: 0.36, y1: 2.32 }, slats: 30 };
export const EXTENT = { x0: -8.1, x1: 7.9, z0: -6.1, z1: 6.3, y0: -0.62 };

const wood = (color: number, extra: Partial<Look> = {}): Look => ({ color, tex: Tex.grain, rough: 0.5, ...extra });
const cloth = (color: number, tex: number = Tex.weave): Look => ({ color, tex, rough: 0.95 });
const paint = (color: number, rough = 0.6): Look => ({ color, tex: Tex.plain, rough });
const OAK = wood(0xd9a066), ASH = wood(0xe9cda3), WALNUT = wood(0x8a5433), SMOKED = wood(0x6b4430);
const BRASS: Look = { color: 0xd9a04e, rough: 0.28, metal: 1 }, INK = paint(0x23263a, 0.45), STEEL: Look = { color: 0xc9ccd4, rough: 0.25, metal: 1 };
const CREAM = paint(0xf6ecdc), PORCELAIN = paint(0xfbf8f2, 0.15), PLASTER = paint(0xf4e6d2, 0.95), STONE: Look = { color: 0xf5efe6, tex: Tex.marble, rough: 0.2 };
const CAP = wood(0xf1dcb8, { rough: 0.7 }), CLAD: Look = { color: 0xb87a4b, tex: Tex.cladding, rough: 0.85 };
const PINK = 0xf2799c, YELLOW = 0xffc93c, RUST = 0xd2603f, TEAL = 0x2f7378, SAGE = 0x8fa588, NAVY = 0x2c3d66, BLUSH = 0xefb7a6, OCHRE = 0xe0a03c;
const BOOKS = [RUST, 0xf2e3c8, TEAL, OCHRE, NAVY, PINK, 0x7b4a58, SAGE, 0xe8d3b0, 0x33364a];
const glow = (color: number): Look => ({ color, rough: 0.9, glow: Glow.lamp });

interface Opening { s0: number; s1: number; y0: number; y1: number; bars?: number; rail?: number; door?: boolean }

export function buildHouse(k: Kit): { livingFloor: number } {
  shell(k);
  const livingFloor = floors(k);
  living(k); kitchen(k); bedroom(k); studio(k); bath(k); garden(k);
  return { livingFloor };
}

// ---------------------------------------------------------------- structure

type Place = (s: number, y: number, o: number) => [number, number, number];
const place = (dir: number, line: number): Place => dir === 0 ? (s, y, o) => [s, y, line - o] : dir === 2 ? (s, y, o) => [s, y, line + o]
  : dir === 1 ? (s, y, o) => [line + o, y, s] : (s, y, o) => [line - o, y, s];
const OUT: readonly [number, number, number][] = [[0, 0, -1], [1, 0, 0], [0, 0, 1], [-1, 0, 0]];

function along(k: Kit, dir: number, line: number, s0: number, s1: number, y0: number, y1: number, o0: number, o1: number, look: Look, opt: BoxOptions = {}): void {
  const p = place(dir, line), a = p(s0, y0, o0), b = p(s1, y1, o1);
  k.box((a[0] + b[0]) / 2, y0, (a[2] + b[2]) / 2, Math.abs(b[0] - a[0]), y1 - y0, Math.abs(b[2] - a[2]), look, opt);
}

function outerWall(k: Kit, dir: number, line: number, from: number, to: number, room: number, inner: Look, openings: Opening[], ends: [number, number] = [0, 0], dado?: { look: Look; h: number }): void {
  const p = place(dir, line), n = OUT[dir]!;
  k.room = room; k.cut = dir + 1;
  const rows = (len: number): number[] => { const c = Math.max(1, Math.ceil(len / 1.2)); return Array.from({ length: c + 1 }, (_, i) => i / c); };
  const face = (s0: number, s1: number, y0: number, y1: number, o: number, sign: number, look: Look): void => {
    k.patch(rows(s1 - s0), rows(y1 - y0), s1 - s0, y1 - y0, look, (u, v, q) => {
      const s = s0 + (s1 - s0) * u, y = y0 + (y1 - y0) * v; [q.x, q.y, q.z] = p(s, y, o);
      q.nx = n[0] * sign; q.ny = 0; q.nz = n[2] * sign;
      if (look.tex === Tex.cladding) { q.s = y; q.t = s; } else { q.s = s; q.t = y; }
    }, 36);
  };
  const flat = (s0: number, s1: number, y: number, up: number, threshold: number): void => {
    k.threshold = threshold;
    k.patch([0, 1], [0, 1], s1 - s0, TH, CAP, (u, v, q) => { [q.x, q.y, q.z] = p(s0 + (s1 - s0) * u, y, TH * v); q.nx = 0; q.ny = up; q.nz = 0; q.s = s0 + (s1 - s0) * u; q.t = v * TH; }, 36);
    k.threshold = -1;
  };
  const jamb = (s: number, sign: number, y0: number, y1: number): void => {
    const t = dir % 2 ? [0, 0, sign] : [sign, 0, 0];
    k.patch([0, 1], [0, 1], TH, y1 - y0, CAP, (u, v, q) => { [q.x, q.y, q.z] = p(s, y0 + (y1 - y0) * v, TH * u); q.nx = t[0]!; q.ny = 0; q.nz = t[2]!; q.s = y0 + (y1 - y0) * v; q.t = u * TH; }, 36);
  };
  const block = (s0: number, s1: number, y0: number, y1: number): void => {
    if (s1 - s0 < 0.01) return;
    if (dado && y0 < dado.h) { const m = Math.min(y1, dado.h); face(s0, s1, y0, m, 0, -1, dado.look); if (y1 > m) face(s0, s1, m, y1, 0, -1, inner); } else face(s0, s1, y0, y1, 0, -1, inner);
    face(s0, s1, y0, y1, TH, 1, CLAD);
    flat(s0, s1, y1, 1, y0 > 0 ? y0 : 0);
    if (y0 > 0) flat(s0, s1, y0, -1, -1);
    if (y0 === 0 && y1 > 0.12 && !dado) along(k, dir, line, s0, s1, 0, 0.1, -0.018, 0, CREAM, { bevel: 0.005 });
  };
  let s = from - ends[0];
  if (ends[0]) jamb(s, -1, 0, WALL);
  if (ends[1]) jamb(to + ends[1], 1, 0, WALL);
  for (const o of openings) {
    block(s, o.s0, 0, WALL); jamb(o.s0, 1, o.y0, o.y1); jamb(o.s1, -1, o.y0, o.y1);
    if (o.y0 > 0) block(o.s0, o.s1, 0, o.y0);
    block(o.s0, o.s1, o.y1, WALL);
    s = o.s1;
    if (!o.door) frame(k, dir, line, o);
  }
  block(s, to + ends[1], 0, WALL);
  k.cut = 0;
}

function frame(k: Kit, dir: number, line: number, o: Opening): void {
  const t = 0.05, q0 = 0.07, q1 = 0.13, look = wood(0xa9693d), p = place(dir, line), n = OUT[dir]!;
  const bar = (s0: number, s1: number, y0: number, y1: number): void => along(k, dir, line, s0, s1, y0, y1, q0, q1, look, { bevel: 0.008, under: true });
  bar(o.s0, o.s1, o.y0, o.y0 + t); bar(o.s0, o.s1, o.y1 - t, o.y1);
  const bars = o.bars ?? 1;
  for (let i = 0; i <= bars; i++) { const s = o.s0 + (o.s1 - o.s0 - t) * (i / bars); bar(s, s + t, o.y0 + t, o.y1 - t); }
  if (o.rail) bar(o.s0 + t, o.s1 - t, o.rail, o.rail + t * 0.8);
  if (o.y0 > 0.1) along(k, dir, line, o.s0 - 0.04, o.s1 + 0.04, o.y0 - 0.035, o.y0, -0.07, 0.05, ASH, { bevel: 0.008, under: true });
  for (let i = 0; i < bars; i++) {
    const a = o.s0 + (o.s1 - o.s0) * (i / bars), b = o.s0 + (o.s1 - o.s0) * ((i + 1) / bars);
    k.pane([p(a, o.y0, 0.1), p(b, o.y0, 0.1), p(b, o.y1, 0.1), p(a, o.y1, 0.1)], n);
  }
}

/**
 * A wall between rooms, always shown cut low with a timber cap. Full height as far as lamplight is
 * concerned. One side can be left out, so a long face stays in one piece while the other is split.
 */
function partition(k: Kit, axis: 'x' | 'z', line: number, from: number, to: number, neg: [number, Look] | null, pos: [number, Look] | null, h = PARTITION): void {
  const t = 0.06, len = to - from, mid = (from + to) / 2;
  const put = (o: number, y: number, thick: number, high: number, long: number, look: Look, opt: BoxOptions): void =>
    axis === 'x' ? k.box(mid, y, line + o, long, high, thick, look, opt) : k.box(line + o, y, mid, thick, high, long, look, opt);
  for (const [side, face] of [[-1, neg], [1, pos]] as const) {
    if (!face) continue;
    k.room = face[0];
    const inside = side < 0 ? (axis === 'x' ? 'Z' : 'X') : (axis === 'x' ? 'z' : 'x');
    put(side * t / 2, 0, t, h, len, face[1], { bevel: 0, skip: `yY${inside}` });
    put(side * (t + 0.008), 0, 0.016, 0.1, len, CREAM, { bevel: 0.004 });
  }
  if (!pos) return;
  put(0, h - 0.004, (t + 0.012) * 2, 0.037, len + 0.024, CAP, { bevel: 0.006, under: true, grain: axis });
  if (axis === 'x') k.ghost(from, to, h, WALL, line - GHOST, line + GHOST); else k.ghost(line - GHOST, line + GHOST, h, WALL, from, to);
}
const lintel = (k: Kit, axis: 'x' | 'z', line: number, a: number, b: number): void => axis === 'x' ? k.ghost(a, b, 2.1, WALL, line - GHOST, line + GHOST) : k.ghost(line - GHOST, line + GHOST, 2.1, WALL, a, b);

const LIVING_WALL = paint(0xf7e3c8, 0.95), KITCHEN_WALL = paint(0xf6ead6, 0.95), BED_WALL = paint(0xd98e7e, 0.95), BED_SOFT = paint(0xf0cdbd, 0.95), STUDIO_WALL = paint(0x35537a, 0.95), BATH_WALL = paint(0xe4ede2, 0.95);
const BATH_TILE: Look = { color: 0x4fa09c, tex: Tex.zellige, rough: 0.16 };

function shell(k: Kit): void {
  // North, seen in full from the front.
  outerWall(k, 0, Z1, A, B, KITCHEN, KITCHEN_WALL, [{ s0: -3.05, s1: -1.65, y0: 1.12, y1: 2.2, bars: 2 }], [TH, 0]);
  outerWall(k, 0, Z1, B, C, BATH, BATH_WALL, [{ s0: 0.35, s1: 1.15, y0: 1.55, y1: 2.2, bars: 1 }], [0, 0], { look: BATH_TILE, h: 1.35 });
  outerWall(k, 0, Z1, C, D, BEDROOM, BED_WALL, [], [0, TH]);
  // East.
  outerWall(k, 1, D, Z1, Z2, BEDROOM, BED_SOFT, [{ s0: -3.6, s1: -1.3, y0: 0.4, y1: 2.25, bars: 3 }], [0, 0]);
  outerWall(k, 1, D, Z2, Z3, STUDIO, STUDIO_WALL, [{ s0: 0.4, s1: 2.6, y0: 0.4, y1: 2.25, bars: 3 }], [0, 0]);
  outerWall(k, 1, E, Z3, Z4, LIVING, LIVING_WALL, [{ s0: 3.55, s1: 4.5, y0: 0, y1: 2.15, door: true }], [0, 0]);
  // South.
  outerWall(k, 2, Z4, A, E, LIVING, LIVING_WALL, [{ s0: -3.4, s1: -0.3, y0: 0, y1: 2.3, bars: 3 }], [TH, TH]);
  outerWall(k, 2, Z3, E + TH, D, STUDIO, STUDIO_WALL, [{ s0: 2.1, s1: 5.4, y0: 0, y1: 2.3, bars: 4 }], [0, TH]);
  // West, where the evening sun comes in.
  outerWall(k, 3, A, Z1, Z2, KITCHEN, KITCHEN_WALL, [{ s0: -2.9, s1: -1.2, y0: 0.95, y1: 2.25, bars: 2 }], [0, 0]);
  outerWall(k, 3, A, Z2, Z4, LIVING, LIVING_WALL, [{ s0: 0.95, s1: 4.15, y0: 0.34, y1: 2.34, bars: 4 }], [0, 0]);

  partition(k, 'x', Z2, A, -3.55, [KITCHEN, KITCHEN_WALL], [LIVING, LIVING_WALL]); lintel(k, 'x', Z2, -3.55, -1.85);
  partition(k, 'x', Z2, -1.85, B, [KITCHEN, KITCHEN_WALL], [LIVING, LIVING_WALL]);
  partition(k, 'z', B, Z1, ZB, [KITCHEN, KITCHEN_WALL], [BATH, BATH_TILE]);
  partition(k, 'z', B, ZB, Z2 + 0.06, [KITCHEN, KITCHEN_WALL], [LIVING, LIVING_WALL]);
  partition(k, 'x', ZB, B + 0.06, 0.15, [BATH, BATH_TILE], [LIVING, LIVING_WALL]); lintel(k, 'x', ZB, 0.15, 0.95);
  partition(k, 'x', ZB, 0.95, C - 0.06, [BATH, BATH_TILE], [LIVING, LIVING_WALL]);
  partition(k, 'z', C, Z1, -1.4, [BATH, BATH_TILE], [BEDROOM, BED_SOFT]); lintel(k, 'z', C, -1.4, -0.55);
  partition(k, 'x', Z2, E - 0.06, D, null, [STUDIO, STUDIO_WALL]);
  partition(k, 'x', Z2, C, D, [BEDROOM, BED_SOFT], null);
  partition(k, 'x', Z2, E - 0.06, C, [LIVING, LIVING_WALL], null);
  partition(k, 'z', E, Z2, -0.1, [LIVING, LIVING_WALL], [STUDIO, STUDIO_WALL]); lintel(k, 'z', E, -0.1, 0.8);
  partition(k, 'z', E, 0.8, Z3, [LIVING, LIVING_WALL], [STUDIO, STUDIO_WALL]);
  // Doors, standing open.
  door(k, BATH, 0.18, ZB - 0.05, 1.75, 0.76, 0x4fa09c);
  door(k, BEDROOM, C + 0.05, -1.36, -0.35, 0.82, 0xe7a08d);
  door(k, LIVING, E - 0.02, 3.6, Math.PI / 2 + 1.95, 0.86, YELLOW, 2.05, 2);
}

/** A door leaf hung at x, z and swung by `turn`. Cut at partition height unless a wall direction is given. */
function door(k: Kit, room: number, x: number, z: number, turn: number, w: number, color: number, h = PARTITION, dir = 0): void {
  k.room = room; k.cut = dir;
  k.at(x, 0.01, z, turn, () => {
    k.box(w / 2, 0, 0, w, h, 0.045, paint(color, 0.45), { bevel: 0.008 });
    k.box(w * 0.5, 0.14, 0, w * 0.68, h * 0.72, 0.056, paint(color, 0.45), { bevel: 0.01 });
    k.ball(w - 0.08, h > 1.2 ? 1 : 0.86, 0.05, 0.022, 0.022, 0.022, BRASS, 8);
  });
  k.cut = 0;
}

function floors(k: Kit): number {
  const herring: Look = { color: 0xeab87c, tex: Tex.herringbone, rough: 0.34 };
  k.room = LIVING;
  const main = k.floor(A, Z2, E, Z4, 0, herring, { turn: Math.PI / 4 });
  k.floor(B, ZB, C, Z2, 0, herring, { turn: Math.PI / 4 });
  k.room = KITCHEN; k.floor(A, Z1, B, Z2, 0, { color: 0xfbf3e6, tex: Tex.terrazzo, rough: 0.2 });
  k.room = BEDROOM; k.floor(C, Z1, D, Z2, 0, { color: 0xf0cfa2, tex: Tex.planks, rough: 0.42 }, { turn: Math.PI / 2 });
  k.room = STUDIO; k.floor(E, Z2, D, Z3, 0, { color: 0xb27a4f, tex: Tex.planks, rough: 0.36 });
  k.room = BATH; k.floor(B, Z1, C, ZB, 0, { color: 0xf3ddc6, tex: Tex.zellige, rough: 0.22, scale: 0.8 });
  // Timber thresholds, so the floors meet neatly.
  k.room = LIVING;
  k.box(-2.7, -0.01, Z2, 1.7, 0.022, 0.13, OAK, { bevel: 0.006 }); k.box(0.55, -0.01, ZB, 0.8, 0.022, 0.13, OAK, { bevel: 0.006 });
  k.box(C, -0.01, -0.98, 0.13, 0.022, 0.85, OAK, { bevel: 0.006 }); k.box(E, -0.01, 0.35, 0.13, 0.022, 0.9, OAK, { bevel: 0.006 });
  k.box(E + TH / 2, -0.01, 4.02, TH + 0.04, 0.022, 0.95, OAK, { bevel: 0.006 });
  return main;
}

// ---------------------------------------------------------------- pieces used in several rooms

function books(k: Kit, x: number, y: number, z: number, w: number, d = 0.17, high = 0.24): void {
  let at = x;
  while (at < x + w - 0.02) {
    const t = k.random(0.022, 0.05), h = high * k.random(0.72, 1);
    if (k.random() < 0.1) { at += t; continue; }
    k.box(at + t / 2, y, z + k.random(-0.012, 0.012), t - 0.003, h, d * k.random(0.85, 1), paint(BOOKS[Math.floor(k.random(0, BOOKS.length))]!, 0.7), { bevel: 0.004 });
    at += t;
  }
}
function pile(k: Kit, x: number, y: number, z: number, count: number, w = 0.26, d = 0.2): number {
  let top = y;
  for (let i = 0; i < count; i++) {
    const h = k.random(0.018, 0.04);
    k.at(x, top, z, k.random(-0.25, 0.25), () => k.box(0, 0, 0, w * k.random(0.8, 1), h, d * k.random(0.8, 1), paint(BOOKS[Math.floor(k.random(0, BOOKS.length))]!), { bevel: 0.004 }));
    top += h;
  }
  return top;
}
const vase = (k: Kit, x: number, y: number, z: number, s: number, color: number): void =>
  k.lathe(x, y, z, [[0.05 * s, 0], [0.1 * s, 0.05 * s], [0.115 * s, 0.13 * s], [0.08 * s, 0.22 * s], [0.04 * s, 0.27 * s], [0.05 * s, 0.31 * s], [0.035 * s, 0.3 * s], [0.03 * s, 0.2 * s]], paint(color, 0.35), 16);
const bowl = (k: Kit, x: number, y: number, z: number, r: number, color: number): void =>
  k.lathe(x, y, z, [[r * 0.4, 0], [r * 0.8, r * 0.22], [r, r * 0.55], [r * 0.94, r * 0.56], [r * 0.72, r * 0.27], [0, r * 0.12]], paint(color, 0.35), 18);
const cup = (k: Kit, x: number, y: number, z: number, color: number): void =>
  k.lathe(x, y, z, [[0.03, 0], [0.04, 0.02], [0.042, 0.08], [0.036, 0.08], [0.034, 0.025], [0, 0.02]], paint(color, 0.3), 12);

function pot(k: Kit, x: number, z: number, r: number, h: number, color: number, y = 0): void {
  k.lathe(x, y, z, [[r * 0.72, 0], [r * 0.8, 0.01], [r, h - 0.02], [r, h], [r * 0.9, h], [r * 0.88, h - 0.05]], paint(color, 0.7), 20);
  k.disc(x, y + h - 0.05, z, r * 0.89, { color: 0x4a3528, tex: Tex.moss, rough: 1 }, 16);
}
/** Big glossy leaves on bare stems. */
function fig(k: Kit, x: number, z: number, height: number, y = 0, count = 26, size = 0.3): void {
  const greens = [0x4f8052, 0x3f6e4a, 0x6a985c, 0x5b8a50];
  for (const [dx, dz, h] of [[0, 0, 1], [0.1, 0.06, 0.8], [-0.09, 0.05, 0.68]] as const) {
    const top = height * h, lean = dx * 1.6, lz = dz * 1.6;
    k.tube([[x + dx * 0.3, y, z + dz * 0.3], [x + dx * 0.7, y + top * 0.5, z + dz], [x + dx + lean, y + top, z + dz + lz]], 0.013, wood(0x7b5a3c), 6, 0.6);
    const n = Math.round(count * h / 2.4);
    for (let i = 0; i < n; i++) {
      const f = 0.32 + 0.68 * (i / Math.max(1, n - 1)), a = i * 2.4 + dx * 20, pitch = 0.15 + f * 0.75;
      const dir = new Vector3(Math.cos(a) * Math.cos(pitch), Math.sin(pitch), Math.sin(a) * Math.cos(pitch));
      const up = new Vector3(-Math.cos(a) * Math.sin(pitch), Math.cos(pitch), -Math.sin(a) * Math.sin(pitch));
      k.leaf(x + (dx + lean) * f, y + top * f, z + (dz + lz) * f, dir, up, size * k.random(0.8, 1.15), size * 0.62, { color: greens[i % 4]!, rough: 0.42 }, 0.45);
    }
  }
}
/** A grassy or ferny tuft. */
function tuft(k: Kit, x: number, y: number, z: number, r: number, h: number, count: number, colors: number[], width = 0.03, droop = 0.5): void {
  for (let i = 0; i < count; i++) {
    const a = i * 2.39996 + k.random(-0.3, 0.3), out = Math.sqrt((i + 0.5) / count), pitch = 1.45 - out * 0.85;
    const dir = new Vector3(Math.cos(a) * Math.cos(pitch), Math.sin(pitch), Math.sin(a) * Math.cos(pitch));
    const up = new Vector3(-Math.cos(a) * Math.sin(pitch), Math.cos(pitch), -Math.sin(a) * Math.sin(pitch));
    k.leaf(x + Math.cos(a) * r * out * 0.35, y, z + Math.sin(a) * r * out * 0.35, dir, up, h * k.random(0.7, 1.1), width, { color: colors[i % colors.length]!, rough: 0.7 }, droop);
  }
}
/** Cushion leaning back. */
const cushion = (k: Kit, x: number, y: number, z: number, turn: number, size: number, look: Look, lean = 1.15): void =>
  k.at(x, y + size * 0.42, z, turn, () => k.pillow(0, -0.07, 0, size, 0.15, size, look), lean);

function drumShade(k: Kit, x: number, y: number, z: number, r: number, h: number, color: number): void {
  k.casts = false;
  k.lathe(x, y, z, [[r, 0], [r * 0.82, h], [r * 0.8, h], [r * 0.97, 0]], glow(color), 24);
  k.casts = true;
}
function globe(k: Kit, x: number, y: number, z: number, r: number, color = 0xfff0d2): void {
  k.casts = false; k.ball(x, y, z, r, r, r, glow(color), 16); k.casts = true;
}
/** Invisible soft ceiling light, so a room that is on reads as on from any angle. */
const wash = (k: Kit, x: number, z: number, power: number): void => k.lamp(x, 2.35, z, power, 0.45, 0);

// ---------------------------------------------------------------- living

function living(k: Kit): void {
  k.room = LIVING;
  wash(k, -4.1, 2.2, 2.1); wash(k, -0.9, 1.6, 1.5); k.lamp(0.2, 2.3, -0.95, 0.5, 0.2, 0);
  // Rug first, everything else sits on it.
  k.box(-4.2, 0, 2.25, 3.3, 0.018, 2.5, cloth(0xf1e2cb, Tex.boucle), { bevel: 0.008 });
  k.floor(-5.83, 1.02, -2.57, 3.48, 0.0185, { color: 0xffffff, tex: Tex.rugLiving, rough: 1 }, { fit: true });

  // Corner sofa in rust linen, facing the room.
  const sofa = cloth(0xe07a55), deep = cloth(0xd46f4b);
  k.box(-5.92, 0.1, 2.55, 0.98, 0.24, 3.36, deep, { bevel: 0.04, steps: 2 });
  k.box(-4.5, 0.1, 3.86, 2.0, 0.24, 0.98, deep, { bevel: 0.04, steps: 2 });
  k.box(-6.33, 0.12, 2.6, 0.2, 0.66, 3.46, sofa, { bevel: 0.07, steps: 3 });
  k.box(-4.92, 0.12, 4.29, 2.84, 0.66, 0.2, sofa, { bevel: 0.07, steps: 3 });
  k.box(-5.92, 0.12, 0.93, 0.98, 0.46, 0.18, sofa, { bevel: 0.06, steps: 3 });
  k.box(-3.42, 0.12, 3.86, 0.18, 0.46, 1.02, sofa, { bevel: 0.06, steps: 3 });
  for (const z of [1.47, 2.4]) k.box(-5.82, 0.33, z, 0.82, 0.16, 0.92, sofa, { bevel: 0.055, steps: 3 });
  k.box(-5.82, 0.33, 3.38, 0.82, 0.16, 1.0, sofa, { bevel: 0.055, steps: 3 }); k.box(-4.86, 0.33, 3.76, 1.06, 0.16, 0.86, sofa, { bevel: 0.055, steps: 3 });
  k.box(-3.92, 0.33, 3.76, 0.8, 0.16, 0.86, sofa, { bevel: 0.055, steps: 3 });
  for (const [x, z] of [[-6.3, 1.0], [-5.5, 1.0], [-6.3, 4.2], [-3.5, 4.2], [-3.5, 3.45]] as const) k.cyl(x, 0, z, 0.025, 0.1, WALNUT, 0.03, 8);
  const cushions: [number, number, number, number, Look][] = [
    [-6.08, 1.3, Math.PI / 2, 0.5, cloth(YELLOW)], [-6.06, 1.78, Math.PI / 2 - 0.12, 0.44, cloth(0xf7ead4, Tex.boucle)], [-6.08, 2.75, Math.PI / 2, 0.48, cloth(TEAL)],
    [-6.02, 3.75, 2.35, 0.52, cloth(PINK)], [-5.2, 4.02, Math.PI, 0.48, cloth(0xf7ead4, Tex.boucle)], [-4.3, 4.04, Math.PI - 0.1, 0.46, cloth(NAVY)]];
  for (const [x, z, turn, size, look] of cushions) cushion(k, x, 0.47, z, turn, size, look, 1.2);
  // Knitted throw over the far arm.
  const knit = cloth(0xf4e3c3, Tex.knit);
  k.box(-5.92, 0.575, 0.93, 0.56, 0.025, 0.24, knit, { bevel: 0.012 }); k.box(-5.92, 0.2, 0.825, 0.56, 0.39, 0.025, knit, { bevel: 0.012 }); k.box(-5.88, 0.488, 1.2, 0.56, 0.022, 0.36, knit, { bevel: 0.01 });

  // Two round coffee tables.
  k.cyl(-4.35, 0.32, 2.3, 0.56, 0.045, OAK, 0.56, 36); k.cyl(-4.35, 0.02, 2.3, 0.3, 0.3, OAK, 0.2, 28);
  k.cyl(-3.55, 0.22, 2.78, 0.34, 0.04, STONE, 0.34, 28); k.cyl(-3.55, 0.02, 2.78, 0.12, 0.2, INK, 0.08, 18);
  pile(k, -4.55, 0.365, 2.18, 3, 0.3, 0.22); bowl(k, -4.15, 0.365, 2.12, 0.13, TEAL); cup(k, -4.18, 0.365, 2.55, 0xfdf6ea); vase(k, -3.55, 0.26, 2.82, 0.62, PINK);
  tuft(k, -3.55, 0.42, 2.82, 0.1, 0.3, 14, [0xe8c27a, 0xf0d9a0, 0xc98f58], 0.012, 0.3);

  // Television on a slatted oak console, against the kitchen wall.
  k.box(-4.7, 0.12, -0.1, 2.05, 0.4, 0.42, OAK, { bevel: 0.015 });
  for (let i = 0; i < 26; i++) k.box(-5.66 + i * 0.0768, 0.16, 0.118, 0.04, 0.32, 0.02, OAK, { bevel: 0.006, grain: 'y' });
  for (const x of [-5.55, -3.85]) for (const z of [-0.22, 0.02]) k.cyl(x, 0, z, 0.018, 0.12, INK, 0.018, 8);
  k.box(TV.x, 0.54, TV.z - 0.03, 0.5, 0.05, 0.2, INK, { bevel: 0.01 });
  k.box(TV.x, TV.y - TV.h / 2 - 0.02, TV.z - 0.035, TV.w + 0.04, TV.h + 0.04, 0.05, paint(0x14161f, 0.3), { bevel: 0.012, under: true });
  k.picture(TV.x, TV.y, TV.z - 0.008, TV.w, TV.h, { color: 0xffffff, tex: Tex.screen, rough: 0.12, glow: Glow.tv }, [0.01, 0.01, 0.98, 0.98]);
  // Record player and speaker.
  k.box(-3.42, 0, 0.0, 0.34, 0.62, 0.3, WALNUT, { bevel: 0.02 }); k.box(-3.42, 0.04, 0.152, 0.29, 0.54, 0.01, cloth(0xf0dfc4, Tex.boucle), { bevel: 0.004 });
  k.at(-3.42, 0.62, 0, 0, () => {
    k.box(0, 0, 0, 0.36, 0.06, 0.3, CREAM, { bevel: 0.012 }); k.cyl(-0.04, 0.06, 0, 0.125, 0.012, paint(0x1c1c24, 0.25), 0.125, 24); k.cyl(-0.04, 0.072, 0, 0.04, 0.003, paint(PINK), 0.04, 14);
    k.tube([[0.12, 0.08, -0.1], [0.11, 0.09, 0], [0.04, 0.085, 0.07]], 0.006, BRASS, 6); k.casts = false; k.ball(0.145, 0.066, 0.12, 0.012, 0.012, 0.012, { color: 0xffe14a, glow: Glow.playing }, 8); k.casts = true;
  });
  vase(k, -5.5, 0.52, -0.08, 0.8, 0xf3e4cc);
  // Corner lamp by the sofa.
  k.cyl(-6.2, 0, 0.3, 0.15, 0.025, BRASS, 0.15, 20); k.tube([[-6.2, 0.02, 0.3], [-6.2, 1.42, 0.3]], 0.012, BRASS); drumShade(k, -6.2, 1.36, 0.3, 0.24, 0.32, 0xffedcc); k.lamp(-6.2, 1.5, 0.3, 0.95, 0.09, 1.1);

  // Pink armchair with an arching lamp.
  k.at(-2.35, 0, 3.55, -2.45, () => {
    const pink = cloth(PINK, Tex.boucle);
    k.lathe(0, 0.08, 0, [[0.36, 0], [0.4, 0.05], [0.41, 0.24], [0.37, 0.31], [0.2, 0.34], [0, 0.345]], pink, 28);
    // Wrapping back.
    k.patch(Array.from({ length: 19 }, (_, i) => i / 18), Array.from({ length: 11 }, (_, i) => i / 10), 1.6, 1, pink, (u, v, o) => {
      const a = Math.PI * (0.98 + u * 1.04), c = v * Math.PI * 2, e = Math.sin(Math.min(1, Math.min(u, 1 - u) * 7) * Math.PI / 2), h = 0.2 + 0.17 * Math.sin(u * Math.PI);
      const r = 0.42 + Math.cos(c) * 0.085 * e, y = 0.14 + h + Math.sin(c) * h * (0.7 + 0.3 * e);
      o.x = Math.cos(a) * r; o.z = Math.sin(a) * r; o.y = y; const nr = Math.cos(c) * h, ny = Math.sin(c) * 0.085, l = Math.hypot(nr, ny) || 1;
      o.nx = Math.cos(a) * nr / l; o.nz = Math.sin(a) * nr / l; o.ny = ny / l; o.s = u * 1.6; o.t = v;
    });
    for (let i = 0; i < 4; i++) k.cyl(Math.cos(i * 1.57 + 0.78) * 0.28, 0, Math.sin(i * 1.57 + 0.78) * 0.28, 0.018, 0.1, OAK, 0.024, 8);
    cushion(k, 0, 0.42, -0.16, 0, 0.36, cloth(0xffe9c4), 1.1);
  });
  k.cyl(-1.5, 0, 4.3, 0.17, 0.05, STONE, 0.17, 24);
  k.tube([[-1.5, 0.04, 4.3], [-1.5, 1.1, 4.3], [-1.55, 1.55, 4.24], [-1.75, 1.82, 4.08], [-2.02, 1.86, 3.85], [-2.2, 1.76, 3.68]], 0.013, BRASS);
  k.lathe(-2.22, 1.56, 3.66, [[0.17, 0], [0.15, 0.1], [0.06, 0.18], [0, 0.2]], paint(YELLOW, 0.35), 24); globe(k, -2.22, 1.6, 3.66, 0.06); k.lamp(-2.22, 1.58, 3.66, 1.1, 0.06, 0.7);
  k.cyl(-1.72, 0.44, 3.55, 0.2, 0.025, WALNUT, 0.2, 24); k.tube([[-1.72, 0, 3.55], [-1.72, 0.44, 3.55]], 0.014, INK); k.cyl(-1.72, 0, 3.55, 0.13, 0.015, INK, 0.13, 18); cup(k, -1.68, 0.465, 3.5, YELLOW); pile(k, -1.78, 0.465, 3.62, 2, 0.2, 0.15);

  // Round dining table under a big dome.
  k.cyl(-0.9, 0.7, 1.35, 0.62, 0.045, WALNUT, 0.62, 40); k.lathe(-0.9, 0, 1.35, [[0.3, 0], [0.28, 0.03], [0.1, 0.12], [0.075, 0.4], [0.16, 0.7]], WALNUT, 24);
  for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2 + 0.55, r = i === 1 ? 0.9 : 0.8; k.at(-0.9 + Math.sin(a) * r, 0, 1.35 + Math.cos(a) * r, a, () => diningChair(k, [TEAL, OCHRE, RUST, 0xf3e4cc][i]!)); }
  bowl(k, -0.86, 0.745, 1.32, 0.17, 0xfdf6ea); for (const [dx, dz, c] of [[-0.04, 0, OCHRE], [0.05, 0.03, RUST], [0, -0.06, 0xf2c14e], [0.03, -0.02, 0x9fb55c]] as const) k.ball(-0.86 + dx, 0.82, 1.32 + dz, 0.042, 0.04, 0.042, paint(c, 0.4), 10);
  cup(k, -1.2, 0.745, 1.55, PINK); cup(k, -0.62, 0.745, 1.68, TEAL);
  k.lathe(-0.9, 1.62, 1.35, [[0.34, 0], [0.33, 0.05], [0.24, 0.19], [0.1, 0.27], [0.03, 0.3], [0, 0.3]], paint(0x2f7378, 0.35), 32); globe(k, -0.9, 1.68, 1.35, 0.085); k.lamp(-0.9, 1.66, 1.35, 1.35, 0.08, 0.9);
  k.tube([[-0.9, 1.9, 1.35], [-0.9, WALL, 1.35]], 0.006, INK, 5);

  // Low bookcase backing on to the studio.
  k.box(0.68, 0, 2.05, 0.3, 0.82, 2.1, OAK, { bevel: 0.012, grain: 'z' });
  for (let i = 0; i < 4; i++) for (const y of [0.07, 0.44]) { k.box(0.527, y, 1.27 + i * 0.52, 0.01, 0.33, 0.46, paint(0x5b3b28, 0.9), { bevel: 0 }); k.at(0.56, y, 1.06 + i * 0.52, -Math.PI / 2, () => books(k, 0, 0, 0, k.random(0.25, 0.42), 0.1, 0.27)); }
  vase(k, 0.68, 0.82, 1.25, 0.9, YELLOW); pile(k, 0.68, 0.82, 1.75, 4, 0.2, 0.26); k.cyl(0.68, 0.82, 2.72, 0.06, 0.03, WALNUT, 0.06, 16); k.tube([[0.68, 0.84, 2.72], [0.68, 1.02, 2.72]], 0.01, BRASS); globe(k, 0.68, 1.12, 2.72, 0.11); k.lamp(0.68, 1.12, 2.72, 0.5, 0.09, 0.7);
  tuft(k, 0.68, 1.07, 1.25, 0.16, 0.32, 12, [0x5b8a50, 0x79a565], 0.05, 0.5);

  pot(k, -3.05, 4.5, 0.2, 0.36, 0xf3e4cc); fig(k, -3.05, 4.5, 1.65, 0.3, 30, 0.33);
  // Art on the west wall and hall runner.
  k.cut = 4; framed(k, 3, A, 0.35, 1.62, 0.56, 0.74, 0); k.cut = 0;
  k.box(0.2, 0, -0.97, 2.3, 0.012, 0.66, cloth(0x35506b), { bevel: 0.005 }); for (const o of [-0.22, 0.22]) k.box(0.2, 0.012, -0.97 + o, 2.2, 0.002, 0.05, cloth(YELLOW), { bevel: 0 });
  
  k.lathe(-5.05, 0, 0.62, [[0.13, 0], [0.18, 0.12], [0.17, 0.26], [0.15, 0.26], [0.15, 0.08], [0, 0.06]], { color: 0xe6bf86, tex: Tex.cane, rough: 0.9 }, 20); k.ball(-5.05, 0.2, 0.62, 0.13, 0.1, 0.13, cloth(0xf4e3c3, Tex.knit), 12);
}

function diningChair(k: Kit, color: number): void {
  k.box(0, 0.42, 0, 0.42, 0.045, 0.4, cloth(color), { bevel: 0.02, steps: 2 });
  for (const [x, z] of [[-0.17, -0.15], [0.17, -0.15], [-0.17, 0.16], [0.17, 0.16]] as const) k.tube([[x * 1.1, 0, z * 1.1], [x, 0.42, z], ...(z > 0 ? [[x, 0.78, z + 0.05] as [number, number, number]] : [])], 0.014, OAK, 6);
  k.patch([0, 0.25, 0.5, 0.75, 1], [0, 0.5, 1], 0.42, 0.18, OAK, (u, v, o) => { const x = (u - 0.5) * 0.44; o.x = x; o.y = 0.62 + v * 0.18; o.z = 0.225 - x * x * 0.5; o.nx = x; o.ny = 0; o.nz = 1; o.s = u * 0.44; o.t = v * 0.18; });
  k.patch([0, 0.25, 0.5, 0.75, 1], [0, 0.5, 1], 0.42, 0.18, OAK, (u, v, o) => { const x = (u - 0.5) * 0.44; o.x = x; o.y = 0.62 + v * 0.18; o.z = 0.2 - x * x * 0.5; o.nx = -x; o.ny = 0; o.nz = -1; o.s = u * 0.44; o.t = v * 0.18; });
  k.patch([0, 0.25, 0.5, 0.75, 1], [0, 1], 0.42, 0.03, OAK, (u, v, o) => { const x = (u - 0.5) * 0.44; o.x = x; o.y = 0.8; o.z = 0.2 + v * 0.025 - x * x * 0.5; o.nx = 0; o.ny = 1; o.nz = 0; o.s = u * 0.44; o.t = v * 0.03; });
}

/** A framed picture on an outside wall. */
function framed(k: Kit, dir: number, line: number, s: number, y: number, w: number, h: number, cell: number, wide = 0.035): void {
  const p = place(dir, line)(s, y, -0.02), turn = [0, -Math.PI / 2, Math.PI, Math.PI / 2][dir]!;
  k.at(p[0], p[1], p[2], turn, () => {
    const f = cell % 2 ? OAK : INK;
    k.box(0, -h / 2, 0, w, h, 0.035, paint(0xfdf7ec), { bevel: 0.002, under: true });
    k.box(0, h / 2 - wide, 0.006, w, wide, 0.04, f, { bevel: 0.006 }); k.box(0, -h / 2, 0.006, w, wide, 0.04, f, { bevel: 0.006 });
    for (const q of [-1, 1]) k.box(q * (w / 2 - wide / 2), -h / 2, 0.006, wide, h, 0.04, f, { bevel: 0.006 });
    const m = Math.min(w, h) * 0.1 + wide;
    k.picture(0, 0, 0.0185, w - m * 2, h - m * 2, { color: 0xffffff, tex: Tex.art, rough: 0.5 }, [(cell % 3) / 3 + 0.008, Math.floor(cell / 3) / 3 + 0.008, 0.317, 0.317], 60);
  });
}

// ---------------------------------------------------------------- kitchen

function kitchen(k: Kit): void {
  k.room = KITCHEN;
  wash(k, -3.7, -2.4, 2.2);
  const front = paint(SAGE, 0.45), back = Z1, dep = 0.62;
  // Counter run along the north wall.
  k.box(-3.28, 0.1, back + 0.3, 3.96, 0.78, 0.58, front, { bevel: 0.005 }); k.box(-3.28, 0, back + 0.26, 3.96, 0.1, 0.5, INK, { bevel: 0 });
  k.box(-3.28, 0.88, back + dep / 2, 4.0, 0.04, dep, STONE, { bevel: 0.008 });
  for (let i = 0; i < 7; i++) {
    const w = 3.96 / 7, x = -5.26 + w * (i + 0.5), drawers = i === 2 || i === 5;
    for (const [y, h] of drawers ? [[0.12, 0.25], [0.38, 0.25], [0.64, 0.22]] as const : [[0.12, 0.74]] as const) {
      k.box(x, y, back + 0.6, w - 0.012, h - 0.01, 0.022, front, { bevel: 0.006 });
      if (drawers) k.box(x, y + h - 0.06, back + 0.625, w * 0.42, 0.014, 0.02, BRASS, { bevel: 0.005 }); else k.box(x + w * (i % 2 ? -0.36 : 0.36), 0.62, back + 0.625, 0.014, 0.16, 0.02, BRASS, { bevel: 0.005 });
    }
  }
  // Tall oak units with the oven and fridge.
  k.box(-5.93, 0, back + 0.33, 1.32, 2.22, 0.64, OAK, { bevel: 0.01, grain: 'y' });
  for (const [x, y, h] of [[-6.26, 0.1, 1.24], [-6.26, 1.36, 0.82], [-5.6, 0.1, 0.62], [-5.6, 1.5, 0.68]] as const) k.box(x, y, back + 0.655, 0.645, h, 0.022, OAK, { bevel: 0.006, grain: 'y' });
  k.box(-5.98, 0.8, back + 0.68, 0.016, 0.42, 0.024, BRASS, { bevel: 0.006 });
  k.box(-5.6, 0.75, back + 0.655, 0.62, 0.72, 0.03, INK, { bevel: 0.01 }); k.box(-5.6, 0.82, back + 0.672, 0.5, 0.4, 0.006, paint(0x0f1119, 0.1), { bevel: 0.002 }); k.box(-5.6, 1.27, back + 0.68, 0.5, 0.018, 0.03, BRASS, { bevel: 0.006 });
  // Tiled splashback, shelves and hood.
  k.cut = 1;
  const tile: Look = { color: 0xfff3df, tex: Tex.stack, rough: 0.18 };
  k.box(-4.16, 0.92, back + 0.012, 2.2, 1.02, 0.022, tile, { bevel: 0, grain: 'x' }); k.box(-1.44, 0.92, back + 0.012, 0.4, 1.02, 0.022, tile, { bevel: 0, grain: 'x' }); k.box(-2.35, 0.92, back + 0.012, 1.42, 0.2, 0.022, tile, { bevel: 0, grain: 'x' });
  k.box(-4.5, 1.92, back + 0.16, 0.9, 0.68, 0.32, PLASTER, { bevel: 0.03, steps: 2 }); k.box(-4.5, 1.86, back + 0.19, 0.98, 0.08, 0.38, OAK, { bevel: 0.01, under: true });
  k.box(-3.52, 1.5, back + 0.13, 0.9, 0.035, 0.24, OAK, { bevel: 0.008, under: true }); k.box(-3.52, 1.9, back + 0.13, 0.9, 0.035, 0.24, OAK, { bevel: 0.008, under: true });
  for (let i = 0; i < 5; i++) { if (i < 3) bowl(k, -3.82 + i * 0.2, 1.535, back + 0.14, 0.08, [0xfdf6ea, PINK, TEAL][i]!); cup(k, -3.86 + i * 0.13, 1.935, back + 0.12, [YELLOW, 0xfdf6ea, TEAL, RUST, 0xfdf6ea][i]!); }
  vase(k, -3.2, 1.535, back + 0.13, 0.6, OCHRE); vase(k, -3.22, 1.935, back + 0.13, 0.55, 0xfdf6ea);
  k.casts = false; k.box(-3.52, 1.488, back + 0.13, 0.8, 0.012, 0.03, glow(0xfff0d2), { bevel: 0, under: true }); k.casts = true; k.lamp(-3.52, 1.4, back + 0.26, 0.32, 0.12, 0.4);
  k.cut = 0;
  // On the counter.
  k.box(-4.5, 0.92, back + 0.32, 0.58, 0.008, 0.5, paint(0x15171f, 0.08), { bevel: 0.003 });
  k.lathe(-4.62, 0.93, back + 0.25, [[0.12, 0], [0.125, 0.12], [0.115, 0.125], [0.11, 0.02], [0, 0.015]], paint(RUST, 0.3), 22); k.tube([[-4.75, 1.03, back + 0.25], [-4.8, 1.03, back + 0.25]], 0.012, INK); k.cyl(-4.62, 1.05, back + 0.25, 0.118, 0.012, paint(RUST, 0.3), 0.1, 22); k.ball(-4.62, 1.075, back + 0.25, 0.018, 0.018, 0.018, BRASS, 8);
  k.lathe(-4.33, 0.93, back + 0.42, [[0.08, 0], [0.085, 0.05], [0.05, 0.13], [0, 0.15]], STEEL, 18); k.tube([[-4.4, 1.0, back + 0.42], [-4.33, 1.17, back + 0.42], [-4.26, 1.0, back + 0.42]], 0.008, INK, 6);
  k.box(-2.35, 0.915, back + 0.31, 0.62, 0.012, 0.4, STEEL, { bevel: 0.004 }); k.box(-2.35, 0.918, back + 0.31, 0.54, 0.012, 0.32, paint(0x6f7480, 0.3), { bevel: 0.003 });
  k.tube([[-2.35, 0.92, back + 0.09], [-2.35, 1.18, back + 0.09], [-2.35, 1.24, back + 0.13], [-2.35, 1.24, back + 0.22], [-2.35, 1.17, back + 0.27]], 0.013, BRASS);
  for (let i = 0; i < 3; i++) { k.at(-3.55 + i * 0.07, 0.92, back + 0.1 + i * 0.035, 0, () => k.box(0, 0, 0, 0.24 - i * 0.03, 0.36 - i * 0.07, 0.02, [OAK, WALNUT, ASH][i]!, { bevel: 0.008 }), -0.12); }
  k.cyl(-3.02, 0.92, back + 0.16, 0.055, 0.15, paint(TEAL, 0.35), 0.06, 16); for (let i = 0; i < 5; i++) k.tube([[-3.02, 1.0, back + 0.16], [-3.02 + Math.cos(i * 1.3) * 0.05, 1.24 + i * 0.012, back + 0.16 + Math.sin(i * 1.3) * 0.04]], 0.007, i % 2 ? OAK : WALNUT, 5);
  pot(k, -1.5, back + 0.24, 0.08, 0.13, PINK, 0.92); tuft(k, -1.5, 1.02, back + 0.24, 0.12, 0.2, 18, [0x6fa35c, 0x5b8a50, 0x8cb86e], 0.045, 0.4);
  k.cyl(-1.83, 0.92, back + 0.2, 0.045, 0.2, paint(OCHRE, 0.3), 0.03, 14);
  // Island with a stone top.
  const ix = -3.75, iz = -2.55;
  k.box(ix, 0.06, iz - 0.05, 2.26, 0.8, 0.72, OAK, { bevel: 0.01, grain: 'y' });
  for (let i = 0; i < 32; i++) k.box(ix - 1.1 + i * 0.071, 0.08, iz + 0.32, 0.036, 0.77, 0.022, OAK, { bevel: 0.006, grain: 'y' });
  k.box(ix, 0.86, iz, 2.44, 0.05, 1.0, STONE, { bevel: 0.01 }); for (const s of [-1, 1]) k.box(ix + s * 1.195, 0, iz, 0.05, 0.86, 1.0, STONE, { bevel: 0.006, grain: 'y' });
  bowl(k, ix + 0.75, 0.91, iz - 0.05, 0.2, 0xf7ead4); for (const [dx, dz, c] of [[-0.07, 0.02, 0xf2c14e], [0.05, 0.06, 0xf2c14e], [0.06, -0.05, OCHRE], [-0.03, -0.07, 0xf2c14e], [0, 0.01, OCHRE]] as const) k.ball(ix + 0.75 + dx, 1.0, iz - 0.05 + dz, 0.055, 0.042, 0.042, paint(c, 0.45), 10);
  k.at(ix - 0.35, 0.91, iz - 0.1, 0.2, () => { k.box(0, 0, 0, 0.42, 0.022, 0.26, WALNUT, { bevel: 0.01 }); k.ball(-0.06, 0.06, 0, 0.13, 0.055, 0.07, { color: 0xd99a55, tex: Tex.plain, rough: 0.9 }, 14); k.box(0.12, 0.022, 0.02, 0.018, 0.09, 0.1, paint(0xf0cf9a, 0.9), { bevel: 0.007 }); });
  vase(k, ix - 0.85, 0.91, iz + 0.08, 0.85, 0x6fa3a0); tuft(k, ix - 0.85, 1.16, iz + 0.08, 0.16, 0.36, 12, [0x6a985c, 0x8bb06a], 0.055, 0.35); for (let i = 0; i < 6; i++) { const a = i * 1.05; k.tube([[ix - 0.85, 1.15, iz + 0.08], [ix - 0.85 + Math.cos(a) * 0.13, 1.42 + (i % 3) * 0.05, iz + 0.08 + Math.sin(a) * 0.13]], 0.004, paint(0x6a985c), 4); k.ball(ix - 0.85 + Math.cos(a) * 0.13, 1.43 + (i % 3) * 0.05, iz + 0.08 + Math.sin(a) * 0.13, 0.042, 0.03, 0.042, paint(i % 2 ? PINK : 0xffe5d8, 0.9), 8); }
  for (let i = 0; i < 3; i++) stool(k, ix - 0.72 + i * 0.72, iz + 0.78, [RUST, 0xf7ead4, RUST][i]!);
  for (let i = 0; i < 3; i++) { const x = ix - 0.75 + i * 0.75; k.tube([[x, 1.86, iz], [x, WALL, iz]], 0.005, INK, 5); k.cyl(x, 1.82, iz, 0.03, 0.05, BRASS, 0.02, 12); globe(k, x, 1.71, iz, 0.12, i === 1 ? 0xffe9bd : 0xfff1d6); k.lamp(x, 1.71, iz, 0.62, 0.1, 0.75); }
  // Breakfast ledge and herbs under the west window.
  k.box(A + 0.2, 0, -2.05, 0.38, 0.46, 1.9, front, { bevel: 0.008 }); k.box(A + 0.2, 0.46, -2.05, 0.4, 0.07, 1.86, cloth(YELLOW), { bevel: 0.028, steps: 2 }); cushion(k, A + 0.16, 0.53, -2.7, Math.PI / 2, 0.4, cloth(0xf7ead4, Tex.boucle), 1.25); cushion(k, A + 0.16, 0.53, -1.4, Math.PI / 2, 0.38, cloth(TEAL), 1.25);
  k.cyl(-5.72, 0.66, -2.0, 0.36, 0.035, OAK, 0.36, 28); k.tube([[-5.72, 0, -2.0], [-5.72, 0.66, -2.0]], 0.03, INK); k.cyl(-5.72, 0, -2.0, 0.2, 0.02, INK, 0.2, 20); cup(k, -5.85, 0.695, -1.9, PINK); cup(k, -5.6, 0.695, -2.15, 0xfdf6ea);
  k.box(-3.75, 0, -1.28, 2.5, 0.012, 0.62, cloth(0xeed9b8, Tex.knit), { bevel: 0.005 }); for (const s of [-1, 1]) for (const o of [0, 0.09]) k.box(-3.75 + s * (1.1 - o), 0.012, -1.28, 0.04, 0.002, 0.6, cloth(RUST), { bevel: 0 });
  pot(k, -1.62, -0.85, 0.17, 0.3, 0xf2b134); fig(k, -1.62, -0.85, 1.0, 0.24, 24, 0.27);
}

function stool(k: Kit, x: number, z: number, color: number): void {
  k.cyl(x, 0.62, z, 0.165, 0.05, cloth(color), 0.15, 22); k.cyl(x, 0.595, z, 0.15, 0.028, OAK, 0.16, 20);
  for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2 + 0.785; k.tube([[x + Math.cos(a) * 0.19, 0, z + Math.sin(a) * 0.19], [x + Math.cos(a) * 0.11, 0.6, z + Math.sin(a) * 0.11]], 0.013, OAK, 6); }
  k.tube(Array.from({ length: 17 }, (_, i) => [x + Math.cos(i * Math.PI / 8) * 0.165, 0.22, z + Math.sin(i * Math.PI / 8) * 0.165]), 0.007, BRASS, 5);
}

// ---------------------------------------------------------------- bedroom

function bedroom(k: Kit): void {
  k.room = BEDROOM;
  wash(k, 4.1, -2.3, 2.0);
  k.box(4.1, 0, -2.75, 3.1, 0.016, 2.5, cloth(0xefe6d8, Tex.boucle), { bevel: 0.007 }); k.floor(2.57, -3.98, 5.63, -1.52, 0.0165, { color: 0xffffff, tex: Tex.rugBedroom, rough: 1 }, { fit: true });
  // Bed with a cane headboard.
  const x = 4.1, z = -3.72;
  k.box(x, 0.12, z, 1.86, 0.2, 2.16, OAK, { bevel: 0.02 }); for (const s of [-1, 1]) for (const e of [-0.95, 0.95]) k.cyl(x + s * 0.8, 0, z + e, 0.03, 0.12, OAK, 0.035, 10);
  k.box(x, 0.12, Z1 + 0.06, 2.0, 1.02, 0.06, OAK, { bevel: 0.025, steps: 2, grain: 'x' }); for (const s of [-1, 0, 1]) k.box(x + s * 0.63, 0.5, Z1 + 0.092, 0.57, 0.54, 0.008, { color: 0xf4d9ab, tex: Tex.cane, rough: 0.9 }, { bevel: 0 });
  k.box(x, 0.3, z, 1.74, 0.2, 2.06, cloth(0xfbf3e6), { bevel: 0.06, steps: 3 });
  for (const s of [-1, 1]) { k.at(x + s * 0.43, 0.5, -4.54, s * 0.03, () => k.pillow(0, 0, 0, 0.76, 0.2, 0.46, cloth(0xfffaf1)), 0.42); k.at(x + s * 0.41, 0.53, -4.32, s * -0.05, () => k.pillow(0, 0, 0, 0.62, 0.17, 0.42, cloth(s < 0 ? 0xf0a9a0 : BLUSH)), 0.55); }
  k.at(x, 0.52, -4.1, 0.05, () => k.pillow(0, 0, 0, 0.58, 0.16, 0.32, cloth(YELLOW, Tex.boucle)), 0.6);
  // Duvet: a soft sheet with folds that falls over both sides.
  const grid = Array.from({ length: 37 }, (_, i) => i / 36), long = Array.from({ length: 29 }, (_, i) => i / 28), W = 2.42, L = 1.62;
  const height = (u: number, v: number): number => {
    const a = Math.abs(u - 0.5) * W, side = Math.max(0, a - 0.86), top = 0.555, fall = side > 0 ? Math.min(0.34, side * 0.96) : 0;
    const folds = 0.013 * Math.sin(u * 21 + v * 5) * Math.sin(v * 9 + 1) + 0.009 * Math.sin(u * 9 - v * 14) + (side > 0 ? 0.0 : 0);
    const foot = Math.max(0, v - 0.955) * 4.4, head = 0.03 * Math.exp(-v * 26);
    return top - fall + folds - foot * 0.9 - head;
  };
  const sheet = (look: Look, v0: number, v1: number, lift: number, wide: number): void => {
    k.patch(grid, long, W, L * (v1 - v0) * 1.1, look, (u, q, o) => {
      const v = v0 + (v1 - v0) * q, e = 0.004, a = (u - 0.5) * W, s = Math.sign(a), m = Math.abs(a);
      const px = m > 0.86 ? s * (0.86 + (m - 0.86) * 0.22 + 0.012 * Math.sin(v * 30) + 0.02) : a * 1.02;
      o.x = x + px * wide; o.z = -4.24 + v * L; o.y = height(u, v) + lift;
      const dx = (height(Math.min(1, u + e), v) - height(Math.max(0, u - e), v)) / (2 * e * W * (m > 0.86 ? 0.32 : 1)), dz = (height(u, Math.min(1, v + e)) - height(u, Math.max(0, v - e))) / (2 * e * L), l = Math.hypot(dx, 1, dz);
      o.nx = -dx / l; o.ny = 1 / l; o.nz = -dz / l; o.s = u * W; o.t = v * L;
    });
  };
  sheet(cloth(0xfdf2e4), 0, 1, 0, 1); sheet(cloth(0xf6cfc3), 0.0, 0.16, 0.014, 1.006); sheet(cloth(RUST, Tex.knit), 0.6, 0.9, 0.016, 1.01);
  // Nightstands with lamps.
  for (const s of [-1, 1]) {
    const nx = x + s * 1.24;
    k.box(nx, 0.14, Z1 + 0.27, 0.42, 0.34, 0.38, WALNUT, { bevel: 0.014 }); for (const y of [0.17, 0.33]) { k.box(nx, y, Z1 + 0.465, 0.38, 0.135, 0.016, WALNUT, { bevel: 0.005 }); k.ball(nx, y + 0.07, Z1 + 0.485, 0.014, 0.014, 0.014, BRASS, 8); }
    for (const a of [-0.16, 0.16]) for (const b of [0.13, 0.4]) k.cyl(nx + a, 0, Z1 + b, 0.014, 0.14, BRASS, 0.014, 8);
    k.lathe(nx - s * 0.04, 0.48, Z1 + 0.24, [[0.055, 0], [0.085, 0.05], [0.075, 0.12], [0.025, 0.18], [0.015, 0.24]], paint(s < 0 ? TEAL : 0xf6ead8, 0.3), 18); drumShade(k, nx - s * 0.04, 0.7, Z1 + 0.24, 0.155, 0.19, 0xffe6bf); k.lamp(nx - s * 0.04, 0.79, Z1 + 0.24, 0.6, 0.06, 0.8);
    if (s < 0) pile(k, nx + 0.09, 0.48, Z1 + 0.35, 2, 0.17, 0.13); else cup(k, nx + 0.12, 0.48, Z1 + 0.36, PINK);
  }
  // Art above the bed.
  k.cut = 1; framed(k, 0, Z1, 3.55, 1.72, 0.62, 0.78, 6); framed(k, 0, Z1, 4.35, 1.66, 0.7, 0.9, 7); framed(k, 0, Z1, 2.55, 1.75, 0.46, 0.58, 5); k.cut = 0;
  // Slatted wardrobe in the corner.
  k.box(6.08, 0.06, Z1 + 0.32, 0.98, 2.1, 0.6, ASH, { bevel: 0.012, grain: 'y' }); k.box(6.08, 0, Z1 + 0.3, 0.9, 0.06, 0.52, INK, { bevel: 0 }); for (let i = 0; i < 22; i++) if (i !== 10 && i !== 11) k.box(5.622 + i * 0.0435, 0.1, Z1 + 0.63, 0.024, 2.02, 0.022, ASH, { bevel: 0.006, grain: 'y' });
  for (const s of [-1, 1]) k.box(6.08 + s * 0.022, 0.85, Z1 + 0.645, 0.012, 0.36, 0.022, BRASS, { bevel: 0.004 });
  k.at(5.95, 2.16, Z1 + 0.32, 0.1, () => k.box(0, 0, 0, 0.5, 0.18, 0.36, { color: 0xe6bf86, tex: Tex.cane, rough: 0.9 }, { bevel: 0.03, steps: 2 }));
  // Low dresser against the bathroom wall.
  k.box(1.9, 0.12, -3.35, 0.44, 0.66, 1.5, OAK, { bevel: 0.014 }); for (let i = 0; i < 3; i++) for (const y of [0.15, 0.46]) { k.box(2.125, y, -3.84 + i * 0.49, 0.016, 0.29, 0.475, OAK, { bevel: 0.006 }); k.ball(2.145, y + 0.16, -3.84 + i * 0.49, 0.016, 0.016, 0.016, BRASS, 8); }
  for (const s of [-1, 1]) for (const e of [1.75, 2.05]) k.cyl(e, 0, -3.35 + s * 0.66, 0.018, 0.12, OAK, 0.022, 8);
  k.at(1.76, 0.78, -3.55, Math.PI / 2, () => { k.at(0, 0.35, 0, 0, () => { k.lathe(0, 0, 0, [[0.36, 0], [0.36, 0.03], [0.33, 0.035], [0.33, 0.02]], BRASS, 36); k.lathe(0, 0, 0, [[0.33, 0.02], [0, 0.02]], { color: 0xdfe8ee, rough: 0.05, metal: 1 }, 36); }, Math.PI / 2 - 0.12); });
  vase(k, 1.92, 0.78, -2.9, 0.75, 0xf6ead8); tuft(k, 1.92, 0.98, -2.9, 0.14, 0.36, 16, [0xe8c27a, 0xf0a9a0, 0xf4dcb0], 0.02, 0.35); k.box(1.93, 0.78, -3.95, 0.16, 0.08, 0.22, paint(PINK), { bevel: 0.012 });
  // Bench at the foot of the bed, reading chair by the window.
  k.box(4.1, 0.34, -2.28, 1.3, 0.1, 0.4, cloth(TEAL, Tex.boucle), { bevel: 0.045, steps: 3 }); for (const s of [-1, 1]) for (const e of [-0.13, 0.13]) k.tube([[4.1 + s * 0.6, 0, -2.28 + e * 1.15], [4.1 + s * 0.55, 0.35, -2.28 + e]], 0.016, OAK, 6);
  k.at(5.85, 0, -1.25, -2.35, () => lounge(k, cloth(0xf7ead4, Tex.boucle), cloth(OCHRE)));
  k.cyl(6.3, 0, -0.75, 0.13, 0.02, INK, 0.13, 20); k.tube([[6.3, 0.02, -0.75], [6.3, 1.28, -0.75]], 0.011, INK); drumShade(k, 6.3, 1.24, -0.75, 0.19, 0.24, 0xffe6bf); k.lamp(6.3, 1.34, -0.75, 0.6, 0.07, 0.8);
  pot(k, 2.0, -1.72, 0.16, 0.28, 0xf6ead8); fig(k, 2.0, -1.72, 1.15, 0.22, 24, 0.27);
  k.lathe(2.75, 0, -0.75, [[0.17, 0], [0.22, 0.2], [0.2, 0.42], [0.18, 0.42], [0.18, 0.3], [0, 0.3]], { color: 0xe6bf86, tex: Tex.cane, rough: 0.9 }, 22); k.ball(2.75, 0.36, -0.75, 0.17, 0.1, 0.17, cloth(0xfdf2e4, Tex.knit), 12);
}

/** Low chair with an oak frame. Faces +z. */
function lounge(k: Kit, seat: Look, pad: Look): void {
  k.at(0, 0.3, 0.02, 0, () => k.box(0, 0, 0, 0.6, 0.13, 0.62, seat, { bevel: 0.05, steps: 3 }), -0.1);
  k.at(0, 0.36, -0.3, 0, () => k.box(0, 0, 0, 0.6, 0.56, 0.13, seat, { bevel: 0.05, steps: 3 }), -0.32);
  for (const s of [-1, 1]) { k.box(s * 0.36, 0.52, -0.02, 0.055, 0.03, 0.66, OAK, { bevel: 0.012 }); k.tube([[s * 0.36, 0, 0.3], [s * 0.36, 0.52, 0.24]], 0.018, OAK, 7); k.tube([[s * 0.36, 0, -0.36], [s * 0.36, 0.52, -0.27]], 0.018, OAK, 7); }
  k.tube([[-0.36, 0.28, 0.26], [0.36, 0.28, 0.26]], 0.015, OAK, 6); cushion(k, 0, 0.45, -0.12, 0, 0.4, pad, 1.2);
}

// ---------------------------------------------------------------- studio

function studio(k: Kit): void {
  k.room = STUDIO;
  wash(k, 3.7, 1.4, 2.0);
  // Long desk with two trestles.
  const z = 0.06;
  k.box(3.45, 0.72, z, 2.5, 0.04, 0.68, ASH, { bevel: 0.01 }); for (const x of [2.42, 4.48]) { for (const e of [-0.26, 0.26]) { k.tube([[x - 0.12, 0, z + e], [x, 0.72, z + e * 0.85]], 0.018, OAK, 6); k.tube([[x + 0.12, 0, z + e], [x, 0.72, z + e * 0.85]], 0.018, OAK, 6); } k.box(x, 0.3, z, 0.03, 0.03, 0.5, OAK, { bevel: 0.006 }); }
  k.box(4.2, 0.2, z, 0.42, 0.52, 0.52, paint(RUST, 0.5), { bevel: 0.012 }); for (let i = 0; i < 3; i++) { k.box(4.2, 0.22 + i * 0.165, z + 0.262, 0.39, 0.152, 0.014, paint(RUST, 0.5), { bevel: 0.005 }); k.box(4.2, 0.335 + i * 0.165, z + 0.275, 0.12, 0.012, 0.014, BRASS, { bevel: 0.004 }); }
  // Monitor, keyboard, lamp, bits.
  k.cyl(3.4, 0.76, z - 0.16, 0.12, 0.012, STEEL, 0.12, 20); k.box(3.4, 0.77, z - 0.18, 0.05, 0.2, 0.025, STEEL, { bevel: 0.006 }); k.box(3.4, 0.9, z - 0.15, 0.94, 0.44, 0.03, INK, { bevel: 0.01, under: true });
  k.picture(3.4, 1.12, z - 0.132, 0.9, 0.4, { color: 0xffffff, tex: Tex.art, rough: 0.2, glow: Glow.monitor }, [0.68, 0.72, 0.3, 0.22], 50);
  k.box(3.4, 0.762, z + 0.14, 0.44, 0.016, 0.14, CREAM, { bevel: 0.005 }); for (let i = 0; i < 4; i++) k.box(3.4, 0.778, z + 0.092 + i * 0.032, 0.41, 0.006, 0.024, paint(i === 3 ? PINK : 0xffffff), { bevel: 0.002 }); k.ball(3.76, 0.772, z + 0.15, 0.03, 0.018, 0.045, CREAM, 10);
  k.cyl(2.55, 0.76, z - 0.12, 0.085, 0.02, paint(YELLOW, 0.4), 0.085, 20); k.tube([[2.55, 0.78, z - 0.12], [2.44, 1.08, z - 0.14], [2.7, 1.28, z - 0.02]], 0.01, paint(YELLOW, 0.4), 6); k.at(2.74, 1.2, z + 0.0, 0, () => { k.lathe(0, 0, 0, [[0.095, 0], [0.05, 0.1], [0.02, 0.13], [0, 0.13]], paint(YELLOW, 0.4), 20); globe(k, 0, 0.02, 0, 0.035); }); k.lamp(2.76, 1.17, z + 0.02, 0.5, 0.04, 0.5);
  pile(k, 4.05, 0.76, z - 0.08, 4); k.cyl(4.42, 0.76, z - 0.12, 0.045, 0.11, paint(TEAL, 0.4), 0.045, 14); for (let i = 0; i < 6; i++) k.tube([[4.42, 0.82, z - 0.12], [4.42 + Math.cos(i) * 0.04, 0.96 + (i % 3) * 0.015, z - 0.12 + Math.sin(i) * 0.04]], 0.005, paint(BOOKS[i]!), 4); cup(k, 2.95, 0.76, z + 0.16, PINK); k.box(3.0, 0.761, z - 0.05, 0.3, 0.004, 0.21, paint(0xfffaf0), { bevel: 0 });
  // Task chair.
  k.at(3.42, 0, 0.82, 0.3, () => { k.lathe(0, 0.42, 0, [[0.18, 0], [0.24, 0.02], [0.24, 0.06], [0.2, 0.08], [0, 0.075]], cloth(YELLOW), 24); k.cyl(0, 0.1, 0, 0.022, 0.33, STEEL, 0.022, 10); for (let i = 0; i < 5; i++) { const a = i * 1.257; k.tube([[0, 0.11, 0], [Math.cos(a) * 0.26, 0.06, Math.sin(a) * 0.26]], 0.014, INK, 6); k.ball(Math.cos(a) * 0.26, 0.03, Math.sin(a) * 0.26, 0.028, 0.028, 0.028, INK, 8); }
    k.at(0, 0.62, 0.22, 0, () => k.box(0, 0, 0, 0.42, 0.28, 0.055, cloth(YELLOW), { bevel: 0.026, steps: 3 }), 0.12); k.tube([[0, 0.45, 0.12], [0, 0.5, 0.26], [0, 0.75, 0.27]], 0.014, STEEL, 6); });
  // Round rug, lounge chair and footstool.
  k.cyl(3.9, 0, 1.95, 1.05, 0.014, cloth(TEAL, Tex.boucle), 1.05, 48); k.disc(3.9, 0.0145, 1.95, 1.04, { color: 0xffffff, tex: Tex.rugStudio, rough: 1 }, 48);
  k.at(4.35, 0.014, 2.3, -2.2, () => lounge(k, cloth(0x3f6d8c), cloth(0xf7ead4, Tex.boucle)));
  k.cyl(3.55, 0.014, 1.75, 0.24, 0.3, cloth(PINK, Tex.knit), 0.22, 26); k.at(3.55, 0.314, 1.75, 0.4, () => k.box(0, 0, 0, 0.26, 0.012, 0.19, paint(0xfffaf0), { bevel: 0.003 }));
  // Easel with a fresh canvas.
  k.at(5.75, 0, 1.55, 0.35, () => {
    k.tube([[-0.34, 0, 0.16], [-0.06, 1.62, -0.12]], 0.018, OAK, 6); k.tube([[0.34, 0, 0.16], [0.06, 1.62, -0.12]], 0.018, OAK, 6); k.tube([[0, 0, -0.5], [0, 1.5, -0.14]], 0.018, OAK, 6);
    k.at(0, 0.6, 0.1, 0, () => { k.box(0, 0, 0, 0.9, 0.04, 0.09, OAK, { bevel: 0.008 }); k.box(0, 0.04, 0, 0.78, 0.86, 0.035, paint(0xfffaf0), { bevel: 0.004 }); k.picture(0, 0.47, 0.0185, 0.77, 0.85, { color: 0xffffff, tex: Tex.art, rough: 0.8 }, [0.674, 0.674, 0.317, 0.317], 60); }, -0.16);
  });
  k.cyl(6.22, 0.5, 2.25, 0.2, 0.025, OAK, 0.2, 22); for (let i = 0; i < 3; i++) k.tube([[6.22 + Math.cos(i * 2.1) * 0.18, 0, 2.25 + Math.sin(i * 2.1) * 0.18], [6.22 + Math.cos(i * 2.1) * 0.1, 0.5, 2.25 + Math.sin(i * 2.1) * 0.1]], 0.012, OAK, 6);
  for (const [dx, dz, c] of [[-0.09, 0, PINK], [0.05, 0.08, YELLOW], [0.06, -0.07, TEAL]] as const) { k.cyl(6.22 + dx, 0.525, 2.25 + dz, 0.034, 0.075, paint(0xfdf6ea, 0.4), 0.034, 12); k.disc(6.22 + dx, 0.602, 2.25 + dz, 0.03, paint(c), 12); }
  // Plan chest with a plant and speaker, guitar beside it.
  k.box(1.24, 0.08, 1.95, 0.5, 0.66, 1.25, paint(0xf3dfc0, 0.5), { bevel: 0.012 }); k.box(1.24, 0, 1.95, 0.44, 0.08, 1.15, INK, { bevel: 0 }); for (let i = 0; i < 5; i++) { k.box(1.495, 0.1 + i * 0.127, 1.95, 0.014, 0.117, 1.21, paint(0xf3dfc0, 0.5), { bevel: 0.004 }); for (const s of [-0.3, 0.3]) k.box(1.508, 0.155 + i * 0.127, 1.95 + s, 0.014, 0.014, 0.12, BRASS, { bevel: 0.004 }); }
  pot(k, 1.22, 1.58, 0.12, 0.17, RUST, 0.74); tuft(k, 1.22, 0.88, 1.58, 0.2, 0.34, 20, [0x5b8a50, 0x79a565, 0x9cc27c], 0.05, 0.75); pile(k, 1.24, 0.74, 1.98, 3, 0.36, 0.28); k.lathe(1.24, 0.74, 2.36, [[0.07, 0], [0.09, 0.06], [0.02, 0.13], [0.012, 0.18]], paint(0xfdf6ea), 18); globe(k, 1.24, 0.99, 2.36, 0.085); k.lamp(1.24, 0.99, 2.36, 0.42, 0.07, 0.6);
  k.at(1.45, 0, 0.98 + 0.05, 0.9, () => k.at(0, 0.08, 0, 0, () => { guitar(k); }, -0.2)); 
  for (let i = 0; i < 5; i++) k.at(6.3 - i * 0.03, 0.0, 0.0 + i * 0.06, 0, () => k.cyl(0, 0, 0, 0.03, 0.72 + (i % 3) * 0.13, paint([0xfdf6ea, YELLOW, 0xfdf6ea, PINK, TEAL][i]!), 0.03, 12), 0, -0.05 * i);
  k.lathe(6.24, 0, 0.12, [[0.17, 0], [0.19, 0.36], [0.17, 0.36], [0.16, 0.05], [0, 0.04]], { color: 0xe6bf86, tex: Tex.cane, rough: 0.9 }, 22);
  // Woven pendant over the rug.
  k.casts = false; k.lathe(3.9, 1.72, 1.95, [[0.1, 0], [0.27, 0.07], [0.31, 0.17], [0.24, 0.28], [0.06, 0.34]], { color: 0xffdca0, tex: Tex.cane, rough: 0.9, glow: Glow.lamp }, 32); k.casts = true; k.tube([[3.9, 2.06, 1.95], [3.9, WALL, 1.95]], 0.006, INK, 5); k.lamp(3.9, 1.86, 1.95, 1.0, 0.1, 1);
  pot(k, 6.2, 2.85, 0.17, 0.3, TEAL); fig(k, 6.2, 2.85, 1.05, 0.24, 22, 0.27);
}

function guitar(k: Kit): void {
  const honey = wood(0xe0913f, { rough: 0.2 });
  for (const [y, r] of [[0.19, 0.19], [0.46, 0.145]] as const) k.at(0, y, 0, 0, () => k.lathe(0, 0, 0, [[r, 0], [r, 0.085], [r - 0.012, 0.095], [0, 0.095]], honey, 28), Math.PI / 2);
  k.box(0, 0.22, 0.048, 0.2, 0.22, 0.09, honey, { bevel: 0.02 }); k.at(0, 0.36, 0.0962, 0, () => k.lathe(0, 0, 0, [[0.05, 0], [0, 0.0]], paint(0x2a1a12), 18), Math.PI / 2);
  k.box(0, 0.5, 0.09, 0.05, 0.56, 0.022, SMOKED, { bevel: 0.006 }); k.box(0, 1.05, 0.085, 0.075, 0.15, 0.02, SMOKED, { bevel: 0.008 }); k.box(0, 0.14, 0.097, 0.13, 0.025, 0.012, SMOKED, { bevel: 0.004 });
  k.tube([[-0.14, -0.08, 0.16], [0, 0.0, 0.0], [0.14, -0.08, 0.16]], 0.012, INK, 6);
}

// ---------------------------------------------------------------- bath

function bath(k: Kit): void {
  k.room = BATH;
  wash(k, 0.2, -3.2, 1.5);
  // Tub under the window.
  k.at(0.62, 0, Z1 + 0.5, 0, () => {
    const oval = (y: number, rx: number, rz: number) => ({ y, rx, rz });
    const rings = [oval(0.04, 0.62, 0.27), oval(0.12, 0.68, 0.31), oval(0.4, 0.76, 0.36), oval(0.56, 0.82, 0.4), oval(0.585, 0.82, 0.4), oval(0.585, 0.77, 0.355), oval(0.5, 0.73, 0.32), oval(0.42, 0.7, 0.3)];
    const vs = rings.map((_, i) => i / (rings.length - 1)), us = Array.from({ length: 37 }, (_, i) => i / 36);
    const point = (a: number, r: { rx: number; rz: number }): [number, number] => { const c = Math.cos(a), s = Math.sin(a), e = 0.8; return [Math.sign(c) * Math.pow(Math.abs(c), e) * r.rx, Math.sign(s) * Math.pow(Math.abs(s), e) * r.rz]; };
    k.patch(us, vs, 3.8, 1.1, PORCELAIN, (u, v, o) => {
      const i = Math.round(v * (rings.length - 1)), r = rings[i]!, a = u * Math.PI * 2, [px, pz] = point(a, r); o.x = px; o.y = r.y; o.z = pz;
      const inside = i > 5, rim = i === 4 || i === 5, s = inside ? -0.9 : 1; const l = Math.hypot(Math.cos(a) * s, rim ? 1.2 : 0.1, Math.sin(a) * s); o.nx = Math.cos(a) * s / l; o.nz = Math.sin(a) * s / l; o.ny = (rim ? 1.2 : inside ? 0.3 : -0.1) / l; o.s = u; o.t = v;
    });
    k.patch(us, [0, 1], 2, 0.6, { color: 0xa9dcdb, rough: 0.04 }, (u, v, o) => { const [px, pz] = point(u * Math.PI * 2, { rx: 0.71 * v, rz: 0.305 * v }); o.x = px; o.z = pz; o.y = 0.46; o.nx = 0; o.ny = 1; o.nz = 0; o.s = px; o.t = pz; });
    for (const [bx, bz, r] of [[-0.42, 0.05, 0.09], [-0.32, -0.08, 0.07], [-0.5, -0.09, 0.06], [-0.25, 0.08, 0.05], [-0.36, 0.14, 0.05]] as const) k.ball(bx, 0.46, bz, r, r * 0.6, r, paint(0xffffff, 0.8), 10);
    k.box(0.05, 0.587, 0, 0.2, 0.022, 0.86, OAK, { bevel: 0.008, under: true }); cup(k, 0.05, 0.609, 0.12, PINK); k.box(0.05, 0.609, -0.12, 0.11, 0.03, 0.16, paint(YELLOW), { bevel: 0.006 });
    k.tube([[0.66, 0.0, -0.42], [0.66, 0.84, -0.42], [0.62, 0.92, -0.36], [0.56, 0.9, -0.28], [0.55, 0.8, -0.26]], 0.014, BRASS, 8);
  });
  // Shower corner behind glass.
  k.box(-0.76, 0, Z1 + 0.5, 0.84, 0.03, 0.96, STONE, { bevel: 0.01 }); k.cyl(-0.76, 0.03, Z1 + 0.5, 0.05, 0.004, BRASS, 0.05, 16);
  k.pane([[-0.32, 0.03, Z1 + 0.02], [-0.32, 0.03, Z1 + 0.98], [-0.32, 1.95, Z1 + 0.98], [-0.32, 1.95, Z1 + 0.02]], [1, 0, 0], 1); k.box(-0.32, 0.02, Z1 + 0.98, 0.025, 1.94, 0.025, BRASS, { bevel: 0.006 }); k.box(-0.32, 1.95, Z1 + 0.5, 0.022, 0.022, 0.98, BRASS, { bevel: 0.005, under: true });
  k.cut = 1; k.tube([[-0.8, 1.0, Z1 + 0.05], [-0.8, 2.05, Z1 + 0.05], [-0.8, 2.12, Z1 + 0.12], [-0.8, 2.12, Z1 + 0.42]], 0.012, BRASS); k.cyl(-0.8, 2.07, Z1 + 0.42, 0.12, 0.018, BRASS, 0.12, 24); k.box(-0.8, 1.02, Z1 + 0.05, 0.16, 0.04, 0.05, BRASS, { bevel: 0.012 }); k.cut = 0;
  // Vanity on the west side.
  k.box(-0.9, 0.24, -3.02, 0.46, 0.5, 1.24, OAK, { bevel: 0.012 }); for (const s of [-1, 1]) { k.box(-0.662, 0.27, -3.02 + s * 0.305, 0.016, 0.44, 0.59, OAK, { bevel: 0.006 }); k.box(-0.645, 0.6, -3.02 + s * 0.305, 0.014, 0.014, 0.16, BRASS, { bevel: 0.004 }); for (const e of [-1.08, -0.72]) k.cyl(e, 0, -3.02 + s * 0.56, 0.016, 0.24, BRASS, 0.016, 8); }
  k.box(-0.9, 0.74, -3.02, 0.5, 0.035, 1.28, STONE, { bevel: 0.008 }); k.lathe(-0.88, 0.775, -3.12, [[0.13, 0], [0.19, 0.08], [0.2, 0.12], [0.185, 0.12], [0.15, 0.04], [0, 0.025]], PORCELAIN, 28); k.tube([[-1.07, 0.775, -3.12], [-1.07, 1.0, -3.12], [-1.03, 1.03, -3.12], [-0.93, 1.0, -3.12]], 0.012, BRASS);
  cup(k, -1.0, 0.775, -2.62, YELLOW); k.cyl(-0.86, 0.775, -2.55, 0.03, 0.13, paint(PINK, 0.4), 0.026, 12); k.tube([[-1.09, 0.775, -2.95], [-1.09, 1.05, -2.95]], 0.01, BRASS);
  k.at(-1.09, 1.3, -2.95, Math.PI / 2, () => { k.at(0, 0, 0, 0, () => { k.lathe(0, 0, 0, [[0.28, 0], [0.28, 0.025], [0.262, 0.03], [0.262, 0.015]], BRASS, 36); k.lathe(0, 0, 0, [[0.262, 0.015], [0, 0.015]], { color: 0xdfe8ee, rough: 0.05, metal: 1 }, 36); }, Math.PI / 2); });
  // Toilet, stool, towels, mat.
  k.at(1.12, 0, -2.4, -Math.PI / 2, () => { k.box(0, 0.36, -0.3, 0.36, 0.42, 0.16, PORCELAIN, { bevel: 0.03, steps: 3 }); k.lathe(0, 0, 0.04, [[0.12, 0], [0.12, 0.12], [0.18, 0.32], [0.2, 0.39], [0.2, 0.43], [0.17, 0.445], [0, 0.45]], PORCELAIN, 26); k.box(0, 0.0, -0.18, 0.2, 0.38, 0.26, PORCELAIN, { bevel: 0.03, steps: 2 }); k.box(0, 0.78, -0.3, 0.05, 0.01, 0.03, BRASS, { bevel: 0.004 }); });
  k.box(0.6, 0, -3.62, 1.0, 0.022, 0.6, cloth(PINK, Tex.boucle), { bevel: 0.01, steps: 2 });
  k.cyl(-0.05, 0.4, -4.35 + 0.35, 0.15, 0.03, OAK, 0.15, 20); for (let i = 0; i < 3; i++) k.tube([[-0.05 + Math.cos(i * 2.1) * 0.14, 0, -4 + Math.sin(i * 2.1) * 0.14], [-0.05 + Math.cos(i * 2.1) * 0.08, 0.4, -4 + Math.sin(i * 2.1) * 0.08]], 0.012, OAK, 6); for (let i = 0; i < 3; i++) k.box(-0.05, 0.43 + i * 0.045, -4, 0.22, 0.043, 0.17, cloth([0xfdf6ea, YELLOW, 0xfdf6ea][i]!, Tex.boucle), { bevel: 0.018, steps: 2 });
  k.cut = 1; k.cyl(-0.05, 1.7, Z1 + 0.05, 0.05, 0.02, BRASS, 0.05, 14); globe(k, -0.05, 1.8, Z1 + 0.12, 0.085); k.lamp(-0.05, 1.8, Z1 + 0.16, 0.5, 0.07, 0.6); k.cyl(1.36, 1.7, Z1 + 0.05, 0.05, 0.02, BRASS, 0.05, 14); globe(k, 1.36, 1.8, Z1 + 0.12, 0.085); k.lamp(1.36, 1.8, Z1 + 0.16, 0.5, 0.07, 0.6); k.cut = 0;
  pot(k, -0.82, -2.05, 0.13, 0.22, 0xfdf6ea); tuft(k, -0.82, 0.18, -2.05, 0.2, 0.36, 26, [0x5b8a50, 0x79a565, 0x4c7a50], 0.075, 0.6);
}

// ---------------------------------------------------------------- deck, garden and base

function garden(k: Kit): void {
  k.room = OUTSIDE;
  const { x0, x1, z0, z1, y0 } = EXTENT, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  // The model stands on a walnut plinth with a brass line.
  k.box(cx, y0, cz, x1 - x0, 0.42, z1 - z0, wood(0x7a4a30, { rough: 0.35 }), { bevel: 0.05, steps: 3, density: 20, grain: 'x' });
  k.box(cx, -0.2, cz, x1 - x0 - 0.12, 0.03, z1 - z0 - 0.12, BRASS, { bevel: 0.006, density: 14 });
  k.box(cx, -0.17, cz, x1 - x0 - 0.06, 0.11, z1 - z0 - 0.06, { color: 0x7fa066, tex: Tex.moss, rough: 1 }, { bevel: 0.05, steps: 3, density: 30 });
  // Stone apron under the walls.
  const stone: Look = { color: 0xe9dcc6, tex: Tex.paver, rough: 0.9 };
  k.box(0, -0.08, -1.02 + 0.32, 13.9, 0.075, 8.3, stone, { bevel: 0.015, density: 24 }); k.box(-2.85, -0.08, 4.1, 8.2, 0.074, 2.2, stone, { bevel: 0.015, density: 24 });
  // Deck.
  k.box(4.35, -0.07, 4.62, 6.35, 0.075, 2.35, { color: 0xd49a68, tex: Tex.deck, rough: 0.75 }, { bevel: 0.01, grain: 'x', density: 40 });
  k.at(3.1, 0.005, 4.55, 0.5, () => sunchair(k, PINK)); k.at(4.75, 0.005, 4.6, -0.35, () => sunchair(k, YELLOW));
  k.cyl(3.95, 0.34, 4.85, 0.21, 0.025, WALNUT, 0.21, 22); for (let i = 0; i < 3; i++) k.tube([[3.95 + Math.cos(i * 2.1) * 0.18, 0, 4.85 + Math.sin(i * 2.1) * 0.18], [3.95 + Math.cos(i * 2.1) * 0.1, 0.35, 4.85 + Math.sin(i * 2.1) * 0.1]], 0.012, INK, 6); cup(k, 3.9, 0.365, 4.8, TEAL); cup(k, 4.02, 0.365, 4.92, 0xfdf6ea);
  const grass = [0x9db56b, 0xc9c27a, 0x7f9f5e, 0xd8c98c];
  k.box(6.95, 0, 4.4, 0.42, 0.34, 1.7, wood(0x9a6640), { bevel: 0.015 }); k.floor(6.77, 3.58, 7.13, 5.22, 0.341, { color: 0x5a4030, tex: Tex.moss, rough: 1 }, { density: 20 }); for (let i = 0; i < 6; i++) tuft(k, 6.95 + (i % 2 ? 0.06 : -0.06), 0.33, 3.72 + i * 0.27, 0.2, 0.62, 18, grass, 0.022, 0.55);
  // Doormat, lantern, stepping stones.
  k.box(1.55, 0.005, 4.02, 0.5, 0.016, 0.8, { color: 0xc98a4e, tex: Tex.boucle, rough: 1 }, { bevel: 0.005 });
  const lantern = (x: number, y: number, z: number, room: number, s = 1): void => { k.box(x, y, z, 0.17 * s, 0.02, 0.17 * s, INK, { bevel: 0.004 }); for (const a of [-1, 1]) for (const b of [-1, 1]) k.box(x + a * 0.075 * s, y + 0.02, z + b * 0.075 * s, 0.012, 0.22 * s, 0.012, INK, { bevel: 0 }); k.box(x, y + 0.02 + 0.22 * s, z, 0.18 * s, 0.025, 0.18 * s, INK, { bevel: 0.006 }); k.room = room; k.casts = false; k.cyl(x, y + 0.02, z, 0.035 * s, 0.13 * s, glow(0xfff0d2), 0.035 * s, 12); k.casts = true; k.lamp(x, y + 0.15 * s, z, 0.09, 0.04, 0.45); k.room = OUTSIDE; };
  lantern(1.45, 0.005, 5.45, LIVING); lantern(6.3, 0.005, 3.7, STUDIO);
  for (let i = 0; i < 5; i++) k.cyl(0.1 - i * 0.72, -0.075, 5.72 + (i % 2) * 0.16, 0.26, 0.05, stone, 0.25, 18);
  // Planting around the edge.
  const shrub = (x: number, z: number, r: number, color: number): void => { k.ball(x, -0.06 + r * 0.62, z, r, r * 0.78, r, { color, tex: Tex.moss, rough: 1 }, 18); };
  for (const [x, z, r, c] of [[-7.5, -5.4, 0.42, 0x5f8a56], [-7.45, -4.6, 0.3, 0x86a961], [-7.6, 5.3, 0.38, 0x5f8a56], [-7.5, 4.55, 0.26, 0x9db56b], [7.4, -5.5, 0.36, 0x5f8a56], [7.42, -4.75, 0.26, 0x86a961], [-7.5, 0.4, 0.3, 0x74985a], [7.42, 1.2, 0.26, 0x74985a]] as const) shrub(x, z, r, c);
  for (const [x, z, h] of [[-7.55, -3.6, 0.6], [-7.45, -0.5, 0.55], [-7.5, 1.4, 0.6], [-7.5, 3.6, 0.55], [7.42, -3.4, 0.55], [7.42, -1.9, 0.5], [7.42, 0.3, 0.45], [7.4, 2.2, 0.5], [-6.6, 5.75, 0.5], [-5.5, 5.8, 0.42], [2.4, 6.02, 0.3], [5.6, 6.02, 0.34], [-4.4, 5.75, 0.36]] as const) tuft(k, x, -0.07, z, 0.26, h, 26, grass, 0.024, 0.6);
  for (let i = 0; i < 46; i++) { const west = i % 2, x = west ? k.random(-7.85, -7.05) : k.random(-7.2, -3.4), z = west ? k.random(-5.6, 5.8) : k.random(5.45, 6.05); k.ball(x, k.random(0, 0.12), z, 0.035, 0.028, 0.035, paint([PINK, 0xfff1d8, YELLOW, 0xf7a8b8][i % 4]!, 0.9), 7); }
  tree(k, -7.35, -2.3, 2.5, 0.85);
}

function sunchair(k: Kit, color: number): void {
  k.at(0, 0.28, 0.12, 0, () => k.box(0, 0, 0, 0.58, 0.055, 0.6, cloth(color), { bevel: 0.024, steps: 2 }), -0.12); k.at(0, 0.31, -0.2, 0, () => k.box(0, 0, 0, 0.58, 0.62, 0.055, cloth(color), { bevel: 0.024, steps: 2 }), -0.5);
  for (const s of [-1, 1]) { k.tube([[s * 0.32, 0, 0.42], [s * 0.32, 0.34, 0.36], [s * 0.32, 0.3, -0.14], [s * 0.32, 0, -0.42]], 0.018, OAK, 6); k.box(s * 0.33, 0.48, 0.02, 0.07, 0.024, 0.6, OAK, { bevel: 0.008 }); k.tube([[s * 0.32, 0.3, 0.26], [s * 0.32, 0.48, 0.26]], 0.014, OAK, 6); }
}

/** A small airy tree: a few branches and clouds of leaves. */
function tree(k: Kit, x: number, z: number, h: number, spread: number): void {
  const greens = [0x7f9f62, 0x96b272, 0x6b8f5a, 0xafc486], bark = wood(0x8b684b, { rough: 0.9 });
  k.tube([[x, -0.1, z], [x + 0.06, h * 0.3, z + 0.03], [x - 0.02, h * 0.55, z - 0.02], [x + 0.04, h * 0.8, z]], 0.06, bark, 9, 0.4);
  for (let i = 0; i < 9; i++) {
    const a = i * 2.4, r = spread * (0.35 + 0.5 * ((i * 0.37) % 1)), y = h * (0.62 + 0.36 * ((i * 0.61) % 1)), bx = x + Math.cos(a) * r, bz = z + Math.sin(a) * r;
    k.tube([[x, h * 0.45, z], [(x + bx) / 2, (h * 0.5 + y) / 2 + 0.06, (z + bz) / 2], [bx, y, bz]], 0.02, bark, 5, 0.4);
    for (let j = 0; j < 62; j++) {
      const n = new Vector3(k.random(-1, 1), k.random(-0.8, 1), k.random(-1, 1)).normalize(), q = 0.42 * Math.cbrt(k.random(0.15, 1));
      const dir = new Vector3(-n.z, k.random(-0.5, 0.3), n.x).normalize();
      k.leaf(bx + n.x * q, y + n.y * q * 0.75, bz + n.z * q, dir, new Vector3(n.x * 0.6, 0.7 + n.y * 0.5, n.z * 0.6).normalize(), 0.15, 0.06, { color: greens[(i + j) % 4]!, rough: 0.7 }, 0.2);
    }
  }
}
