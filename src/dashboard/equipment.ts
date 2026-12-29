import {
  Activity, BatteryMedium, Bot, Droplets, Fan, Heater, House, Lightbulb, Map as MapIcon, Pause, Play, Plug, Printer, RefreshCw,
  Thermometer, Utensils, Video, WashingMachine, Wind, X,
} from 'lucide';
import { climateBit, isReachable, numberAttr, supports, textAttr, vacuumBit, type HassEntity } from '../bridge/hass';
import { familyLocale } from '../family';
import { button, clamp, dismissable, h, icon, percent, text, toggle, type Icon } from '../ui/dom';
import type { Rows } from './button-row';
import { entities, entity, fields, label, type Entity, type Section, type Source } from './shared';
import { moment } from './time';

export interface VacuumConfig {
  device: Entity;
  map?: Entity;
  readings?: Entity[];
}

const domainOf = (item: Entity): string => item.id.split('.')[0];

/** The entity, or undefined while it has no real state or the card is offline. */
export function live(item: Entity, source: Source): HassEntity | undefined {
  const found = source.online() ? source.state(item.id) : undefined;
  return isReachable(found) ? found : undefined;
}

// Readings

export const number = new Intl.NumberFormat(familyLocale, { maximumFractionDigits: 2 });

export const numeric = (found: HassEntity): number | null => {
  const value = found.state.trim() ? Number(found.state) : NaN;
  return Number.isFinite(value) ? value : null;
};

export const words = (state: string): string => {
  const plain = state.replaceAll('_', ' ').trim();
  return plain.charAt(0).toUpperCase() + plain.slice(1);
};

/** A state as the owner reads it, with its own unit. */
export function reading(found: HassEntity, timeZone: string): string {
  if (found.attributes.device_class === 'timestamp') {
    const at = Date.parse(found.state);
    if (Number.isFinite(at)) return moment(at, timeZone);
  }
  const value = numeric(found);
  if (value === null) return words(found.state);
  const unit = textAttr(found, 'unit_of_measurement');
  return number.format(value) + (!unit ? '' : unit === '%' || unit.startsWith('°') ? unit : ` ${unit}`);
}

/** 0 to 100 for a percentage, otherwise null. */
export function share(found: HassEntity): number | null {
  const value = found.attributes.unit_of_measurement === '%' ? numeric(found) : null;
  return value === null ? null : clamp(value, 0, 100);
}

const heating = new Set(['drying', 'dry', 'heating', 'preheating', 'cooking', 'baking']);
const washing = new Set(['washing', 'wash', 'rinsing', 'rinse', 'prewash', 'main_wash']);
const running = new Set(['on', 'running', 'run', 'spinning', 'spin', 'printing', 'in_use', 'active']);

/** What a running appliance is doing. A number, a paused job or a finished one is not running. */
export function activity(found: HassEntity, name: string): 'heat' | 'water' | 'busy' | null {
  const state = found.state.trim().toLowerCase().replaceAll(' ', '_');
  if (heating.has(state)) return 'heat';
  if (washing.has(state)) return 'water';
  if (!running.has(state)) return null;
  if (/wash/i.test(name)) return 'water';
  return /dryer|oven|heat|kettle|cooktop/i.test(name) ? 'heat' : 'busy';
}

// Commands

const fanBit = { off: 16, on: 32 } as const;

/**
 * The service that switches a device, or null when it must not be sent. A switch can control
 * anything, so it stays read only until the owner names it in the configuration.
 */
export function powerService(item: Entity, found: HassEntity | undefined, on: boolean): 'turn_on' | 'turn_off' | null {
  if (!isReachable(found)) return null;
  const key = on ? 'on' : 'off';
  const allowed: Readonly<Record<string, boolean>> = {
    switch: item.name !== undefined,
    light: true,
    fan: supports(found, fanBit[key]),
    climate: supports(found, climateBit[key]),
  };
  return allowed[domainOf(item)] ? `turn_${key}` : null;
}

export type VacuumService = 'start' | 'pause' | 'return_to_base';
const vacuumBits: Readonly<Record<VacuumService, number>> = {
  start: vacuumBit.start, pause: 4, return_to_base: vacuumBit.home,
};

/** Null when the vacuum cannot do this at all, false when it cannot do it now. */
export function vacuumReady(found: HassEntity, service: VacuumService): boolean | null {
  if (!supports(found, vacuumBits[service])) return null;
  switch (service) {
    case 'start': return found.state !== 'cleaning';
    case 'pause': return found.state === 'cleaning' || found.state === 'returning';
    case 'return_to_base': return found.state !== 'docked' && found.state !== 'returning';
  }
}

/** Sends a service once at a time. A different service still goes out, so a pause never waits for a start. */
export function sender(id: string, source: Source, el: HTMLElement): (service: string) => Promise<void> {
  const pending = new Set<string>();
  return async (service) => {
    if (pending.has(service)) return;
    pending.add(service);
    el.setAttribute('aria-busy', 'true');
    try {
      await source.call(id, service);
    } catch {
      source.notify('Couldn’t update this device.');
    }
    pending.delete(service);
    if (!pending.size) el.removeAttribute('aria-busy');
  };
}

// Snapshots

export interface Shot {
  status: 'idle' | 'loading' | 'ready' | 'failed';
  /** An object URL. It is revoked as soon as the picture is replaced or dropped. */
  url?: string;
  at?: number;
}
const idle: Shot = { status: 'idle' };

/** Holds pictures in memory only, and loads at most `limit` at a time. */
export function snapshots(load: Source['image'], changed: (id: string) => void, limit = 2) {
  const shots = new Map<string, Shot>();
  const runs = new Map<string, AbortController>();
  let queue: string[] = [];
  let active = 0;

  const get = (id: string): Shot => shots.get(id) ?? idle;
  function set(id: string, shot: Shot): void {
    const { url } = get(id);
    if (url && url !== shot.url) URL.revokeObjectURL(url);
    shots.set(id, shot);
    changed(id);
  }
  function stop(id: string): void {
    runs.get(id)?.abort();
    runs.delete(id);
    queue = queue.filter((item) => item !== id);
  }
  async function run(id: string): Promise<void> {
    const abort = new AbortController();
    runs.set(id, abort);
    active++;
    let blob: Blob | undefined;
    try {
      blob = await load(id, abort.signal);
    } catch {
      // Shown as failed below, unless it was stopped on purpose.
    }
    active--;
    if (runs.get(id) === abort) {
      runs.delete(id);
      set(id, blob ? { status: 'ready', url: URL.createObjectURL(blob), at: Date.now() } : { status: 'failed' });
    }
    next();
  }
  function next(): void {
    while (active < limit) {
      const id = queue.shift();
      if (id === undefined) return;
      void run(id);
    }
  }

  return {
    get,
    /** Loads fresh pictures. The current one stays up until its replacement arrives. */
    request(ids: string[]): void {
      for (const id of ids) {
        stop(id);
        queue.push(id);
        set(id, { ...get(id), status: 'loading' });
      }
      next();
    },
    /** For a picture that arrived but could not be shown. */
    fail(id: string, url: string | null): void {
      if (url && get(id).url === url) set(id, { status: 'failed' });
    },
    drop(ids: string[] = [...shots.keys()]): void {
      for (const id of ids) {
        stop(id);
        if (get(id).status !== 'idle') set(id, idle);
      }
    },
  };
}

/** Reports whether an element can be seen: laid out, scrolled into view and in a visible tab. */
function whileShown(el: Element, changed: (shown: boolean) => void): () => void {
  let onScreen = false;
  let shown = false;
  const update = (): void => {
    const now = onScreen && !document.hidden;
    if (now === shown) return;
    shown = now;
    changed(shown);
  };
  const observer = new IntersectionObserver((entries) => {
    onScreen = entries.at(-1)?.isIntersecting ?? false;
    update();
  });
  observer.observe(el);
  document.addEventListener('visibilitychange', update);
  return () => {
    observer.disconnect();
    document.removeEventListener('visibilitychange', update);
  };
}

function setImage(img: HTMLImageElement, url: string | undefined): void {
  img.hidden = !url;
  if (!url) img.removeAttribute('src');
  else if (img.getAttribute('src') !== url) img.src = url;
}

/** One picture, enlarged. */
function viewer(refresh: (id: string) => void) {
  const title = h('h2');
  const img = h('img', { alt: '', hidden: true });
  const status = h('span', { class: 'device-status', role: 'status' });
  const el = h(
    'dialog',
    { class: 'room-dialog equipment-viewer' },
    h(
      'div',
      { class: 'room-dialog-body' },
      h(
        'header',
        { class: 'panel-head' },
        title,
        button({ class: 'icon-button', 'aria-label': 'Refresh', title: 'Refresh' }, () => refresh(shown), icon(RefreshCw)),
        button({ class: 'icon-button', 'aria-label': 'Close', title: 'Close' }, () => el.close(), icon(X)),
      ),
      h('div', { class: 'equipment-frame' }, img),
      status,
    ),
  );
  let shown = '';
  const reveal = dismissable(el);
  // Escape closes only this dialog, not the panel behind it.
  el.addEventListener('keydown', (event) => { if (event.key === 'Escape') event.stopPropagation(); });
  el.addEventListener('close', () => {
    shown = '';
    setImage(img, undefined);
  });
  return {
    el,
    open(id: string, name: string): void {
      if (el.open) return;
      shown = id;
      text(title, name);
      el.setAttribute('aria-label', name);
      img.alt = name;
      reveal();
    },
    paint(id: string, shot: Shot, caption: string): void {
      if (id !== shown) return;
      setImage(img, shot.url);
      text(status, caption);
    },
    close(): void {
      if (el.open) el.close();
    },
  };
}

interface PictureOptions {
  /** The accessible name of the button that enlarges a picture. */
  action(name: string): string;
  name(item: Entity): string;
  glyph: Icon;
  /** Load again whenever Home Assistant reports a new picture. */
  follow: boolean;
}

/** Tiles that hold pictures only while they are on screen. */
function pictures(items: Entity[], source: Source, options: PictureOptions) {
  const clock = new Intl.DateTimeFormat(familyLocale, { hour: 'numeric', minute: '2-digit', timeZone: source.timeZone });
  const seen = new Map<string, string>();
  let shown = false;
  const ready = (item: Entity): boolean => shown && live(item, source) !== undefined;
  const load = (wanted: Entity[]): void => shots.request(wanted.filter(ready).map((item) => item.id));
  const shots = snapshots((id, signal) => source.image(id, signal), (id) => tiles.get(id)?.paint());
  const view = viewer((id) => load(items.filter((item) => item.id === id)));
  const tiles = new Map(items.map((item) => [item.id, tile(item)]));

  function tile(item: Entity) {
    const img = h('img', { alt: '', hidden: true });
    const name = h('span', { class: 'row-name' });
    const status = h('span', { class: 'device-status' });
    const open = button(
      { class: 'shot-view' },
      () => {
        view.open(item.id, options.name(item));
        paint();
      },
      icon(options.glyph, 26),
      img,
      h('span', { class: 'shot-caption' }, name, status),
    );
    const retry = button({ class: 'button', hidden: true }, () => load([item]), 'Try again');
    const el = h('li', { class: 'shot' }, open, retry);
    img.addEventListener('error', () => shots.fail(item.id, img.getAttribute('src')));

    function paint(): void {
      const shot = shots.get(item.id);
      const on = live(item, source) !== undefined;
      const title = options.name(item);
      const caption = !on ? 'Unavailable'
        : shot.status === 'failed' ? 'Snapshot unavailable'
          : shot.status === 'ready' ? clock.format(shot.at) : 'Loading…';
      setImage(img, shot.url);
      text(name, title);
      text(status, caption);
      open.disabled = !shot.url;
      open.setAttribute('aria-label', `${options.action(title)}, ${caption}`);
      el.setAttribute('aria-busy', String(shot.status === 'loading'));
      retry.hidden = !on || shot.status !== 'failed';
      view.paint(item.id, shot, caption);
    }
    return { el, paint };
  }

  function sync(): void {
    const wanted: Entity[] = [];
    for (const item of items) {
      const found = live(item, source);
      if (!shown || !found) {
        shots.drop([item.id]);
        continue;
      }
      const version = options.follow ? `${found.state} ${textAttr(found, 'entity_picture') ?? ''}` : '';
      if (shots.get(item.id).status === 'idle' || seen.get(item.id) !== version) wanted.push(item);
      seen.set(item.id, version);
    }
    if (wanted.length) load(wanted);
    for (const { paint } of tiles.values()) paint();
  }

  const el = h('ul', { class: 'shots' }, ...[...tiles.values()].map((item) => item.el));
  const unwatch = whileShown(el, (now) => {
    shown = now;
    sync();
  });
  return {
    el,
    dialog: view.el,
    sync,
    refresh: (): void => load(items),
    dispose(): void {
      unwatch();
      shown = false;
      view.close();
      shots.drop();
    },
  };
}

export const cameras: Section<Entity[]> = {
  parse: (value) => entities(value, ['camera']),
  ids: (items) => items.map((item) => item.id),
  build(items, source) {
    const grid = pictures(items, source, {
      action: (name) => `View ${name}`, name: (item) => label(item, source), glyph: Video, follow: false,
    });
    const refresh = button({ class: 'button', 'data-act': 'cameras-refresh' }, grid.refresh, icon(RefreshCw, 18), 'Refresh');
    return {
      nodes: [h('section', { class: 'equipment', 'aria-label': 'Cameras' }, refresh, grid.el, grid.dialog)],
      sync() {
        refresh.disabled = !items.some((item) => live(item, source));
        grid.sync();
      },
      dispose: grid.dispose,
    };
  },
};

// Device rows

export function glyph(item: Entity, name: string): Icon {
  const about = `${item.id} ${name}`.toLowerCase();
  if (/dish/.test(about)) return Utensils;
  if (/wash|dryer|laundry/.test(about)) return WashingMachine;
  if (/print/.test(about)) return Printer;
  if (/batter/.test(about)) return BatteryMedium;
  if (/humid|moist|water/.test(about)) return Droplets;
  if (/heater/.test(about)) return Heater;
  if (/fan|exhaust|extract/.test(about)) return Fan;
  if (/vent|air/.test(about)) return Wind;
  if (/temp/.test(about)) return Thermometer;
  const byDomain: Readonly<Record<string, Icon>> = { climate: Heater, fan: Fan, light: Lightbulb, switch: Plug };
  return byDomain[domainOf(item)] ?? Activity;
}

/** What a row says beside its name. Empty when the switch already says it. */
function describe(item: Entity, found: HassEntity, source: Source, switchable: boolean): string {
  switch (domainOf(item)) {
    case 'climate': {
      const inside = numberAttr(found, 'current_temperature');
      return words(found.state) + (inside === undefined ? '' : ` · ${number.format(inside)}°`);
    }
    case 'fan': {
      const speed = found.state === 'on' ? numberAttr(found, 'percentage') : undefined;
      if (speed !== undefined) return percent(speed);
    }
  }
  return switchable && (found.state === 'on' || found.state === 'off') ? '' : reading(found, source.timeZone);
}

/** The power switch of a device. It is hidden when the device has none, and `busy` shows that it was sent. */
export function powerControl(item: Entity, source: Source, busy: HTMLElement) {
  const send = sender(item.id, source, busy);
  const power = toggle('Power', 'sun', (on) => {
    const service = powerService(item, live(item, source), on);
    if (service) void send(service);
  });
  return {
    el: power.el,
    /** Returns whether there is a switch to use. */
    sync(found: HassEntity | undefined, title: string): boolean {
      const on = found !== undefined && found.state !== 'off';
      const switchable = powerService(item, found, true) !== null || powerService(item, found, false) !== null;
      power.el.hidden = !switchable;
      power.el.setAttribute('aria-label', `${title} Power`);
      power.set(switchable ? on : null);
      // Some devices can be switched off but not on, or the reverse.
      if (switchable) power.el.disabled = powerService(item, found, !on) === null;
      busy.toggleAttribute('data-on', switchable && on);
      return switchable;
    },
  };
}

function deviceRow(item: Entity, source: Source, rows?: Rows): { el: HTMLElement; sync(): void; dispose(): void } {
  const name = h('span', { class: 'row-name' });
  const status = h('span', { class: 'device-status' });
  const bar = h('span', { class: 'equipment-bar', hidden: true, 'aria-hidden': 'true' });
  const el = h('li', { class: 'device', 'data-entity': item.id });
  const power = powerControl(item, source, el);
  const actions = rows?.(item.id);
  el.append(
    h('span', { class: 'equipment-icon' }, icon(glyph(item, label(item, source)), 22)),
    h('div', { class: 'device-text' }, name, status),
    h('div', { class: 'device-controls' }, power.el),
    bar,
    ...(actions ? [actions.el] : []),
  );
  return {
    el,
    sync() {
      const found = live(item, source);
      const title = label(item, source);
      const switchable = power.sync(found, title);
      text(name, title);
      text(status, found ? describe(item, found, source, switchable) : 'Unavailable');
      const level = found ? share(found) : null;
      bar.hidden = level === null;
      if (level !== null) bar.style.setProperty('--p', String(level / 100));
      actions?.sync();
    },
    dispose: () => actions?.dispose(),
  };
}

export const climateExtras: Section<Entity[]> = {
  parse: (value) => entities(value, ['climate', 'fan', 'switch', 'light', 'sensor']),
  ids: (items) => items.map((item) => item.id),
  build(items, source, buttons) {
    const rows = items.map((item) => deviceRow(item, source, buttons));
    return {
      nodes: [h('ul', { class: 'devices equipment-list', 'aria-label': 'Climate' }, ...rows.map((row) => row.el))],
      sync: () => rows.forEach((row) => row.sync()),
      dispose: () => rows.forEach((row) => row.dispose()),
    };
  },
};

// Vacuum

const vacuumActions: { service: VacuumService; label: string; glyph: Icon }[] = [
  { service: 'start', label: 'Start cleaning', glyph: Play },
  { service: 'pause', label: 'Pause', glyph: Pause },
  { service: 'return_to_base', label: 'Return to dock', glyph: House },
];

export function line(): { el: HTMLElement; set(name: string, value: string): void } {
  const name = h('span', { class: 'row-name' });
  const value = h('span', { class: 'equipment-value' });
  return {
    el: h('li', { class: 'row-main' }, name, value),
    set(nextName, nextValue) {
      text(name, nextName);
      text(value, nextValue);
    },
  };
}

export const vacuum: Section<VacuumConfig> = {
  parse(value) {
    const { device, map, readings } = fields(value, ['device', 'map', 'readings']);
    return {
      device: entity(device, ['vacuum']),
      ...(map === undefined ? {} : { map: entity(map, ['camera', 'image']) }),
      ...(readings === undefined ? {} : { readings: entities(readings, ['sensor', 'binary_sensor']) }),
    };
  },
  ids: ({ device, map, readings = [] }) => [device, ...(map ? [map] : []), ...readings].map((item) => item.id),
  build({ device, map, readings = [] }, source, rows) {
    const name = h('span', { class: 'row-name' });
    const status = h('span', { class: 'device-status' });
    const actions = vacuumActions.map(({ service, label: title, glyph: symbol }) => ({
      service,
      el: button({ class: 'button', 'data-act': service }, () => {
        const found = live(device, source);
        if (found && vacuumReady(found, service)) void send(service);
      }, icon(symbol, 18), title),
    }));
    const row = h(
      'div',
      { class: 'device', 'data-entity': device.id },
      icon(Bot, 24),
      h('div', { class: 'device-text' }, name, status),
      h('div', { class: 'device-controls equipment-actions' }, ...actions.map((action) => action.el)),
    );
    const send = sender(device.id, source, row);
    const buttons = rows?.(device.id);
    if (buttons) row.append(buttons.el);

    const battery = line();
    const charge = h('ul', { class: 'equipment-lines' }, battery.el);
    const upkeep = h('ul', { class: 'equipment-lines' });
    const maintenance = h('section', { class: 'equipment-group', 'aria-label': 'Maintenance' },
      h('span', { class: 'field-label' }, 'Maintenance'), upkeep);
    const lines = readings.map((item) => ({ item, ...line() }));
    const picture = map && pictures([map], source, {
      action: () => 'Open map', name: (item) => item.name ?? 'Map', glyph: MapIcon, follow: true,
    });

    return {
      nodes: [h('section', { class: 'equipment', 'aria-label': 'Vacuum' },
        picture?.el, row, charge, maintenance, picture?.dialog)],
      sync() {
        const found = live(device, source);
        text(name, label(device, source));
        text(status, found ? words(found.state) : 'Unavailable');
        row.toggleAttribute('data-on', found?.state === 'cleaning');
        row.toggleAttribute('data-alert', found?.state === 'error');
        for (const { service, el } of actions) {
          const ready = found ? vacuumReady(found, service) : false;
          el.hidden = ready === null;
          el.disabled = !ready;
        }

        let charged = false;
        for (const { item, el, set } of lines) {
          // The kind of reading is only known once Home Assistant has reported it.
          const kind = source.state(item.id)?.attributes.device_class;
          const home = kind === 'battery' || kind === 'battery_charging' ? charge : upkeep;
          if (el.parentElement !== home) home.append(el);
          charged ||= kind === 'battery';
          const current = live(item, source);
          set(label(item, source), current ? reading(current, source.timeZone) : 'Unavailable');
        }
        // Older vacuums report their charge themselves. A separate sensor replaces it.
        const level = found && numberAttr(found, 'battery_level');
        battery.el.hidden = charged || level === undefined;
        if (level !== undefined) battery.set('Battery', percent(level));
        charge.hidden = battery.el.hidden && charge.childElementCount === 1;
        maintenance.hidden = !upkeep.childElementCount;
        picture?.sync();
        buttons?.sync();
      },
      dispose() {
        picture?.dispose();
        buttons?.dispose();
      },
    };
  },
};
