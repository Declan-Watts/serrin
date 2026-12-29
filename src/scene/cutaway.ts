import {
  Box3, BufferGeometry, Color, Float32BufferAttribute, Group, InstancedMesh, type Material, Matrix4, Mesh, MeshStandardMaterial, type Object3D, Plane, ShapeUtils, Vector2, Vector3,
} from 'three';
import { ease } from './view';

/**
 * Lowers the walls of an owner's model that stand between the camera and the rooms.
 *
 * A wall is any glTF node with `extras.serrinWall`. The tag covers the node and everything below it,
 * so trims, frames and glass can simply be children. A tag further down starts a separate wall.
 *
 *   "+x" "-x" "+z" "-z"  the side of the home it stands on, in glTF axes (Y is up)
 *   [x, z]               the same for an angled wall, as a direction pointing outdoors
 *   "auto" or true       an outer wall whose side is worked out from its shape and position
 *   "inner"              a wall between rooms, always shown low
 *
 * Anything else is ignored, and a model without tags is left exactly as it was.
 */
export const WALL_TAG = 'serrinWall';

/** Heights as a share of the full wall, matching the built-in house. */
const LOW = 0.18, HALF = 0.365;

type Side = Vector2 | 'auto' | 'inner';
const SIDES: Record<string, readonly [number, number]> = { '+x': [1, 0], '-x': [-1, 0], '+z': [0, 1], '-z': [0, -1] };

function readSide(tag: unknown): Side | null {
  if (tag === true || tag === 'auto') return 'auto';
  if (tag === 'inner') return 'inner';
  if (typeof tag === 'string') return Object.hasOwn(SIDES, tag) ? new Vector2(...SIDES[tag]!) : null;
  if (!Array.isArray(tag) || tag.length !== 2 || !tag.every((n) => Number.isFinite(n))) return null;
  const side = new Vector2(tag[0] as number, tag[1] as number); return side.lengthSq() > 0 ? side.normalize() : null;
}

interface Wall {
  node: Object3D; side: Side; box: Box3; plane: Plane; height: number; cap: Mesh;
  /** Solid triangles in world space, nine numbers each, and the colour of each one. */
  triangles: number[]; colours: Color[];
}

const materialsOf = (o: Object3D): Material[] => 'material' in o ? ([] as Material[]).concat(o.material as Material | Material[]) : [];
const seeThrough = (m: Material): boolean => m.transparent || ('transmission' in m && (m.transmission as number) > 0);

/** Notes the shape of one mesh, for its extent and for the caps that close it when it is cut. */
function measure(wall: Wall, mesh: Mesh): void {
  const { index, attributes } = mesh.geometry, count = index ? index.count : attributes.position?.count ?? 0, material = materialsOf(mesh);
  const solid = !material.some(seeThrough), first = material[0], colour = first && 'color' in first && first.color instanceof Color ? first.color : new Color(1, 1, 1);
  const world = new Matrix4(), corner = [new Vector3(), new Vector3(), new Vector3()] as const;
  for (let n = 0; n < (mesh instanceof InstancedMesh ? mesh.count : 1); n++) {
    if (mesh instanceof InstancedMesh) { mesh.getMatrixAt(n, world); world.premultiply(mesh.matrixWorld); } else world.copy(mesh.matrixWorld);
    // Mirrored parts wind the other way round.
    const order = world.determinant() < 0 ? [0, 2, 1] as const : [0, 1, 2] as const;
    for (let i = 0; i + 2 < count; i += 3) {
      corner.forEach((p, k) => { mesh.getVertexPosition(index ? index.getX(i + k) : i + k, p).applyMatrix4(world); wall.box.expandByPoint(p); });
      if (solid) { for (const k of order) wall.triangles.push(corner[k].x, corner[k].y, corner[k].z); wall.colours.push(colour); }
    }
  }
}

/** One stretch of the outline where a triangle meets the cut. Points are (x, -z), so seen from above. */
interface Edge { from: string; to: string; point: Vector2; triangle: number }

/** Closed outlines of the solid at height `y`: anticlockwise around material, clockwise around holes. */
function outlines(t: readonly number[], y: number): Edge[][] {
  const crossing = (low: number, high: number): Vector2 => { const k = (y - t[low + 1]!) / (t[high + 1]! - t[low + 1]!); return new Vector2(t[low]! + (t[high]! - t[low]!) * k, -(t[low + 2]! + (t[high + 2]! - t[low + 2]!) * k)); };
  const key = (p: Vector2): string => Math.round(p.x * 1e4) + ',' + Math.round(p.y * 1e4);
  const leaving = new Map<string, Edge[]>(), loops: Edge[][] = [];
  for (let i = 0; i < t.length; i += 9) {
    let rise: Vector2 | null = null, fall: Vector2 | null = null;
    for (let e = 0; e < 3; e++) {
      const p = i + e * 3, q = i + ((e + 1) % 3) * 3, under = t[p + 1]! <= y; if (under === t[q + 1]! <= y) continue;
      if (under) rise = crossing(p, q); else fall = crossing(q, p);
    }
    if (!rise || !fall) continue;
    const from = key(fall), to = key(rise); if (from === to) continue;
    const edge: Edge = { from, to, point: fall, triangle: i / 9 }, list = leaving.get(from); if (list) list.push(edge); else leaving.set(from, [edge]);
  }
  // Follow the edges, taking out a loop each time the path meets itself. Open shells leave no loop.
  for (const list of leaving.values()) while (list.length) {
    const path: Edge[] = []; let edge = list.pop();
    while (edge) { const to: string = edge.to; path.push(edge); const start = path.findIndex((e) => e.from === to); if (start >= 0) loops.push(path.splice(start)); edge = leaving.get(to)?.pop(); }
  }
  return loops;
}

function contains(outline: readonly Vector2[], p: Vector2): boolean {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) { const a = outline[i]!, b = outline[j]!; if (a.y > p.y !== b.y > p.y && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside; }
  return inside;
}

/** The flat top that closes a cut wall, so it looks solid instead of hollow. */
function capGeometry(wall: Wall, y: number): BufferGeometry {
  const solids: { points: Vector2[]; area: number; colour: Color; holes: Vector2[][] }[] = [], holes: { points: Vector2[]; area: number }[] = [];
  for (const loop of outlines(wall.triangles, y)) {
    if (loop.length < 3) continue;
    const points = loop.map((e) => e.point), area = ShapeUtils.area(points);
    if (area > 1e-6) solids.push({ points, area, colour: wall.colours[loop[0]!.triangle]!, holes: [] }); else if (area < -1e-6) holes.push({ points, area: -area });
  }
  solids.sort((a, b) => a.area - b.area);
  for (const hole of holes) solids.find((s) => s.area > hole.area && contains(s.points, hole.points[0]!))?.holes.push(hole.points);
  const position: number[] = [], normal: number[] = [], colour: number[] = [];
  for (const solid of solids) {
    const faces = ShapeUtils.triangulateShape(solid.points, solid.holes), all = [solid.points, ...solid.holes].flat();
    for (const face of faces) {
      const [a, b, c] = face.map((i) => all[i]!) as [Vector2, Vector2, Vector2], up = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0;
      for (const p of up ? [a, b, c] : [a, c, b]) { position.push(p.x, y, -p.y); normal.push(0, 1, 0); colour.push(solid.colour.r, solid.colour.g, solid.colour.b); }
    }
  }
  const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(position, 3)); g.setAttribute('normal', new Float32BufferAttribute(normal, 3)); g.setAttribute('color', new Float32BufferAttribute(colour, 3)); return g;
}

/** The side of the home an untold outer wall stands on: across its length, away from the middle. */
function guessSide(box: Box3, centre: Vector3): Vector2 {
  const size = box.getSize(new Vector3()), mid = box.getCenter(new Vector3()), x = mid.x - centre.x, z = mid.z - centre.z;
  if (size.z > size.x * 2) return new Vector2(Math.sign(x), 0);
  if (size.x > size.z * 2) return new Vector2(0, Math.sign(z));
  return new Vector2(x, z).normalize();
}

export class Cutaway {
  /** Tops of the cut walls, in world space. Add this to the scene beside the model. */
  readonly caps = new Group();
  private readonly parts = new Map<Object3D, Wall>(); private readonly materials: Material[] = [];
  private readonly capMaterial = new MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
  private readonly base: number; private readonly full: number; private readonly top: number; private placed = false;

  /** Returns null when the model has no tagged walls. The renderer needs `localClippingEnabled`. */
  static from(root: Object3D, centre: Vector3, floor = -Infinity): Cutaway | null {
    const walls: Wall[] = [], parts = new Map<Object3D, Wall>(); root.updateWorldMatrix(true, true);
    const visit = (o: Object3D, above: Wall | null): void => {
      let wall = above; const side = readSide(o.userData[WALL_TAG]);
      if (side) { wall = { node: o, side, box: new Box3(), plane: new Plane(new Vector3(0, -1, 0), 0), height: 0, cap: new Mesh(), triangles: [], colours: [] }; walls.push(wall); }
      if (wall && 'material' in o) { parts.set(o, wall); if (o instanceof Mesh) measure(wall, o as Mesh); }
      for (const child of o.children) visit(child, wall);
    };
    visit(root, null);
    const used = walls.filter((w) => !w.box.isEmpty()); return used.length ? new Cutaway(used, parts, centre, floor) : null;
  }

  private constructor(private readonly walls: readonly Wall[], parts: ReadonlyMap<Object3D, Wall>, private readonly centre: Vector3, floor: number) {
    const all = walls.reduce((box, w) => box.union(w.box), new Box3());
    // One set of heights for the whole home keeps trims and glass level with the wall they belong to.
    this.top = all.max.y; this.base = floor < this.top ? Math.max(all.min.y, floor) : all.min.y; this.full = this.top + 0.02;
    for (const w of walls) {
      if (w.side === 'auto') w.side = guessSide(w.box, centre);
      w.height = w.plane.constant = this.full;
      // Shadows come from the full wall, so the cut face must not sit in the shadow of what was removed.
      w.cap.geometry.dispose(); w.cap.geometry = new BufferGeometry(); w.cap.material = this.capMaterial; w.cap.castShadow = w.cap.receiveShadow = false; w.cap.visible = false; this.caps.add(w.cap);
    }
    // Other objects may share a wall's material, so each wall gets its own copy to clip.
    const copies = new Map<Wall, Map<Material, Material>>();
    for (const [o, w] of parts) {
      if (!walls.includes(w)) continue;
      this.parts.set(o, w); const mine = copies.get(w) ?? new Map<Material, Material>(); copies.set(w, mine);
      const copy = (m: Material): Material => { let c = mine.get(m); if (!c) { c = m.clone(); c.clippingPlanes = [w.plane]; c.clipShadows = false; mine.set(m, c); this.materials.push(c); } return c; };
      const mesh = o as Mesh; mesh.material = Array.isArray(mesh.material) ? mesh.material.map(copy) : copy(mesh.material);
    }
  }

  private goal(wall: Wall, x: number, z: number, top: boolean): number {
    const { side } = wall, share = (k: number): number => this.base + (this.top - this.base) * k;
    if (top || !(side instanceof Vector2)) return share(HALF);
    return side.x * x + side.y * z > -0.08 ? share(LOW) : this.full;
  }

  /** Eases walls towards where they belong for a camera at `eye`. Returns true while another frame is needed. */
  tick(dt: number, eye: Vector3, top: boolean, still: boolean): boolean {
    const dx = eye.x - this.centre.x, dz = eye.z - this.centre.z, l = Math.hypot(dx, dz) || 1, jump = still || !this.placed; let busy = false; this.placed = true;
    for (const w of this.walls) {
      const goal = this.goal(w, dx / l, dz / l, top); if (w.height === goal) continue;
      w.height = jump ? goal : ease(w.height, goal, dt, 9); w.plane.constant = w.height; if (!jump) busy = true;
      w.cap.geometry.dispose(); w.cap.geometry = capGeometry(w, w.height); w.cap.visible = w.cap.geometry.getAttribute('position').count > 0;
    }
    return busy;
  }

  /** True when this point of the model has been cut away. */
  hides(object: Object3D, point: Vector3): boolean { const w = this.parts.get(object); return !!w && point.y > w.height; }
  /** The tagged node a cap belongs to. */
  wallOf(cap: Object3D): Object3D | null { return this.walls.find((w) => w.cap === cap)?.node ?? null; }

  dispose(): void { for (const w of this.walls) w.cap.geometry.dispose(); this.capMaterial.dispose(); this.materials.forEach((m) => m.dispose()); this.caps.removeFromParent(); }
}
