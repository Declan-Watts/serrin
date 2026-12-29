import { expect, test } from 'bun:test';
import {
  Box3, BoxGeometry, ExtrudeGeometry, Group, Mesh, MeshStandardMaterial, type Object3D, Path, Raycaster, Shape, Vector3,
} from 'three';
import { Cutaway } from '../src/scene/cutaway';
import { readModel } from '../src/scene/model';
import { exampleModel } from '../tools/example';

const paint = () => new MeshStandardMaterial({ color: 0xccbbaa });
const middle = new Vector3(0, 1, 0);
const north = new Vector3(0, 10, -20), south = new Vector3(0, 10, 20), above = new Vector3(0, 30, 0);
// Shares of a wall that is one unit tall, standing on zero.
const LOW = 0.18, HALF = 0.365;

function block(w: number, h: number, d: number, x: number, z: number, tag?: unknown, material = paint()): Mesh {
  const mesh = new Mesh(new BoxGeometry(w, h, d), material);
  mesh.position.set(x, h / 2, z);
  if (tag !== undefined) mesh.userData.serrinWall = tag;
  return mesh;
}
function home(...parts: Object3D[]): Group {
  const root = new Group();
  root.add(...parts);
  return root;
}
/** The height a wall is currently cut at, found the way picking sees it. */
function height(cut: Cutaway, wall: Object3D): number {
  let low = -1, high = 10;
  for (let i = 0; i < 40; i++) {
    const y = (low + high) / 2;
    if (cut.hides(wall, new Vector3(0, y, 0))) high = y; else low = y;
  }
  return low;
}
function capArea(cut: Cutaway): number {
  let total = 0;
  for (const cap of cut.caps.children as Mesh[]) {
    const p = cap.geometry.getAttribute('position');
    for (let i = 0; i < (p?.count ?? 0); i += 3) {
      const [a, b, c] = [0, 1, 2].map(k => new Vector3().fromBufferAttribute(p, i + k)) as [Vector3, Vector3, Vector3];
      const face = b.sub(a).cross(c.sub(a));
      expect(face.y).toBeGreaterThanOrEqual(0);
      total += face.length() / 2;
    }
  }
  return total;
}
/** The example GLB with extras written on some of its nodes. */
function tagged(extras: Record<number, unknown>): ArrayBuffer {
  const file = exampleModel(), size = new DataView(file.buffer).getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(file.subarray(20, 20 + size)));
  for (const [node, value] of Object.entries(extras)) gltf.nodes[node].extras = value;
  const json = new TextEncoder().encode(JSON.stringify(gltf)), length = Math.ceil(json.length / 4) * 4, rest = file.subarray(20 + size);
  const out = new Uint8Array(20 + length + rest.length), view = new DataView(out.buffer);
  [0x46546c67, 2, out.length, length, 0x4e4f534a].forEach((value, i) => view.setUint32(i * 4, value, true));
  out.fill(32, 20, 20 + length);
  out.set(json, 20);
  out.set(rest, 20 + length);
  return out.buffer;
}

test('a model without valid wall tags is left alone', () => {
  for (const tag of [undefined, 'up', 'toString', '', false, 3, null, [0, 0], [1], [1, NaN], { side: '+x' }]) {
    const material = paint(), wall = block(8, 1, 0.1, 0, -3, tag, material);
    expect(Cutaway.from(home(wall), middle)).toBeNull();
    expect(wall.material).toBe(material);
  }
});

test('near walls drop, far walls stay, and they swap as the camera goes round', () => {
  const back = block(8, 1, 0.1, 0, -3, '-z'), front = block(8, 1, 0.1, 0, 3, '+z');
  const cut = Cutaway.from(home(back, front), middle)!;
  expect(cut.tick(0.016, south, false, false)).toBe(false);
  expect(height(cut, front)).toBeCloseTo(LOW);
  expect(height(cut, back)).toBeGreaterThan(1);

  expect(cut.tick(0.016, north, false, false)).toBe(true);
  expect(height(cut, front)).toBeGreaterThan(LOW);
  expect(height(cut, front)).toBeLessThan(1);
  expect(height(cut, back)).toBeGreaterThan(LOW);
  let frames = 0;
  while (cut.tick(0.016, north, false, false)) expect(++frames).toBeLessThan(200);
  expect(height(cut, front)).toBeGreaterThan(1);
  expect(height(cut, back)).toBeCloseTo(LOW);
});

test('reduced motion moves walls in one step', () => {
  const back = block(8, 1, 0.1, 0, -3, '-z');
  const cut = Cutaway.from(home(back), middle)!;
  cut.tick(0.016, south, false, true);
  expect(cut.tick(0.016, north, false, true)).toBe(false);
  expect(height(cut, back)).toBeCloseTo(LOW);
});

test('looking straight down lowers every wall to one height', () => {
  const walls = [block(8, 1, 0.1, 0, -3, '-z'), block(8, 1, 0.1, 0, 3, '+z'), block(0.1, 1, 6, -4, 0, [-1, 0]), block(0.1, 1, 6, 1, 0, 'inner')];
  const cut = Cutaway.from(home(...walls), middle)!;
  cut.tick(0.016, above, true, false);
  for (const wall of walls) expect(height(cut, wall)).toBeCloseTo(HALF);
  cut.tick(0.016, south, false, true);
  expect(height(cut, walls[3]!)).toBeCloseTo(HALF);
});

test('auto works out the side from shape and position', () => {
  const back = block(8, 1, 0.1, 0, -3, 'auto'), west = block(0.1, 1, 6, -4, 0, true);
  const cut = Cutaway.from(home(back, west), middle)!;
  cut.tick(0.016, new Vector3(20, 10, 20), false, false);
  expect(height(cut, back)).toBeGreaterThan(1);
  expect(height(cut, west)).toBeGreaterThan(1);
  cut.tick(0.016, new Vector3(-20, 10, 20), false, true);
  expect(height(cut, back)).toBeGreaterThan(1);
  expect(height(cut, west)).toBeCloseTo(LOW);
});

test('glass and trims follow their wall without changing shared materials or shadows', () => {
  const shared = paint(), clear = new MeshStandardMaterial({ transparent: true, opacity: 0.2 });
  const wall = home(block(8, 1, 0.1, 0, 3, undefined, shared), block(1, 0.4, 0.02, 0, 3, undefined, clear), block(1, 0.1, 0.2, 0, 3, undefined, shared));
  wall.userData.serrinWall = '+z';
  const table = block(1, 1, 1, 0, 0, undefined, shared), cut = Cutaway.from(home(wall, table), middle)!;
  for (const part of wall.children as Mesh[]) part.castShadow = true;
  cut.tick(0.016, south, false, false);
  for (const part of wall.children as Mesh[]) {
    const material = part.material as MeshStandardMaterial;
    expect(height(cut, part)).toBeCloseTo(LOW);
    expect(material.clippingPlanes?.[0]?.constant).toBeCloseTo(LOW);
    // Only the picture is clipped: the full wall still casts its shadow.
    expect(material.clipShadows).toBe(false);
    expect(part.castShadow && part.visible).toBe(true);
  }
  expect(table.material).toBe(shared);
  expect(shared.clippingPlanes).toBeNull();
  expect(cut.hides(table, new Vector3(0, 0.9, 0))).toBe(false);
  // The solid wall is closed off. The glass is not.
  expect(capArea(cut)).toBeCloseTo(0.8);
});

test('a cut wall is closed on top but open at the doorway', () => {
  const shape = new Shape();
  shape.moveTo(0, 0).lineTo(3, 0).lineTo(3, 0.8).lineTo(4, 0.8).lineTo(4, 0).lineTo(8, 0).lineTo(8, 1).lineTo(0, 1).closePath();
  const pane = new Path();
  pane.moveTo(5, 0.1).lineTo(5, 0.7).lineTo(6, 0.7).lineTo(6, 0.1).closePath();
  shape.holes.push(pane);
  const wall = new Mesh(new ExtrudeGeometry(shape, { depth: 0.1, bevelEnabled: false }), paint());
  wall.position.set(-4, 0, 3);
  wall.userData.serrinWall = '+z';
  const cut = Cutaway.from(home(wall), middle)!;
  cut.tick(0.016, south, false, false);
  expect(capArea(cut)).toBeCloseTo(0.6);
  cut.tick(0.016, north, false, true);
  expect(capArea(cut)).toBe(0);
});

test('caps close walls that are mirrored, hollow or split by material', () => {
  const mirrored = block(8, 1, 0.1, 0, 3, '+z');
  mirrored.scale.x = -1;
  const halves = new Group();
  for (const start of [0, 18]) {
    const geometry = new BoxGeometry(8, 1, 0.1).translate(0, 0.5, 3);
    geometry.setIndex(Array.from(geometry.index!.array).slice(start, start + 18));
    halves.add(new Mesh(geometry, paint()));
  }
  halves.userData.serrinWall = '+z';
  const square = (s: number) => [[-s, -s], [s, -s], [s, s], [-s, s]] as const;
  const outline = new Shape(), inside = new Path();
  square(2).forEach(([x, y], i) => { if (i) outline.lineTo(x, y); else outline.moveTo(x, y); });
  square(1).forEach(([x, y], i) => { if (i) inside.lineTo(x, y); else inside.moveTo(x, y); });
  outline.holes.push(inside);
  const ring = new Mesh(new ExtrudeGeometry(outline, { depth: 1, bevelEnabled: false }).rotateX(-Math.PI / 2), paint());
  ring.userData.serrinWall = 'inner';
  for (const [wall, area] of [[mirrored, 0.8], [halves, 0.8], [ring, 12]] as const) {
    const cut = Cutaway.from(home(wall), middle)!;
    cut.tick(0.016, south, false, false);
    expect(capArea(cut)).toBeCloseTo(area);
  }
});

test('a ray goes through the removed part and stops at what is left', () => {
  const front = block(8, 1, 0.1, 0, 3, '+z'), floor = block(8, 0.01, 6, 0, 0), root = home(front, floor);
  const cut = Cutaway.from(root, middle, 0)!, caster = new Raycaster();
  cut.tick(0.016, south, false, false);
  cut.caps.updateMatrixWorld(true);
  const first = (from: Vector3, to: Vector3) => {
    caster.set(from, to.clone().sub(from).normalize());
    return caster.intersectObjects([root, cut.caps], true).find(hit => !cut.hides(hit.object, hit.point))!.object;
  };
  expect(first(new Vector3(0, 1.5, 5), new Vector3(0, 0, 1))).toBe(floor);
  expect(first(new Vector3(0, 0.1, 5), new Vector3(0, 0.1, 3))).toBe(front);
  expect(cut.wallOf(first(new Vector3(1, 5, 3), new Vector3(1, 0, 3)))).toBe(front);
  expect(cut.wallOf(floor)).toBeNull();
});

test('heights are measured from the floor, not from foundations', () => {
  const wall = block(8, 2, 0.1, 0, 3, '+z');
  wall.position.y = 0;
  const cut = Cutaway.from(home(wall), middle, 0)!;
  cut.tick(0.016, south, false, false);
  expect(height(cut, wall)).toBeCloseTo(LOW);
});

test('dispose releases the caps and copied materials', () => {
  const wall = block(8, 1, 0.1, 0, 3, '+z'), scene = new Group(), cut = Cutaway.from(home(wall), middle)!;
  scene.add(cut.caps);
  cut.tick(0.016, south, false, false);
  const cap = cut.caps.children[0] as Mesh, gone: string[] = [];
  cap.geometry.addEventListener('dispose', () => gone.push('cap'));
  (cap.material as MeshStandardMaterial).addEventListener('dispose', () => gone.push('cap material'));
  (wall.material as MeshStandardMaterial).addEventListener('dispose', () => gone.push('wall material'));
  cut.dispose();
  expect(gone.sort()).toEqual(['cap', 'cap material', 'wall material']);
  expect(scene.children).toHaveLength(0);
});

test('tags survive loading a GLB, and an untagged GLB has no cutaway', async () => {
  const plain = await readModel(tagged({}));
  expect(Cutaway.from(plain, middle)).toBeNull();

  const root = await readModel(tagged({ 2: { serrinWall: '-z' }, 3: { serrinWall: 'auto' }, 4: { serrinWall: 'inner' } }));
  const walls: Object3D[] = [];
  root.traverse(o => { if (o.userData.serrinWall) walls.push(o); });
  expect(walls).toHaveLength(3);
  const cut = Cutaway.from(root, new Box3().setFromObject(root).getCenter(new Vector3()))!;
  cut.tick(0.016, new Vector3(-20, 10, 20), false, false);
  const [back, west, partition] = walls.map(wall => height(cut, wall)) as [number, number, number];
  expect(back).toBeGreaterThan(partition);
  expect(partition).toBeGreaterThan(west);
});
