import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { FamilyEvent } from '../src/family';
import { Bridge, messages, parseConfig, type Hass } from '../src/bridge';
import { openFamily } from '../src/bridge/family';

const rooms = [{ id: 'living', light: 'light.example_living' }];
const sources = {
  calendar: 'calendar.example_family',
  todo: 'todo.example_tasks',
  shopping: 'todo.example_shopping',
  chores: 'todo.example_chores',
};

interface Options {
  family?: unknown;
  features?: number;
  state?: string;
  connected?: boolean;
  answer?: unknown;
  fail?: boolean;
}

function open(options: Options = {}) {
  const calls: unknown[][] = [];
  const reply = async (...call: unknown[]): Promise<unknown> => {
    calls.push(call);
    if (options.fail) throw new Error('Private dentist visit');
    return options.answer;
  };
  const entity = { state: options.state ?? '1', attributes: { supported_features: options.features ?? 127 } };
  let hass: Hass = {
    states: Object.fromEntries([...Object.values(sources), 'todo.example_private'].map((id) => [id, entity])),
    connected: options.connected,
    callService: (...call) => reply('service', ...call),
    callApi: (...call) => reply('api', ...call),
    callWS: (...call) => reply('ws', ...call),
  };
  const session = new AbortController();
  const config = parseConfig({ rooms, family: 'family' in options ? options.family : sources });
  const family = openFamily(config.family, () => hass, session.signal);
  if (!family) throw new Error('Expected a family');
  return { calls, family, session, change: (next: Partial<Hass>) => { hass = { ...hass, ...next }; } };
}

/** The exact text of a failure, so nothing extra can hide in it. */
const failure = (result: Promise<unknown>): Promise<string> =>
  result.then(() => 'resolved', (error: Error) => error.message);

const zone = process.env.TZ;
beforeEach(() => { process.env.TZ = 'America/New_York'; });
// `bun test` runs in UTC unless told otherwise.
afterEach(() => { process.env.TZ = zone ?? 'Etc/UTC'; });

describe('family config', () => {
  test('is optional and accepts any subset', () => {
    for (const family of [undefined, null, {}]) {
      const config = parseConfig({ rooms, family });
      expect(config.family).toBeUndefined();
      expect(openFamily(config.family, () => undefined, new AbortController().signal)).toBeUndefined();
    }
    const { family } = open({ family: { chores: sources.chores, calendar: sources.calendar } });
    expect(family.tabs).toEqual(['calendar', 'chores']);
  });

  test('rejects malformed sources', () => {
    const bad: unknown[] = [
      'calendar.example_family',
      [sources.calendar],
      { calendar: 'todo.example_tasks' },
      { todo: 'calendar.example_family' },
      { shopping: 'sensor.example_shopping' },
      { chores: null },
      { todo: [sources.todo] },
      { calendar: 'calendar.example/../../states' },
      { meals: 'todo.example_meals' },
      { constructor: 'todo.example_tasks' },
    ];
    for (const family of bad) expect(() => parseConfig({ rooms, family })).toThrow(messages.config);
  });
});

describe('calendar', () => {
  test('reads a local day range and shows events in local time', async () => {
    const { calls, family } = open({
      answer: [
        { summary: 'Late film', start: { dateTime: '2026-03-08T22:00:00-04:00' }, end: { dateTime: '2026-03-09T00:00:00-04:00' } },
        {
          summary: 'Call', description: 'Private note', location: 'Private place',
          start: { dateTime: '2026-03-08T15:00:00+01:00' }, end: { dateTime: '2026-03-08T11:30:00-04:00' },
        },
        { summary: 'Camping', start: { date: '2026-03-07' }, end: { date: '2026-03-09' } },
        { summary: 'Next day', start: { date: '2026-03-09' }, end: { date: '2026-03-10' } },
        { summary: 'Broken', start: { dateTime: 'soon' }, end: {} },
        null,
      ],
    });
    expect(calls).toEqual([]);
    expect(await family.events('2026-03-08', '2026-03-08')).toEqual([
      { title: 'Camping', day: '2026-03-07', endDay: '2026-03-08' },
      { title: 'Call', day: '2026-03-08', time: '10:00', endDay: '2026-03-08', endTime: '11:30' },
      { title: 'Late film', day: '2026-03-08', time: '22:00', endDay: '2026-03-08', endTime: '00:00' },
    ]);
    // Clocks go forward on this day, so it is 23 hours long.
    const [kind, method, path] = calls[0] ?? [];
    const url = new URL(String(path), 'https://home.example/api/');
    expect([calls.length, kind, method, url.pathname]).toEqual([1, 'api', 'GET', '/api/calendars/calendar.example_family']);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      start: '2026-03-08T05:00:00.000Z', end: '2026-03-09T04:00:00.000Z',
    });
  });

  test('creates all-day and timed events', async () => {
    const cases: [FamilyEvent, Record<string, unknown>][] = [
      [{ title: ' Holiday ', day: '2026-12-30', endDay: '2026-12-31' },
        { summary: 'Holiday', start_date: '2026-12-30', end_date: '2027-01-01' }],
      // Clocks go back during this one.
      [{ title: 'Party', day: '2026-10-31', time: '23:30', endDay: '2026-11-01', endTime: '03:00' },
        { summary: 'Party', start_date_time: '2026-11-01T03:30:00.000Z', end_date_time: '2026-11-01T08:00:00.000Z' }],
      [{ title: 'Film', day: '2026-06-01', time: '22:00', endDay: '2026-06-01', endTime: '00:00' },
        { summary: 'Film', start_date_time: '2026-06-02T02:00:00.000Z', end_date_time: '2026-06-02T04:00:00.000Z' }],
      [{ title: 'Swim', day: '2026-06-01', time: '09:00', endDay: '2026-06-01' },
        { summary: 'Swim', start_date_time: '2026-06-01T13:00:00.000Z', end_date_time: '2026-06-01T14:00:00.000Z' }],
    ];
    for (const [event, data] of cases) {
      const { calls, family } = open();
      await family.addEvent(event);
      expect(calls).toEqual([
        ['service', 'calendar', 'create_event', { entity_id: sources.calendar, ...data }, undefined, false],
      ]);
    }
  });

  test('refuses invalid dates without calling Home Assistant', async () => {
    const { calls, family } = open();
    const good: FamilyEvent = { title: 'Swim', day: '2026-06-02', time: '09:00', endDay: '2026-06-02', endTime: '10:00' };
    const bad: Partial<FamilyEvent>[] = [
      { title: ' ' }, { day: '2026-02-30' }, { endDay: '2026-06-01' }, { time: '9:00' }, { time: '24:00' },
      { endTime: '08:00' }, { endTime: '09:00' }, { time: undefined }, { endDay: '2026-06-03', endTime: undefined },
    ];
    for (const change of bad) expect(await failure(family.addEvent({ ...good, ...change }))).toBe(messages.rejected);
    expect(await failure(family.events('2026-06-02', '2026-06-01'))).toBe(messages.rejected);
    expect(await failure(family.events('today', '2026-06-01'))).toBe(messages.rejected);
    expect(calls).toEqual([]);
  });
});

describe('lists', () => {
  test('reads status and due date but never descriptions', async () => {
    const { calls, family } = open({
      answer: {
        items: [
          { uid: 'a1', summary: 'Milk', status: 'needs_action', description: 'Private note' },
          { uid: 'a2', summary: 'Bread', status: 'completed', due: '2026-12-24' },
          { uid: 'a3', summary: 'Eggs', status: 'needs_action', due: '2026-12-25T01:00:00+00:00' },
          { uid: null, summary: 'Tea', status: 'needs_action' },
          { uid: 'a5' },
        ],
      },
    });
    const items = await family.items('shopping');
    expect(calls).toEqual([['ws', { type: 'todo/item/list', entity_id: sources.shopping }]]);
    expect(items.map(({ title, done }) => [title, done])).toEqual([
      ['Milk', false], ['Bread', true], ['Eggs', false], ['Tea', false],
    ]);
    expect(items[0]).toEqual({ id: 'a1', title: 'Milk', done: false });
    expect(items[3]?.readOnly).toBe(true);
    expect(items[1]?.detail).toContain('24');
    expect(items[2]?.detail).toContain('24');
    expect(JSON.stringify(items)).not.toContain('Private');
    // Without a uid the only handle is the title, which may not be unique.
    expect(await failure(family.check('shopping', items[3]?.id ?? '', true))).toBe(messages.rejected);
    expect(calls).toHaveLength(1);
  });

  test('adds by title and checks by uid, changing only the status', async () => {
    const { calls, family } = open();
    await family.addItem('chores', ' Sweep ');
    await family.check('chores', 'a1', true);
    await family.check('todo', 'a2', false);
    expect(calls.map((call) => call.slice(1, 4))).toEqual([
      ['todo', 'add_item', { entity_id: sources.chores, item: 'Sweep' }],
      ['todo', 'update_item', { entity_id: sources.chores, item: 'a1', status: 'completed' }],
      ['todo', 'update_item', { entity_id: sources.todo, item: 'a2', status: 'needs_action' }],
    ]);
    expect(await failure(family.addItem('chores', '  '))).toBe(messages.rejected);
    expect(calls).toHaveLength(3);
  });
});

describe('limits', () => {
  const swim: FamilyEvent = { title: 'Swim', day: '2026-06-01', endDay: '2026-06-01' };

  test('read-only sources can be read but not changed', async () => {
    const { calls, family } = open({ features: 0, answer: { items: [] } });
    expect(family.tabs.some((tab) => family.canAdd(tab))).toBe(false);
    expect(family.canCheck('todo')).toBe(false);
    expect(await failure(family.addEvent(swim))).toBe(messages.unavailable);
    expect(await failure(family.addItem('todo', 'Milk'))).toBe(messages.unavailable);
    expect(await failure(family.check('todo', 'a1', true))).toBe(messages.unavailable);
    expect(calls).toEqual([]);
    expect(await family.items('todo')).toEqual([]);
  });

  test('follows each feature separately', () => {
    const addOnly = open({ features: 1 }).family;
    expect([addOnly.canAdd('calendar'), addOnly.canAdd('todo'), addOnly.canCheck('todo')]).toEqual([true, true, false]);
    const checkOnly = open({ features: 4 }).family;
    expect([checkOnly.canAdd('calendar'), checkOnly.canAdd('todo'), checkOnly.canCheck('todo')]).toEqual([false, false, true]);
  });

  test('sources that are not named or not available are never requested', async () => {
    const some = open({ family: { todo: sources.todo } });
    expect(some.family.canAdd('shopping')).toBe(false);
    expect(await failure(some.family.items('shopping'))).toBe(messages.unavailable);
    expect(await failure(some.family.events('2026-06-01', '2026-06-01'))).toBe(messages.unavailable);
    const down = open({ state: 'unavailable' });
    expect(down.family.canAdd('todo')).toBe(false);
    expect(await failure(down.family.items('todo'))).toBe(messages.unavailable);
    expect([...some.calls, ...down.calls]).toEqual([]);
  });

  test('failures never repeat what Home Assistant said', async () => {
    const { family } = open({ fail: true });
    expect(await failure(family.events('2026-06-01', '2026-06-01'))).toBe(messages.unavailable);
    expect(await failure(family.items('todo'))).toBe(messages.unavailable);
    expect(await failure(family.addEvent(swim))).toBe(messages.rejected);
    expect(await failure(family.addItem('todo', 'Milk'))).toBe(messages.rejected);
    expect(await failure(family.check('todo', 'a1', true))).toBe(messages.rejected);
  });

  test('an unexpected answer is a failure, not an empty list', async () => {
    const { family, change } = open({ answer: 'Private' });
    expect(await failure(family.events('2026-06-01', '2026-06-01'))).toBe(messages.unavailable);
    expect(await failure(family.items('todo'))).toBe(messages.unavailable);
    change({ callApi: undefined, callWS: undefined });
    expect(await failure(family.events('2026-06-01', '2026-06-01'))).toBe(messages.unavailable);
    expect(await failure(family.items('todo'))).toBe(messages.unavailable);
  });

  test('waits while disconnected and uses the newest hass afterwards', async () => {
    const { calls, family, change } = open({ connected: false, answer: { items: [] } });
    expect(family.canAdd('todo')).toBe(false);
    expect(await failure(family.items('todo'))).toBe(messages.waiting);
    expect(await failure(family.addItem('todo', 'Milk'))).toBe(messages.waiting);
    expect(calls).toEqual([]);
    change({ connected: true });
    expect(family.canAdd('todo')).toBe(true);
    expect(await family.items('todo')).toEqual([]);
  });

  test('a request cut off by a lost connection or a closed card reports waiting', async () => {
    const lost = open();
    lost.change({ callWS: async () => { lost.change({ connected: false }); throw new Error('Private'); } });
    expect(await failure(lost.family.items('todo'))).toBe(messages.waiting);

    const closed = open({ answer: { items: [{ uid: 'a1', summary: 'Milk' }] } });
    const pending = failure(closed.family.items('todo'));
    closed.session.abort();
    expect(await pending).toBe(messages.waiting);
    expect(await failure(closed.family.addItem('todo', 'Milk'))).toBe(messages.waiting);
    expect(closed.calls).toHaveLength(1);
  });
});

test('the card notices permission changes without fetching calendar or list contents', () => {
  const config = parseConfig({ rooms, family: { shopping: sources.shopping } });
  const states = { [sources.shopping]: { state: '2', attributes: { supported_features: 5 } } };
  const hass: Hass = { states, async callService() { throw new Error('Unexpected write'); } };
  const bridge = new Bridge(config, hass);
  expect(bridge.setHass({ ...hass, states: { ...states, [sources.todo]: states[sources.shopping] } })).toBe(false);
  const limited = { state: '2', attributes: { supported_features: 0 } };
  expect(bridge.setHass({ ...hass, states: { [sources.shopping]: limited } })).toBe(true);
  bridge.dispose();
});
