import { isReachable, type HassEntity } from '../bridge/hass';
import { clamp, h, icon, percent, text } from '../ui/dom';
import { allHold, conditions, configButton, list, MOST_BUTTONS, nextChange, string, type Condition, type ConfigButton } from './actions';
import type { Rows } from './button-row';
import { copy } from './copy';
import { activity, glyph, line, live, number, numeric, powerControl, reading, share, words } from './equipment';
import { entity, entityId, fields, invalid, label, type Entity, type Section, type Source } from './shared';
import { alarm, attributeOf, moment, momentOf, parseTime } from './time';

export interface Reading extends Entity {
  attribute?: string;
  /** Hidden unless all of these hold. */
  show?: Condition[];
}
export interface ApplianceConfig extends Entity {
  /** Words for a state, by state. */
  labels?: Record<string, string>;
  readings?: Reading[];
  /** A percentage sensor. */
  progress?: string;
  buttons?: ConfigButton[];
}

const domains = ['sensor', 'binary_sensor', 'switch'];

function parseReading(value: unknown): Reading {
  if (typeof value === 'string') return entity(value);
  const { attribute, show, ...item } = fields(value, ['id', 'name', 'attribute', 'show']);
  return {
    ...entity(item),
    ...(attribute === undefined ? {} : { attribute: string(attribute, 255) }),
    ...(show === undefined ? {} : { show: conditions(show) }),
  };
}

function parseLabels(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const entries = Object.entries(value);
  if (entries.length > 32 || entries.some(([state]) => state.length > 255)) invalid();
  return Object.fromEntries(entries.map(([state, words]) => [state, string(words, 80)]));
}

function parseAppliance(value: unknown): ApplianceConfig {
  if (typeof value === 'string') return entity(value, domains);
  const { labels, readings, progress, buttons, ...item } =
    fields(value, ['id', 'name', 'labels', 'readings', 'progress', 'buttons']);
  return {
    ...entity(item, domains),
    ...(labels === undefined ? {} : { labels: parseLabels(labels) }),
    ...(readings === undefined ? {} : { readings: list(readings, 12, parseReading) }),
    ...(progress === undefined ? {} : { progress: entityId(progress, ['sensor']) }),
    ...(buttons === undefined ? {} : { buttons: list(buttons, MOST_BUTTONS, configButton) }),
  };
}

// Values

/** An appliance in one of these states is not part way through anything. */
const resting = /^(off|idle|ready|standby|finish(ed)?|completed?|failed|offline)$/i;
const nothing = /^(|unknown|unavailable|none|null|undefined|nan)$/i;

/** What a reading says, or null when there is nothing worth showing. */
export function valueOf(found: HassEntity, { id, attribute }: Reading, timeZone: string, now = Date.now()): string | null {
  if (!isReachable(found)) return null;
  const helper = attribute === undefined && id.startsWith('input_datetime.');
  const value = attribute === undefined ? found.state : attributeOf(found, attribute);
  if (typeof value === 'boolean') return value ? copy.yes : copy.no;
  if (typeof value === 'number') return Number.isFinite(value) ? number.format(value) : null;
  if (typeof value !== 'string' || nothing.test(value.trim())) return null;
  const at = helper ? momentOf(id, found, undefined, timeZone) : parseTime(value, timeZone);
  if (at !== undefined) return moment(at, timeZone, now, helper && found.attributes.has_time === false);
  if (helper) {
    // Only a time of day. Any date will do to format it.
    const daily = parseTime('2000-01-01T' + value, 'UTC');
    return daily === undefined ? null : moment(daily, 'UTC', daily);
  }
  if (attribute !== undefined) return words(value);
  const { device_class: kind, unit_of_measurement: unit } = found.attributes;
  if (kind === 'timestamp' || unit && numeric(found) === null) return null;
  return reading(found, timeZone);
}

/** The state in the owner's words, or undefined while there is none. */
export function statusOf(item: ApplianceConfig, source: Source): string | undefined {
  const found = source.online() ? source.state(item.id) : undefined;
  if (!found) return;
  if (item.labels && Object.hasOwn(item.labels, found.state)) return item.labels[found.state];
  return valueOf(found, { id: item.id }, source.timeZone) ?? undefined;
}

// Card

function card(item: ApplianceConfig, source: Source, rows?: Rows) {
  const name = h('span', { class: 'row-name' });
  const status = h('span', { class: 'device-status' });
  const done = h('span', { class: 'appliance-percent', hidden: true, 'aria-hidden': 'true' });
  const bar = h('span', { class: 'equipment-bar', hidden: true, role: 'progressbar', 'aria-label': copy.progress,
    'aria-valuemin': 0, 'aria-valuemax': 100 });
  const el = h('li', { class: 'device appliance', 'data-entity': item.id });
  const power = powerControl(item, source, el);
  const readings = (item.readings ?? []).map((from) => ({ from, ...line() }));
  const facts = h('ul', { class: 'equipment-lines', hidden: true }, ...readings.map((row) => row.el));
  const buttons = rows?.(item.id);
  el.append(
    h('span', { class: 'equipment-icon' }, icon(glyph(item, label(item, source)), 26)),
    h('div', { class: 'device-text' }, name, status),
    h('div', { class: 'device-controls' }, done, power.el),
    bar,
    facts,
    ...(buttons ? [buttons.el] : []),
  );
  return {
    el,
    dispose: () => buttons?.dispose(),
    sync() {
      const found = live(item, source);
      const title = label(item, source);
      power.sync(found, title);
      text(name, title);
      text(status, statusOf(item, source) ?? copy.unavailable);

      const doing = found ? activity(found, `${item.id} ${title}`) : null;
      if (doing) el.dataset.activity = doing;
      else delete el.dataset.activity;

      const meter = item.progress === undefined ? found : live({ id: item.progress }, source);
      const level = meter ? share(meter) : null;
      // A cycle that has not started or has finished has no progress to show. Its sensor can still hold the last value.
      bar.hidden = level === null || level <= 0 || level >= 100 || item.progress !== undefined && (!found || resting.test(found.state));
      // Without a sensor of its own, the percentage is the status already.
      done.hidden = bar.hidden || item.progress === undefined;
      if (level !== null) {
        bar.style.setProperty('--p', String(clamp(level, 0, 100) / 100));
        bar.setAttribute('aria-valuenow', String(level));
        text(done, percent(level));
      }

      for (const { from, el: row, set } of readings) {
        const now = live(from, source);
        const value = now && allHold(from.show, source.state, source.timeZone) ? valueOf(now, from, source.timeZone) : null;
        row.hidden = value === null;
        if (value !== null) set(label(from, source), value);
      }
      facts.hidden = readings.every((row) => row.el.hidden);
      buttons?.sync();
    },
  };
}

export const appliances: Section<ApplianceConfig[]> = {
  parse(value) {
    if (!Array.isArray(value) || !value.length) invalid();
    const items = list(value, 32, parseAppliance);
    if (new Set(items.map((item) => item.id)).size !== items.length) invalid();
    return items;
  },
  ids: (items) => items.flatMap(({ id, readings = [], progress, buttons = [] }) => [
    id, ...(progress === undefined ? [] : [progress]),
    ...readings.flatMap((item) => [item.id, ...(item.show ?? []).map((rule) => rule.id)]),
    ...buttons.flatMap(({ target = [], show = [], when = [] }) => [...target, ...[...show, ...when].map((rule) => rule.id)]),
  ]),
  build(items, source, rows) {
    const cards = items.map((item) => card(item, source, rows));
    const rules = items.flatMap(({ readings = [] }) => readings.flatMap((item) => item.show ?? []));
    const clock = alarm(sync);
    function sync(): void {
      for (const item of cards) item.sync();
      clock.set(nextChange(rules, source.state, source.timeZone));
    }
    return {
      nodes: [h('ul', { class: 'devices equipment-list appliances', 'aria-label': 'Appliances' }, ...cards.map((item) => item.el))],
      sync,
      dispose() {
        clock.clear();
        for (const item of cards) item.dispose();
      },
    };
  },
};
