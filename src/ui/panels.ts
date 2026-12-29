import {
  Blinds,
  Bot,
  Cpu,
  DoorClosed,
  House,
  LayoutGrid,
  Lock,
  LockOpen,
  Music2,
  Pause,
  Play,
  Power,
  Sparkles,
  Sun,
  Thermometer,
  Tv,
  UtilityPole,
  Volume1,
  Zap,
} from 'lucide';
import type { State } from '../types';
import { available, reading, type DeviceKey } from './availability';
import { button, clamp, h, icon, kilowatts, percent, segmented, slider, text, toggle, type Icon, type Tone } from './dom';
import {
  brightness, circuitList, groupLabel, level, powered, powerLabel, reachable, roomIcon, switchRoom, type Context, type Sync,
} from './room';
import { effects, plan, scenes, type Scene } from './scenes';
import { sleeve } from './sleeve';
import { climate } from './climate';

export type PanelId = 'appliances' | 'cameras' | 'vacuum' | 'family' | 'rooms' | 'climate' | 'media' | 'energy' | 'devices' | 'scenes';

export interface View {
  nodes: Node[];
  sync: Sync;
  dispose?(): void;
}

export interface Panel {
  id: PanelId;
  label: string;
  icon: Icon;
  /** Hidden from the dock when the home has nothing to show here. */
  available(ctx: Context): boolean;
  build(ctx: Context, state: State): View;
}

export function runScene(ctx: Context, scene: Scene): void {
  for (const command of plan(scene, ctx.state(), ctx.demo)) ctx.act(command);
}

export function sceneButton(ctx: Context, scene: Scene, detailed: boolean): { el: HTMLElement; sync: Sync } {
  const list = h('span', { class: 'scene-effects' });
  const el = button(
    { class: detailed ? 'scene scene-wide' : 'scene', 'data-scene': scene.id, 'aria-pressed': 'false' },
    () => runScene(ctx, scene),
    icon(scene.icon, 22),
    h('span', { class: 'scene-name' }, scene.label),
    detailed && list,
  );
  return {
    el,
    sync(state) {
      const possible = effects(scene, state);
      el.disabled = possible.length === 0;
      el.setAttribute('aria-pressed', String(possible.length > 0 && plan(scene, state, ctx.demo).length === 0));
      text(list, possible.length ? possible.join(', ') : 'Unavailable');
    },
  };
}

function rooms(ctx: Context, state: State): View {
  const rows = state.rooms.map((room) => {
    const value = h('span', { class: 'room-level' });
    const power = toggle(powerLabel(room), 'sun', (on) => switchRoom(ctx, room.id, on));
    const dim = brightness(ctx, room, (next) => text(value, percent(next)));
    const circuits = circuitList(ctx, room);
    const el = h(
      'li',
      { class: 'room-row', 'data-room': room.id },
      h('div', { class: 'row-main' }, icon(roomIcon(room)), h('span', { class: 'row-name' }, room.name), value, power.el),
      dim.el,
      circuits && circuits.el,
    );
    return { id: room.id, el, value, power, dim, circuits };
  });
  const allOff = scenes.find((scene) => scene.id === 'off');
  const off = button(
    { class: 'button wide', 'data-act': 'all-off' },
    () => allOff && runScene(ctx, allOff),
    icon(Power, 18),
    'All off',
  );
  return {
    nodes: [
      h('ul', { class: 'room-rows' }, ...rows.map((row) => row.el)),
      off,
    ],
    sync(next) {
      for (const row of rows) {
        const room = next.rooms.find((item) => item.id === row.id);
        if (!room) continue;
        const live = reachable(next, room);
        row.el.toggleAttribute('data-on', live && room.light);
        row.power.el.hidden = room.circuits?.length === 0;
        row.power.set(live ? powered(room) : null);
        row.dim.el.hidden = room.dimmable === false || room.circuits !== undefined;
        row.dim.set(live && !row.dim.el.hidden ? clamp(room.brightness, 0, 100) : null, room.light);
        if (!live || !room.light || row.dim.el.hidden) text(row.value, groupLabel(next, room) ?? level(next, room));
        row.circuits?.sync(next, room);
      }
      off.disabled = !next.rooms.some((room) => room.light && reachable(next, room));
    },
  };
}

function media(ctx: Context): View {
  const send = (playing: boolean, volume: number): void => ctx.act({ type: 'media', playing, volume });
  const value = h('span', { class: 'field-value' });
  const word = h('span', {});
  const glyph = h('span', { class: 'glyph' });
  const play = button(
    { class: 'button wide primary', 'data-act': 'play' },
    () => send(!ctx.state().playing, ctx.state().volume),
    glyph,
    word,
  );
  const volume = slider({
    label: 'Volume',
    tone: 'coral',
    min: 0,
    max: 100,
    step: 1,
    live: ctx.demo,
    format: percent,
    preview: (next) => text(value, percent(next)),
    commit: (next) => send(ctx.state().playing, next),
  });
  const art = ctx.demo && h('div', { class: 'record' }, sleeve());
  let shown = '';
  return {
    nodes: [
      ...(art
        ? [
            art,
            h(
              'div',
              { class: 'track' },
              h('strong', {}, 'Evening jazz'),
              h('span', {}, 'Sample track'),
              h('span', { class: 'note' }, 'Simulated playback'),
            ),
          ]
        : []),
      play,
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, icon(Volume1, 18), 'Volume', value), volume.el),
    ],
    sync(next) {
      const live = available(next, 'media');
      const label = !live ? 'Unavailable' : next.playing ? 'Pause' : 'Play';
      play.disabled = !live;
      if (shown !== label) {
        shown = label;
        glyph.replaceChildren(...(live ? [icon(next.playing ? Pause : Play, 20)] : []));
        text(word, label);
        if (art) art.toggleAttribute('data-playing', next.playing);
      }
      const adjustable = live && available(next, 'volume');
      volume.set(adjustable ? clamp(next.volume, 0, 100) : null, true);
      if (!adjustable) text(value, '—');
    },
  };
}

function energy(ctx: Context): View {
  const row = (id: string, label: string, glyph: Icon, tone: Tone) => {
    const name = h('span', { class: 'row-name' }, label);
    const value = h('span', { class: 'energy-value' });
    const bar = h('span', { class: 'energy-bar', 'data-tone': tone });
    const el = h('li', { 'data-energy': id }, h('div', { class: 'row-main' }, icon(glyph), name, value), bar);
    return { el, name, value, bar };
  };
  const solar = row('solar', 'Solar', Sun, 'sun');
  const usage = row('usage', 'Home use', House, 'coral');
  // Solar less home use is only the grid figure when nothing else is connected, such as a battery.
  // The sample home has no battery. A real home does not get a guessed number.
  const grid = ctx.demo ? row('grid', 'Grid', UtilityPole, 'sky') : null;
  return {
    nodes: [
      h('ul', { class: 'energy' }, solar.el, usage.el, grid && grid.el),
      ...(ctx.demo ? [h('p', { class: 'note' }, 'Demo readings')] : []),
    ],
    sync(next) {
      const made = reading(next, 'solar');
      const used = reading(next, 'usage');
      const scale = Math.max(made ?? 0, used ?? 0, 0.001);
      const fill = (bar: HTMLElement, value: number | null): void =>
        bar.style.setProperty('--p', String(clamp((value ?? 0) / scale, 0, 1)));
      text(solar.value, kilowatts(made));
      text(usage.value, kilowatts(used));
      fill(solar.bar, made);
      fill(usage.bar, used);
      if (!grid) return;
      const spare = (made ?? 0) - (used ?? 0);
      text(grid.name, spare >= 0 ? 'Grid Export' : 'Grid Import');
      text(grid.value, kilowatts(Math.abs(spare)));
      fill(grid.bar, Math.abs(spare));
    },
  };
}

function device(id: string, glyph: Icon, name: string, ...controls: Node[]): { el: HTMLElement; status: HTMLElement } {
  const status = h('span', { class: 'device-status' });
  const el = h(
    'li',
    { class: 'device', 'data-device': id },
    icon(glyph, 24),
    h('div', { class: 'device-text' }, h('span', { class: 'row-name' }, name), status),
    h('div', { class: 'device-controls' }, ...controls),
  );
  return { el, status };
}

function door(ctx: Context): { el: HTMLElement; sync: Sync } {
  let armedAt = 0;
  let timer = 0;
  const lock = button({ class: 'button', 'data-act': 'lock' }, () => ctx.act({ type: 'locked', on: true }), icon(Lock, 18), 'Lock');
  const unlock = button({ class: 'button', 'data-act': 'unlock' }, () => arm(true), icon(LockOpen, 18), 'Unlock');
  const back = button({ class: 'button', 'data-act': 'unlock-back' }, () => arm(false), 'Back');
  const confirm = button(
    { class: 'button danger', 'data-act': 'confirm-unlock' },
    () => {
      // Ignores the second half of a double click on Unlock.
      if (performance.now() - armedAt < 500) return;
      arm(false);
      ctx.act({ type: 'locked', on: false });
    },
    'Confirm unlock',
  );
  const row = device('locked', DoorClosed, 'Front door', lock, unlock, back, confirm);

  function show(armed: boolean): void {
    const { locked } = ctx.state();
    const live = available(ctx.state(), 'lock');
    lock.hidden = !live || locked;
    unlock.hidden = !live || !locked || armed;
    back.hidden = confirm.hidden = !armed;
  }
  function arm(armed: boolean): void {
    window.clearTimeout(timer);
    armedAt = armed ? performance.now() : 0;
    const focused = row.el.matches(':focus-within');
    show(armed);
    if (armed) timer = window.setTimeout(() => arm(false), 6000);
    if (focused) (armed ? back : unlock).focus();
  }
  return {
    el: row.el,
    sync(state) {
      const live = available(state, 'lock');
      if (armedAt && (!live || !state.locked)) {
        window.clearTimeout(timer);
        armedAt = 0;
      }
      const active = row.el.querySelector<HTMLElement>(':focus');
      show(armedAt > 0);
      row.el.toggleAttribute('data-alert', live && !state.locked);
      text(row.status, !live ? 'Unavailable' : state.locked ? 'Locked' : 'Unlocked');
      if (live && active?.hidden) (state.locked ? unlock : lock).focus();
    },
  };
}

function devices(ctx: Context): View {
  const rows: { el: HTMLElement; sync: Sync }[] = [];
  if (ctx.seen('lock')) rows.push(door(ctx));
  if (ctx.seen('blinds')) {
    const pick = segmented(
      'blinds',
      'Blinds',
      [
        { value: 'open', label: 'Open' },
        { value: 'close', label: 'Close' },
      ],
      (value) => ctx.act({ type: 'blinds', on: value === 'open' }),
    );
    const row = device('blinds', Blinds, 'Blinds', pick.el);
    rows.push({
      el: row.el,
      sync(next) {
        const live = available(next, 'blinds');
        pick.set(live ? (next.blinds ? 'open' : 'close') : null);
        text(row.status, live ? '' : 'Unavailable');
      },
    });
  }
  if (ctx.seen('vacuum')) {
    const action = button({ class: 'button', 'data-act': 'vacuum' }, () =>
      ctx.act({ type: 'vacuum', on: !ctx.state().vacuum }),
    );
    const row = device('vacuum', Bot, 'Robot vacuum', action);
    rows.push({
      el: row.el,
      sync(next) {
        const live = available(next, 'vacuum');
        row.el.toggleAttribute('data-on', live && next.vacuum);
        // An owner's vacuum that is not cleaning may be anywhere, so only the sample one is docked.
        text(row.status, !live ? 'Unavailable' : next.vacuum ? 'Cleaning' : ctx.demo ? 'Docked' : 'Off');
        action.disabled = !live;
        text(action, next.vacuum ? 'Return to dock' : 'Start cleaning');
      },
    });
  }
  if (ctx.seen('tv')) {
    const power = toggle('TV', 'sky', (on) => ctx.act({ type: 'tv', on }));
    const row = device('tv', Tv, 'TV', power.el);
    rows.push({
      el: row.el,
      sync(next) {
        const live = available(next, 'tv');
        row.el.toggleAttribute('data-on', live && next.tv);
        power.set(live ? next.tv : null);
        text(row.status, live ? '' : 'Unavailable');
      },
    });
  }
  return {
    nodes: [h('ul', { class: 'devices' }, ...rows.map((row) => row.el))],
    sync: (next) => rows.forEach((row) => row.sync(next)),
  };
}

function scenePanel(ctx: Context): View {
  const items = scenes.map((scene) => sceneButton(ctx, scene, true));
  return {
    nodes: [h('div', { class: 'scene-list' }, ...items.map((item) => item.el))],
    sync: (state) => items.forEach((item) => item.sync(state)),
  };
}

const deviceRows: DeviceKey[] = ['lock', 'blinds', 'vacuum', 'tv'];

export const panels: Panel[] = [
  { id: 'rooms', label: 'Rooms', icon: LayoutGrid, available: (ctx) => ctx.state().rooms.length > 0, build: rooms },
  { id: 'climate', label: 'Climate', icon: Thermometer, available: (ctx) => ctx.seen('climate'), build: climate },
  { id: 'media', label: 'Media', icon: Music2, available: (ctx) => ctx.seen('media'), build: media },
  { id: 'energy', label: 'Energy', icon: Zap, available: (ctx) => ctx.metered(), build: energy },
  { id: 'devices', label: 'Devices', icon: Cpu, available: (ctx) => deviceRows.some(ctx.seen), build: devices },
  { id: 'scenes', label: 'Scenes', icon: Sparkles, available: (ctx) => ctx.state().rooms.length > 0, build: scenePanel },
];
