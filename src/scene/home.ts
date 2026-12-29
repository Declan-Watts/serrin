import { cachedLighting, hasLightMaps } from '../lighting';
import {
  AddEquation, Box3, BufferAttribute, BufferGeometry, CustomBlending, GLSL3, Matrix4, Mesh, OneFactor, OneMinusSrcAlphaFactor, Quaternion, Scene, ShaderMaterial, Vector2, Vector3, Vector4,
  type DataArrayTexture, type IUniform, type PerspectiveCamera, type Ray, type WebGLRenderer,
} from 'three';
import type { State } from '../types';
import { Baker, sunDirection } from './baker';
import { ANCHORS, BLINDS, buildHouse, EXTENT, FLOORS, LIVING, OUTSIDE, ROOMS, TV, WALL } from './house';
import { Glow, Kit } from './kit';
import { glassFragment, glassVertex, haloFragment, haloVertex, houseFragment, houseVertex } from './shaders';
import { Tex, type TextureSheet } from './textures';
import { Airflow, airflow, buildUnit, mountHeight, mountMatrix } from './vent';
import { ease, type View } from './view';

const LOW = 0.46, NORMALS = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;
/** Where the vacuum goes, starting and ending at its dock under the bookcase side. */
const ROUTE: readonly [number, number][] = [[-0.2, -0.05], [-1.6, 0.1], [-2.5, 0.4], [-3.0, 1.0], [-2.75, 1.7], [-2.35, 2.5], [-1.75, 2.85], [-0.9, 2.6], [-0.25, 2.95], [-0.15, 3.35], [-0.5, 4.2], [-1.1, 3.75], [-0.8, 3.1], [0.05, 2.5], [0.25, 1.5], [0.2, 0.5]];
const DOCK = new Vector2(ROUTE[0]![0], ROUTE[0]![1]);

/** How much work goes into the light bake. Runtime cost is the same for all three. */
export type Quality = 'draft' | 'light' | 'full';
const QUALITY: Record<Quality, { atlas: number; shadow: number; sky: number; sun: number; lamp: number }> = {
  draft: { atlas: 1024, shadow: 768, sky: 40, sun: 6, lamp: 1 },
  light: { atlas: 2048, shadow: 1152, sky: 96, sun: 20, lamp: 4 },
  full: { atlas: 2048, shadow: 1536, sky: 160, sun: 32, lamp: 7 },
};

/** The built-in house. */
export class HouseView implements View {
  readonly centre = new Vector3(-0.1, 0.3, 0.05);
  readonly outline: Vector3[];
  private readonly kit = new Kit();
  private readonly scene = new Scene(); private readonly overlay = new Scene();
  private readonly baker: Baker | ReturnType<typeof cachedLighting>;
  private readonly uniforms: Record<string, IUniform>;
  private readonly robot = new Scene();
  private readonly robotUniforms: Record<string, IUniform>;
  private readonly unit: Mesh; private readonly air = new Airflow(); private unitAt = NaN; private readonly canvas = new Vector2();
  private readonly materials: ShaderMaterial[] = []; private readonly geometries: BufferGeometry[] = [];
  private readonly lamps = [0, 0, 0, 0, 0, 0]; private readonly lampGoal = [0, 0, 0, 0, 0, 0];
  private readonly focus = [0, 0, 0, 0, 0, 0]; private readonly focusGoal = [0, 0, 0, 0, 0, 0];
  private readonly cut = [WALL + 1, WALL + 1, WALL + 1, WALL + 1];
  private readonly goal = { day: 1, blinds: 1, tv: 0, playing: 0, robot: 0 };
  private byMesh = new Map<string, number>(); private idAt: (string | null)[] = [null, null, null, null, null];
  private placed = false; private baking = true; private passes = 4;
  private readonly path: { p: Vector2; d: number }[]; private travelled = 0; private readonly length: number; private heading = 0;
  private readonly floorSpan: [number, number, number, number];
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private get still(): boolean { return this.reduced.matches || this.renderer.domElement.dataset.software === 'true'; }

  constructor(private readonly renderer: WebGLRenderer, sheet: TextureSheet, quality: Quality) {
    const q = QUALITY[quality], size = Math.min(renderer.capabilities.maxTextureSize, q.atlas);
    const { livingFloor } = buildHouse(this.kit);
    const house = this.kit.finish(size); this.floorSpan = this.kit.chartSpan(livingFloor);
    const texture = sheet.texture(renderer.domElement.dataset.software === 'true' ? 1 : Math.min(8, renderer.capabilities.getMaxAnisotropy())); this.texture = texture;
    const blinds = this.buildBlinds(), robot = this.buildRobot();
    this.baking = size !== 2048 || !hasLightMaps;
    this.baker = this.baking ? new Baker(renderer, house, blinds, this.kit, size, q) : cachedLighting();
    const main = ROOMS.map((_, r) => this.kit.lamps.filter((l) => l.room === r && l.halo > 0).sort((a, b) => b.power - a.power)[0]!).map((l) => new Vector3(l.x, l.y, l.z)); main.push(new Vector3(0, 9, 0));
    const shared: Record<string, IUniform> = {
      sheet: { value: texture }, atlasA: { value: this.baker.targets[0].texture }, atlasB: { value: this.baker.targets[1].texture }, scaleA: { value: this.baker.scaleA }, scaleB: { value: this.baker.scaleB },
      lamps: { value: this.lamps }, focus: { value: this.focus }, mainLamp: { value: main }, cutHeight: { value: this.cut }, day: { value: 1 }, blinds: { value: 1 }, tv: { value: 0 }, playing: { value: 0 }, robot: { value: 0 },
      sunDir: { value: sunDirection }, tvPos: { value: new Vector3(TV.x, TV.y, TV.z) }, eye: { value: new Vector3() }, slide: { value: 0 }, probe: { value: new Vector4() }, flatA: { value: new Vector4() }, flatB: { value: new Vector4() },
    };
    this.uniforms = shared;
    const solid = this.surface(shared), { solid: a, soft: b, ground: c } = house.userData as { solid: number; soft: number; ground: number };
    const slice = (start: number, count: number): BufferGeometry => { const g = new BufferGeometry(); for (const n of Object.keys(house.attributes)) g.setAttribute(n, house.getAttribute(n)); g.setIndex(house.index); g.setDrawRange(start, count); this.geometries.push(g); return g; };
    this.add(this.scene, slice(0, a + b), solid);
    const flats = { ...shared, slide: { value: 0 }, flatA: { value: new Vector4(0.5, 0.1, 0.1, 0.32) }, flatB: { value: new Vector4(0.05, 0, 0, 0) } };
    this.slide = flats.slide; this.add(this.scene, blinds, this.surface(flats, { MOVING: 1, BLIND: 1 }));
    this.robotUniforms = { ...shared, probe: { value: new Vector4(0, 0, 0, 1) } }; this.robotMesh = this.add(this.robot, robot, this.surface(this.robotUniforms, { MOVING: 1 }));
    // The heat pump is drawn with the house but takes no part in the bake.
    this.unit = this.add(this.scene, buildUnit(), this.surface({ ...shared, flatA: { value: new Vector4(0.72, 0, 0, 0.5) }, flatB: { value: new Vector4(0.04, 0, 0, 0) } }, { MOVING: 1 })); this.overlay.add(this.air.mesh); this.placeUnit();
    const under = this.surface(shared, { GROUND: 1 }); under.transparent = true; under.depthWrite = false; under.blending = CustomBlending; under.blendEquation = AddEquation; under.blendSrc = OneFactor; under.blendDst = OneMinusSrcAlphaFactor;
    this.add(this.scene, slice(a + b, c), under).renderOrder = -1;
    this.buildGlass(shared); this.buildHalos(shared);
    const { x0, x1, z0, z1, y0 } = EXTENT;
    this.outline = [x0, x1].flatMap((x) => [z0, z1].flatMap((z) => [new Vector3(x, y0, z), new Vector3(x, 0.1, z)])).concat([-6.8, 6.8].flatMap((x) => [new Vector3(x, WALL, -5.1)]), [new Vector3(-6.8, WALL, 5.1), new Vector3(1.1, WALL, 5.1), new Vector3(6.8, WALL, 3.4), new Vector3(-7.4, 2.7, -2.3)]);
    this.path = []; let d = 0; const n = ROUTE.length;
    for (let i = 0; i < n; i++) for (let s = 0; s < 12; s++) {
      const q = s / 12, at = (o: number): readonly [number, number] => ROUTE[(i + o + n) % n]!, mix = (k: 0 | 1): number => { const [p0, p1, p2, p3] = [at(-1)[k], at(0)[k], at(1)[k], at(2)[k]]; return 0.5 * (2 * p1 + (p2 - p0) * q + (2 * p0 - 5 * p1 + 4 * p2 - p3) * q * q + (3 * p1 - p0 - 3 * p2 + p3) * q * q * q); };
      const p = new Vector2(mix(0), mix(1)); if (this.path.length) d += p.distanceTo(this.path[this.path.length - 1]!.p); this.path.push({ p, d });
    }
    this.length = d + DOCK.distanceTo(this.path[this.path.length - 1]!.p);
    this.placeRobot();
  }

  private readonly texture: DataArrayTexture; private readonly slide: IUniform; private readonly robotMesh: Mesh;

  private surface(uniforms: Record<string, IUniform>, defines: Record<string, number> = {}): ShaderMaterial {
    const m = new ShaderMaterial({ glslVersion: GLSL3, vertexShader: houseVertex, fragmentShader: houseFragment, uniforms, defines }); this.materials.push(m); return m;
  }
  private add(scene: Scene, g: BufferGeometry, m: ShaderMaterial): Mesh { const mesh = new Mesh(g, m); mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; scene.add(mesh); if (!this.geometries.includes(g)) this.geometries.push(g); return mesh; }

  /** Timber slats on the big west window. They stack at the top when open. */
  private buildBlinds(): BufferGeometry {
    const k = new Kit(), { z0, z1, y0, y1 } = BLINDS.window, n = BLINDS.slats, step = (y1 - y0) / n; k.room = LIVING; k.cut = 4;
    for (let i = 0; i < n; i++) {
      const y = y0 + step * (i + 0.5), packed = y1 - 0.02 - (n - i) * 0.0085; k.slide = packed - y;
      for (const s of [0, 1]) { const w = (z1 - z0) / 2 - 0.02; k.at(-6.6 - 0.035, y, z0 + w / 2 + 0.01 + s * (w + 0.02), 0, () => k.box(0, -0.004, 0, 0.066, 0.008, w, { color: 0xe8b77c, tex: Tex.grain, rough: 0.55 }, { bevel: 0.002, under: true }), 0, 1.02); }
    }
    k.slide = 0; k.box(-6.635, y1 - 0.01, (z0 + z1) / 2, 0.075, 0.05, z1 - z0, { color: 0xd9a066, tex: Tex.grain }, { under: true });
    return k.finish(256);
  }

  private buildRobot(): BufferGeometry {
    const k = new Kit(); k.room = OUTSIDE;
    k.lathe(0, 0.012, 0, [[0.15, 0], [0.165, 0.012], [0.168, 0.05], [0.16, 0.066], [0.1, 0.072], [0, 0.073]], { color: 0xfbf6ee, rough: 0.3 }, 32);
    k.lathe(0, 0.084, 0, [[0.052, 0], [0.052, 0.018], [0.044, 0.024], [0, 0.024]], { color: 0x2a2d42, rough: 0.3 }, 20);
    k.lathe(0, 0.0845, 0, [[0.088, 0], [0.088, 0.004], [0.07, 0.004]], { color: 0xff5c93, glow: Glow.robot }, 28); k.box(0, 0.03, 0.155, 0.2, 0.03, 0.03, { color: 0x2a2d42, rough: 0.4 }, { bevel: 0.01 });
    return k.finish(128);
  }

  private buildGlass(shared: Record<string, IUniform>): void {
    const g = this.kit.glass, geo = new BufferGeometry(); geo.setAttribute('position', new BufferAttribute(new Float32Array(g.position), 3)); geo.setAttribute('normal', new BufferAttribute(new Float32Array(g.normal), 3)); geo.setAttribute('aCut', new BufferAttribute(new Float32Array(g.cut), 2)); geo.setAttribute('aTint', new BufferAttribute(new Float32Array(g.tint), 3)); geo.setIndex(g.index);
    this.add(this.overlay, geo, this.over(glassVertex, glassFragment, shared, true));
  }
  private buildHalos(shared: Record<string, IUniform>): void {
    const lamps = this.kit.lamps.filter((l) => l.halo > 0), p: number[] = [], c: number[] = [], h: number[] = [], idx: number[] = [];
    lamps.forEach((l, i) => { for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) { p.push(l.x, l.y, l.z); c.push(x, y); h.push(l.room, l.halo, 0); } idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3); });
    const geo = new BufferGeometry(); geo.setAttribute('position', new BufferAttribute(new Float32Array(p), 3)); geo.setAttribute('aCorner', new BufferAttribute(new Float32Array(c), 2)); geo.setAttribute('aHalo', new BufferAttribute(new Float32Array(h), 3)); geo.setIndex(idx);
    this.add(this.overlay, geo, this.over(haloVertex, haloFragment, shared, false)).renderOrder = 2;
  }
  private over(vertexShader: string, fragmentShader: string, uniforms: Record<string, IUniform>, both: boolean): ShaderMaterial {
    const m = new ShaderMaterial({ glslVersion: GLSL3, vertexShader, fragmentShader, uniforms, transparent: true, depthWrite: false, side: both ? 2 : 0, blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor }); this.materials.push(m); return m;
  }

  get ready(): boolean { return this.baker.progress > 0.3; }
  get settled(): boolean { return !this.baking; }

  apply(state: State, now: boolean): void {
    this.byMesh.clear(); this.idAt = [null, null, null, null, null]; this.lampGoal.fill(0);
    for (const room of state.rooms) {
      const at = ROOMS.findIndex((r) => r === room.mesh || r === room.id); if (at < 0 || this.idAt[at]) continue;
      this.byMesh.set(room.id, at); this.idAt[at] = room.id;
      const b = room.brightness / 100;
      this.lampGoal[at] = room.light ? 0.16 + 0.84 * Math.pow(Math.min(1, Math.max(0, b)), 1.25) : 0;
    }
    this.goal.day = state.night ? 0 : state.period === 'morning' ? 0.76 : state.period === 'evening' ? 0.55 : 1; this.goal.blinds = state.blinds ? 1 : 0; this.goal.tv = state.tv ? 1 : 0; this.goal.playing = state.playing ? 1 : 0; this.goal.robot = state.vacuum ? 1 : 0;
    this.air.set(airflow(state));
    if (now || this.still) this.settle();
  }
  private settle(): void {
    this.lampGoal.forEach((v, i) => { this.lamps[i] = v; });
    for (const key of ['day', 'blinds', 'tv', 'playing', 'robot'] as const) this.uniforms[key]!.value = this.goal[key];
    this.slide.value = this.goal.blinds; this.air.settle();
  }
  /** True while moving air is all that needs new frames, on top of whatever `tick` reports. */
  get flowing(): boolean { return this.air.flowing; }
  hover(room: string | null): void { const at = room === null ? -1 : this.byMesh.get(room) ?? -1; this.focusGoal.forEach((_, i) => { this.focusGoal[i] = i === at ? 1 : 0; }); }

  tick(dt: number, camera: PerspectiveCamera, top: boolean): boolean {
    let busy = false;
    const move = (list: number[], goals: readonly number[], rate: number): void => { for (let i = 0; i < list.length; i++) if (list[i] !== goals[i]) { list[i] = ease(list[i]!, goals[i]!, dt, rate); busy = true; } };
    move(this.lamps, this.lampGoal, 7);
    if (this.still) this.focusGoal.forEach((value, i) => { this.focus[i] = value; });
    else move(this.focus, this.focusGoal, 12);
    for (const [key, rate] of [['day', 2.6], ['blinds', 3.2], ['tv', 7], ['playing', 8], ['robot', 8]] as const) { const u = this.uniforms[key]!; if (u.value !== this.goal[key]) { u.value = ease(u.value as number, this.goal[key], dt, rate); busy = true; } }
    this.slide.value = this.uniforms.blinds!.value;
    // Walls between the camera and the rooms drop out of the way.
    const dx = camera.position.x - this.centre.x, dz = camera.position.z - this.centre.z, l = Math.hypot(dx, dz) || 1;
    const goals = NORMALS.map(([nx, nz]) => top ? 0.95 : (nx * dx + nz * dz) / l > -0.08 ? LOW : WALL + 0.02);
    if (!this.placed || this.still) { goals.forEach((g, i) => { this.cut[i] = g; }); this.placed = true; } else move(this.cut, goals, 9);
    this.placeUnit(); this.air.step(dt, camera, this.unitAt, this.renderer.getSize(this.canvas).y, this.uniforms.day!.value as number, this.still);
    if (this.moveRobot(dt)) busy = true;
    if (this.baking) {
      // Slow frames mean a slow graphics chip: ask less of it.
      if (dt > 0.05) this.passes = Math.max(2, this.passes - 1); else if (dt < 0.022) this.passes = Math.min(12, this.passes + 1);
      this.baking = this.baker.step(this.passes); busy = true;
    }
    return busy;
  }

  /** Keeps the heat pump on its wall, the west one, however low that is cut. */
  private placeUnit(): void {
    const y = mountHeight(this.cut[3]!); if (y === this.unitAt) return;
    this.unitAt = y; mountMatrix(y, this.unit.matrix); this.unit.matrixWorldNeedsUpdate = true;
  }

  private moveRobot(dt: number): boolean {
    const out = this.goal.robot > 0;
    if (this.still) { const at = out ? this.length * 0.42 : 0; if (this.travelled !== at) { this.travelled = at; this.placeRobot(); return true; } return false; }
    if (out) this.travelled = (this.travelled + dt * 0.42) % this.length;
    else if (this.travelled > 0) { const home = this.travelled > this.length / 2 ? 1 : -1; this.travelled += home * dt * 1.5; if (this.travelled <= 0 || this.travelled >= this.length) this.travelled = 0; } else return false;
    this.placeRobot(); return true;
  }
  private readonly spin = new Quaternion(); private readonly one = new Vector3(1, 1, 1); private readonly up = new Vector3(0, 1, 0); private readonly at = new Vector3(); private readonly pose = new Matrix4();
  private placeRobot(): void {
    let i = 1; while (i < this.path.length && this.path[i]!.d < this.travelled) i++;
    const a = this.path[i - 1]!, b = this.path[i] ?? { p: this.path[0]!.p, d: this.length }, k = Math.min(1, (this.travelled - a.d) / Math.max(1e-5, b.d - a.d)), x = a.p.x + (b.p.x - a.p.x) * k, z = a.p.y + (b.p.y - a.p.y) * k;
    this.heading = Math.atan2(b.p.x - a.p.x, b.p.y - a.p.y); this.pose.compose(this.at.set(x, 0, z), this.spin.setFromAxisAngle(this.up, this.heading), this.one); this.robotMesh.matrix.copy(this.pose); this.robotMesh.matrixWorldNeedsUpdate = true;
    const [u0, v0, u1, v1] = this.floorSpan, f = FLOORS[0]!; (this.robotUniforms.probe!.value as Vector4).set(u0 + (u1 - u0) * (x - f[1]) / (f[3] - f[1]), v0 + (v1 - v0) * (z - f[2]) / (f[4] - f[2]), 0, 1);
  }

  draw(camera: PerspectiveCamera): void {
    (this.uniforms.eye!.value as Vector3).copy(camera.position);
    const r = this.renderer; r.autoClear = false; r.setRenderTarget(null); r.clear(); r.render(this.scene, camera); r.render(this.robot, camera); r.render(this.overlay, camera);
  }

  private readonly box = new Box3(); private readonly hit = new Vector3();
  pick(ray: Ray): string | null {
    let best = Infinity, room = -1;
    for (const c of this.kit.colliders) {
      this.box.min.copy(c.min); this.box.max.copy(c.max);
      if (c.cut) { const h = this.cut[c.cut - 1]!; if (c.threshold >= 0) { if (h < c.threshold + 0.02) continue; this.box.max.y = this.box.min.y = Math.min(c.max.y, h); } else { if (c.min.y >= h) continue; this.box.max.y = Math.min(c.max.y, h); } }
      this.box.min.addScalar(-0.002); this.box.max.addScalar(0.002);
      if (!ray.intersectBox(this.box, this.hit)) continue;
      const d = this.hit.distanceToSquared(ray.origin); if (d < best) { best = d; room = c.room; }
    }
    return this.idAt[room] ?? null;
  }
  anchor(id: string): Vector3 | null { const at = this.byMesh.get(id); return at === undefined ? null : new Vector3(...ANCHORS[at]!); }

  dispose(): void { this.air.dispose(); this.baker.dispose(); this.texture.dispose(); this.materials.forEach((m) => m.dispose()); this.geometries.forEach((g) => g.dispose()); }
}
