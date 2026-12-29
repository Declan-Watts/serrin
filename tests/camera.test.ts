import { expect, test } from 'bun:test';
import { Box3, Vector3 } from 'three';
import { Rig, type Frame } from '../src/scene/camera';
import type { View } from '../src/scene/view';

const outline = [-7, 7].flatMap(x => [0, 2.7].flatMap(y => [-5, 5].map(z => new Vector3(x, y, z))));
const view = { outline, centre: new Vector3(0, 0.3, 0) } as unknown as View;
const layouts: Record<string, Frame> = {
  desktop: { x: 0, y: 56, width: 1276, height: 770, canvasWidth: 1600, canvasHeight: 900 },
  tablet: { x: 0, y: 130, width: 820, height: 700, canvasWidth: 820, canvasHeight: 1180 },
  phone: { x: 0, y: 150, width: 390, height: 330, canvasWidth: 390, canvasHeight: 844 },
};
const alone = ({ width, height }: Frame): Frame => ({ x: 0, y: 0, width, height, canvasWidth: width, canvasHeight: height });

function rig(frame: Frame): Rig {
  const made = new Rig(view);
  made.resize(frame);
  made.jump();
  return made;
}

for (const [name, frame] of Object.entries(layouts)) {
  test(`${name}: a larger canvas leaves the home exactly where it was`, () => {
    const full = rig(frame), small = rig(alone(frame));
    const check = () => {
      for (const p of outline) {
        const a = full.project(p), b = small.project(p);
        expect(a.x - frame.x).toBeCloseTo(b.x, 3);
        expect(a.y - frame.y).toBeCloseTo(b.y, 3);
      }
    };
    check();
    for (const p of outline) {
      const { x, y } = full.project(p);
      expect(x).toBeGreaterThan(frame.x);
      expect(x).toBeLessThan(frame.x + frame.width);
      expect(y).toBeGreaterThan(frame.y);
      expect(y).toBeLessThan(frame.y + frame.height);
    }
    for (const [r, x, y] of [[full, frame.x, frame.y], [small, 0, 0]] as const) {
      r.rotate(0.6);
      r.zoom(1.8, x + 90, y + 120);
      r.slide({ x: x + 90, y: y + 120 }, { x: x + 114, y: y + 108 });
      r.jump();
    }
    check();
  });

  test(`${name}: a touch anywhere on the canvas finds the point drawn there`, () => {
    const full = rig(frame);
    const { x, y } = full.project(outline[3]);
    expect(full.ray(x, y).distanceToPoint(outline[3])).toBeLessThan(1e-3);
    // Beyond the clear area the picture carries on without being cut or stretched.
    const ray = full.ray(frame.canvasWidth - 4, frame.canvasHeight - 4);
    const on = full.project(ray.at(30, new Vector3()));
    expect(on.x).toBeCloseTo(frame.canvasWidth - 4, 2);
    expect(on.y).toBeCloseTo(frame.canvasHeight - 4, 2);
  });

  test(`${name}: one unit is as wide as it is tall, and thin lines keep their size`, () => {
    const full = rig(frame), { camera } = full, middle = new Vector3(0, 0, -40).applyMatrix4(camera.matrixWorld);
    const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0), up = new Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    const at = full.project(middle), across = full.project(middle.clone().add(right)).x - at.x, tall = at.y - full.project(middle.clone().add(up)).y;
    expect(across).toBeCloseTo(tall, 3);
    // Views turn pixels into world units with the field of view and the canvas height.
    expect(1 / tall).toBeCloseTo(2 * Math.tan(camera.fov * Math.PI / 360) * 40 / frame.canvasHeight, 6);
  });
}

test('the whole home fits after insets are set', () => {
  const frame = layouts.desktop, made = new Rig(view);
  made.insets = { left: 68, right: 18, top: 0, bottom: 48 };
  made.resize(frame);
  made.jump();
  const seen = new Box3().setFromPoints(outline.map(p => { const { x, y } = made.project(p); return new Vector3(x, y, 0); }));
  expect(seen.min.x).toBeGreaterThan(frame.x + 68);
  expect(seen.max.x).toBeLessThan(frame.x + frame.width - 18);
  expect(seen.min.y).toBeGreaterThan(frame.y);
  expect(seen.max.y).toBeLessThan(frame.y + frame.height - 48);
});

test('two fingers keep the floor under them, and nothing moves once they stop', () => {
  const frame = layouts.desktop, made = rig(frame);
  const floor = (x: number, y: number) => { const r = made.ray(x, y); return r.at(-r.origin.y / r.direction.y, new Vector3()); };
  let from = { x: 700, y: 420 };
  const held = floor(from.x, from.y);
  for (let i = 0; i < 20; i++) {
    const to = { x: from.x + 3, y: from.y - 2 };
    made.pinch(1.02, 0.03, from, to);
    from = to;
    made.tick(0.016, false);
    const now = made.project(held);
    expect(Math.hypot(now.x - to.x, now.y - to.y)).toBeLessThan(0.05);
  }
  const before = made.project(outline[0]);
  for (let i = 0; i < 30; i++) expect(made.tick(0.016, false)).toBe(false);
  expect(made.project(outline[0]).distanceTo(before)).toBe(0);
});

test('a mouse turn leaves nothing to ease', () => {
  const made = rig(layouts.desktop);
  for (let i = 0; i < 10; i++) { made.orbit(12, 3); made.tick(0.016, false); }
  expect(made.tick(0.016, false)).toBe(false);
});

for (const [name, start] of [['zoom', (r: Rig) => r.zoom(1.25)], ['turn', (r: Rig) => r.rotate(Math.PI / 4)], ['floor plan', (r: Rig) => r.plan(true)]] as const) test(`two fingers stop a ${name} that is still under way`, () => {
  const made = rig(layouts.desktop), from = { x: 350, y: 300 }, to = { x: 356, y: 305 };
  start(made); made.tick(0.016, false);
  const ray = made.ray(from.x, from.y), held = ray.at(-ray.origin.y / ray.direction.y, new Vector3());
  made.pinch(1.03, 0.05, from, to); made.tick(0.016, false);
  for (let i = 0; i < 60; i++) made.tick(0.016, false);
  const now = made.project(held); expect(Math.hypot(now.x - to.x, now.y - to.y)).toBeLessThan(0.1);
});

test('one finger left over from a twist carries on from the same picture', () => {
  const made = rig(layouts.desktop), middle = { x: 638, y: 440 };
  for (let i = 0; i < 18; i++) { made.pinch(1, 0.05, middle, middle); made.tick(0.016, false); }
  const before = outline.map(p => made.project(p)); made.orbit(1, 0); made.tick(0.016, false);
  outline.forEach((p, i) => expect(made.project(p).distanceTo(before[i])).toBeLessThan(8));
});
