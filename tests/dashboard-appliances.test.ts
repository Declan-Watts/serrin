import { expect, test } from 'bun:test';
import type { HassEntity } from '../src/bridge/hass';
import { condition, configButton, holds, jsonObject, nextChange, storedButton } from '../src/dashboard/actions';
import { appliances, statusOf, valueOf } from '../src/dashboard/appliances';
import { moment, parseTime } from '../src/dashboard/time';
import type { Source } from '../src/dashboard/shared';

const entity = (state: string, attributes: Record<string, unknown> = {}): HassEntity => ({ state, attributes });
const look = (states: Record<string, HassEntity>) => (id: string) => states[id];
const button = { name: 'Run', action: 'button.press' };

test('an appliance is an id, an id with a name, or a whole card', () => {
  const card = {
    id: 'sensor.dishes', name: 'Dishwasher', labels: { idle: 'Ready' }, progress: 'sensor.percent',
    readings: ['sensor.left', { id: 'sensor.dishes', name: 'Starts', attribute: 'start', show: [{ id: 'sensor.shown', is: 1 }] }],
    buttons: [{ ...button, icon: 'play', target: 'button.start', data: { a: [1, null] }, confirm: true, primary: true,
      show: [{ id: 'sensor.a', is: ['x', 2, false] }], when: [{ id: 'input_datetime.b', future: false, hint: 'Wait' }] }],
  };
  const parsed = appliances.parse(['sensor.a_plain', { id: 'switch.kettle', name: 'Kettle' }, card]);
  expect(parsed.slice(0, 2)).toEqual([{ id: 'sensor.a_plain' }, { id: 'switch.kettle', name: 'Kettle' }]);
  expect(parsed[2]!.buttons![0]).toEqual({ ...button, icon: 'play', target: ['button.start'], data: { a: [1, null] }, confirm: true,
    primary: true, show: [{ id: 'sensor.a', is: ['x', 2, false] }], when: [{ id: 'input_datetime.b', future: false, hint: 'Wait' }] });
  // Everything a card refers to is watched.
  expect(new Set(appliances.ids(parsed))).toEqual(new Set(['sensor.a_plain', 'switch.kettle', 'sensor.dishes', 'sensor.percent',
    'sensor.left', 'sensor.shown', 'button.start', 'sensor.a', 'input_datetime.b']));
});

test('a card with anything unknown, too long or too many is refused', () => {
  const refuse = (extra: object): void => { expect(() => appliances.parse([{ id: 'sensor.a', ...extra }])).toThrow(); };
  refuse({ command: 'x' });
  refuse({ id: 'lock.door' });
  refuse({ labels: ['x'] });
  refuse({ labels: { idle: false } });
  refuse({ labels: Object.fromEntries(Array.from({ length: 33 }, (_, i) => ['s' + i, 'x'])) });
  refuse({ progress: 'light.a' });
  refuse({ readings: Array(13).fill('sensor.a') });
  refuse({ buttons: Array(13).fill(button) });
  for (const wrong of [{ name: '' }, { name: 'x'.repeat(41) }, { icon: 'rocket' }, { icon: 'constructor' }, { action: 'press' },
    { action: 'button.press; x' }, { target: [] }, { target: 'all' }, { target: Array.from({ length: 33 }, (_, i) => 'light.l' + i) },
    { data: [1] }, { data: { a: 'x'.repeat(4096) } }, { data: { a: () => 1 } }, { data: { a: NaN } }, { data: new Date() },
    { data: JSON.parse('{"__proto__":{"admin":true}}') }, { confirm: 'yes' }, { show: { id: 'sensor.a', is: 1 } },
    { when: [{ id: 'sensor.a' }] }, { when: [{ id: 'sensor.a', is: 1, future: true }] }, { when: [{ id: 'sensor.a', is: [] }] },
    { when: [{ id: 'sensor.a', is: null }] }, { when: [{ id: 'sensor.a', future: 'soon' }] }, { id: 'x' },
  ]) expect(() => configButton({ ...button, ...wrong })).toThrow();
  expect(() => storedButton(button)).toThrow();
  expect(() => storedButton({ ...button, id: '#0' })).toThrow();
  expect(() => storedButton({ ...button, id: 'a', primary: true })).toThrow();
  expect(() => appliances.parse(['sensor.a', { id: 'sensor.a' }])).toThrow();
});

test('data is copied and limited by its size in bytes', () => {
  const data = { list: [{ deep: 1 }] };
  const copy = jsonObject(data)!;
  data.list[0]!.deep = 2;
  expect(copy).toEqual({ list: [{ deep: 1 }] });
  const nest = (depth: number): unknown => depth ? [nest(depth - 1)] : 1;
  expect(jsonObject({ a: nest(60) })).toEqual({ a: nest(60) } as never);
  expect(() => jsonObject({ a: nest(65) })).toThrow();
  expect(jsonObject({ a: 'é'.repeat(2040) })).not.toBeNull();
  expect(jsonObject({ a: 'é'.repeat(2048) })).toBeNull();
});

test('conditions compare a state as text and an attribute strictly by type', () => {
  const states = look({
    'sensor.a': entity('on', { door: true, count: 0, word: '0' }), 'sensor.n': entity('0'), 'sensor.gone': entity('unavailable', { door: true }),
  });
  const is = (rule: object): boolean => holds(condition(rule), states, 'UTC');
  expect(is({ id: 'sensor.a', is: ['off', 'on'] })).toBe(true);
  expect(is({ id: 'sensor.a', is: 'off' })).toBe(false);
  // An unquoted on in YAML arrives as true.
  expect(is({ id: 'sensor.a', is: true })).toBe(true);
  expect(is({ id: 'sensor.n', is: 0 })).toBe(true);
  expect(is({ id: 'sensor.a', attribute: 'door', is: true })).toBe(true);
  expect(is({ id: 'sensor.a', attribute: 'door', is: 'true' })).toBe(false);
  expect(is({ id: 'sensor.a', attribute: 'count', is: 0 })).toBe(true);
  expect(is({ id: 'sensor.a', attribute: 'count', is: false })).toBe(false);
  expect(is({ id: 'sensor.a', attribute: 'word', is: 0 })).toBe(false);
  expect(is({ id: 'sensor.a', attribute: 'constructor', is: true })).toBe(false);
  expect(is({ id: 'sensor.gone', is: 'unavailable' })).toBe(false);
  expect(is({ id: 'sensor.gone', attribute: 'door', is: true })).toBe(false);
  expect(is({ id: 'sensor.missing', is: 'on' })).toBe(false);
});

test('a time condition turns over by itself, and neither side holds without a time', () => {
  const now = Date.parse('2030-05-01T10:00:00Z');
  const states = look({
    'input_datetime.start': entity('2030-05-01 23:00:00', { timestamp: now / 1000 + 60, has_date: true, has_time: true }),
    'input_datetime.past': entity('2000-01-01 00:00:00', { timestamp: 946684800, has_date: true }),
    'input_datetime.daily': entity('23:00:00', { timestamp: 82800, has_date: false }),
    'sensor.a': entity('idle', { at: '2030-05-01T10:02:00.123456+00:00', none: null, text: 'soon' }),
    'input_datetime.gone': entity('unavailable', { timestamp: 946684800 }),
  });
  const both = (id: string, at = now, attribute?: string): boolean[] =>
    [true, false].map(future => holds(condition({ id, future, ...(attribute && { attribute }) }), states, 'UTC', at));
  expect(both('input_datetime.start')).toEqual([true, false]);
  expect(both('input_datetime.start', now + 60_000)).toEqual([false, true]);
  expect(both('input_datetime.past')).toEqual([false, true]);
  expect(both('sensor.a', now, 'at')).toEqual([true, false]);
  for (const [id, attribute] of [['input_datetime.daily'], ['sensor.a', 'none'], ['sensor.a', 'text'], ['sensor.a'], ['input_datetime.gone'],
    ['input_datetime.missing']] as const) expect(both(id, now, attribute)).toEqual([false, false]);
  const rules = [condition({ id: 'sensor.a', attribute: 'at', future: false }), condition({ id: 'input_datetime.start', future: true }),
    condition({ id: 'input_datetime.past', future: true }), condition({ id: 'sensor.a', is: 'idle' })];
  expect(nextChange(rules, states, 'UTC', now)).toBe(now + 60_000);
  expect(nextChange(rules, states, 'UTC', now + 60_000)).toBe(now + 120_123);
  expect(nextChange(rules, states, 'UTC', now + 200_000)).toBeUndefined();
});

test('a date or time that does not exist is no time at all', () => {
  const impossible = ['2030-13-01T10:00:00Z', '2030-00-10T10:00:00Z', '2030-02-31T10:00:00Z', '2030-02-29 10:00:00', '2030-05-01T25:00:00Z', '2030-05-01T24:00:00',
    '2030-05-01T10:60:00Z', '2030-05-01T10:00:99Z', '2030-05-01 10:00:99', '2030-05-01T10:00:00+25:00', '2030-05-01T10:00:00+01:75', '0000-13-45 99:99:99'];
  for (const value of impossible) for (const zone of ['UTC', 'Pacific/Auckland']) expect([value, parseTime(value, zone)]).toEqual([value, undefined]);
  // The clocks jump from 2 to 3 on this morning.
  expect(parseTime('2026-09-27 02:30:00', 'Pacific/Auckland')).toBeUndefined();
  expect(parseTime('2026-09-27 03:30:00', 'Pacific/Auckland')).toBe(Date.parse('2026-09-26T14:30:00Z'));
  expect(parseTime('2028-02-29T10:00:00Z', 'UTC')).toBe(Date.parse('2028-02-29T10:00:00Z'));
  for (const value of ['2030-05-01T10:00:00.25Z', '2030-05-01 10:00:00.250999', '2030-05-01T05:30:00.25-0430', '2030-05-01T19:00:00.25+09:00'])
    expect(parseTime(value, 'UTC')).toBe(Date.parse('2030-05-01T10:00:00.250Z'));
  const numbers = { big: 1e15, small: -1e15, endless: Infinity, none: NaN, text: impossible[0] };
  const states = look({ 'sensor.a': entity(impossible[2]!, numbers), 'input_datetime.a': entity('x', { timestamp: 1e15 }) });
  for (const [id, attribute] of [...Object.keys(numbers).map(name => ['sensor.a', name]), ['sensor.a'], ['input_datetime.a']] as [string, string?][])
    for (const future of [true, false]) expect(holds(condition({ id, future, ...(attribute && { attribute }) }), states, 'UTC')).toBe(false);
});

test('times read in the home’s own zone, with the weekday only when it is not today', () => {
  const now = Date.parse('2030-05-01T10:00:00Z');
  expect(parseTime('2030-05-01T10:00:00+0000', 'UTC')).toBe(now);
  expect(parseTime('2030-05-01 19:00:00', 'Asia/Tokyo')).toBe(now);
  expect(parseTime('2030-05-01', 'UTC')).toBeUndefined();
  expect(moment(now + 3600_000, 'UTC', now)).toBe('11:00');
  expect(moment(now + 86_400_000, 'UTC', now)).toBe('Thu 10:00');
  // Already tomorrow in Tokyo.
  expect(moment(now + 6 * 3600_000, 'Asia/Tokyo', now)).toContain('Thu');
  expect(moment(now + 20 * 86_400_000, 'UTC', now)).toContain('21 May');
});

test('a reading with nothing to say is hidden', () => {
  const now = Date.parse('2030-05-01T10:00:00Z');
  const value = (found: HassEntity, attribute?: string, id = 'sensor.a') => valueOf(found, { id, attribute }, 'UTC', now);
  for (const state of ['', 'unknown', 'unavailable', 'None', 'null']) expect(value(entity(state))).toBeNull();
  expect(value(entity('soon', { device_class: 'timestamp' }))).toBeNull();
  expect(value(entity('soon', { unit_of_measurement: 'min' }))).toBeNull();
  expect(value(entity('35', { unit_of_measurement: 'min' }))).toBe('35 min');
  const attributes = { at: '2030-05-01T11:30:00+00:00', none: null, on: true, n: 4.5, list: [1], mode: 'eco_wash' };
  expect(['at', 'none', 'on', 'n', 'list', 'mode', 'missing', 'toString'].map(name => value(entity('x', attributes), name)))
    .toEqual(['11:30', null, 'Yes', '4.5', null, 'Eco wash', null, null]);
  expect(value(entity('2030-05-01 23:00:00', { timestamp: now / 1000 + 3600 }), undefined, 'input_datetime.a')).toBe('11:00');
  expect(value(entity('23:00:00', { timestamp: 82800, has_date: false }), undefined, 'input_datetime.a')).toBe('23:00');
});

test('the status uses the owner’s words for a state', () => {
  const states: Record<string, HassEntity> = { 'sensor.a': entity('idle') };
  let online = true;
  const source = { timeZone: 'UTC', online: () => online, state: (id: string) => states[id] } as unknown as Source;
  const item = { id: 'sensor.a', labels: { idle: 'Ready', unavailable: 'Switched off' } };
  expect(statusOf(item, source)).toBe('Ready');
  states['sensor.a'] = entity('delay_start');
  expect(statusOf(item, source)).toBe('Delay start');
  states['sensor.a'] = entity('constructor');
  expect(statusOf(item, source)).toBe('Constructor');
  states['sensor.a'] = entity('unavailable');
  expect(statusOf(item, source)).toBe('Switched off');
  expect(statusOf({ id: 'sensor.a' }, source)).toBeUndefined();
  online = false;
  expect(statusOf(item, source)).toBeUndefined();
});
