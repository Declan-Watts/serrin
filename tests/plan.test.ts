import { afterAll, beforeAll, expect, test } from 'bun:test';
import { FloorPlan, type PlanRoom } from '../src/scene/plan';
import { sample } from '../src/simulator';

class Drawing {
  fillStyle = ''; angle = 0; saved = 0;
  fills: string[] = []; names: string[] = []; points: number[][] = [];
  setTransform(c: number, s: number) { this.angle = Math.atan2(s, c); }
  transform(c: number, s: number) { this.angle += Math.atan2(s, c); }
  save() { this.saved = this.angle; }
  restore() { this.angle = this.saved; }
  clearRect() { this.fills = []; this.names = []; this.points = []; }
  beginPath() {} closePath() {} translate() {} stroke() {}
  lineTo(x: number, z: number) { this.points.push([x, z]); }
  fill() { this.fills.push(this.fillStyle); }
  measureText(name: string) { return { width: name.length * 7 }; }
  fillText(name: string) { expect(this.angle).toBeCloseTo(0); this.names.push(name); }
}
let drawing: Drawing | null = null;
const before = globalThis.document, ratio = globalThis.devicePixelRatio;
beforeAll(() => {
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => drawing }) }, devicePixelRatio: 2 });
});
afterAll(() => {
  if (before) Object.assign(globalThis, { document: before }); else Reflect.deleteProperty(globalThis, 'document');
  if (ratio) Object.assign(globalThis, { devicePixelRatio: ratio }); else Reflect.deleteProperty(globalThis, 'devicePixelRatio');
});

const shape: PlanRoom = {
  id: 'living', name: 'Living', x0: 0, z0: 0, x1: 8, z1: 6,
  outline: [[0, 0], [8, 0], [8, 2], [2, 2], [2, 6], [0, 6]].map(([x, z]) => ({ x, z })),
};
const hit = (plan: FloorPlan, x: number, z: number) => { const p = plan.place(x, z); return plan.roomAt(p.x, p.y); };

test('a turned, zoomed and panned outline picks its interior and uses its own anchor', () => {
  const plan = new FloorPlan([{ ...shape, anchor: { x: 1, z: 4 } }], sample(), null);
  plan.resize(700, 420); plan.rotate(0.7); plan.zoom(1.3, 250, 140); plan.slide(6, -4);
  expect(hit(plan, 4, 4)).toBeNull();
  expect(hit(plan, 5, 1)).toBe('living');
  expect(plan.anchor('living')).toEqual(plan.place(1, 4));
  expect(plan.anchor('missing')).toBeNull();
});

test('actual floor area chooses the smaller room even with a bigger bounding box', () => {
  const other = { id: 'kitchen', x0: 0, z0: 0, x1: 5, z1: 5 };
  for (const rooms of [[shape, other], [other, shape]]) {
    const plan = new FloorPlan(rooms, sample(), null);
    plan.resize(500, 360);
    expect(hit(plan, 1, 1)).toBe('living');
    expect(hit(plan, 4, 3)).toBe('kitchen');
    const anchor = plan.anchor('living')!;
    expect(plan.roomAt(anchor.x, anchor.y)).toBe('living');
  }
});

test('plain rectangles and the built-in house keep their anchors', () => {
  const plain = new FloorPlan([{ id: 'a', x0: 2, x1: 6, z0: 1, z1: 3 }], sample(), null);
  plain.resize(500, 360);
  expect(plain.anchor('a')).toEqual({ x: 250, y: 180 });
  expect(hit(plain, 2.1, 1.1)).toBe('a');
  const built = new FloorPlan(null, sample(), null);
  built.resize(500, 360);
  for (const room of sample().rooms) {
    const a = built.anchor(room.id)!;
    expect(built.roomAt(a.x, a.y)).toBe(room.id);
  }
});

test('the outline, light and theme redraw with horizontal names only where they fit', () => {
  const g = drawing = new Drawing(), state = sample();
  try {
    const plan = new FloorPlan([shape], state, null);
    plan.resize(600, 400); plan.rotate(0.5);
    expect(g.points).toEqual(shape.outline!.map(({ x, z }) => [x, z]));
    expect(g.names).toEqual(['Living']);
    const lit = g.fills[0];
    state.rooms[0]!.light = false; plan.apply(state);
    const day = g.fills[0]; expect(day).not.toBe(lit);
    state.night = true; plan.apply(state);
    expect(g.fills[0]).not.toBe(day);
    state.rooms[0]!.light = true; plan.apply(state);
    expect(g.fills[0]).not.toBe(day);
    plan.resize(90, 75);
    expect(g.names).toEqual([]);
  } finally { drawing = null; }
});

test('two fingers keep the floor under them in the plan too', () => {
  const plan = new FloorPlan([shape], sample(), null); plan.resize(700, 420, 68);
  const held = { x: 1, z: 2 }, at = plan.place(held.x, held.z);
  for (let i = 0; i < 5; i++) plan.pinch(1.02, 0.1, at, at);
  const now = plan.place(held.x, held.z); expect(Math.hypot(now.x - at.x, now.y - at.y)).toBeLessThan(0.01);
});
