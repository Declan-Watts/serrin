import {
  AddEquation, BufferAttribute, BufferGeometry, Camera, CustomBlending, DepthTexture, DoubleSide, FloatType, GLSL3, HalfFloatType, LessEqualCompare, LinearFilter,
  Matrix4, Mesh, NearestFilter, OneFactor, OrthographicCamera, PerspectiveCamera, RGBAFormat, Scene, ShaderMaterial, Vector3, Vector4, WebGLRenderTarget, type WebGLRenderer,
} from 'three';
import type { Kit, Lamp } from './kit';
import { bakeFragment, bakeVertex, depthFragment, depthVertex } from './shaders';
import { seeded } from './rand';

const SUN = new Vector3(-0.66, 0.62, 0.42).normalize();
export const sunDirection = SUN;

interface Job { target: 0 | 1; channel: number; run: () => void }

/** Works out soft light and shadow for every surface, a few passes per frame. */
export class Baker {
  readonly targets: [WebGLRenderTarget, WebGLRenderTarget];
  readonly scaleA = new Vector4(); readonly scaleB = new Vector4();
  private readonly counts = [0, 0, 0, 0, 0, 0, 0, 0];
  private jobs: Job[] = [];
  private total = 1;
  private readonly depth: WebGLRenderTarget;
  private readonly casters = new Scene(); private readonly blindCasters = new Scene(); private readonly ghostCasters = new Scene();
  private readonly surface = new Scene();
  private readonly depthMaterial = new ShaderMaterial({ glslVersion: GLSL3, vertexShader: depthVertex, fragmentShader: depthFragment, side: DoubleSide });
  private readonly bakeMaterial: ShaderMaterial;
  private readonly views = Array.from({ length: 6 }, () => new Matrix4());
  private readonly ortho = new OrthographicCamera(-11.2, 11.2, 11.2, -11.2, 1, 45);
  private readonly cube: PerspectiveCamera[] = [];
  private readonly plain = new Camera();
  private readonly owned: BufferGeometry[] = [];

  constructor(private readonly renderer: WebGLRenderer, house: BufferGeometry, blinds: BufferGeometry, kit: Kit, size: number, private readonly quality: { shadow: number; sky: number; sun: number; lamp: number }) {
    const make = (): WebGLRenderTarget => new WebGLRenderTarget(size, size, { type: HalfFloatType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false, generateMipmaps: false });
    this.targets = [make(), make()];
    const map = new DepthTexture(quality.shadow, quality.shadow, FloatType);
    map.compareFunction = LessEqualCompare; map.minFilter = map.magFilter = LinearFilter;
    this.depth = new WebGLRenderTarget(quality.shadow, quality.shadow, { depthTexture: map, minFilter: NearestFilter, magFilter: NearestFilter, generateMipmaps: false });
    this.bakeMaterial = new ShaderMaterial({
      glslVersion: GLSL3, vertexShader: bakeVertex, fragmentShader: bakeFragment, side: DoubleSide, depthTest: false, depthWrite: false, blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneFactor,
      uniforms: { shadow: { value: map }, views: { value: this.views }, source: { value: new Vector4() }, mask: { value: new Vector4() }, power: { value: 1 } },
    });
    const share = (from: BufferGeometry, start: number, count: number): BufferGeometry => {
      const g = new BufferGeometry(); for (const name of Object.keys(from.attributes)) g.setAttribute(name, from.getAttribute(name)); g.setIndex(from.index); g.setDrawRange(start, count); return g;
    };
    const add = (scene: Scene, g: BufferGeometry, m: ShaderMaterial): void => { const mesh = new Mesh(g, m); mesh.frustumCulled = false; scene.add(mesh); };
    add(this.casters, share(house, 0, house.userData.solid as number), this.depthMaterial);
    add(this.blindCasters, blinds, this.depthMaterial);
    const ghost = new BufferGeometry(); ghost.setAttribute('position', new BufferAttribute(new Float32Array(kit.ghosts), 3)); this.owned.push(ghost);
    add(this.ghostCasters, ghost, this.depthMaterial);
    add(this.surface, share(house, 0, house.index!.count), this.bakeMaterial);
    for (const [x, y, z, uy, uz] of [[1, 0, 0, 1, 0], [-1, 0, 0, 1, 0], [0, 1, 0, 0, 1], [0, -1, 0, 0, 1], [0, 0, 1, 1, 0], [0, 0, -1, 1, 0]] as const) {
      const c = new PerspectiveCamera(90, 1, 0.045, 16); c.up.set(0, uy, uz); c.userData = { dir: new Vector3(x, y, z) }; this.cube.push(c);
    }
    this.plan(kit.lamps);
    this.reset();
  }

  private reset(): void {
    const r = this.renderer, alpha = r.getClearAlpha();
    r.setClearAlpha(0);
    for (const t of this.targets) { r.setRenderTarget(t); r.clear(true, false, false); }
    r.setRenderTarget(null); r.setClearAlpha(alpha);
  }

  private plan(lamps: Lamp[]): void {
    const rand = seeded(6), lists: Job[][] = [];
    // Cosine-ish dome of sky directions. The weights add up so an open flat surface reads 1.
    const sky: Job[] = [], { sky: skies, sun: suns, lamp: tries } = this.quality;
    for (let i = 0; i < skies; i++) {
      const y = 0.06 + 0.94 * Math.sqrt((i + 0.5) / skies), a = i * 2.399963, s = Math.sqrt(1 - y * y), dir = new Vector3(Math.cos(a) * s, y, Math.sin(a) * s);
      sky.push({ target: 0, channel: 0, run: () => this.sheet(dir, 0, 0, 1 / y * 0.98, false) });
    }
    shuffle(sky, rand); lists.push(sky);
    const right = new Vector3(0, 1, 0).cross(SUN).normalize(), up = SUN.clone().cross(right);
    for (const shut of [false, true]) {
      const list: Job[] = [];
      for (let i = 0; i < suns; i++) {
        const a = i * 2.399963, q = 0.02 * Math.sqrt((i + 0.5) / suns), dir = SUN.clone().addScaledVector(right, Math.cos(a) * q).addScaledVector(up, Math.sin(a) * q).normalize();
        list.push({ target: 0, channel: shut ? 2 : 1, run: () => this.sheet(dir, 0, shut ? 2 : 1, 1, shut) });
      }
      shuffle(list, rand); lists.push(list);
    }
    const byRoom: Job[][] = [[], [], [], [], []];
    lamps.forEach((lamp) => {
      for (let i = 0; i < tries; i++) {
        const y = 1 - (2 * (i + 0.5)) / tries, a = i * 2.399963 + lamp.x, s = Math.sqrt(1 - y * y), p = new Vector3(lamp.x + Math.cos(a) * s * lamp.radius, lamp.y + y * lamp.radius * 0.5, lamp.z + Math.sin(a) * s * lamp.radius);
        const slot = lamp.room === 0 ? 3 : 3 + lamp.room;
        byRoom[lamp.room]!.push({ target: slot > 3 ? 1 : 0, channel: slot, run: () => this.point(p, slot, lamp.power) });
      }
    });
    // Lamp jobs run in full rounds so each room brightens evenly while the bake settles.
    for (const list of byRoom) {
      const each = list.length / tries, rounds: Job[] = [];
      for (let t = 0; t < tries; t++) { const group = Array.from({ length: each }, (_, l) => list[l * tries + t]!); rounds.push({ target: group[0]!.target, channel: group[0]!.channel, run: () => group.forEach((j) => j.run()) }); }
      lists.push(rounds);
    }
    // Weave the lists together so every light is partly done early on.
    const woven: { at: number; job: Job }[] = [];
    for (const l of lists) l.forEach((job, i) => woven.push({ at: (i + 0.5) / l.length, job }));
    woven.sort((a, b) => a.at - b.at);
    this.jobs = woven.map((w) => w.job); this.total = this.jobs.length;
  }

  get progress(): number { return 1 - this.jobs.length / this.total; }

  /** Runs some passes. Returns true while there is more to do. */
  step(passes: number): boolean {
    const r = this.renderer, auto = r.autoClear; r.autoClear = false;
    for (let i = 0; i < passes && this.jobs.length; i++) { const job = this.jobs.shift()!; job.run(); this.counts[job.channel]!++; }
    r.setRenderTarget(null); r.autoClear = auto;
    const c = this.counts.map((n) => 1 / Math.max(1, n));
    this.scaleA.set(c[0]!, c[1]!, c[2]!, c[3]!); this.scaleB.set(c[4]!, c[5]!, c[6]!, c[7]!);
    if (!this.jobs.length) this.release();
    return this.jobs.length > 0;
  }

  private sheet(dir: Vector3, target: 0 | 1, slot: number, power: number, shut: boolean): void {
    const cam = this.ortho, r = this.renderer;
    cam.position.copy(dir).multiplyScalar(22); cam.up.set(0, Math.abs(dir.y) > 0.95 ? 0 : 1, Math.abs(dir.y) > 0.95 ? 1 : 0); cam.lookAt(0, 0, 0); cam.updateMatrixWorld();
    this.depth.viewport.set(0, 0, this.quality.shadow, this.quality.shadow); this.depth.scissorTest = false;
    r.setRenderTarget(this.depth); r.clear(true, true, false); r.render(this.casters, cam); if (shut) r.render(this.blindCasters, cam);
    this.views[0]!.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.gather(target, slot, dir.x, dir.y, dir.z, 0, power);
  }

  private point(p: Vector3, slot: number, power: number): void {
    const r = this.renderer, w = Math.floor(this.quality.shadow / 3), h = Math.floor(this.quality.shadow / 2);
    this.depth.viewport.set(0, 0, this.quality.shadow, this.quality.shadow); r.setRenderTarget(this.depth); r.clear(true, true, false);
    this.cube.forEach((cam, f) => {
      cam.position.copy(p); cam.lookAt(p.clone().add(cam.userData.dir as Vector3)); cam.updateMatrixWorld();
      this.views[f]!.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      // Atlas cells are thirds and halves of the map, so keep them exact in the shader's terms.
      this.depth.viewport.set((f % 3) * (this.quality.shadow / 3), Math.floor(f / 3) * (this.quality.shadow / 2), w, h);
      r.setRenderTarget(this.depth); r.render(this.casters, cam); r.render(this.ghostCasters, cam);
    });
    this.gather(slot > 3 ? 1 : 0, slot, p.x, p.y, p.z, 1, power);
  }

  private gather(target: 0 | 1, slot: number, x: number, y: number, z: number, kind: number, power: number): void {
    const u = this.bakeMaterial.uniforms, c = slot % 4;
    (u.source!.value as Vector4).set(x, y, z, kind); (u.mask!.value as Vector4).set(c === 0 ? 1 : 0, c === 1 ? 1 : 0, c === 2 ? 1 : 0, c === 3 ? 1 : 0); u.power!.value = power;
    this.renderer.setRenderTarget(this.targets[target]); this.renderer.render(this.surface, this.plain);
  }

  private released = false;
  private release(): void {
    if (this.released) return;
    this.released = true;
    this.depth.depthTexture?.dispose(); this.depth.dispose(); this.depthMaterial.dispose(); this.bakeMaterial.dispose(); this.owned.forEach((g) => g.dispose());
  }
  dispose(): void { this.release(); this.jobs = []; this.targets.forEach((t) => t.dispose()); }
}

function shuffle<T>(list: T[], rand: () => number): void {
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [list[i], list[j]] = [list[j]!, list[i]!]; }
}
