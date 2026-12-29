import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import { parseConfig } from '../src/bridge/config';
import type { Hass, HassEntity } from '../src/bridge/hass';
import type { StoredButton } from '../src/dashboard/actions';
import { copy } from '../src/dashboard/copy';
import type { Source } from '../src/dashboard/shared';
import { dashboardSource } from '../src/dashboard/source';

const DISHES = 'sensor.dishes';
const FAN = 'fan.vent';
const base = {
  rooms: [{ id: 'kitchen', light: 'light.kitchen' }], devices: { climate: 'climate.pump' },
  equipmentPins: [{ room: 'kitchen', kind: 'heatpump' }],
  dashboard: {
    customButtons: true, climate: [FAN], vacuum: { device: 'vacuum.robot' },
    appliances: [{ id: DISHES, buttons: [
      { name: 'Run', action: 'button.press', target: ['button.start'], confirm: true, primary: true,
        show: [{ id: DISHES, is: 'idle' }], when: [{ id: 'binary_sensor.door', is: 'off', hint: 'Close the door' }] },
      { name: 'Tonight', action: 'planner.schedule', data: { hour: 23 } },
      { name: 'Cancel', action: 'planner.cancel', show: [{ id: 'input_datetime.start', future: true }] },
    ] }],
  },
};
const mine = (id: string, extra: object = {}): StoredButton => ({ id, name: 'Mine ' + id, action: 'light.toggle', target: ['light.kitchen'], ...extra });

type Message = { type: string; value?: unknown };
/** A home that keeps the shared data and answers only when a test wants something special. */
function home({ stored = null as unknown, admin = true, flag = true, services = {} } = {}) {
  const abort = new AbortController();
  const states: Record<string, HassEntity> = {
    [DISHES]: { state: 'idle', attributes: {} }, 'binary_sensor.door': { state: 'off', attributes: {} },
    'input_datetime.start': { state: '2000-01-01 00:00:00', attributes: { timestamp: 946684800, has_date: true } },
    'light.kitchen': { state: 'on', attributes: { friendly_name: 'Kitchen light' } }, 'lock.front': { state: 'locked', attributes: {} },
    'cover.blind': { state: 'open', attributes: { supported_features: 1 } },
  };
  const calls: unknown[][] = [];
  const sent: Message[] = [];
  const now = {
    stored, admin, connected: true,
    service: async (): Promise<unknown> => undefined,
    ws: undefined as ((message: Message) => Promise<unknown>) | undefined,
  };
  const hass = (): Hass => ({
    states, connected: now.connected, user: { is_admin: now.admin },
    services: { light: { toggle: { name: 'Toggle light' }, turn_on: {}, turn_off: {} }, cover: { open_cover: {}, close_cover: {} }, planner: { schedule: {} }, ...services },
    async callService(...args) { calls.push(args); return now.service(); },
    async callWS(message) {
      sent.push(message);
      if (now.ws) return now.ws(message);
      if (message.type === 'frontend/get_system_data') return { value: structuredClone(now.stored) };
      now.stored = structuredClone((message as Message).value);
      return null;
    },
  });
  const { dashboard } = parseConfig({ ...base, dashboard: { ...base.dashboard, customButtons: flag } });
  let turn = (): void => {};
  const source: Source = dashboardSource(dashboard!, hass, abort.signal, () => {}, ['kitchen'], run => { turn = run; });
  const desk = source.buttons!;
  const rev = (key: string, id: string): string => desk.list(key).buttons.find(item => item.id === id)?.revision ?? 'none';
  /** A separate press of what is on the screen, well after the last one. */
  const press = (key: string, id: string) => { clock += 2000; return desk.press(key, id, rev(key, id)); };
  const connection = (on: boolean): void => { now.connected = on; turn(); };
  const reads = (): number => sent.filter(({ type }) => type.includes('get')).length;
  const names = (key: string): string[] => source.buttons!.list(key).buttons.map(item => item.name);
  return { source, desk, rev, press, connection, reads, dashboard: dashboard!, now, states, calls, sent, abort, names, writes: () => sent.filter(({ type }) => type.includes('set')) };
}
const settled = (): Promise<void> => Bun.sleep(1);
let clock = 0;
let watch: { mockRestore(): void };
beforeEach(() => {
  clock = 10_000;
  watch = spyOn(performance, 'now').mockImplementation(() => clock);
});
afterEach(() => {
  watch.mockRestore();
  jest.useRealTimers();
});

test('the list says what to draw and never what a button does', () => {
  const { desk, states } = home();
  const { buttons } = desk.list(DISHES);
  expect(buttons[0]).toEqual({ id: '#0', name: 'Run', primary: true, confirm: true, enabled: true, busy: false, own: false,
    revision: expect.stringMatching(/^r\d+$/) });
  expect(JSON.stringify(buttons)).not.toMatch(/button\.|planner|23/);
  states['binary_sensor.door'] = { state: 'on', attributes: {} };
  expect(desk.list(DISHES).buttons[0]).toMatchObject({ enabled: false, hint: 'Close the door' });
  states[DISHES] = { state: 'running', attributes: {} };
  expect(desk.list(DISHES).buttons.map(item => item.id)).toEqual(['#1']);
  const at = Date.now() + 5000;
  states['input_datetime.start'] = { state: '', attributes: { timestamp: at / 1000 } };
  expect(desk.list(DISHES)).toMatchObject({ buttons: [{ id: '#1' }, { id: '#2' }], next: at });
});

test('a press sends the action from the configuration', async () => {
  const { calls, dashboard, press } = home();
  // What the frame does to its configuration changes nothing.
  dashboard.appliances![0]!.buttons![0]!.action = 'lock.unlock';
  expect(await press(DISHES, '#0')).toEqual({ ok: true });
  expect(await press(DISHES, '#1')).toEqual({ ok: true });
  expect(calls).toEqual([
    ['button', 'press', { entity_id: ['button.start'] }, undefined, false],
    ['planner', 'schedule', { hour: 23 }, undefined, false],
  ]);
});

test('unknown keys and buttons, and conditions that no longer hold, send nothing', async () => {
  const { desk, calls, states, press } = home({ stored: { v: 1, buttons: { 'light.other': [mine('a')], [FAN]: [mine('b')] } } });
  await settled();
  states['binary_sensor.door'] = { state: 'on', attributes: {} };
  for (const [key, id] of [[DISHES, '#0'], [DISHES, '#2'], [DISHES, '#9'], [DISHES, 'button.press'], ['light.other', 'a'], [DISHES, 'b'],
    ['__proto__', 'a'], ['constructor', 'name'], ['room:attic', 'a'], [FAN, '#0']] as const) {
    expect((await press(key, id)).ok).toBe(false);
  }
  expect(desk.list('light.other')).toEqual({ buttons: [] });
  expect(calls).toHaveLength(0);
});

test('a press goes out once, and repeats are ignored while it runs', async () => {
  const { desk, calls, now, press } = home();
  let answer = (): void => {};
  now.service = () => new Promise<void>(resolve => { answer = resolve; });
  let changes = 0;
  desk.watch(() => { changes++; });
  const first = press(DISHES, '#0');
  expect(desk.list(DISHES).buttons[0]!.busy).toBe(true);
  expect(await press(DISHES, '#0')).toEqual({ ok: false });
  void press(DISHES, '#1');
  expect(calls).toHaveLength(2);
  now.service = async () => undefined;
  answer();
  await settled();
  desk.list(DISHES);
  expect(changes).toBeGreaterThan(1);
  void first;
});

test('no answer in 30 seconds is not a failure, and nothing is sent again', async () => {
  jest.useFakeTimers();
  const { desk, calls, now, press } = home({ flag: false });
  now.service = () => new Promise(() => {});
  let result: unknown;
  void press(DISHES, '#0').then(value => { result = value; });
  jest.advanceTimersByTime(29_900);
  await Promise.resolve();
  expect(desk.list(DISHES).buttons[0]!.busy).toBe(true);
  jest.advanceTimersByTime(200);
  for (let n = 0; n < 5; n++) await Promise.resolve();
  expect(result).toEqual({ ok: false, message: copy.noAnswer });
  expect(desk.list(DISHES).buttons[0]!.busy).toBe(false);
  jest.advanceTimersByTime(120_000);
  expect(calls).toHaveLength(1);
});

test('a refusal keeps Home Assistant’s own words, shortened, and a lost connection claims nothing', async () => {
  const { now, press } = home();
  const fail = async (error: unknown) => {
    now.service = () => Promise.reject(error);
    const answer = await press(DISHES, '#0');
    return answer.ok ? '' : answer.message;
  };
  expect(await fail({ code: 'home_assistant_error', message: ' Close the\n door first ' })).toBe('Close the door first');
  expect((await fail(new Error('x'.repeat(500))))!).toHaveLength(200);
  expect(await fail(undefined)).toBe(copy.failed);
  now.service = async () => { now.connected = false; throw new Error('Connection lost'); };
  expect(await press(DISHES, '#0')).toEqual({ ok: false, message: copy.noAnswer });
  expect(await press(DISHES, '#0')).toEqual({ ok: false, message: copy.offline });
});

test('buttons made in Serrin follow those from the configuration, and odd entries are skipped', async () => {
  const { names, calls, press } = home({ admin: false, stored: { v: 1, buttons: {
    [DISHES]: [mine('a'), { id: 'b' }, null, mine('c', { target: 'light.kitchen', later: 1 }), mine('a', { name: 'Twin' }), mine('d')],
    'room:kitchen': [mine('r')], 'climate.pump': [mine('p')], 'vacuum.robot': 'broken',
  } } });
  await settled();
  expect(names(DISHES)).toEqual(['Run', 'Tonight', 'Mine a', 'Mine d']);
  expect(names('room:kitchen')).toEqual(['Mine r']);
  expect(names('climate.pump')).toEqual(['Mine p']);
  expect(names('vacuum.robot')).toEqual([]);
  // Running is for everyone. Home Assistant has its own permissions.
  expect(await press('room:kitchen', 'r')).toEqual({ ok: true });
  expect(calls).toEqual([['light', 'toggle', { entity_id: ['light.kitchen'] }, undefined, false]]);
});

test('without the flag nothing is read, shown or offered', async () => {
  const { desk, names, sent } = home({ flag: false, stored: { v: 1, buttons: { [FAN]: [mine('a')] } } });
  desk.refresh();
  await settled();
  expect(sent).toHaveLength(0);
  expect(names(FAN)).toEqual([]);
  expect(desk.editable(FAN)).toBe(false);
  expect((await desk.save(FAN, mine('x'), null)).ok).toBe(false);
  expect(sent).toHaveLength(0);
});

test('only an administrator can see how a button is made or change it', async () => {
  const { desk, now, writes, rev } = home({ admin: false, stored: { v: 1, buttons: { [FAN]: [mine('a')] } } });
  await settled();
  expect(desk.editable(FAN)).toBe(false);
  expect(desk.stored(FAN, 'a')).toBeUndefined();
  expect(desk.choices()).toEqual({ things: [], actions: [], targets: [] });
  for (const answer of [await desk.save(FAN, mine('a'), 'r1'), await desk.remove(FAN, 'a', 'r1')]) expect(answer).toEqual({ ok: false, message: copy.notAdmin });
  now.admin = true;
  expect(desk.editable(FAN)).toBe(true);
  expect(desk.editable('light.kitchen')).toBe(false);
  expect(desk.stored(FAN, 'a')).toEqual({ button: mine('a'), revision: rev(FAN, 'a') });
  expect(writes()).toHaveLength(0);
});

test('saving changes one button in what is stored now and never runs it', async () => {
  const odd = { id: 'later', shape: 2 };
  const { desk, now, names, calls, rev } = home({ stored: { v: 1, extra: 'kept', buttons: { [FAN]: [mine('a'), odd], 'other.card': [1] } } });
  await settled();
  // Another screen has added one in the meantime.
  now.stored = { v: 1, extra: 'kept', buttons: { [FAN]: [mine('a'), odd, mine('b')], 'other.card': [1] } };
  expect(await desk.save(FAN, mine('new'), null)).toEqual({ ok: true });
  expect(await desk.save(FAN, mine('a', { name: 'Renamed' }), rev(FAN, 'a'))).toEqual({ ok: true });
  expect(now.stored).toEqual({ v: 1, extra: 'kept',
    buttons: { [FAN]: [mine('a', { name: 'Renamed' }), odd, mine('b'), mine('new')], 'other.card': [1] } });
  expect(names(FAN)).toEqual(['Renamed', 'Mine b', 'Mine new']);
  // Saving again after no answer does not make a second one.
  expect(await desk.save(FAN, mine('new'), null)).toEqual({ ok: true });
  expect(names(FAN)).toHaveLength(3);
  const b = rev(FAN, 'b');
  expect(await desk.remove(FAN, 'b', b)).toEqual({ ok: true });
  expect(await desk.save(FAN, mine('b'), b)).toEqual({ ok: false, message: copy.gone });
  for (const id of ['a', 'new']) await desk.remove(FAN, id, rev(FAN, id));
  expect(now.stored).toEqual({ v: 1, extra: 'kept', buttons: { 'other.card': [1], [FAN]: [odd] } });
  expect(calls).toHaveLength(0);
});

test('two saves at once both survive', async () => {
  const { desk, names } = home();
  await settled();
  expect(await Promise.all([desk.save(FAN, mine('a'), null), desk.save('room:kitchen', mine('b'), null), desk.save(FAN, mine('c'), null)]))
    .toEqual([{ ok: true }, { ok: true }, { ok: true }]);
  expect([names(FAN), names('room:kitchen')]).toEqual([['Mine a', 'Mine c'], ['Mine b']]);
});

test('nothing is written over data that is unknown, damaged or could not be read', async () => {
  for (const stored of [{ v: 2, buttons: {} }, { v: 1 }, { v: 1, buttons: [] }, 'text', [], { v: 1, buttons: { [FAN]: { a: 1 } } },
    { v: 1, buttons: { [FAN]: [], 'other.card': 'damaged' } }]) {
    const { desk, writes, names } = home({ stored });
    await settled();
    expect(names(DISHES)).toEqual(['Run', 'Tonight']);
    expect(await desk.save(FAN, mine('a'), null)).toEqual({ ok: false, message: copy.unreadable });
    expect(await desk.remove(FAN, 'a', 'r1')).toEqual({ ok: false, message: copy.unreadable });
    expect(writes()).toHaveLength(0);
  }
  for (const ws of [async () => { throw new Error('no'); }, async () => undefined, async () => ({})]) {
    const { desk, now, writes } = home();
    now.ws = ws;
    expect(await desk.save(FAN, mine('a'), null)).toEqual({ ok: false, message: copy.unreadable });
    expect(writes()).toHaveLength(0);
  }
});

test('a failed read keeps the configured buttons, and the next one catches up', async () => {
  const { desk, now, names } = home();
  now.ws = async () => { throw new Error('no'); };
  desk.refresh();
  await settled();
  expect(names(DISHES)).toEqual(['Run', 'Tonight']);
  now.ws = undefined;
  now.stored = { v: 1, buttons: { [DISHES]: [mine('a')] } };
  desk.refresh();
  await settled();
  expect(names(DISHES)).toEqual(['Run', 'Tonight', 'Mine a']);
});

test('a read that started before a save cannot bring the old buttons back', async () => {
  const { desk, now, names } = home({ stored: { v: 1, buttons: {} } });
  await settled();
  let late: (value: unknown) => void = () => {};
  now.ws = () => new Promise(resolve => { late = resolve; });
  desk.refresh();
  now.ws = undefined;
  await desk.save(FAN, mine('a'), null);
  late({ value: { v: 1, buttons: {} } });
  await settled();
  expect(names(FAN)).toEqual(['Mine a']);
});

test('invalid buttons and a full row are refused, and a refused write says why', async () => {
  const { desk, now, writes } = home({ stored: { v: 1, buttons: { [FAN]: Array.from({ length: 12 }, (_, i) => mine('b' + i)) } } });
  expect(await desk.save(FAN, mine('x', { action: 'nonsense' }), null)).toEqual({ ok: false, message: copy.invalid });
  expect(await desk.save(FAN, mine('x'), null)).toEqual({ ok: false, message: copy.full });
  expect(await desk.save('light.kitchen', mine('x'), null)).toEqual({ ok: false, message: copy.notAdmin });
  expect(writes()).toHaveLength(0);
  now.ws = async message => {
    if (message.type.includes('set')) throw { code: 'unauthorized', message: 'Unauthorized' };
    return { value: null };
  };
  expect(await desk.save(FAN, mine('x'), null)).toEqual({ ok: false, message: 'Unauthorized' });
});

test('choices name what a home has, with actions its devices support', () => {
  const { things, actions, targets } = home().desk.choices();
  expect(things).toEqual([
    { id: 'cover.blind', name: 'blind', kind: 'Cover', actions: [{ action: 'cover.open_cover', name: 'Open' }] },
    { id: 'light.kitchen', name: 'Kitchen light', kind: 'Light', actions: [
      { action: 'light.turn_on', name: 'Turn on' }, { action: 'light.turn_off', name: 'Turn off' }, { action: 'light.toggle', name: 'Toggle' }] },
  ]);
  expect(actions.map(item => item.id)).toEqual(['cover.close_cover', 'cover.open_cover', 'light.toggle', 'light.turn_off', 'light.turn_on', 'planner.schedule']);
  expect(targets.map(item => item.id)).toContain('lock.front');
});

test('a closed card sends and shows nothing more', async () => {
  const { desk, abort, calls, press } = home();
  let changes = 0;
  desk.watch(() => { changes++; });
  abort.abort();
  await settled();
  expect(await press(DISHES, '#0')).toEqual({ ok: false, message: copy.offline });
  expect(calls).toHaveLength(0);
  expect(changes).toBe(0);
});

test('a press for what a button used to do is refused', async () => {
  const { desk, now, rev, calls, names } = home({ stored: { v: 1, buttons: { [FAN]: [mine('a')] } } });
  await settled();
  const seen = rev(FAN, 'a');
  // The order of the keys means nothing.
  now.stored = { buttons: { [FAN]: [Object.fromEntries(Object.entries(mine('a')).reverse())] }, v: 1 };
  desk.refresh();
  await settled();
  expect(rev(FAN, 'a')).toBe(seen);
  const others = [{ action: 'lock.unlock' }, { target: ['light.other'] }, { data: { a: 1 } }, { confirm: true }, { name: 'Other' }];
  for (const extra of others) {
    now.stored = { v: 1, buttons: { [FAN]: [mine('a', extra)] } };
    desk.refresh();
    await settled();
    expect(rev(FAN, 'a')).not.toBe(seen);
    clock += 2000;
    expect(await desk.press(FAN, 'a', seen)).toEqual({ ok: false, message: copy.changed });
  }
  expect(names(FAN)).toEqual(['Other']);
  expect(calls).toHaveLength(0);
});

test('conditions are checked with states that the frame cannot replace', async () => {
  const { source, press, states, calls } = home();
  states['binary_sensor.door'] = { state: 'on', attributes: {} };
  source.state = () => ({ state: 'off', attributes: {} });
  source.timeZone = 'nonsense';
  expect(await press(DISHES, '#0')).toEqual({ ok: false, message: copy.notNow });
  expect(calls).toHaveLength(0);
});

test('after a disconnect, buttons made in Serrin wait for a new read, with quiet and ever slower tries', async () => {
  jest.useFakeTimers();
  const { desk, now, press, connection, reads, calls } = home({ stored: { v: 1, buttons: { [DISHES]: [mine('a')] } } });
  const flush = async (): Promise<void> => { for (let n = 0; n < 20; n++) await Promise.resolve(); };
  const enabled = (): boolean[] => desk.list(DISHES).buttons.map(item => item.enabled);
  await flush();
  expect(enabled()).toEqual([true, true, true]);
  // Nothing is on the screen to notice this one.
  connection(false);
  now.ws = async () => { throw new Error('not ready'); };
  connection(true);
  await flush();
  expect(enabled()).toEqual([true, true, false]);
  expect(await press(DISHES, 'a')).toEqual({ ok: false, message: copy.notNow });
  expect(await press(DISHES, '#1')).toEqual({ ok: true });
  expect(calls).toHaveLength(1);
  const from = reads();
  for (const wait of [2000, 5000, 15_000, 30_000, 60_000, 60_000]) {
    const before = reads();
    jest.advanceTimersByTime(wait - 10);
    await flush();
    expect(reads()).toBe(before);
    jest.advanceTimersByTime(20);
    await flush();
    expect(reads()).toBe(before + 1);
  }
  expect(reads()).toBe(from + 6);
  now.ws = undefined;
  jest.advanceTimersByTime(60_000);
  await flush();
  expect(enabled()).toEqual([true, true, true]);
  jest.advanceTimersByTime(600_000);
  await flush();
  expect(reads()).toBe(from + 7);
});

test('nothing is read again once the card is gone', async () => {
  jest.useFakeTimers();
  const { desk, now, abort, reads } = home();
  now.ws = async () => { throw new Error('no'); };
  desk.refresh();
  for (let n = 0; n < 20; n++) await Promise.resolve();
  const before = reads();
  abort.abort();
  jest.advanceTimersByTime(600_000);
  expect(reads()).toBe(before);
});

test('an answer from before a disconnect does not count as current', async () => {
  const { desk, now, connection } = home({ stored: { v: 1, buttons: { [FAN]: [mine('a')] } } });
  await settled();
  const waiting: ((value: unknown) => void)[] = [];
  now.ws = () => new Promise(resolve => { waiting.push(resolve); });
  desk.refresh();
  connection(false);
  connection(true);
  expect(waiting).toHaveLength(2);
  waiting[0]!({ value: { v: 1, buttons: { [FAN]: [mine('old')] } } });
  await settled();
  expect(desk.list(FAN).buttons).toMatchObject([{ id: 'a', enabled: false }]);
  waiting[1]!({ value: { v: 1, buttons: { [FAN]: [mine('new')] } } });
  await settled();
  expect(desk.list(FAN).buttons).toMatchObject([{ id: 'new', enabled: true }]);
});

test('a refresh asked for during an older read runs after it, and several at once make one', async () => {
  const { desk, now, reads } = home();
  await settled();
  const before = reads();
  let done: (value: unknown) => void = () => {};
  now.ws = () => new Promise(resolve => { done = resolve; });
  desk.refresh();
  desk.refresh();
  await settled();
  expect(reads()).toBe(before + 1);
  desk.refresh();
  desk.refresh();
  now.ws = undefined;
  done({ value: null });
  await settled();
  expect(reads()).toBe(before + 2);
});

test('a second tap after a fast answer sends nothing', async () => {
  const { desk, rev, calls } = home();
  const revision = rev(DISHES, '#1');
  clock += 2000;
  expect(await desk.press(DISHES, '#1', revision)).toEqual({ ok: true });
  clock += 900;
  expect(await desk.press(DISHES, '#1', revision)).toEqual({ ok: false });
  // Another button is not held up.
  expect((await desk.press(DISHES, '#0', rev(DISHES, '#0'))).ok).toBe(true);
  clock += 200;
  expect(await desk.press(DISHES, '#1', revision)).toEqual({ ok: true });
  expect(calls).toHaveLength(3);
});

test('an edit or delete stops when another screen changed or deleted the button', async () => {
  const { desk, now, rev, writes } = home({ stored: { v: 1, buttons: { [FAN]: [mine('a'), mine('b')] } } });
  await settled();
  const [a, b] = [rev(FAN, 'a'), rev(FAN, 'b')];
  now.stored = { v: 1, buttons: { [FAN]: [mine('a', { action: 'light.turn_on' })] } };
  expect(await desk.save(FAN, mine('a', { name: 'Mine' }), a)).toEqual({ ok: false, message: copy.changedElsewhere });
  expect(await desk.remove(FAN, 'a', a)).toEqual({ ok: false, message: copy.changedElsewhere });
  expect(await desk.save(FAN, mine('b', { name: 'Mine' }), b)).toEqual({ ok: false, message: copy.gone });
  expect(await desk.remove(FAN, 'b', b)).toEqual({ ok: false, message: copy.gone });
  expect(writes()).toHaveLength(0);
  // What is there now is on the screen, and can be edited from there.
  expect(await desk.save(FAN, mine('a', { name: 'Mine' }), rev(FAN, 'a'))).toEqual({ ok: true });
});

test('a change that another screen overwrote at once is noticed, and trying again works', async () => {
  const { desk, now, names, rev } = home({ stored: { v: 1, buttons: { [FAN]: [mine('a')] } } });
  await settled();
  const theirs = { v: 1, buttons: { [FAN]: [mine('a'), mine('theirs')] } };
  let lose = true;
  now.ws = async message => {
    if (message.type.includes('get')) return { value: structuredClone(now.stored) };
    now.stored = lose ? theirs : structuredClone(message.value);
    return null;
  };
  expect(await desk.save(FAN, mine('new'), null)).toEqual({ ok: false, message: copy.clash });
  expect(names(FAN)).toEqual(['Mine a', 'Mine theirs']);
  expect(await desk.remove(FAN, 'a', rev(FAN, 'a'))).toEqual({ ok: false, message: copy.clash });
  lose = false;
  expect(await desk.save(FAN, mine('new'), null)).toEqual({ ok: true });
  expect(names(FAN)).toEqual(['Mine a', 'Mine theirs', 'Mine new']);
});

test('a connection lost while checking a save leaves nothing to press until the next good read', async () => {
  const { desk, now } = home({ stored: { v: 1, buttons: { [FAN]: [mine('a')] } } });
  await settled();
  let written = false;
  now.ws = async message => {
    if (written) throw 3;
    if (message.type.includes('get')) return { value: structuredClone(now.stored) };
    written = true;
    now.stored = structuredClone(message.value);
    return null;
  };
  expect(await desk.save(FAN, mine('b'), null)).toEqual({ ok: true });
  await settled();
  expect(desk.list(FAN).buttons.map(item => item.enabled)).toEqual([false, false]);
  now.ws = undefined;
  desk.refresh();
  await settled();
  expect(desk.list(FAN).buttons.map(item => item.enabled)).toEqual([true, true]);
});

test('trying again after a save without an answer does not take it for another screen', async () => {
  const { desk, now, rev, names } = home({ stored: { v: 1, buttons: { [FAN]: [mine('a')] } } });
  await settled();
  const a = rev(FAN, 'a');
  let reads = 0;
  // The write arrives, and the connection goes before it is answered or can be checked.
  now.ws = async message => {
    if (message.type.includes('get') && !reads++) return { value: structuredClone(now.stored) };
    if (message.type.includes('set')) now.stored = structuredClone(message.value);
    throw 3;
  };
  expect(await desk.save(FAN, mine('a', { name: 'First' }), a)).toEqual({ ok: false, message: copy.saveNoAnswer });
  now.ws = undefined;
  expect(await desk.save(FAN, mine('a', { name: 'Second' }), a)).toEqual({ ok: true });
  expect(names(FAN)).toEqual(['Second']);
});

test('a service that insists on answering is asked for its answer', async () => {
  const response = (optional: boolean) => ({ planner: { schedule: { response: { optional } } } });
  for (const [services, last] of [[response(false), [undefined, false, true]], [response(true), [undefined, false]]] as const) {
    const { press, calls } = home({ services });
    expect(await press(DISHES, '#1')).toEqual({ ok: true });
    expect(calls[0]!.slice(3)).toEqual([...last]);
  }
});

test('a dropped connection is no answer yet, even while it still looks open', async () => {
  for (const error of [3, { code: 3, message: 'Connection lost' }, { type: 'result', success: false, error: { code: 3, message: 'Connection lost' } }]) {
    const { press, now } = home();
    now.service = () => Promise.reject(error);
    expect(await press(DISHES, '#1')).toEqual({ ok: false, message: copy.noAnswer });
  }
});

test('without a way to save, saving fails', async () => {
  const abort = new AbortController();
  const { dashboard } = parseConfig(base);
  const bare: Hass = { states: {}, user: { is_admin: true }, async callService() {} };
  const desk = dashboardSource(dashboard!, () => bare, abort.signal, () => {}).buttons!;
  expect((await desk.save(FAN, mine('a'), null)).ok).toBe(false);
  // It goes away between reading and writing.
  let hass: Hass = { ...bare, async callWS() { hass = bare; return { value: null }; } };
  const other = dashboardSource({ ...dashboard!, customButtons: true }, () => hass, abort.signal, () => {}).buttons!;
  await settled();
  hass = { ...bare, async callWS() { hass = bare; return { value: null }; } };
  expect(await other.save(FAN, mine('a'), null)).toEqual({ ok: false, message: copy.saveFailed });
});

test('a save that spans a disconnect does not make the other buttons current', async () => {
  const { desk, now, connection } = home({ stored: { v: 1, buttons: { [FAN]: [mine('a')] } } });
  await settled();
  let written = false;
  now.ws = async message => {
    if (written) throw new Error('not ready');
    if (message.type.includes('get')) return { value: structuredClone(now.stored) };
    written = true;
    connection(false);
    connection(true);
    return null;
  };
  expect(await desk.save(FAN, mine('b'), null)).toEqual({ ok: true });
  expect(desk.list(FAN).buttons.map(item => [item.id, item.enabled])).toEqual([['a', false], ['b', false]]);
});
