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
  draw(camera: PerspectiveCamera): void;
  pick(ray: Ray): string | null;
  anchor(room: string): Vector3 | null;
  /** True once there is something worth looking at. */
  readonly ready: boolean;
  /** True once it looks its best and will not refine further. */
  readonly settled: boolean;
  dispose(): void;
}

export const ease = (from: number, to: number, dt: number, rate: number): number => {
  const next = to + (from - to) * Math.exp(-dt * rate);
  return Math.abs(next - to) < 0.002 ? to : next;
};
