import { describe, expect, test } from 'bun:test';
import type { Command, Room, State } from '../src/types';
import { Bridge, parseConfig, type Hass } from '../src/bridge';
import { planCommand, type Step } from '../src/bridge/commands';
import type { CardConfig, RoomConfig } from '../src/bridge/config';
import type { HassEntity } from '../src/bridge/hass';
import { readField, toState, withField } from '../src/bridge/state';
import { groupLabel, level, powered, switchRoom, type Context } from '../src/ui/room';

type States = Record<string, HassEntity | undefined>;
const light = (state: string, brightness?: number, mode = 'brightness'): HassEntity =>
  ({ state, attributes: { brightness, supported_color_modes: [mode] } });

const ceiling = 'light.example_ceiling';
const lamp = 'light.example_lamp';
const strip = 'light.example_strip';
const spare = 'light.example_not_configured';

const room = (id: string, lights: RoomConfig['lights']): RoomConfig =>
  ({ id, name: id, mesh: id, light: lights?.[0]?.id ?? '', lights });
const living = room('living', [{ id: ceiling, name: 'Ceiling' }, { id: lamp }, { id: strip, name: 'Strip' }]);
const config = (...rooms: RoomConfig[]): CardConfig => ({ rooms, devices: {} });

function home(overrides: States = {}) {
  const calls: [string, unknown, unknown][] = [];
  const states: States = {
    [ceiling]: light('on', 128),
    [lamp]: { ...light('off'), attributes: { friendly_name: 'Reading lamp', supported_color_modes: ['brightness'] } },
    [strip]: light('off', undefined, 'onoff'),
    [spare]: light('off'),
    ...overrides,
  };
  const hass: Hass = {
    states,
    callService: async (domain, service, data) => {
      calls.push([`${domain}.${service}`, data.entity_id, data.brightness_pct]);
    },
  };
  return { hass, calls };
}

const on = (id: string, brightness = 0, circuit?: string): Command => ({ type: 'light', id, circuit, on: true, brightness });
const off = (id: string, circuit?: string): Command => ({ type: 'light', id, circuit, on: false, brightness: 0 });
const summary = (steps: Step[] | null) =>
  steps?.map(({ entity, call }) => [call.service, entity, call.data.brightness_pct]) ?? null;

function plan(setup: CardConfig, command: Command, overrides: States = {}): Step[] | null {
  const { hass } = home(overrides);
  return planCommand(setup, hass, toState(setup, hass), command);
}

function context(state: State) {
  const sent: Command[] = [];
  const opened: string[] = [];
  const ctx: Context = {
    demo: false, state: () => state, metered: () => false, seen: () => false,
    act: (command) => { sent.push(command); },
    openRoom: (id) => { opened.push(id); },
  };
  return { ctx, sent, opened };
}

describe('state of a room with several circuits', () => {
  test('lists each circuit and sums up the room', () => {
    const state = toState(config(living), home().hass);
    expect(state.rooms[0]).toEqual({
      id: 'living', name: 'living', mesh: 'living', light: true, brightness: 17, dimmable: true,
      circuits: [
        { id: '0', name: 'Ceiling', light: true, brightness: 50, dimmable: true },
        { id: '1', name: 'Reading lamp', light: false, brightness: 0, dimmable: true },
        { id: '2', name: 'Strip', light: false, brightness: 0, dimmable: false },
      ],
    });
    expect(state.unavailable?.filter((key) => key.startsWith('light:'))).toEqual([]);
  });

  test('one missing circuit makes the room unavailable and leaves the others usable', () => {
    const state = toState(config(living), home({ [lamp]: light('unavailable') }).hass);
    expect(state.unavailable).toContain('light:living');
    expect(state.unavailable).toContain('light:living:1');
    expect(state.unavailable).not.toContain('light:living:0');
  });

  test('a room without circuits has no lighting', () => {
    const state = toState(config(room('living', [])), home().hass);
    expect(state.rooms[0]).toMatchObject({ light: false, brightness: 0, circuits: [] });
    expect(state.unavailable).toContain('light:living');
  });

  test('one circuit, or one listed twice, is an ordinary light', () => {
    for (const lights of [undefined, [{ id: ceiling }], [{ id: ceiling }, { id: ceiling, name: 'Again' }]]) {
      const state = toState(config({ ...room('living', lights), light: ceiling }), home().hass);
      expect(state.rooms[0]).toEqual({
        id: 'living', name: 'living', mesh: 'living', light: true, brightness: 50, dimmable: true,
      });
    }
  });

  test('an early value changes one circuit and the summary', () => {
    const state = toState(config(living), home().hass);
    const next = withField(withField(state, 'light:living:1', true), 'level:living:1', 70);
    expect(readField(next, 'level:living:1')).toBe(70);
    expect(next.rooms[0]).toMatchObject({ light: true, brightness: 40 });
    expect(next.rooms[0]?.circuits?.map((circuit) => circuit.light)).toEqual([true, true, false]);
    expect(withField(next, 'light:living:0', false).rooms[0]?.light).toBe(true);
  });
});

describe('commands for circuits', () => {
  test('the room turns on only what is off, without setting a level', () => {
    const steps = plan(config(living), on('living'));
    expect(summary(steps)).toEqual([['turn_on', lamp, undefined], ['turn_on', strip, undefined]]);
    expect(steps?.every((step) => step.independent && step.urgent)).toBe(true);
    const fields = steps?.flatMap((step) => step.wants.map(([field]) => field)) ?? [];
    expect(new Set(fields).size).toBe(fields.length);
  });

  test('the room turns off only what is on', () => {
    expect(summary(plan(config(living), off('living')))).toEqual([['turn_off', ceiling, undefined]]);
    expect(plan(config(living), off('living'), { [ceiling]: light('off') })).toEqual([]);
  });

  test('a level for the room reaches every circuit that needs it', () => {
    expect(summary(plan(config(living), on('living', 50)))).toEqual([['turn_on', lamp, 50], ['turn_on', strip, undefined]]);
    expect(summary(plan(config(living), on('living', 70)))).toEqual([
      ['turn_on', ceiling, 70], ['turn_on', lamp, 70], ['turn_on', strip, undefined],
    ]);
  });

  test('one circuit moves by itself', () => {
    expect(summary(plan(config(living), on('living', 30, '1')))).toEqual([['turn_on', lamp, 30]]);
    expect(summary(plan(config(living), off('living', '0')))).toEqual([['turn_off', ceiling, undefined]]);
  });

  test('refuses a room with a missing circuit but not the circuits that work', () => {
    const missing = { [lamp]: light('unavailable') };
    expect(plan(config(living), on('living'), missing)).toBeNull();
    expect(plan(config(living), off('living'), missing)).toBeNull();
    expect(plan(config(living), on('living', 0, '1'), missing)).toBeNull();
    expect(summary(plan(config(living), off('living', '0'), missing))).toEqual([['turn_off', ceiling, undefined]]);
  });

  test('never uses a substitute', () => {
    const none = { ...room('living', []), light: spare };
    expect(plan(config(none), on('living'))).toBeNull();
    for (const circuit of ['', '3', '-1', ceiling, spare]) {
      expect(plan(config(living), on('living', 0, circuit))).toBeNull();
    }
    expect(plan(config(room('living', [{ id: ceiling }])), on('living', 0, '0'))).toBeNull();
  });

  test('a light shared by two rooms gets one call and shows in both', () => {
    const shared = config(living, room('studio', [{ id: lamp }]));
    const steps = plan(shared, on('living', 40, '1'));
    expect(steps).toHaveLength(1);
    expect(steps?.[0]?.wants).toEqual([
      ['light:living:1', true], ['level:living:1', 40], ['light:studio', true], ['level:studio', 40],
    ]);
  });
});

test('group taps through the bridge turn all on, then all off', async () => {
  const { hass, calls } = home();
  const bridge = new Bridge(parseConfig({
    rooms: [{ id: 'living', lights: [ceiling, { id: lamp, name: 'Lamp' }, strip] }],
  }), hass);
  const tap = async (): Promise<void> => {
    const { ctx, sent } = context(bridge.state);
    switchRoom(ctx, 'living');
    expect(sent).toHaveLength(1);
    for (const command of sent) expect(await bridge.send(command)).toBe('sent');
  };
  await tap();
  expect(calls.splice(0)).toEqual([['light.turn_on', lamp, undefined], ['light.turn_on', strip, undefined]]);
  expect(bridge.state.rooms[0]?.circuits?.every((circuit) => circuit.light)).toBe(true);
  await tap();
  expect(calls.map(([service, id]) => [service, id])).toEqual([
    ['light.turn_off', ceiling], ['light.turn_off', lamp], ['light.turn_off', strip],
  ]);
  expect(bridge.state.rooms[0]?.light).toBe(false);
  bridge.dispose();
});

describe('room controls', () => {
  const show = (setup: CardConfig, overrides: States = {}): { state: State; first: Room } => {
    const state = toState(setup, home(overrides).hass);
    return { state, first: state.rooms[0]! };
  };

  test('the switch is on only when every circuit is', () => {
    const some = show(config(living));
    expect([powered(some.first), level(some.state, some.first), groupLabel(some.state, some.first)])
      .toEqual([false, 'On', 'All lights']);
    const all = show(config(living), { [lamp]: light('on', 255), [strip]: light('on', undefined, 'onoff') });
    expect(powered(all.first)).toBe(true);
  });

  test('a tap that cannot switch the room opens it and sends nothing', () => {
    const cases: [CardConfig, States, string][] = [
      [config(room('living', [])), {}, 'No lighting controls'],
      [config(living), { [lamp]: undefined }, 'Unavailable'],
    ];
    for (const [setup, overrides, label] of cases) {
      const { state, first } = show(setup, overrides);
      const { ctx, sent, opened } = context(state);
      expect(groupLabel(state, first)).toBe(label);
      switchRoom(ctx, 'living');
      switchRoom(ctx, 'living', true);
      expect(sent).toEqual([]);
      expect(opened).toEqual(['living']);
    }
  });

  test('an ordinary light keeps its level on a tap', () => {
    const { state, first } = show(config({ id: 'living', name: 'Living', mesh: 'living', light: ceiling }));
    const { ctx, sent } = context(state);
    switchRoom(ctx, 'living');
    expect([level(state, first), groupLabel(state, first)]).toEqual(['50%', null]);
    expect(sent).toEqual([{ type: 'light', id: 'living', on: false, brightness: 50 }]);
  });
});

test('a refused circuit does not cancel other circuits in a group', async () => {
  const { hass } = home();
  const sent: unknown[] = [];
  const bridge = new Bridge(config(living), { ...hass, async callService(_domain, _service, data) {
    sent.push(data.entity_id);
    if (data.entity_id === lamp) throw new Error('refused');
  } });
  try {
    expect(await bridge.send(on('living'))).toBe('rejected');
    expect(sent).toEqual([lamp, strip]);
  } finally { bridge.dispose(); }
});
