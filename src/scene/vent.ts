import {
  AddEquation, BufferAttribute, BufferGeometry, CustomBlending, DoubleSide, Frustum, GLSL3, Matrix4, Mesh, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, Sphere, Vector3,
  type PerspectiveCamera,
} from 'three';
import type { State } from '../types';
import { LIVING } from './house';
import { Kit, type Look } from './kit';
import { Tex } from './textures';
import { ease } from './view';

/** The heat pump and the air it moves. Kept apart from the house, so it never touches the baked light. */

type Air = 'heat' | 'cool' | 'fan' | 'dry' | 'auto';
export interface Flow { air: Air; speed: number }

/** Ribbon colour, how the air leaves the louvres, and how it bends after that. */
const LOOKS: Record<Air, { tint: number; aim: number; bend: number }> = {
  heat: { tint: 0xff8f3c, aim: -0.1, bend: 1.15 },
  cool: { tint: 0x4fbdf5, aim: -0.2, bend: -1.12 },
  fan: { tint: 0x49d6b0, aim: -0.22, bend: -0.3 },
  dry: { tint: 0x8fb0ff, aim: -0.22, bend: -0.5 },
  auto: { tint: 0x8fdfe0, aim: -0.22, bend: -0.1 },
};
const SPEEDS = new Map(Object.entries({ quiet: 0.5, low: 0.72, medium_low: 0.94, medium: 1.2, medium_high: 1.5, high: 1.8, strong: 2.1, auto: 1 }));
const ACTIONS = new Map<string, Air | null>(Object.entries({ heating: 'heat', cooling: 'cool', fan: 'fan', drying: 'dry', idle: null, off: null, preheating: null, defrosting: null } as const));

/** What to show, or null for still air. Being switched on is not enough: an idle unit moves nothing. */
export function airflow(state: State): Flow | null {
  if (!state.climate || state.mode === 'off' || state.unavailable?.includes('climate')) return null;
  const fan = state.fan?.toLowerCase().replace(/[\s-]+/g, '_');
  if (fan === 'off') return null;
  const speed = SPEEDS.get(fan ?? 'auto') ?? 1, action = state.action?.toLowerCase(), doing = action === undefined ? undefined : ACTIONS.get(action);
  if (doing === null) return null;
  if (doing) return { air: doing, speed };
  switch (state.mode) {
    case 'heat': case 'cool': case 'dry': return { air: state.mode, speed };
    case 'fan_only': return { air: 'fan', speed };
    case 'auto': case 'heat_cool': {
      const { inside, target } = state;
      if (inside === undefined || !Number.isFinite(inside) || !Number.isFinite(target) || inside === target || state.unavailable?.includes('target')) return { air: 'auto', speed };
      return { air: inside > target ? 'cool' : 'heat', speed };
    }
    default: return null;
  }
}

// ---------------------------------------------------------------- the unit

const W = 0.92, H = 0.3;
/** Inner face of the west wall, clear of the window and above the picture. */
const MOUNT = { x: -6.6, y: 2.08, z: 0.28 };

/** Height of the unit's base. It rides down with its wall when the wall is cut away. */
export const mountHeight = (cut: number): number => Math.min(MOUNT.y, cut - H - 0.02);
export const mountMatrix = (y: number, out: Matrix4): Matrix4 => out.makeRotationY(Math.PI / 2).setPosition(MOUNT.x, y, MOUNT.z);

/** A slim white wall unit. Local x runs along the wall, z comes out into the room. */
export function buildUnit(): BufferGeometry {
  const k = new Kit(); k.room = LIVING;
  const plain = (color: number, rough: number): Look => ({ color, tex: Tex.plain, rough });
  const shell = plain(0xfdfbf6, 0.28), trim = plain(0xe4e1da, 0.45), dark = plain(0x3a3d49, 0.8);
  k.box(0, 0, 0.098, W, H, 0.196, shell, { bevel: 0.034, steps: 4, under: true });
  // Outlet low on the front, with two louvres tipped towards the floor.
  k.box(0, 0.04, 0.183, W - 0.12, 0.084, 0.03, dark, { bevel: 0.004, under: true });
  for (const y of [0.096, 0.062]) k.at(0, y, 0.21, 0, () => k.box(0, -0.004, 0, W - 0.13, 0.008, 0.042, shell, { bevel: 0.003, under: true }), 0.42);
  for (const x of [-0.2, 0, 0.2]) k.box(x, 0.044, 0.2, 0.006, 0.076, 0.012, trim, { bevel: 0.001 });
  // Panel seam across the front and the intake grille on top.
  k.box(0, 0.158, 0.194, W - 0.07, 0.004, 0.008, trim, { bevel: 0.001, under: true });
  for (let i = 0; i < 5; i++) k.box(0, H - 0.003, 0.05 + i * 0.022, W - 0.14, 0.005, 0.008, dark, { bevel: 0.001 });
  return k.finish(256);
}

// ---------------------------------------------------------------- the air

const RIBBONS = 13, STEPS = 36;
const OUTLET = { x: MOUNT.x + 0.215, y: 0.076 };
/** Every wave below turns a whole number of times in this long, so wrapping the clock never shows. */
const PERIOD = Math.PI * 20;
/** Where the clock rests when motion is not wanted. */
const PAUSED = 1.7;

const vertex = /* glsl */ `
uniform float seconds; uniform float strength; uniform float unit; uniform float reach; uniform float aim; uniform float bend; uniform float base;
out float vGlow; out float vEdge;
void main() {
  // position holds: distance along the ribbon, side, ribbon number.
  float t = position.x, i = position.z, lane = i / 6.0 - 1.0, a = i * 0.89;
  float wave = 0.5 + 0.5 * cos(13.0 * t - seconds * 5.0 - a);
  vec3 p;
  p.x = t * reach * (1.0 - 0.18 * lane * lane);
  p.y = aim * t + bend * t * t + 0.075 * t * cos(7.0 * t - seconds * 1.4 - a * 0.28);
  // Fans out, and leans towards the middle of the room.
  p.z = lane * (${(W * 0.42).toFixed(3)} + t * (0.4 + 0.26 * t)) + t * (0.62 + 0.36 * t) + 0.06 * t * sin(5.0 * t - seconds * 2.3 - a * 0.46);
  p.y = max(p.y, 0.09 - base);
  vec4 q = modelViewMatrix * vec4(p, 1.0);
  // Always turned to the camera, so a ribbon never thins out when seen from its edge.
  vec2 along = (modelViewMatrix * vec4(reach, aim + 2.0 * bend * t, 0.62 + 0.72 * t + lane * (0.4 + 0.52 * t), 0.0)).xy;
  vec2 across = vec2(-along.y, along.x) / max(0.01, length(along));
  q.xy += across * position.y * max(0.042 + 0.034 * t, unit * 2.1);
  vEdge = position.y * 2.0;
  // On small screens every other ribbon fades, so the rest stay separate.
  float thin = 1.0 - mod(i, 2.0) * smoothstep(0.036, 0.085, unit) * 0.94;
  vGlow = (0.2 + 0.6 * wave) * strength * thin * smoothstep(0.0, 0.07, t) * (1.0 - smoothstep(0.24, 1.0, t));
  gl_Position = projectionMatrix * q;
}`;
const fragment = /* glsl */ `
precision highp float; in float vGlow; in float vEdge; out vec4 result; uniform vec3 tint; uniform float day;
void main() {
  float core = 1.0 - smoothstep(0.1, 1.0, abs(vEdge)), alpha = vGlow * core * mix(0.78, 1.0, day);
  // A pale centre keeps the colour readable over both plaster and timber.
  result = vec4(mix(tint, vec3(1.0), 0.42 * core * core) * alpha, alpha);
}`;

/** Ribbons of air. Costs nothing while the unit rests: the mesh is hidden and no frames are asked for. */
export class Airflow {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly uniforms = {
    seconds: { value: PAUSED }, strength: { value: 0 }, unit: { value: 0.01 }, reach: { value: 2.8 }, aim: { value: 0 }, bend: { value: 0 }, base: { value: MOUNT.y },
    tint: { value: new Vector3(1, 1, 1) }, day: { value: 1 },
  };
  private flow: Flow | null = null; private speed = 1; private moving = false;
  private readonly goalTint = new Vector3(1, 1, 1);
  private readonly frustum = new Frustum(); private readonly matrix = new Matrix4(); private readonly bounds = new Sphere(new Vector3(), 2.4);

  constructor() {
    const p: number[] = [], index: number[] = [];
    for (let r = 0; r < RIBBONS; r++) for (let s = 0; s <= STEPS; s++) {
      const at = p.length / 3; p.push(s / STEPS, -0.5, r, s / STEPS, 0.5, r);
      if (s < STEPS) index.push(at, at + 1, at + 3, at, at + 3, at + 2);
    }
    const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(p), 3)); g.setIndex(index);
    this.mesh = new Mesh(g, new ShaderMaterial({
      glslVersion: GLSL3, vertexShader: vertex, fragmentShader: fragment, uniforms: this.uniforms, transparent: true, depthWrite: false, side: DoubleSide, forceSinglePass: true,
      blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
    }));
    this.mesh.frustumCulled = false; this.mesh.matrixAutoUpdate = false; this.mesh.visible = false; this.mesh.renderOrder = 1;
  }

  /** True while the air is on screen and moving, so more frames are worth drawing. */
  get flowing(): boolean { return this.moving; }

  set(flow: Flow | null): void {
    const fresh = this.uniforms.strength.value === 0; this.flow = flow; if (!flow) return;
    const { tint } = LOOKS[flow.air]; this.goalTint.set((tint >> 16) / 255, (tint >> 8 & 255) / 255, (tint & 255) / 255); this.speed = flow.speed;
    // Coming from still air there is nothing to blend from.
    if (fresh) this.shape(1, true);
  }
  /** Skips the fade. */
  settle(): void { this.shape(1, true); this.uniforms.strength.value = this.flow ? 1 : 0; }

  private shape(dt: number, now: boolean): void {
    if (!this.flow) return;
    const u = this.uniforms, { aim, bend } = LOOKS[this.flow.air], go = (from: number, to: number): number => now ? to : ease(from, to, dt, 3.2), c = u.tint.value, g = this.goalTint;
    u.aim.value = go(u.aim.value, aim); u.bend.value = go(u.bend.value, bend); u.reach.value = go(u.reach.value, 2.45 + 0.42 * this.speed); c.set(go(c.x, g.x), go(c.y, g.y), go(c.z, g.z));
  }

  /** `base` is the height of the unit and `height` the canvas height in CSS pixels. */
  step(dt: number, camera: PerspectiveCamera, base: number, height: number, day: number, still: boolean): void {
    const u = this.uniforms, goal = this.flow ? 1 : 0; this.moving = false;
    if (!goal && u.strength.value === 0) { this.mesh.visible = false; return; }
    this.bounds.center.set(OUTLET.x + 1.6, base, MOUNT.z + 0.6);
    const seen = this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)).intersectsSphere(this.bounds);
    if (still || !seen) { this.settle(); if (still) u.seconds.value = PAUSED; } else { this.shape(dt, false); u.strength.value = ease(u.strength.value, goal, dt, goal ? 2.6 : 4.5); u.seconds.value = (u.seconds.value + dt * this.speed) % PERIOD; }
    this.mesh.visible = seen && u.strength.value > 0; if (!this.mesh.visible) return;
    u.day.value = day; u.base.value = base + OUTLET.y; u.unit.value = 2 * Math.tan(camera.fov * Math.PI / 360) * camera.position.distanceTo(this.bounds.center) / Math.max(1, height);
    this.mesh.matrix.makeTranslation(OUTLET.x, base + OUTLET.y, MOUNT.z); this.mesh.matrixWorldNeedsUpdate = true;
    this.moving = !still;
  }

  dispose(): void { this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}
