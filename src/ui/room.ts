import { Bath, BedDouble, CookingPot, DoorOpen, LampCeiling, Palette, Sofa, Trees, UtensilsCrossed, X } from 'lucide';
import type { Command, Room, State } from '../types';
import { available, type DeviceKey } from './availability';
import { button, clamp, h, icon, percent, slider, text, toggle, type Icon, type Slider } from './dom';

export type Sync = (state: State) => void;

export interface Context {
  demo: boolean;
  state(): State;
  /** True once a device has reported. One that never has is left out instead of guessed at. */
  metered(): boolean;
  seen(key: DeviceKey): boolean;
  act(command: Command): void;
  openRoom(id: string): void;
}

const icons: [RegExp, Icon][] = [
  [/living|lounge|family|sitting/, Sofa],
  [/kitchen/, CookingPot],
  [/dining/, UtensilsCrossed],
  [/bath|ensuite|shower/, Bath],
  [/bed|nursery/, BedDouble],
  [/studio|office|study/, Palette],
  [/hall|entry|entrance|landing/, DoorOpen],
  [/garden|deck|patio|outside|outdoor/, Trees],
];

export function roomIcon(room: Room): Icon {
  const name = room.name.toLowerCase();
  return icons.find(([pattern]) => pattern.test(name))?.[1] ?? LampCeiling;
}

export const findRoom = (state: State, id: string): Room | undefined =>
  state.rooms.find((room) => room.id === id);

export const reachable = (state: State, room: Room): boolean => available(state, `light:${room.id}`);

export const level = (state: State, room: Room): string =>
  !reachable(state, room) ? 'Unavailable' : room.light ? percent(room.brightness) : 'Off';

export function switchRoom(ctx: Context, id: string, on?: boolean): void {
  const room = findRoom(ctx.state(), id);
  if (!room || !reachable(ctx.state(), room)) return;
  // A brightness of zero with `on` leaves the level to the light itself.
  ctx.act({ type: 'light', id, on: on ?? !room.light, brightness: room.brightness });
}

export function brightness(ctx: Context, room: Room, preview?: (value: number) => void): Slider {
  return slider({
    label: `${room.name} Brightness`,
    tone: 'sun',
    min: 1,
    max: 100,
    step: 1,
    live: ctx.demo,
    format: percent,
    preview,
    commit: (value) => ctx.act({ type: 'light', id: room.id, on: true, brightness: value }),
  });
}

export interface RoomDialog {
  el: HTMLDialogElement;
  open(id: string): void;
  close(): void;
  sync: Sync;
}

export function roomDialog(ctx: Context): RoomDialog {
  const el = h('dialog', { class: 'room-dialog', 'aria-labelledby': 'room-dialog-title' });
  let roomId = '';
  let syncRoom: ((state: State, room: Room) => void) | null = null;

  // Holding a room opens the dialog mid-press, so only a press that starts on the backdrop closes it.
  let pressed = false;
  el.addEventListener('pointerdown', (event) => {
    pressed = event.target === el;
  });
  el.addEventListener('click', (event) => {
    if (pressed && event.target === el) el.close();
    pressed = false;
  });
  el.addEventListener('close', () => {
    syncRoom = null;
    el.replaceChildren();
  });

  return {
    el,
    open(id) {
      const room = findRoom(ctx.state(), id);
      if (!room || el.open || !reachable(ctx.state(), room)) return;
      roomId = id;
      el.dataset.room = id;
      const figure = h('span', { class: 'figure' });
      const power = toggle(`${room.name} Lighting`, 'sun', (on) => switchRoom(ctx, id, on));
      const dim = brightness(ctx, room, (value) => text(figure, percent(value)));
      const close = button(
        { class: 'icon-button', 'aria-label': 'Close', title: 'Close', 'data-act': 'close-room' },
        () => el.close(),
        icon(X),
      );
      el.replaceChildren(
        h(
          'div',
          { class: 'room-dialog-body' },
          h('header', { class: 'panel-head' }, icon(roomIcon(room), 24), h('h2', { id: 'room-dialog-title' }, room.name), close),
          h('div', { class: 'reading' }, figure, power.el),
          h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Brightness'), dim.el),
        ),
      );
      syncRoom = (state, next) => {
        const live = reachable(state, next);
        el.toggleAttribute('data-on', live && next.light);
        figure.toggleAttribute('data-word', !live);
        power.set(live ? next.light : null);
        dim.set(live ? clamp(next.brightness, 0, 100) : null, next.light);
        if (!live) text(figure, 'Unavailable');
      };
      syncRoom(ctx.state(), room);
      el.showModal();
    },
    close() {
      if (el.open) el.close();
    },
    sync(state) {
      if (!el.open || !syncRoom) return;
      const room = findRoom(state, roomId);
      if (room) syncRoom(state, room);
      else el.close();
    },
  };
}
