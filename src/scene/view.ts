import type { PerspectiveCamera, Ray, Vector3 } from 'three';
import type { State } from '../types';

/** One way of drawing the home: the built-in house or an owner's model. */
export interface View {
  /** Points the camera must keep in frame. */
  readonly outline: Vector3[];
  readonly centre: Vector3;
  /** Called with every new state. `now` skips the animation. */
  apply(state: State, now: boolean): void;
  hover(room: string | null): void;
  /** Moves things along. Returns true while another frame is needed. */
  tick(dt: number, camera: PerspectiveCamera, top: boolean): boolean;
  /** `quick` is set while the picture moves, when smoothness matters more than the last detail. A full one always follows. */
  draw(camera: PerspectiveCamera, quick?: boolean): void;
  pick(ray: Ray): string | null;
  anchor(room: string): Vector3 | null;
  /**
   * Where the item at this place in `State.equipment` stands, in world coordinates. Asked again on every
   * frame that moves, so an item may move while `tick` returns true. Null puts its icon on its room instead.
   */
  equipmentAnchor?(index: number): Vector3 | null;
  /** True once there is something worth looking at. */
  readonly ready: boolean;
  /** True once it looks its best and will not refine further. */
  readonly settled: boolean;
  readonly flowing?: boolean;
  /** Draws into whatever part of the canvas the renderer's viewport names, so the stage can change resolution at no cost. */
  readonly flexible?: boolean;
  /** False when the canvas already shows everything as it is. Left out, every wake draws. */
  readonly dirty?: boolean;
  /** The stage puts a function here. Call it to be drawn again after something was prepared that makes drawing faster. */
  wake?: () => void;
  readonly home?: { az: number; el: number };
  power?(enabled: boolean): void;
  dispose(): void;
}

export const ease = (from: number, to: number, dt: number, rate: number): number => {
  const next = to + (from - to) * Math.exp(-dt * rate);
  return Math.abs(next - to) < 0.002 ? to : next;
};
