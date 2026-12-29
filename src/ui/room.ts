import { Bath, BedDouble, CookingPot, DoorOpen, LampCeiling, Palette, Sofa, Trees, UtensilsCrossed, X } from 'lucide';
import type { Circuit, Command, Room, State } from '../types';
import { available, type DeviceKey } from './availability';
import { button, clamp, dismissable, h, icon, percent, slider, text, toggle, type Icon, type Slider } from './dom';

export type Sync = (state: State) => void;

export interface Context {
  demo: boolean;
  state(): State;
  /** True once a device has reported. One that never has is left out instead of guessed at. */
  metered(): boolean;
  seen(key: DeviceKey): boolean;
  act(command: Command): void;
  openRoom(id: string): void;
  shortcuts?(id: string): HTMLElement[];
  /** The buttons made for a room. */
  buttons?(id: string): { el: HTMLElement; sync(): void; dispose(): void } | undefined;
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

/** Several circuits have no single level, so the room is then only on or off. */
export const level = (state: State, room: Room): string =>
  !reachable(state, room) ? 'Unavailable' : !room.light ? 'Off'
    : room.dimmable === false || room.circuits ? 'On' : percent(room.brightness);

/** Where the room's switch stands. With several circuits it is on only when all of them are. */
export const powered = (room: Room): boolean => room.circuits?.every((circuit) => circuit.light) ?? room.light;

/** What the switch for a whole room controls, or why it cannot be used. Null for one ordinary light. */
export const groupLabel = (state: State, room: Room): string | null =>
  !room.circuits ? null
    : !room.circuits.length ? 'No lighting controls'
      : reachable(state, room) ? 'All lights' : 'Unavailable';

export const powerLabel = (room: Room): string => `${room.name} ${room.circuits?.length ? 'All lights' : 'Lighting'}`;

/** Without `on` this is a tap. A tap that cannot switch the room shows its details and sends nothing. */
export function switchRoom(ctx: Context, id: string, on?: boolean): void {
  const room = findRoom(ctx.state(), id);
  if (!room) return;
  if (!reachable(ctx.state(), room)) {
    if (on === undefined) ctx.openRoom(id);
    return;
  }
  // A brightness of zero with `on` leaves the level to the light itself, so circuits keep their own.
  ctx.act({ type: 'light', id, on: on ?? !powered(room), brightness: room.circuits ? 0 : room.brightness });
}

export function brightness(ctx: Context, room: Room, preview?: (value: number) => void, circuit?: Circuit): Slider {
  return slider({
    label: `${circuit ? `${room.name} ${circuit.name}` : room.name} Brightness`,
    tone: 'sun',
    min: 1,
    max: 100,
    step: 1,
    live: ctx.demo,
    format: percent,
    preview,
    commit: (value) => ctx.act({
      type: 'light', id: room.id, ...(circuit && { circuit: circuit.id }), on: true, brightness: value,
    }),
  });
}

export interface CircuitList {
  el: HTMLElement;
  sync(state: State, room: Room): void;
}

/** One row per circuit. Each works by itself, also while another one is unavailable. */
export function circuitList(ctx: Context, room: Room): CircuitList | null {
  if (!room.circuits?.length) return null;
  const rows = room.circuits.map((circuit) => {
    const { id } = circuit;
    const find = (from: Room | undefined): Circuit | undefined => from?.circuits?.find((item) => item.id === id);
    const name = h('span', { class: 'row-name' }, circuit.name);
    const value = h('span', { class: 'room-level' });
    const power = toggle(`${room.name} ${circuit.name}`, 'sun', (on) => {
      const now = find(findRoom(ctx.state(), room.id));
      if (now) ctx.act({ type: 'light', id: room.id, circuit: id, on, brightness: now.brightness });
    });
    const dim = brightness(ctx, room, (next) => text(value, percent(next)), circuit);
    const el = h(
      'li',
      { class: 'room-row', 'data-circuit': id },
      h('div', { class: 'row-main' }, name, value, power.el),
      dim.el,
    );
    return {
      el,
      sync(state: State, next: Room): void {
        const now = find(next);
        if (!now) return;
        const live = available(state, `light:${room.id}:${id}`);
        // Home Assistant may report or change a friendly name later.
        text(name, now.name);
        power.el.setAttribute('aria-label', `${next.name} ${now.name}`);
        dim.el.querySelector('input')?.setAttribute('aria-label', `${next.name} ${now.name} Brightness`);
        el.toggleAttribute('data-on', live && now.light);
        power.set(live ? now.light : null);
        dim.el.hidden = !now.dimmable;
        dim.set(live && now.dimmable ? clamp(now.brightness, 0, 100) : null, now.light);
        if (!live) text(value, 'Unavailable');
        else if (!now.light) text(value, 'Off');
        else if (!now.dimmable) text(value, 'On');
      },
    };
  });
  return {
    el: h('ul', { class: 'room-rows circuits' }, ...rows.map((row) => row.el)),
    sync: (state, next) => rows.forEach((row) => row.sync(state, next)),
  };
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
  let buttons: ReturnType<NonNullable<Context['buttons']>>;

  const reveal = dismissable(el);
  function clear(): void {
    syncRoom = null;
    buttons?.dispose();
    buttons = undefined;
    el.replaceChildren();
  }
  // This event arrives late, by when another room may already be open.
  el.addEventListener('close', () => { if (!el.open) clear(); });

  return {
    el,
    open(id) {
      const room = findRoom(ctx.state(), id);
      if (!room || el.open) return;
      clear();
      roomId = id;
      el.dataset.room = id;
      const figure = h('span', { class: 'figure' });
      const power = toggle(powerLabel(room), 'sun', (on) => switchRoom(ctx, id, on));
      const dim = brightness(ctx, room, (value) => text(figure, percent(value)));
      const field = h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Brightness'), dim.el);
      const circuits = circuitList(ctx, room);
      const close = button(
        { class: 'icon-button', 'aria-label': 'Close', title: 'Close', 'data-act': 'close-room' },
        () => el.close(),
        icon(X),
      );
      const shortcuts = ctx.shortcuts?.(id) ?? [];
      buttons = ctx.buttons?.(id);
      el.replaceChildren(
        h(
          'div',
          { class: 'room-dialog-body' },
          h('header', { class: 'panel-head' }, icon(roomIcon(room), 24), h('h2', { id: 'room-dialog-title' }, room.name), close),
          h('div', { class: 'reading' }, figure, power.el),
          field,
          circuits && circuits.el,
          shortcuts.length > 0 && h('div', { class: 'room-shortcuts' }, ...shortcuts),
          buttons && buttons.el,
        ),
      );
      syncRoom = (state, next) => {
        const live = reachable(state, next);
        el.toggleAttribute('data-on', live && next.light);
        field.hidden = next.dimmable === false || next.circuits !== undefined;
        figure.toggleAttribute('data-word', !live || field.hidden);
        power.el.hidden = next.circuits?.length === 0;
        power.set(live ? powered(next) : null);
        dim.set(live && !field.hidden ? clamp(next.brightness, 0, 100) : null, next.light);
        if (!live || field.hidden) text(figure, groupLabel(state, next) ?? level(state, next));
        circuits?.sync(state, next);
        buttons?.sync();
      };
      syncRoom(ctx.state(), room);
      reveal();
    },
    close() {
      if (el.open) el.close();
      clear();
    },
    sync(state) {
      if (!el.open || !syncRoom) return;
      const room = findRoom(state, roomId);
      if (room) syncRoom(state, room);
      else el.close();
    },
  };
}
