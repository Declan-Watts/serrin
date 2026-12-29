import { Battery, House, RefreshCw, Sun, UtilityPole } from 'lucide';
import { isReachable } from '../bridge/hass';
import { familyLocale as locale } from '../family';
import { button, clamp, h, icon, kilowatts, percent, segmented, text, type Icon } from '../ui/dom';
import type { View } from '../ui/panels';
import { entity, fields, invalid, type Entity, type Section, type Source } from './shared';

const keys = [
  'solar', 'grid', 'battery', 'home', 'charge', 'generated', 'consumed', 'imported', 'exported', 'charged', 'discharged',
  'cost', 'credit', 'status',
] as const;
type Key = (typeof keys)[number];

/**
 * Every key is an optional sensor.
 *
 * `solar`, `grid`, `battery` and `home` are live power. Grid is positive while importing and negative while
 * exporting. Battery is positive while discharging and negative while charging. `charge` is the battery level in %.
 * `generated` to `discharged` are energy totals since midnight. `cost` and `credit` are today's money for grid
 * import and export, both positive. `status` is shown next to the grid as it is reported.
 */
export type PowerConfig = Partial<Record<Key, Entity>>;

const channels = ['solar', 'battery', 'grid', 'home'] as const;
export type Channel = (typeof channels)[number];
/** kW for each configured meter. `null` is a reading that is missing. A meter that is not configured is left out. */
export type Live = Partial<Record<Channel, number | null>>;

export interface Point {
  /** Start of the five minutes this mean covers. */
  at: number;
  value: number;
}
export interface History {
  begin: number;
  end: number;
  /** A channel is left out when the unit of its readings is not known. */
  points: Partial<Record<Channel, Point[]>>;
}

type Units = Readonly<Record<string, number>>;
const kw: Units = { W: 0.001, kW: 1, MW: 1000 };
const kwh: Units = { Wh: 0.001, kWh: 1, MWh: 1000 };
const share: Units = { '%': 1 };

const MINUTE = 60_000;
/** Meters are never exactly still, so a few watts have no direction. */
const IDLE = 0.005;

const names: Record<Channel, string> = { solar: 'Solar', battery: 'Battery', grid: 'Grid', home: 'Home' };
const icons: Record<Channel, Icon> = { solar: Sun, battery: Battery, grid: UtilityPole, home: House };
/** What a positive and a negative reading mean. */
const directions: Record<Channel, readonly [string, string]> = {
  solar: ['Generation', ''],
  battery: ['Discharging', 'Charging'],
  grid: ['Import', 'Export'],
  home: ['Usage', ''],
};
const direction = (key: Channel, value: number): string =>
  Math.abs(value) < IDLE ? '' : directions[key][value > 0 ? 0 : 1];
/** The word carries the sign when there is one. */
const reading = (key: Channel, value: number): string => kilowatts(direction(key, value) ? Math.abs(value) : value);

function factor(item: Entity, source: Source, units: Units): number | undefined {
  const unit = source.state(item.id)?.attributes.unit_of_measurement;
  return typeof unit === 'string' && Object.hasOwn(units, unit) ? units[unit] : undefined;
}

function amount(item: Entity, source: Source): number | null {
  const reported = source.state(item.id);
  if (!isReachable(reported) || !reported.state.trim()) return null;
  const value = Number(reported.state);
  return Number.isFinite(value) ? value : null;
}

/** A reading without a known unit is missing, because its size would be a guess. */
function measure(item: Entity, source: Source, units: Units): number | null {
  const value = amount(item, source);
  const scale = factor(item, source, units);
  return value === null || scale === undefined ? null : value * scale;
}

export function readLive(config: PowerConfig, source: Source): Live {
  const live: Live = {};
  for (const key of channels) {
    const item = config[key];
    if (item) live[key] = measure(item, source, kw);
  }
  return live;
}

/**
 * Whole percentages of home use from solar, the battery and the grid, adding up to 100.
 * Only given when every configured meter reports and together they account for what the home uses.
 */
export function shares(live: Live): [solar: number, battery: number, grid: number] | null {
  if (live.solar === undefined && live.battery === undefined) return null;
  const { solar = 0, battery = 0, grid, home } = live;
  if (solar === null || battery === null || grid == null || home == null || home <= 0.01) return null;
  if (Math.abs(solar + battery + grid - home) >= Math.max(0.12, home * 0.08)) return null;
  const direct = clamp(solar, 0, home);
  const stored = clamp(battery, 0, home - direct);
  const bought = clamp(grid, 0, home - direct - stored);
  const total = direct + stored + bought;
  if (total <= 0) return null;
  const first = Math.round((direct / total) * 100);
  const second = Math.min(100 - first, Math.round((stored / total) * 100));
  return [first, second, 100 - first - second];
}

/** The grid connection status says nothing about which way power is flowing. */
export function powerSummary(config: PowerConfig, source: Source): { supply: string; level: string } {
  const online = source.online();
  const split = online ? shares(readLive(config, source)) : null;
  const sources = ['solar', 'battery', 'grid'].filter((_, i) => split && split[i]! > 0);
  const charge = online && config.charge ? measure(config.charge, source, share) : null;
  const level = charge === null || charge < 0 || charge > 100 ? '—' : percent(charge);
  return {
    supply: sources.length === 1 ? 'Using ' + sources[0] : sources.length
      ? sources.join(' + ').replace(/^./, letter => letter.toUpperCase())
      : config.home && config.grid && (config.solar || config.battery) ? 'Source unavailable' : '',
    level: config.charge ? 'Battery ' + level : '',
  };
}

/** Home Assistant asks for an ISO currency code here, but many sensors carry a symbol. */
function currency(value: number, unit: string): string | null {
  const print = (options: Intl.NumberFormatOptions): string => {
    const format = new Intl.NumberFormat(locale, options);
    // Rounding first keeps a tiny credit from reading as minus zero.
    return format.format(Number(value.toFixed(format.resolvedOptions().maximumFractionDigits ?? 2)) || 0);
  };
  if (/^[A-Z]{3}$/.test(unit)) return print({ style: 'currency', currency: unit, currencyDisplay: 'narrowSymbol' });
  if (!/^\p{Sc}$/u.test(unit)) return null;
  const digits = print({ minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return digits.startsWith('-') ? '-' + unit + digits.slice(1) : unit + digits;
}

const moneyUnit = (item: Entity, source: Source): string => {
  const unit = source.state(item.id)?.attributes.unit_of_measurement;
  return typeof unit === 'string' ? unit : '';
};

export function money(item: Entity, source: Source): string | null {
  const value = amount(item, source);
  return value === null ? null : currency(value, moneyUnit(item, source));
}

/** Import cost less export credit. Missing when either is, or when they are in different currencies. */
export function netCost(cost: Entity, credit: Entity, source: Source): string | null {
  const paid = amount(cost, source);
  const earned = amount(credit, source);
  const unit = moneyUnit(cost, source);
  return paid === null || earned === null || unit !== moneyUnit(credit, source) ? null : currency(paid - earned, unit);
}

/** Names the calendar day an instant falls on at home, which may not be the viewer's day. */
function dayIn(timeZone: string): (at: number) => string {
  const format = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return (at) => format.format(at);
}

/** The first instant of the current day at home. Days with a clock change are 23 or 25 hours long. */
export function startOfDay(now: number, timeZone: string): number {
  const day = dayIn(timeZone);
  const today = day(now);
  let after = Math.floor(now / MINUTE);
  let before = after - 26 * 60;
  while (after - before > 1) {
    const middle = Math.floor((after + before) / 2);
    if (day(middle * MINUTE) === today) after = middle;
    else before = middle;
  }
  return after * MINUTE;
}

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Unexpected statistics');
  return value as Record<string, unknown>;
};

/** Reads five-minute means. Rows without a time or a mean are dropped, so the chart shows a gap. */
export function points(rows: unknown, scale: number, begin: number, end: number): Point[] {
  if (rows === undefined) return [];
  if (!Array.isArray(rows)) throw new Error('Unexpected statistics');
  return rows
    .flatMap((row: unknown): Point[] => {
      const { start, mean } = record(row);
      const at = typeof start === 'number' ? start : typeof start === 'string' ? Date.parse(start) : NaN;
      if (!(at >= begin && at < end) || typeof mean !== 'number' || !Number.isFinite(mean)) return [];
      return [{ at, value: mean * scale }];
    })
    .sort((a, b) => a.at - b.at);
}

export interface Reader {
  readonly data: History | null;
  readonly loading: boolean;
  readonly failed: boolean;
  load(): Promise<void>;
  /** Loads when there is something new to expect. Cheap enough to call on every state change. */
  tick(): void;
  dispose(): void;
}

/** Keeps today's history. Only the newest read counts, and none do after the panel closes. */
export function historyReader(config: PowerConfig, source: Source, changed: () => void, now: () => number = Date.now): Reader {
  const used = channels.flatMap((key) => (config[key] ? [{ key, id: config[key].id, item: config[key] }] : []));
  const day = dayIn(source.timeZone);
  let turn = 0;
  let asked = -Infinity;
  let closed = false;
  const reader = {
    data: null as History | null,
    loading: false,
    failed: false,
    async load(): Promise<void> {
      if (closed || !used.length || !source.online()) return;
      const mine = ++turn;
      const end = now();
      const begin = startOfDay(end, source.timeZone);
      // Yesterday's chart must not stay up as today's.
      if (reader.data?.begin !== begin) reader.data = null;
      asked = end;
      reader.loading = true;
      reader.failed = false;
      changed();
      let data: History | null = null;
      try {
        const result = record(await source.statistics(used.map(({ id }) => id), new Date(begin), new Date(end)));
        const read: History['points'] = {};
        for (const { key, id, item } of used) {
          // Recorder answers in the unit the sensor reports now.
          const scale = factor(item, source, kw);
          if (scale !== undefined) read[key] = points(Object.hasOwn(result, id) ? result[id] : undefined, scale, begin, end);
        }
        data = { begin, end, points: read };
      } catch {
        // Shown as a failed read below.
      }
      if (closed || mine !== turn) return;
      reader.data = data;
      reader.failed = data === null;
      reader.loading = false;
      changed();
    },
    tick(): void {
      const at = now();
      const settled = reader.data !== null && !reader.loading;
      if (at - asked >= (settled ? 5 : 1) * MINUTE || (settled && day(at) !== day(asked))) void reader.load();
    },
    dispose(): void {
      closed = true;
    },
  };
  return reader;
}

/** Index of the reading closest to a time. */
export function nearest(list: readonly Point[], at: number): number {
  return list.reduce((best, point, i) => (Math.abs(point.at - at) < Math.abs(list[best]!.at - at) ? i : best), 0);
}

function roundUp(value: number): number {
  const unit = 10 ** Math.floor(Math.log10(value));
  const step = [1, 1.5, 2, 3, 4, 5, 6, 8].find((size) => size * unit >= value - 1e-9) ?? 10;
  return Number((step * unit).toPrecision(3));
}

/** A chart range in kW that always includes zero, with room for a label on each side that is used. */
export function range(list: readonly Point[]): { high: number; low: number } {
  const peak = (sign: number): number => {
    const value = list.reduce((most, point) => Math.max(most, point.value * sign), 0);
    return value < IDLE ? 0 : value;
  };
  const up = peak(1);
  const down = peak(-1);
  return {
    high: up || !down ? roundUp(Math.max(up, down * 0.2, 0.1)) : 0,
    low: down ? -roundUp(Math.max(down, up * 0.2, 0.1)) : 0,
  };
}

/** Line and area paths in a 100 by 100 box. A missing reading breaks the line instead of being drawn through. */
export function paths(list: readonly Point[], x: (at: number) => number, y: (value: number) => number): { line: string; area: string } {
  const runs: Point[][] = [];
  list.forEach((point, i) => {
    const previous = list[i - 1];
    if (previous && point.at - previous.at <= 7.5 * MINUTE) runs.at(-1)!.push(point);
    else runs.push([point]);
  });
  const place = (at: number, value: number): string => `${x(at).toFixed(2)} ${y(value).toFixed(2)}`;
  return {
    // Starting with a line to the same place gives a reading on its own a visible dot.
    line: runs.map((run) => [run[0]!, ...run].map((p, i) => (i ? 'L' : 'M') + place(p.at, p.value)).join('')).join(''),
    area: runs
      .map((run) => `M${place(run[0]!.at, 0)}${run.map((p) => 'L' + place(p.at, p.value)).join('')}L${place(run.at(-1)!.at, 0)}Z`)
      .join(''),
  };
}

const axis = (value: number): string =>
  Math.abs(value) >= 1 ? `${Number(value.toFixed(2))} kW` : `${Math.round(value * 1000)} W`;
const energy = (value: number | null): string => (value === null ? '—' : `${(Number(value.toFixed(1)) || 0).toFixed(1)} kWh`);

type Part = { el: HTMLElement; sync(live: Live): void };

/** Each meter joined to one hub. Meters say which way power moves, but not which device it ends up in. */
function flow(config: PowerConfig, source: Source): Part | null {
  const shown = (['solar', 'grid', 'home', 'battery'] as const).filter((key) =>
    config[key] || (key === 'grid' && config.status) || (key === 'battery' && config.charge));
  if (!shown.length) return null;

  const nodes = shown.map((key) => {
    const value = h('strong', {});
    const word = h('span', { class: 'power-word' });
    const level = h('strong', {});
    const status = h('span', { class: 'power-status', title: config.status?.name });
    const spoke = h('span', { class: 'power-spoke', 'data-source': key });
    const el = h(
      'li',
      { class: 'power-node', 'data-source': key },
      h('span', { class: 'power-name' }, icon(icons[key], 16), h('span', {}, config[key]?.name ?? names[key])),
      h(
        'div',
        { class: 'power-metrics' },
        config[key] && h('span', {}, value, word),
        key === 'battery' && config.charge &&
          h('span', {}, level, h('span', { class: 'power-word' }, config.charge.name ?? 'Charge')),
      ),
      key === 'grid' && config.status && status,
    );
    return {
      el,
      spoke,
      sync(live: Live): void {
        const now = live[key] ?? null;
        const moving = now === null ? '' : direction(key, now);
        text(value, now === null ? '—' : reading(key, now));
        text(word, now === null ? 'Unavailable' : moving);
        el.toggleAttribute('data-active', moving !== '');
        if (moving && now !== null && source.online()) {
          // Solar and grid sit before the hub, home and the battery after it.
          const inward = key !== 'home' && now > 0;
          spoke.dataset.run = inward === (key === 'solar' || key === 'grid') ? 'forward' : 'back';
          // In steps, because each change of speed restarts the animation.
          spoke.style.setProperty('--pace', clamp(1.8 - Math.round(Math.abs(now) * 2) / 10, 0.6, 1.8).toFixed(1) + 's');
        } else delete spoke.dataset.run;
        if (key === 'battery' && config.charge) {
          const charge = measure(config.charge, source, share);
          text(level, charge === null || charge < 0 || charge > 100 ? '—' : percent(charge));
        }
        if (key === 'grid' && config.status) {
          const reported = source.state(config.status.id);
          const words = isReachable(reported) ? reported.state.replaceAll('_', ' ').trim() : '';
          text(status, words ? words[0]!.toUpperCase() + words.slice(1) : 'Unavailable');
        }
      },
    };
  });
  return {
    el: h(
      'div',
      { class: 'power-diagram' },
      h('ul', { 'aria-label': 'Power' }, ...nodes.map((node) => node.el)),
      h('div', { class: 'power-hub', 'aria-hidden': 'true' }, ...nodes.map((node) => node.spoke)),
    ),
    sync: (live) => nodes.forEach((node) => node.sync(live)),
  };
}

function usage(config: PowerConfig): Part | null {
  if (!config.home || !config.grid || !(config.solar || config.battery)) return null;
  const figure = h('strong', { class: 'power-figure' });
  const sources = (['solar', 'battery', 'grid'] as const).flatMap((key, index) => {
    if (!config[key]) return [];
    const value = h('b', {});
    return [{
      index,
      value,
      bar: h('span', { 'data-source': key }),
      row: h('li', { 'data-source': key }, h('i', { 'aria-hidden': 'true' }), config[key].name ?? names[key], ' ', value),
    }];
  });
  const own = config.solar && config.battery ? 'Solar and battery' : config.solar ? 'Solar' : 'Battery';
  return {
    el: h(
      'section',
      { class: 'power-usage' },
      h('h3', {}, 'Usage'),
      h('p', {}, figure, h('span', {}, own)),
      h('div', { class: 'power-bar', 'aria-hidden': 'true' }, ...sources.map((item) => item.bar)),
      h('ul', { class: 'power-key' }, ...sources.map((item) => item.row)),
    ),
    sync(live) {
      const split = shares(live);
      text(figure, split ? percent(100 - split[2]) : '—');
      for (const { index, bar, value } of sources) {
        const part = split?.[index] ?? 0;
        bar.hidden = part === 0;
        bar.style.flexGrow = String(part);
        text(value, split ? percent(part) : '—');
      }
    },
  };
}

function today(config: PowerConfig, source: Source): Part | null {
  const tile = (label: string, total?: Entity, bill?: Entity) => {
    if (!total && !bill) return [];
    const value = h('strong', {});
    const price = h('span', {});
    return [{
      el: h('li', {}, h('span', {}, total?.name ?? label), total && value, bill && price),
      sync(): void {
        if (total) text(value, energy(measure(total, source, kwh)));
        if (bill) text(price, money(bill, source) ?? '—');
      },
    }];
  };
  const tiles = [
    ...tile('Generation', config.generated),
    ...tile('Usage', config.consumed),
    ...tile('Import', config.imported, config.cost),
    ...tile('Export', config.exported, config.credit),
    ...tile('Charging', config.charged),
    ...tile('Discharging', config.discharged),
  ];
  if (!tiles.length) return null;
  const { cost, credit } = config;
  const net = h('strong', {});
  return {
    el: h(
      'section',
      { class: 'power-today' },
      h('h3', {}, 'Today'),
      h('ul', {}, ...tiles.map((item) => item.el)),
      cost && credit && h('p', { class: 'power-net' }, h('span', {}, 'Net cost'), net),
    ),
    sync() {
      tiles.forEach((item) => item.sync());
      if (cost && credit) text(net, netCost(cost, credit, source) ?? '—');
    },
  };
}

function history(config: PowerConfig, source: Source): (Part & { dispose(): void }) | null {
  const used = channels.filter((key) => config[key]);
  let picked = used[0];
  if (!picked) return null;
  const clock = new Intl.DateTimeFormat(locale, { timeZone: source.timeZone, hour: 'numeric', minute: '2-digit' });
  /** The time being inspected. `null` follows the newest reading. */
  let at: number | null = null;
  let list: Point[] = [];
  let y = (_value: number): number => 0;
  let x = (_at: number): number => 0;

  const reader = historyReader(config, source, paint);
  const refresh = button(
    { class: 'icon-button', 'aria-label': 'Refresh', title: 'Refresh', 'data-act': 'power-refresh' },
    () => void reader.load(),
    icon(RefreshCw, 18),
  );
  const tabs = segmented('power', 'History', used.map((key) => ({ value: key, label: config[key]?.name ?? names[key] })), (key) => {
    picked = key;
    paint();
  });
  tabs.el.hidden = used.length < 2;

  const words = h('p', { role: 'status' });
  const again = button({ class: 'button', 'data-act': 'power-retry' }, () => {
    void reader.load();
    refresh.focus({ preventScroll: true });
  }, 'Try again');
  const notice = h('div', { class: 'power-notice' }, words, again);

  const value = h('strong', {});
  const time = h('span', {});
  const high = h('span', { class: 'power-axis' });
  const low = h('span', { class: 'power-axis' });
  const first = h('span', {});
  const last = h('span', {});
  const guide = h('span', { class: 'power-guide' });
  const dot = h('span', { class: 'power-dot' });
  const slider = h('input', { type: 'range', min: 0, step: 1 });
  const plot = h('div', { class: 'power-plot' });
  // Fixed markup. The paths are filled in from numbers.
  plot.innerHTML = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
    <path class="grid"/><path class="area"/><path class="line"/>
  </svg>`;
  const [rules, area, line] = plot.querySelectorAll('path');
  plot.append(guide, dot, slider);
  const chart = h(
    'div',
    { class: 'power-chart' },
    h('div', { class: 'power-readout' }, value, time),
    high,
    plot,
    low,
    h('div', { class: 'power-times' }, first, last),
  );

  function inspect(): void {
    const index = at === null ? list.length - 1 : nearest(list, at);
    const point = list[index];
    if (!point || !picked) return;
    const label = [direction(picked, point.value), reading(picked, point.value)].filter(Boolean).join(' ');
    const when = clock.format(point.at);
    text(value, label);
    text(time, when);
    slider.value = String(index);
    slider.setAttribute('aria-valuetext', `${when}, ${label}`);
    guide.style.left = dot.style.left = x(point.at) + '%';
    dot.style.top = y(point.value) + '%';
  }

  function paint(): void {
    if (!picked) return;
    const { data, loading, failed } = reader;
    const found = data?.points[picked];
    list = found ?? [];
    tabs.set(picked);
    refresh.setAttribute('aria-busy', String(loading));
    chart.hidden = !list.length;
    notice.hidden = !!list.length;
    again.hidden = !failed;
    text(words, list.length ? ''
      : failed ? 'No history available'
        : !data ? (loading || source.online() ? 'Loading…' : 'Unavailable')
          : found ? 'No readings yet' : 'No history available');
    if (!data || !list.length) {
      if (!data) at = null;
      return;
    }
    const { begin, end } = data;
    const span = Math.max(5 * MINUTE, end - begin);
    const scale = range(list);
    x = (when) => clamp(((when - begin) / span) * 100, 0, 100);
    y = (kilowatt) => ((scale.high - kilowatt) / (scale.high - scale.low)) * 100;
    const drawn = paths(list, x, y);
    line?.setAttribute('d', drawn.line);
    area?.setAttribute('d', drawn.area);
    rules?.setAttribute('d', [scale.high, 0, scale.low].map((mark) => `M0 ${y(mark)}H100`).join(''));
    const [positive, negative] = directions[picked];
    const signed = scale.low < 0 && negative;
    text(high, scale.high ? (signed ? positive + ' ' : '') + axis(scale.high) : axis(0));
    text(low, signed ? `${negative} ${axis(-scale.low)}` : scale.low < 0 ? axis(scale.low) : '');
    low.hidden = scale.low === 0;
    text(first, clock.format(begin));
    text(last, clock.format(end));
    chart.dataset.source = picked;
    slider.max = String(list.length - 1);
    slider.setAttribute('aria-label', `${config[picked]?.name ?? names[picked]} History`);
    inspect();
  }

  function point(event: PointerEvent): void {
    const { data } = reader;
    const box = plot.getBoundingClientRect();
    if (!data || !box.width) return;
    const span = Math.max(5 * MINUTE, data.end - data.begin);
    at = data.begin + clamp((event.clientX - box.left) / box.width, 0, 1) * span;
    inspect();
  }
  plot.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    plot.setPointerCapture(event.pointerId);
    point(event);
  });
  plot.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'mouse' || plot.hasPointerCapture(event.pointerId)) point(event);
  });
  // A finger leaves its last reading up. A mouse only borrows the readout.
  plot.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse') return;
    at = null;
    inspect();
  });
  slider.addEventListener('input', () => {
    const index = slider.valueAsNumber;
    at = index >= list.length - 1 ? null : list[index]?.at ?? null;
    inspect();
  });

  const timer = window.setInterval(() => {
    if (!document.hidden) reader.tick();
  }, MINUTE / 2);
  paint();
  return {
    el: h('section', { class: 'power-history' }, h('header', {}, h('h3', {}, 'History'), refresh), tabs.el, notice, chart),
    sync: () => reader.tick(),
    dispose() {
      window.clearInterval(timer);
      reader.dispose();
    },
  };
}

export const power: Section<PowerConfig> = {
  parse(value) {
    const given = fields(value, keys);
    const config: PowerConfig = {};
    for (const key of keys) if (given[key] !== undefined) config[key] = entity(given[key], ['sensor']);
    const ids = power.ids(config);
    if (!ids.length || new Set(ids).size !== ids.length) invalid();
    return config;
  },
  ids: (config) => keys.flatMap((key) => config[key]?.id ?? []),
  build(config, source): View {
    const chart = history(config, source);
    const parts = [flow(config, source), usage(config), today(config, source), chart].filter((part) => part !== null);
    return {
      nodes: [h('div', { class: 'power' }, ...parts.map((part) => part.el))],
      sync() {
        const live = readLive(config, source);
        for (const part of parts) part.sync(live);
      },
      dispose: () => chart?.dispose(),
    };
  },
};
