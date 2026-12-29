import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Vector3 } from 'three';
import { Rig, type Frame } from '../src/scene/camera';
import { part, Pins } from '../src/scene/pins';
import type { View } from '../src/scene/view';
import type { State } from '../src/types';

/** Just enough of a page for the pins to build their buttons and be read back. */
class Node {
  readonly style: Record<string, string> = {}; readonly dataset: Record<string, string> = {};
  readonly children: Node[] = []; className = ''; title = ''; type = ''; clientHeight = 0;
  readonly classList = { toggle() {}, remove() {}, add() {}, contains: () => false };
  append(...nodes: Node[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Node[]) { this.children.splice(0, Infinity, ...nodes); }
  setAttribute() {} addEventListener() {} remove() {} appendChild(node: Node) { this.children.push(node); }
}
const before = globalThis.document;
beforeAll(() => { Object.assign(globalThis, { document: { createElement: () => new Node(), createElementNS: () => new Node() } }); });
afterAll(() => {
  if (before) Object.assign(globalThis, { document: before }); else Reflect.deleteProperty(globalThis, 'document');
});

type Spot = { x: number; y: number };
type Item = NonNullable<State['equipment']>[number];
const items = (...rooms: string[]): Item[] => rooms.map((room) => ({ room, name: room, kind: 'fan', on: false, unavailable: false }));
function make(equipment: Item[]) {
  const pins = new Pins(new Node() as unknown as HTMLElement, () => {});
  pins.update({ rooms: [], equipment } as unknown as State);
  const nodes = (pins.layer as unknown as Node).children;
  return { pins, shown: (i: number) => nodes[i]!.style.visibility !== 'hidden', at: (i: number): Spot => {
    const [x, y] = nodes[i]!.style.transform!.match(/-?[\d.]+(?=px)/g)!.map(Number);
    return { x: x! + 22, y: y! + 22 };
  } };
}
const apart = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);

const outline = [-7, 7].flatMap((x) => [0, 2.7].flatMap((y) => [-5, 5].map((z) => new Vector3(x, y, z))));
const view = { outline, centre: new Vector3(0, 0.3, 0) } as unknown as View;
const frames: Record<string, Frame> = {
  desktop: { x: 0, y: 56, width: 1276, height: 770, canvasWidth: 1600, canvasHeight: 900 },
  phone: { x: 0, y: 150, width: 390, height: 330, canvasWidth: 390, canvasHeight: 844 },
};
const settle = (rig: Rig) => { for (let i = 0; i < 400; i++) if (!rig.tick(0.016, false)) return; throw new Error('Never settled'); };

for (const still of [false, true]) test(`every gesture reports that the picture moved${still ? ', without animation too' : ''}`, () => {
  const rig = new Rig(view); rig.resize(frames.desktop!); settle(rig);
  const gestures: Record<string, () => void> = {
    slide: () => rig.slide({ x: 500, y: 400 }, { x: 540, y: 410 }), orbit: () => rig.orbit(30, 0), zoom: () => rig.zoom(1.4, 500, 400), turn: () => rig.rotate(0.3), fit: () => rig.fit(),
  };
  for (const [name, move] of Object.entries(gestures)) {
    const p = outline[0]!, from = rig.project(p);
    move();
    // The stage skips the labels on a frame that says nothing moved.
    expect([name, rig.tick(0.016, still)]).toEqual([name, true]);
    expect(apart(rig.project(p), from)).toBeGreaterThan(0.5);
    settle(rig);
    expect(rig.tick(0.016, still)).toBe(false);
  }
});

test('a wheel keeps easing instead of jumping to where it will end', () => {
  const rig = new Rig(view); rig.resize(frames.desktop!); settle(rig);
  const p = outline[0]!, from = rig.project(p);
  rig.zoom(1.5, 200, 200); rig.slide({ x: 200, y: 200 }, { x: 201, y: 200 }); rig.tick(0, false);
  expect(apart(rig.project(p), from)).toBeLessThan(2);
});

test('an icon sits on its device, and only falls back to its room without one', () => {
  const { pins, at } = make(items('a', 'a', 'a'));
  const device: Spot = { x: 100, y: 120 };
  pins.layout(600, 400, (_, item) => item === 1 ? { ...device, exact: true } : { x: 300, y: 200 });
  expect(at(1)).toEqual(device);
  expect(at(0)).toEqual({ x: 277, y: 200 });
  expect(at(2)).toEqual({ x: 323, y: 200 });
});

test('icons leave with their device and stay whole tap targets near the edge', () => {
  const { pins, at, shown } = make(items('a', 'b'));
  pins.layout(600, 400, (_, item) => item ? { x: -1, y: 50, exact: true } : { x: 5, y: 399, exact: true });
  expect(shown(1)).toBe(false);
  expect(at(0)).toEqual({ x: 26, y: 374 });
});

test('crowded icons never overlap, even when a line cannot hold them', () => {
  const { pins, at } = make(items(...Array<string>(12).fill('a')));
  pins.layout(360, 300, () => ({ x: 180, y: 150 }));
  for (let i = 0; i < 12; i++) for (let j = 0; j < i; j++) expect(apart(at(i), at(j))).toBeGreaterThanOrEqual(44);
});

test('parting moves both by half and leaves the rest alone', () => {
  const points = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 200, y: 0 }];
  expect(part(points, 46, () => {})).toBe(true);
  expect(points).toEqual([{ x: -8, y: 0 }, { x: 38, y: 0 }, { x: 200, y: 0 }]);
});

for (const [name, frame] of Object.entries(frames)) test(`${name}: icons follow their devices smoothly through a whole orbit, zoom and pan`, () => {
  // Made up. The first two stand close enough to touch on a phone.
  const devices = [[-1.2, 0.9, 2.1], [0.6, 0.2, 1.2], [3, 0.3, -2], [-4, 0.1, -1.5], [-5, 0.2, 2.6]].map(([x, y, z]) => new Vector3(x, y, z));
  const rig = new Rig(view); rig.resize(frame); settle(rig);
  const { pins, at, shown } = make(items('a', 'b', 'c', 'd', 'e'));
  const spot = (i: number): Spot => { const p = rig.project(devices[i]!); return { x: p.x - frame.x, y: p.y - frame.y }; };
  let last: { icon: Spot; device: Spot; shown: boolean }[] = [];
  const step = (move: () => void) => {
    move(); rig.tick(0.016, false);
    pins.layout(frame.width, frame.height, (_, i) => ({ ...spot(i!), exact: true }));
    const now = devices.map((_, i) => ({ icon: at(i), device: spot(i), shown: shown(i) })), all = now.every((p) => p.shown) && last.every((p) => p.shown);
    now.forEach((a, i) => {
      if (!a.shown) return;
      const near = now.some((b, j) => j !== i && b.shown && apart(a.device, b.device) < 90);
      const edge = Math.min(a.device.x, a.device.y, frame.width - a.device.x, frame.height - a.device.y) < 26;
      if (!near && !edge) expect(apart(a.icon, a.device)).toBeLessThan(0.2);
      expect(apart(a.icon, a.device)).toBeLessThan(46);
      now.slice(0, i).forEach((b) => { if (b.shown) expect(apart(a.icon, b.icon)).toBeGreaterThanOrEqual(44); });
      // An icon may only travel a little further than the devices did.
      if (last.length && all) expect(apart(a.icon, last[i]!.icon)).toBeLessThan(6 + 2.5 * Math.max(...now.map((p, j) => apart(p.device, last[j]!.device))));
    });
    last = now;
  };
  for (let i = 0; i < 520; i++) step(() => rig.orbit(2, i % 200 < 100 ? 1 : -1));
  for (let i = 0; i < 60; i++) step(() => { rig.zoom(i < 30 ? 1.03 : 1 / 1.03, frame.width / 2, frame.height / 2); rig.slide({ x: 400, y: 300 }, { x: i < 30 ? 402 : 398, y: 301 }); });
});

for (const direction of [1, -1]) test(`two fingers turn the house with them on the very next frame (${direction})`, () => {
  let fits = 0;
  const rig = new Rig({ centre: view.centre, get outline() { fits++; return outline; } } as unknown as View);
  rig.resize(frames.desktop!); rig.plan(true); settle(rig);
  const bearing = () => {
    const left = rig.project(new Vector3(-3, 0, 0)), right = rig.project(new Vector3(3, 0, 0));
    return Math.atan2(right.y - left.y, right.x - left.x);
  };
  const start = bearing(), middle = { x: 640, y: 440 }; fits = 0;
  for (let i = 0; i < 8; i++) rig.pinch(1, direction * 0.05, middle, middle);
  expect(rig.tick(0, false)).toBe(true);
  expect(bearing() - start).toBeCloseTo(direction * 0.4, 5);
  // Fitting the house again would pull it out from under the fingers.
  expect(fits).toBe(0);
  settle(rig);
  expect(bearing() - start).toBeCloseTo(direction * 0.4, 5);
});

const controls = [
  { x: 12, y: 62, width: 48, height: 204 },
  { x: 12, y: 274, width: 96, height: 46 },
];
const clearOfControls = (p: Spot) => controls.every((r) =>
  p.x + 22 <= r.x || p.x - 22 >= r.x + r.width || p.y + 22 <= r.y || p.y - 22 >= r.y + r.height);

test('equipment clears a toolbar by the nearest edge and hides when the device is covered', () => {
  const { pins, at, shown } = make(items('a', 'b', 'c', 'd', 'e'));
  const devices = [[66, 120], [54, 190], [90, 265], [100, 339], [200, 150]];
  const layout = () => pins.layout(480, 400, (_, i) => ({ x: devices[i!]![0]!, y: devices[i!]![1]!, exact: true }));
  pins.avoid(controls); layout();
  expect(at(0)).toEqual({ x: 82, y: 120 });
  expect(shown(1)).toBe(false);
  expect(at(2)).toEqual({ x: 90, y: 252 });
  expect(at(3)).toEqual({ x: 100, y: 342 });
  expect(at(4)).toEqual({ x: 200, y: 150 });
  pins.avoid([]); layout();
  expect(shown(1)).toBe(true);
  expect(at(0)).toEqual({ x: 66, y: 120 });
});

test('targets follow devices around corners, along both controls and across the clear area edge', () => {
  const sweep = (from: Spot, step: Spot, count: number, neighbours: Spot[]) => {
    const { pins, shown, at } = make(items('a', ...neighbours.map((_, i) => String(i))));
    pins.avoid(controls);
    const prev: (Spot | null)[] = [];
    for (let n = 0; n <= count; n++) {
      const x = from.x + step.x * n, y = from.y + step.y * n;
      const devices = [{ x, y }, ...neighbours.map((offset) => ({ x: x + offset.x, y: y + offset.y }))];
      pins.layout(480, 400, (_, i) => ({ ...devices[i!]!, exact: true }));
      for (let i = 0; i < devices.length; i++) {
        const last = prev[i];
        if (!shown(i)) { prev[i] = null; continue; }
        const p = prev[i] = at(i);
        expect(clearOfControls(p)).toBe(true);
        expect(Math.min(p.x, p.y, 480 - p.x, 400 - p.y)).toBeGreaterThanOrEqual(26);
        if (!neighbours.length) {
          const bounded = { x: Math.max(x, 26), y: Math.max(y, 26) };
          expect(apart(p, bounded)).toBeLessThan(22.25);
        }
        if (last) expect(apart(last, p)).toBeLessThan(Math.hypot(step.x, step.y) + 4);
        for (let j = 0; j < i; j++) if (prev[j]) expect(apart(prev[j]!, p)).toBeGreaterThanOrEqual(44);
      }
    }
  };
  for (const y of [35, 45, 53, 61, 100, 248, 255, 263, 271, 275, 300, 328, 337, 343]) {
    sweep({ x: -1, y }, { x: 1, y: 0 }, 160, []);
  }
  for (const x of [8, 52, 62, 72, 81, 90, 108, 115, 125, 130]) {
    sweep({ x, y: 365 }, { x: 0, y: -1 }, 366, []);
  }
  sweep({ x: 170, y: 155 }, { x: -1, y: 0 }, 175, [{ x: 32, y: 12 }]);
  sweep({ x: 0, y: 155 }, { x: 1, y: 0 }, 175, [{ x: 32, y: 12 }]);
  sweep({ x: 73, y: 20 }, { x: 0, y: 1 }, 340, [{ x: 24, y: 32 }]);
  sweep({ x: 139, y: 213 }, { x: -1, y: 1 }, 140, [{ x: 31, y: -20 }]);
});

test('an unchanged layout skips inline style writes', () => {
  const { pins } = make(items('a', 'b'));
  pins.avoid(controls);
  const layout = () => pins.layout(480, 400, (_, i) => ({ x: i ? 42 : 71, y: 140, exact: true }));
  layout();
  for (const node of (pins.layer as unknown as Node).children) Object.freeze(node.style);
  layout();
});

test('two controls cannot push a target back under each other at the area edge', () => {
  const { pins, shown } = make(items('a'));
  pins.avoid(controls.map((r) => ({ ...r, x: 40 })));
  pins.layout(480, 400, () => ({ x: 26, y: 252, exact: true }));
  expect(shown(0)).toBe(false);
});

test('icons that come back beside the toolbar stay far enough apart to tap', () => {
  const { pins, at, shown } = make(items('a', 'b'));
  pins.avoid(controls);
  for (let x = 40; x < 110; x++) {
    pins.layout(480, 400, (_, i) => i ? { x: x + 1, y: 250, exact: true } : { x, y: 270, exact: true });
    if (shown(0) && shown(1)) expect(Math.max(Math.abs(at(0).x - at(1).x), Math.abs(at(0).y - at(1).y))).toBeGreaterThan(31);
    for (const i of [0, 1]) if (shown(i)) expect(clearOfControls(at(i))).toBe(true);
  }
});

test('every kind of equipment has a glyph, and an appliance says what it is doing', () => {
  const kinds = ['fan', 'heater', 'heatpump', 'dishwasher', 'dryer', 'washer', 'printer', 'appliance'] as const;
  const pins = new Pins(new Node() as unknown as HTMLElement, () => {});
  const equipment: Item[] = kinds.map((kind) => ({ room: 'a', name: kind, kind, on: false, unavailable: kind === 'printer', status: kind === 'fan' ? undefined : 'Ready' }));
  pins.update({ rooms: [], equipment } as unknown as State);
  const mains = (pins.layer as unknown as Node).children.map((node) => node.children[0]!);
  expect(mains.map((main) => main.children[0]!.children.length)).toEqual(kinds.map(() => 1));
  expect([mains[0]!.title, mains[3]!.title, mains[6]!.title]).toEqual(['fan, Off', 'dishwasher, Ready', 'printer, Unavailable']);
});
