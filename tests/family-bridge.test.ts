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
const planned = { ...sources, extra: 'calendar.example_shared', dinners: 'calendar.example_dinners', library: 'example_recipes' };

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
    states: Object.fromEntries([...Object.values(sources), planned.extra, planned.dinners, 'todo.example_private'].map((id) => [id, entity])),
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

describe('editing', () => {
  const stored = {
    uid: 'e1', summary: 'Swim', description: 'Private note', location: 'Private place', rrule: null, recurrence_id: null,
    start: { dateTime: '2026-06-02T09:00:20-04:00' }, end: { dateTime: '2026-06-02T10:00:00-04:00' },
  };
  const read = async (options: Options) => {
    const result = open(options);
    const [event] = await result.family.events('2026-06-02', '2026-06-02');
    if (!event) throw new Error('Expected an event');
    result.calls.length = 0;
    return { ...result, event };
  };

  test('keeps the note, place and exact start while changing the rest', async () => {
    const { calls, event, family } = await read({ answer: [stored] });
    expect(event).toEqual({ id: 'e1', title: 'Swim', day: '2026-06-02', time: '09:00', endDay: '2026-06-02', endTime: '10:00' });
    await family.updateEvent(event, { ...event, title: ' Dive ', endTime: '11:30' });
    expect(calls.map(([kind]) => kind)).toEqual(['api', 'ws']);
    expect(calls[1]).toEqual(['ws', {
      type: 'calendar/event/update', entity_id: sources.calendar, uid: 'e1',
      event: {
        summary: 'Dive', dtstart: '2026-06-02T13:00:20.000Z', dtend: '2026-06-02T15:30:00.000Z',
        description: 'Private note', location: 'Private place',
      },
    }]);
  });

  test('can turn a timed event into an all-day one', async () => {
    const { calls, event, family } = await read({ answer: [stored] });
    await family.updateEvent(event, { title: 'Swim', day: '2026-06-02', endDay: '2026-06-03' });
    expect(calls[1]?.[1]).toMatchObject({ event: { dtstart: '2026-06-02', dtend: '2026-06-04' } });
  });

  test('never offers or saves a recurring event', async () => {
    for (const series of [{ rrule: 'FREQ=DAILY' }, { recurrence_id: '20260602T130000Z' }, { uid: null }]) {
      const { calls, event, family } = await read({ answer: [{ ...stored, ...series }] });
      expect(event.id).toBeUndefined();
      expect(await failure(family.updateEvent({ ...event, id: 'e1' }, { ...event, title: 'Dive' }))).toBe(messages.rejected);
      expect(calls.some(([kind]) => kind === 'ws')).toBe(false);
    }
  });

  test('refuses a change that would overwrite a newer one', async () => {
    const later = { ...stored, summary: 'Swim gala' };
    for (const answer of [[later], [], [stored, stored], [stored, { ...stored, recurrence_id: '20260602T130000Z' }]]) {
      const { calls, event, family, change } = await read({ answer: [stored] });
      change({ callApi: async () => answer });
      expect(await failure(family.updateEvent(event, { ...event, title: 'Dive' }))).toBe(messages.rejected);
      expect(calls).toEqual([]);
    }
  });

  test('needs the calendar to support editing, and a way to send it', async () => {
    const { calls, event, family } = await read({ answer: [stored], features: 1 });
    expect([family.canAdd('calendar'), family.canEdit('calendar')]).toEqual([true, false]);
    expect(await failure(family.updateEvent(event, { ...event, title: 'Dive' }))).toBe(messages.unavailable);
    expect(calls).toEqual([]);
    const silent = await read({ answer: [stored] });
    silent.change({ callWS: undefined });
    expect(await failure(silent.family.updateEvent(silent.event, { ...silent.event, title: 'Dive' }))).toBe(messages.unavailable);
  });
});

describe('more calendars', () => {
  const dinner = {
    uid: 'd1', summary: 'Soup', description: 'recipe:soup', start: { date: '2026-06-02' }, end: { date: '2026-06-03' },
  };

  test('reads and writes only the named calendars', async () => {
    expect(open().family.calendars).toEqual(['calendar']);
    expect(open().family.recipes).toBeUndefined();
    const { calls, family } = open({ family: planned, answer: [{ ...dinner, description: null }] });
    expect(family.tabs).toEqual(['calendar', 'todo', 'shopping', 'chores']);
    expect(family.calendars).toEqual(['calendar', 'extra', 'dinners']);
    expect(await family.events('2026-06-02', '2026-06-02', 'extra')).toEqual([
      { id: 'd1', calendar: 'extra', title: 'Soup', day: '2026-06-02', endDay: '2026-06-02' },
    ]);
    expect(String(calls[0]?.[2])).toStartWith(`calendars/${planned.extra}?`);
    await family.addEvent({ calendar: 'extra', title: 'Fair', day: '2026-06-05', endDay: '2026-06-05' });
    expect(calls[1]?.[3]).toEqual({ entity_id: planned.extra, summary: 'Fair', start_date: '2026-06-05', end_date: '2026-06-06' });
    expect(await failure(open().family.events('2026-06-02', '2026-06-02', 'extra'))).toBe(messages.unavailable);
  });

  test('dinners show their recipe, and unusual entries stay read-only', async () => {
    const { family } = open({
      family: planned,
      answer: [
        dinner,
        { ...dinner, uid: 'd2', description: 'other-recipe:pie' },
        { ...dinner, uid: 'd3', description: 'Private note' },
        { ...dinner, uid: 'd4', location: 'Private place' },
        { ...dinner, uid: 'd5', end: { date: '2026-06-04' } },
        { ...dinner, uid: 'd6', status: 'cancelled' },
      ],
    });
    const meals = await family.events('2026-06-02', '2026-06-02', 'dinners');
    expect(meals.map(({ id, recipe }) => [id, recipe])).toEqual([
      ['d1', 'soup'], ['d2', 'pie'], [undefined, undefined], [undefined, 'soup'], [undefined, 'soup'],
    ]);
    expect(JSON.stringify(meals)).not.toContain('Private');
  });

  test('plans one dinner a day and clears the recipe when it is taken away', async () => {
    const empty = open({ family: planned, answer: [] });
    const meal: FamilyEvent = { calendar: 'dinners', title: 'Soup', day: '2026-06-02', endDay: '2026-06-02', recipe: 'soup' };
    await empty.family.addEvent(meal);
    expect(empty.calls.at(-1)).toEqual(['service', 'calendar', 'create_event', {
      entity_id: planned.dinners, summary: 'Soup', start_date: '2026-06-02', end_date: '2026-06-03', description: 'recipe:soup',
    }, undefined, false]);

    const { calls, family } = open({ family: planned, answer: [dinner] });
    expect(await failure(family.addEvent(meal))).toBe(messages.rejected);
    for (const bad of [{ endDay: '2026-06-03' }, { time: '18:00' }, { recipe: 'Not a slug' }]) {
      expect(await failure(family.addEvent({ ...meal, ...bad }))).toBe(messages.rejected);
    }
    expect(calls).toHaveLength(1);
    await family.updateEvent({ ...meal, id: 'd1' }, { ...meal, title: 'Leftovers', recipe: undefined });
    expect(calls.at(-1)?.[1]).toMatchObject({
      entity_id: planned.dinners, uid: 'd1', event: { summary: 'Leftovers', dtstart: '2026-06-02', dtend: '2026-06-03', description: '' },
    });
  });

  test('reads the recipe library, with this week first', async () => {
    const value = {
      v: 1, week: ['soup', 'gone'],
      recipes: {
        pie: { name: 'Pie', items: [['Flour', true], ['Leeks', false], 'odd', [' ', false]] },
        soup: { name: 'Soup' }, blank: { name: ' ' }, 'Bad id': { name: 'Odd' },
      },
    };
    const { calls, family, change } = open({ family: planned, answer: { value } });
    expect(await family.recipes?.()).toEqual([
      { id: 'soup', name: 'Soup', ingredients: [] },
      { id: 'pie', name: 'Pie', ingredients: [{ name: 'Flour', pantry: true }, { name: 'Leeks', pantry: false }] },
    ]);
    expect(calls).toEqual([['ws', { type: 'frontend/get_system_data', key: 'example_recipes' }]]);
    change({ callWS: async () => ({ value: null }) });
    expect(await family.recipes?.()).toEqual([]);
    change({ callWS: async () => ({ value: { v: 2, recipes: {} } }) });
    expect(await failure(family.recipes?.() ?? Promise.resolve())).toBe(messages.unavailable);
  });

  test('a named time zone replaces the one in the browser', async () => {
    const { calls, family } = open({
      family: { ...planned, timeZone: 'Europe/Paris' },
      answer: [{ uid: 'e1', summary: 'Call', start: { dateTime: '2026-06-01T22:30:00Z' }, end: { dateTime: '2026-06-01T23:00:00Z' } }],
    });
    expect(await family.events('2026-06-02', '2026-06-02')).toEqual([
      { id: 'e1', title: 'Call', day: '2026-06-02', time: '00:30', endDay: '2026-06-02', endTime: '01:00' },
    ]);
    expect(new URLSearchParams(String(calls[0]?.[2]).split('?')[1]).get('start')).toBe('2026-06-01T22:00:00.000Z');
    const skipped: FamilyEvent = { title: 'Swim', day: '2026-03-29', time: '02:30', endDay: '2026-03-29', endTime: '04:00' };
    expect(await failure(family.addEvent(skipped))).toBe(messages.rejected);
    expect(calls).toHaveLength(1);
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
    expect(family.available('todo')).toBe(false);
    expect(family.canAdd('todo')).toBe(false);
    expect(await failure(family.items('todo'))).toBe(messages.waiting);
    expect(await failure(family.addItem('todo', 'Milk'))).toBe(messages.waiting);
    expect(calls).toEqual([]);
    change({ connected: true });
    expect(family.available('todo')).toBe(true);
    expect(family.canAdd('todo')).toBe(true);
    expect(await family.items('todo')).toEqual([]);
  });

  test('discards calendar and list replies if access disappears while reading', async () => {
    const { family, change } = open({ features: 0 });
    expect(family.available('calendar')).toBe(true);
    expect(family.canAdd('calendar')).toBe(false);
    change({ callWS: async () => ({ items: [] }), callApi: async () => [] });
    const calendar = failure(family.events('2026-06-01', '2026-06-01'));
    const shopping = failure(family.items('shopping'));
    change({ states: {} });
    expect(family.available('calendar')).toBe(false);
    expect(family.available('shopping')).toBe(false);
    expect(await calendar).toBe(messages.unavailable);
    expect(await shopping).toBe(messages.unavailable);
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
  expect(bridge.setHass({ ...hass, connected: false })).toBe(true);
  expect(bridge.setHass({ ...hass, connected: false })).toBe(false);
  expect(bridge.setHass(hass)).toBe(true);
  expect(bridge.setHass({ ...hass, states: { ...states, [sources.todo]: states[sources.shopping] } })).toBe(false);
  const limited = { state: '2', attributes: { supported_features: 0 } };
  expect(bridge.setHass({ ...hass, states: { [sources.shopping]: limited } })).toBe(true);
  bridge.dispose();
});
