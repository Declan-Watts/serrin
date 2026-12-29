import { Clapperboard, MoonStar, Power, Sunrise } from 'lucide';
import type { Command, Room, State } from '../types';
import { available, type DeviceKey } from './availability';
import type { Icon } from './dom';

export type SceneId = 'morning' | 'movie' | 'night' | 'off';

export interface Scene {
  id: SceneId;
  label: string;
  icon: Icon;
  /** What the scene does, in the order the panel lists it. Each names the device it needs. */
  effects: [key: DeviceKey | 'light', label: string][];
  light(room: Room, demo: boolean): { on: boolean; brightness: number };
  blinds?: boolean;
  tv?: boolean;
  playing?: boolean;
  volume?: number;
}

const off = (room: Room): { on: boolean; brightness: number } => ({ on: false, brightness: room.brightness });

/** Scenes never touch the lock. */
export const scenes: Scene[] = [
  {
    id: 'morning',
    label: 'Good morning',
    icon: Sunrise,
    effects: [['light', 'Lighting 70%'], ['blinds', 'Open blinds'], ['tv', 'TV off'], ['media', 'Play at 20% volume']],
    light: () => ({ on: true, brightness: 70 }),
    blinds: true,
    tv: false,
    playing: true,
    volume: 20,
  },
  {
    id: 'movie',
    label: 'Movie night',
    icon: Clapperboard,
    effects: [['light', 'Lighting 20%'], ['blinds', 'Close blinds'], ['tv', 'TV on'], ['media', 'Pause media']],
    // The sample home keeps one lamp lit. A real home only dims lights that are already on.
    light: (room, demo) =>
      (demo ? room.id === 'living' : room.light) ? { on: true, brightness: 20 } : off(room),
    blinds: false,
    tv: true,
    playing: false,
  },
  {
    id: 'night',
    label: 'Good night',
    icon: MoonStar,
    effects: [['light', 'Lighting off'], ['blinds', 'Close blinds'], ['tv', 'TV off'], ['media', 'Pause media']],
    light: off,
    blinds: false,
    tv: false,
    playing: false,
  },
  { id: 'off', label: 'All off', icon: Power, effects: [['light', 'Lighting off']], light: off },
];

const lit = (state: State): Room[] => state.rooms.filter((room) => available(state, `light:${room.id}`));

/** The parts of a scene this home can carry out right now. */
export const effects = (scene: Scene, state: State): string[] =>
  scene.effects
    .filter(([key]) => key === 'light'
      ? lit(state).some(room => scene.id !== 'movie' || room.dimmable !== false)
      : available(state, key))
    // Without a volume to set, only the playback half of a media effect is left.
    .map(([key, label]) => {
      if (key === 'light' && scene.id === 'morning' && lit(state).every(room => room.dimmable === false)) return 'Lighting on';
      return key === 'media' && scene.volume !== undefined && !available(state, 'volume') ? 'Play' : label;
    });

/** The commands still needed to reach a scene. An empty list means the home already matches it. */
export function plan(scene: Scene, state: State, demo: boolean): Command[] {
  const commands: Command[] = [];
  for (const room of lit(state)) {
    for (const lamp of room.circuits ?? [room]) {
      const want = scene.light({ ...room, light: lamp.light, brightness: lamp.brightness }, demo);
      const level = want.on && lamp.dimmable !== false && Math.abs(want.brightness - lamp.brightness) > 1;
      if (want.on !== lamp.light || level)
        commands.push({ type: 'light', id: room.id, ...(room.circuits && { circuit: lamp.id }), ...want });
    }
  }
  if (scene.blinds !== undefined && available(state, 'blinds') && state.blinds !== scene.blinds)
    commands.push({ type: 'blinds', on: scene.blinds });
  if (scene.tv !== undefined && available(state, 'tv') && state.tv !== scene.tv)
    commands.push({ type: 'tv', on: scene.tv });
  if (scene.playing !== undefined && available(state, 'media')) {
    const volume = available(state, 'volume') ? scene.volume ?? state.volume : state.volume;
    if (state.playing !== scene.playing || Math.abs(volume - state.volume) > 1)
      commands.push({ type: 'media', playing: scene.playing, volume });
  }
  return commands;
}
