import {
  ACESFilmicToneMapping, Box3, Color, DirectionalLight, Group, HemisphereLight, type Light, LoadingManager, Material, Mesh, NoToneMapping, type Object3D, PCFSoftShadowMap, type PerspectiveCamera, PMREMGenerator, PointLight, PropertyBinding,
  type Ray, Raycaster, Scene, SRGBColorSpace, Texture, Vector3, type WebGLRenderer, type WebGLRenderTarget,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { State } from '../types';
import { Cutaway } from './cutaway';
import type { PlanRoom } from './plan';
import { ease, type View } from './view';

/** Refuses any file that points outside itself, before anything is loaded. */
function checkContained(data: ArrayBuffer): void {
  const view = new DataView(data); let text: string;
  if (data.byteLength > 20 && view.getUint32(0, true) === 0x46546c67) { if (view.getUint32(16, true) !== 0x4e4f534a) throw new Error('Unexpected GLB layout'); text = new TextDecoder().decode(new Uint8Array(data, 20, view.getUint32(12, true))); } else text = new TextDecoder().decode(data);
  const json = JSON.parse(text) as { buffers?: { uri?: string }[]; images?: { uri?: string }[] };
  for (const part of [...(json.buffers ?? []), ...(json.images ?? [])]) if (part.uri !== undefined && !part.uri.startsWith('data:')) throw new Error('The model links to another file');
}

export async function readModel(data: ArrayBuffer): Promise<Group> {
  checkContained(data);
  const manager = new LoadingManager(); manager.setURLModifier((url) => { if (/^(blob:|data:)/.test(url)) return url; throw new Error('Outside resources are not allowed'); });
  const gltf = await new GLTFLoader(manager).parseAsync(data, ''), root = new Group(), extra: Object3D[] = []; root.add(gltf.scene);
  root.traverse((o) => { if ('isLight' in o || 'isCamera' in o) extra.push(o); }); extra.forEach((o) => o.removeFromParent());
  root.updateMatrixWorld(true); const box = new Box3().setFromObject(root); if (box.isEmpty()) throw new Error('The model is empty');
  // Any unit, any origin: bring it to a familiar size, centred on the floor.
  const size = box.getSize(new Vector3()), k = 14 / Math.max(size.x, size.z, 1e-6), mid = box.getCenter(new Vector3()); root.scale.setScalar(k); root.position.set(-mid.x * k, -box.min.y * k, -mid.z * k); root.updateMatrixWorld(true); return root;
}

function findRoom(root: Object3D, name: string): Object3D | null {
  const clean = PropertyBinding.sanitizeNodeName(name); let found: Object3D | null = null;
  root.traverse((o) => { if (!found && (o.name === name || o.name === clean || o.userData.name === name)) found = o; }); return found;
}

export function planRooms(root: Object3D, state: State): PlanRoom[] {
  return state.rooms.flatMap((r) => { const o = findRoom(root, r.mesh); if (!o) return []; const b = new Box3().setFromObject(o); return b.isEmpty() ? [] : [{ id: r.id, x0: b.min.x, z0: b.min.z, x1: b.max.x, z1: b.max.z }]; });
}

interface Lit { id: string; box: Box3; lamp: PointLight; goal: number; glow: number; over: number }

/** An owner's own model, lit by one lamp per named room. */
export class ModelView implements View {
  readonly outline: Vector3[] = []; readonly centre = new Vector3(); readonly ready = true; readonly settled = true;
  private readonly scene = new Scene(); private readonly rooms: Lit[] = []; private readonly owner = new Map<Object3D, string>();
  private readonly sun = new DirectionalLight(0xffdfb8, 3); private readonly sky = new HemisphereLight(0xdfe8ff, 0xc79a6a, 1); private readonly environment: WebGLRenderTarget;
  private day = 1; private dayGoal = 1; private hovered: string | null = null; private readonly caster = new Raycaster(); private readonly half: number;
  private readonly cutaway: Cutaway | null; private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly dayColour = new Color(0xffdfb8); private readonly nightColour = new Color(0x7d92e0);

  constructor(private readonly renderer: WebGLRenderer, private readonly root: Group, state: State) {
    this.scene.add(root); const all = new Box3().setFromObject(root); all.getCenter(this.centre); for (const x of [all.min.x, all.max.x]) for (const y of [all.min.y, all.max.y]) for (const z of [all.min.z, all.max.z]) this.outline.push(new Vector3(x, y, z));
    root.traverse((o) => { if (o instanceof Mesh) { o.castShadow = o.receiveShadow = true; } });
    for (const r of state.rooms) {
      const o = findRoom(root, r.mesh); if (!o) continue; o.traverse((c) => this.owner.set(c, r.id));
      const box = new Box3().setFromObject(o); if (box.isEmpty()) continue; const s = box.getSize(new Vector3()), lamp = new PointLight(0xffb066, 0, Math.hypot(s.x, s.z) * 1.15, 1.6); box.getCenter(lamp.position); lamp.position.y = box.min.y + Math.max(1.5, Math.min(2.2, s.y * 0.8)); this.scene.add(lamp); this.rooms.push({ id: r.id, box, lamp, goal: 0, glow: 0, over: 0 });
    }
    this.cutaway = Cutaway.from(root, this.centre, this.rooms.length ? Math.min(...this.rooms.map((r) => r.box.min.y)) : undefined);
    if (this.cutaway) { this.scene.add(this.cutaway.caps); renderer.localClippingEnabled = true; }
    this.half = 11; this.sun.position.set(-9, 14, 8).add(this.centre); this.sun.target.position.copy(this.centre); this.sun.castShadow = true; this.sun.shadow.mapSize.set(2048, 2048); this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.03; this.sun.shadow.radius = 5;
    const c = this.sun.shadow.camera; c.left = c.bottom = -this.half; c.right = c.top = this.half; c.near = 1; c.far = 45; this.scene.add(this.sun, this.sun.target, this.sky);
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = PCFSoftShadowMap; renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = true; renderer.toneMapping = ACESFilmicToneMapping; renderer.outputColorSpace = SRGBColorSpace;
    const maker = new PMREMGenerator(renderer), room = new RoomEnvironment(); this.environment = maker.fromScene(room, 0.04); this.scene.environment = this.environment.texture; room.dispose(); maker.dispose();
  }

  apply(state: State, now: boolean): void {
    this.dayGoal = state.night ? 0 : state.period === 'morning' ? 0.76 : state.period === 'evening' ? 0.55 : 1;
    for (const r of this.rooms) { const s = state.rooms.find((q) => q.id === r.id), b = s ? (s.brightness / 100) : 0; r.goal = s?.light ? 0.16 + 0.84 * b : 0; if (now) r.glow = r.goal; }
    if (now) this.day = this.dayGoal; this.light();
  }
  private light(): void {
    const d = this.day; this.sun.intensity = 0.35 + 2.75 * d; this.sun.color.lerpColors(this.nightColour, this.dayColour, d); this.sky.intensity = 0.12 + 0.75 * d; this.scene.environmentIntensity = 0.07 + 0.4 * d;
    for (const r of this.rooms) { const s = r.box.getSize(new Vector3()); r.lamp.intensity = (r.glow * (1 + r.over * 0.12) + r.over * 0.05) * (9 + s.x * s.z * 1.3) * (1 - d * 0.35); }
  }
  hover(room: string | null): void { this.hovered = room; }
  tick(dt: number, camera: PerspectiveCamera, top: boolean): boolean {
    let busy = this.day !== this.dayGoal; this.day = ease(this.day, this.dayGoal, dt, 2.6);
    for (const r of this.rooms) { const over = r.id === this.hovered ? 1 : 0; if (r.glow !== r.goal || r.over !== over) busy = true; r.glow = ease(r.glow, r.goal, dt, 7); r.over = ease(r.over, over, dt, 12); }
    if (busy) this.light();
    const still = this.reduced.matches || this.renderer.domElement.dataset.software === 'true';
    return (this.cutaway?.tick(dt, camera.position, top, still) ?? false) || busy;
  }
  draw(camera: PerspectiveCamera): void { this.renderer.setRenderTarget(null); this.renderer.clear(); this.renderer.render(this.scene, camera); }
  pick(ray: Ray): string | null {
    this.caster.ray.copy(ray); const cut = this.cutaway, hit = this.caster.intersectObjects(cut ? [this.root, cut.caps] : [this.root], true).find((h) => !cut?.hides(h.object, h.point)); if (!hit) return null;
    const named = this.owner.get(cut?.wallOf(hit.object) ?? hit.object); if (named) return named;
    // Furniture without a name belongs to the smallest room it stands in.
    const p = hit.point, inside = this.rooms.filter((r) => p.x >= r.box.min.x && p.x <= r.box.max.x && p.z >= r.box.min.z && p.z <= r.box.max.z), area = (b: Box3): number => (b.max.x - b.min.x) * (b.max.z - b.min.z); return inside.sort((a, b) => area(a.box) - area(b.box))[0]?.id ?? null;
  }
  anchor(id: string): Vector3 | null { const r = this.rooms.find((q) => q.id === id); if (!r) return null; const p = r.box.getCenter(new Vector3()); p.y = Math.min(r.box.max.y, r.box.min.y + 1); return p; }
  dispose(): void {
    this.root.traverse((o) => { if (o instanceof Mesh) { (o as Mesh).geometry.dispose(); for (const m of ([] as Material[]).concat(o.material as Material | Material[])) { for (const v of Object.values(m)) if (v instanceof Texture) v.dispose(); m.dispose(); } } });
    if (this.cutaway) { this.cutaway.dispose(); this.renderer.localClippingEnabled = false; }
    this.scene.traverse((o) => { if ('isLight' in o) (o as Light).dispose(); }); this.environment.dispose(); this.renderer.shadowMap.enabled = false; this.renderer.toneMapping = NoToneMapping;
  }
}
