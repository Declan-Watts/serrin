import { afterEach, describe, expect, jest, test } from 'bun:test';
import type { Command } from '../src/types';
import { Bridge, messages, openModel, parseConfig, type Hass, type Outcome } from '../src/bridge';
import type { HassEntity } from '../src/bridge/hass';
import { checkModel, isModelPath, loadModel } from '../src/bridge/model';
import { effects, plan, scenes, type SceneId } from '../src/ui/scenes';

const origin = 'https://home.example';

const base = {
  type: 'custom:serrin-card',
  rooms: [
    { id: 'living', name: 'Living room', light: 'light.example_living' },
    { id: 'studio', name: 'Studio', light: 'light.example_studio' },
  ],
  devices: {
    climate: 'climate.example_heat_pump',
    media: 'media_player.example_speaker',
    blinds: 'cover.example_blinds',
    lock: 'lock.example_front_door',
    vacuum: 'vacuum.example_robot',
    tv: 'media_player.example_tv',
    solar: 'sensor.example_solar_power',
    usage: 'sensor.example_house_power',
    night: 'sun.sun',
  },
};

type States = Record<string, HassEntity | undefined>;
const entity = (state: string, attributes: Record<string, unknown> = {}): HassEntity => ({ state, attributes });

const states = (): States => ({
  'light.example_living': entity('on', { brightness: 128, supported_color_modes: ['brightness'] }),
  'light.example_studio': entity('off', { supported_color_modes: ['onoff'] }),
  'climate.example_heat_pump': entity('heat', {
    temperature: 21.5, min_temp: 16, max_temp: 30, target_temp_step: 0.5, supported_features: 385,
  }),
  'media_player.example_speaker': entity('playing', { volume_level: 0.35, supported_features: 16389 }),
  'cover.example_blinds': entity('open', { device_class: 'blind', supported_features: 3 }),
  'lock.example_front_door': entity('locked'),
  'vacuum.example_robot': entity('docked', { supported_features: 8208 }),
  'media_player.example_tv': entity('off', { supported_features: 384 }),
  'sensor.example_solar_power': entity('2450', { unit_of_measurement: 'W' }),
  'sensor.example_house_power': entity('1.2', { unit_of_measurement: 'kW' }),
  'sun.sun': entity('below_horizon'),
  'light.example_not_configured': entity('on'),
});

interface Sent { domain: string; service: string; data: Record<string, unknown> }

function home(overrides: States = {}, options: { fail?: boolean; connected?: boolean; unit?: string } = {}) {
  const sent: Sent[] = [];
  const make = (next: States): Hass => ({
    states: next,
    connected: options.connected,
    config: { unit_system: { temperature: options.unit ?? '°C' } },
    callService: async (domain, service, data) => {
      sent.push({ domain, service, data });
      if (options.fail) throw new Error('refused');
    },
  });
  const current = { ...states(), ...overrides };
  return { sent, current, make, hass: make(current) };
}

const services = (sent: Sent[]): string[] => sent.map(({ domain, service }) => `${domain}.${service}`);

async function run(command: Command, overrides: States = {}, config: unknown = base) {
  const { hass, sent } = home(overrides);
  const outcome = await new Bridge(parseConfig(config), hass).send(command);
  return { outcome, sent };
}

describe('config', () => {
  test('defaults mesh to id and leaves optional bindings out', () => {
    const config = parseConfig({ rooms: [{ id: 'bath', light: 'light.example_bath' }], grid_options: {} });
    expect(config.rooms).toEqual([{ id: 'bath', name: 'bath', mesh: 'bath', light: 'light.example_bath' }]);
    expect(config.devices).toEqual({});
  });

  test('allows arbitrary rooms only with a custom model', () => {
    const rooms = [{ id: 'attic', name: 'Attic', mesh: 'Floor2_Attic', light: 'light.example_attic' }];
    expect(() => parseConfig({ rooms })).toThrow(messages.config);
    expect(parseConfig({ rooms, model: '/local/serrin/home.glb' }).rooms[0]?.mesh).toBe('Floor2_Attic');
  });

  test('asks for rooms and lights when they are missing', () => {
    for (const rooms of [undefined, [], [{ id: 'living' }], [{ light: 'light.example_living' }], ['living']]) {
      expect(() => parseConfig({ rooms })).toThrow(messages.rooms);
    }
  });

  test('rejects malformed values', () => {
    const [room] = base.rooms;
    const bad: unknown[] = [
      null,
      'card',
      { rooms: [{ ...room, light: 'switch.example_living' }] },
      { rooms: [{ ...room, ligth: 'x' }] },
      { rooms: [{ ...room, name: ' ' }] },
      { rooms: [room, room] },
      { ...base, height: 10 },
      { ...base, height: '700' },
      { ...base, devices: { lock: 'light.example_living' } },
      { ...base, devices: { oven: 'switch.example_oven' } },
      { ...base, devices: { constructor: 'lock.example_front_door' } },
      { ...base, model: 'https://files.example/home.glb' },
    ];
    for (const value of bad) expect(() => parseConfig(value)).toThrow(messages.config);
  });
});

describe('state', () => {
  test('maps entities into UI units', () => {
    const { state } = new Bridge(parseConfig(base), home().hass);
    expect(state).toEqual({
      rooms: [
        { id: 'living', name: 'Living room', mesh: 'living', light: true, brightness: 50, dimmable: true },
        { id: 'studio', name: 'Studio', mesh: 'studio', light: false, brightness: 0, dimmable: false },
      ],
      night: true, climate: true, target: 21.5, playing: true, volume: 35, blinds: true,
      vacuum: false, locked: true, tv: false, solar: 2.45, usage: 1.2,
      mode: 'heat', minTarget: 16, maxTarget: 30, targetStep: 0.5, canPower: true,
      unavailable: [],
    });
  });

  test('unavailable and missing devices never look active or locked', () => {
    const gone = Object.fromEntries(Object.keys(states()).map((id) => [id, entity('unavailable')]));
    for (const overrides of [gone, Object.fromEntries(Object.keys(gone).map((id) => [id, undefined]))]) {
      const bridge = new Bridge(parseConfig(base), home(overrides).hass);
      expect(bridge.state).toMatchObject({
        night: false, climate: false, playing: false, volume: 0, blinds: false,
        vacuum: false, locked: false, tv: false, solar: 0, usage: 0,
      });
      expect(bridge.state.rooms.some((room) => room.light)).toBe(false);
      expect(bridge.state.unavailable).toEqual([
        'climate', 'media', 'blinds', 'lock', 'vacuum', 'tv', 'solar', 'usage', 'light:living', 'light:studio',
      ]);
    }
  });

  test('lists unmapped and unknown devices as unavailable', () => {
    const { hass } = home({ 'light.example_studio': entity('unknown') });
    const { state } = new Bridge(parseConfig({ rooms: base.rooms, devices: { lock: base.devices.lock } }), hass);
    expect(state.unavailable).toEqual(['climate', 'media', 'blinds', 'vacuum', 'tv', 'solar', 'usage', 'light:studio']);
  });

  test('keeps the last brightness, target and volume when a device drops out', () => {
    const { hass, current, make } = home();
    const bridge = new Bridge(parseConfig(base), hass);
    expect(bridge.setHass(make({
      ...current,
      'light.example_living': entity('off'),
      'climate.example_heat_pump': entity('unavailable'),
      'media_player.example_speaker': entity('unavailable'),
    }))).toBe(true);
    expect(bridge.state).toMatchObject({ climate: false, target: 21.5, playing: false, volume: 35 });
    expect(bridge.state.rooms[0]).toMatchObject({ light: false, brightness: 50 });
  });

  test('ignores updates to entities it was not given', () => {
    const { hass, current, make } = home();
    const bridge = new Bridge(parseConfig(base), hass);
    expect(bridge.setHass(make({ ...current, 'light.example_not_configured': entity('off') }))).toBe(false);
  });

  test('ignores energy sensors and readings that are not power', () => {
    const { state } = new Bridge(parseConfig(base), home({
      'sensor.example_solar_power': entity('12', { unit_of_measurement: 'kWh' }),
      'sensor.example_house_power': entity('unknown', { unit_of_measurement: 'kW' }),
    }).hass);
    expect([state.solar, state.usage]).toEqual([0, 0]);
    expect(state.unavailable).toEqual(['solar', 'usage']);
  });
});

describe('commands', () => {
  test('sets brightness only where the light supports it', async () => {
    const living = await run({ type: 'light', id: 'living', on: true, brightness: 40 });
    expect(living.sent).toEqual([{
      domain: 'light', service: 'turn_on', data: { entity_id: 'light.example_living', brightness_pct: 40 },
    }]);
    const studio = await run({ type: 'light', id: 'studio', on: true, brightness: 40 });
    expect(studio.sent[0]?.data).toEqual({ entity_id: 'light.example_studio' });
    const zero = await run({ type: 'light', id: 'living', on: true, brightness: 0 });
    expect(zero.sent[0]?.data).toEqual({ entity_id: 'light.example_living' });
    const off = await run({ type: 'light', id: 'living', on: false, brightness: 40 });
    expect(services(off.sent)).toEqual(['light.turn_off']);
  });

  test('maps each single switch to its service', async () => {
    const cases: [Command, string][] = [
      [{ type: 'blinds', on: true }, 'cover.open_cover'],
      [{ type: 'blinds', on: false }, 'cover.close_cover'],
      [{ type: 'locked', on: true }, 'lock.lock'],
      [{ type: 'locked', on: false }, 'lock.unlock'],
      [{ type: 'vacuum', on: true }, 'vacuum.start'],
      [{ type: 'vacuum', on: false }, 'vacuum.return_to_base'],
      [{ type: 'tv', on: true }, 'media_player.turn_on'],
      [{ type: 'tv', on: false }, 'media_player.turn_off'],
    ];
    for (const [command, service] of cases) {
      const { outcome, sent } = await run(command);
      expect(outcome).toBe('sent');
      expect(services(sent)).toEqual([service]);
    }
  });

  test('sends only the part of a combined command that changed', async () => {
    expect(services((await run({ type: 'media', playing: true, volume: 50 })).sent)).toEqual(['media_player.volume_set']);
    expect(services((await run({ type: 'media', playing: false, volume: 35 })).sent)).toEqual(['media_player.media_pause']);
    expect(services((await run({ type: 'climate', on: false, target: 21.5 })).sent)).toEqual(['climate.turn_off']);
    const warmer = await run({ type: 'climate', on: true, target: 22.7 });
    expect(warmer.sent[0]?.data).toEqual({ entity_id: 'climate.example_heat_pump', temperature: 22.5 });
  });

  test('converts targets for Fahrenheit homes', async () => {
    const { hass, sent } = home({
      'climate.example_heat_pump': entity('heat', { temperature: 70, min_temp: 60, max_temp: 86, supported_features: 385 }),
    }, { unit: '°F' });
    const bridge = new Bridge(parseConfig(base), hass);
    expect(bridge.state.target).toBe(21.1);
    await bridge.send({ type: 'climate', on: true, target: 22 });
    expect(sent[0]?.data.temperature).toBe(72);
  });

  test('refuses everything that is not mapped', async () => {
    const commands: Command[] = [
      { type: 'light', id: 'kitchen', on: true, brightness: 50 },
      { type: 'light', id: 'light.example_not_configured', on: true, brightness: 50 },
      { type: 'climate', on: true, target: 22 },
      { type: 'media', playing: true, volume: 20 },
      { type: 'blinds', on: true },
      { type: 'locked', on: false },
      { type: 'vacuum', on: true },
      { type: 'tv', on: true },
    ];
    for (const command of commands) {
      const { outcome, sent } = await run(command, {}, { rooms: base.rooms });
      expect(outcome).toBe('unavailable');
      expect(sent).toEqual([]);
    }
  });

  test('refuses unavailable, unsupported, unsafe and out of range requests', async () => {
    const cases: [Command, States][] = [
      [{ type: 'light', id: 'living', on: true, brightness: 50 }, { 'light.example_living': entity('unavailable') }],
      [{ type: 'light', id: 'living', on: true, brightness: NaN }, {}],
      [{ type: 'light', id: 'living', on: true, brightness: 101 }, {}],
      [{ type: 'climate', on: true, target: 45 }, {}],
      [{ type: 'locked' } as Command, {}],
      [{ type: 'climate', target: 21.5 } as Command, {}],
      [{ type: 'climate', on: false, target: 21.5 }, {
        'climate.example_heat_pump': entity('heat', { temperature: 21.5, supported_features: 1 }),
      }],
      [{ type: 'media', playing: true, volume: -1 }, {}],
      [{ type: 'tv', on: true }, { 'media_player.example_tv': entity('off', { supported_features: 256 }) }],
      [{ type: 'blinds', on: true }, {
        'cover.example_blinds': entity('closed', { device_class: 'garage', supported_features: 3 }),
      }],
    ];
    for (const [command, overrides] of cases) {
      const { outcome, sent } = await run(command, overrides);
      expect(outcome).toBe('unavailable');
      expect(sent).toEqual([]);
    }
  });

  test('reports a lost connection and a failed service', async () => {
    const offline = home({}, { connected: false });
    expect(await new Bridge(parseConfig(base), offline.hass).send({ type: 'locked', on: true })).toBe('waiting');
    expect(offline.sent).toEqual([]);
    const failing = home({}, { fail: true });
    expect(await new Bridge(parseConfig(base), failing.hass).send({ type: 'locked', on: true })).toBe('rejected');
  });

  test('a quick second tap is compared with the first, not with stale state', async () => {
    const { hass, sent } = home();
    const bridge = new Bridge(parseConfig(base), hass);
    await bridge.send({ type: 'media', playing: false, volume: 35 });
    await bridge.send({ type: 'media', playing: true, volume: 35 });
    expect(services(sent)).toEqual(['media_player.media_pause', 'media_player.media_play']);
  });

  test('a burst keeps only the newest waiting value', async () => {
    const { hass, sent } = home();
    const bridge = new Bridge(parseConfig(base), hass);
    await Promise.all([40, 45, 50, 60].map((volume) => bridge.send({ type: 'media', playing: true, volume })));
    expect(sent.at(-1)?.data.volume_level).toBe(0.6);
    expect(sent.length).toBeLessThan(4);
  });
});

/** A home whose services answer only when told to, like a slow device. */
function slowHome(overrides: States = {}) {
  const sent: Sent[] = [];
  const answers: { ok(): void; fail(): void }[] = [];
  const callService: Hass['callService'] = (domain, service, data) => {
    sent.push({ domain, service, data });
    return new Promise<void>((resolve, reject) => {
      answers.push({ ok: resolve, fail: () => reject(new Error('refused')) });
    });
  };
  let current: States = { ...states(), ...overrides };
  const make = (connected = true): Hass => ({ states: current, connected, callService });
  let changes = 0;
  const bridge = new Bridge(parseConfig(base), make(), () => { changes += 1; });
  return {
    bridge, sent, answers,
    changes: () => changes,
    report(next: States) {
      current = { ...current, ...next };
      return bridge.setHass(make());
    },
    connect: (connected: boolean) => bridge.setHass(make(connected)),
    /** What the card's own controls send: complete values built from the state on screen. */
    volume: (volume: number) => bridge.send({ type: 'media', playing: bridge.state.playing, volume }),
    play: (playing: boolean) => bridge.send({ type: 'media', playing, volume: bridge.state.volume }),
    target: (by: number) => bridge.send({ type: 'climate', on: bridge.state.climate, target: bridge.state.target + by }),
    heat: (on: boolean) => bridge.send({ type: 'climate', on, target: bridge.state.target }),
    scene(id: SceneId) {
      const scene = scenes.find((item) => item.id === id)!;
      return Promise.all(plan(scene, bridge.state, false).map((command) => bridge.send(command)));
    },
  };
}
/** Lets every settled promise run its follow-ups. */
const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};
const speaker = (state: string, volume_level?: number): States => ({
  'media_player.example_speaker': entity(state, { volume_level, supported_features: 16389 }),
});
const heatPump = (state: string, temperature: number | null, extra: Record<string, unknown> = {}): States => ({
  'climate.example_heat_pump': entity(state, {
    temperature, min_temp: 16, max_temp: 30, target_temp_step: 0.5, supported_features: 385, ...extra,
  }),
});

describe('commands before Home Assistant reports', () => {
  afterEach(() => { jest.useRealTimers(); });

  test('Pause then volume does not restart playback', async () => {
    const home = slowHome();
    void home.play(false);
    expect(home.bridge.state.playing).toBe(false);
    void home.volume(50);
    home.answers[0]!.ok();
    await flush();
    expect(services(home.sent)).toEqual(['media_player.media_pause', 'media_player.volume_set']);
  });

  test('power off then a new target does not restart heating', async () => {
    const home = slowHome();
    void home.heat(false);
    void home.target(0.5);
    home.answers[0]!.ok();
    await flush();
    expect(services(home.sent)).toEqual(['climate.turn_off', 'climate.set_temperature']);
    expect(home.bridge.state).toMatchObject({ climate: false, target: 22 });
  });

  test('volume then Pause keeps the new volume and does not wait for it', async () => {
    const home = slowHome();
    void home.volume(50);
    void home.play(false);
    expect(services(home.sent)).toEqual(['media_player.volume_set', 'media_player.media_pause']);
    expect(home.bridge.state).toMatchObject({ playing: false, volume: 50 });
  });

  test('volume, Pause, volume keeps the Pause', async () => {
    const home = slowHome();
    void home.volume(50);
    void home.play(false);
    void home.volume(60);
    home.answers.forEach((answer) => answer.ok());
    await flush();
    expect(services(home.sent)).toEqual([
      'media_player.volume_set', 'media_player.media_pause', 'media_player.volume_set',
    ]);
    expect(home.sent[2]?.data.volume_level).toBe(0.6);
    expect(home.bridge.state).toMatchObject({ playing: false, volume: 60 });
  });

  test('quick thermostat taps add up and send only the first and last', async () => {
    const home = slowHome();
    const taps = [home.target(0.5), home.target(0.5), home.target(0.5), home.target(-0.5)];
    expect(home.bridge.state.target).toBe(22.5);
    home.answers[0]!.ok();
    await flush();
    home.answers[1]!.ok();
    expect(await Promise.all(taps)).toEqual(['sent', 'sent', 'sent', 'sent']);
    expect(home.sent.map(({ data }) => data.temperature)).toEqual([22, 22.5]);
  });

  test('half a degree moves a whole-degree thermostat both ways', async () => {
    for (const [by, temperature] of [[0.5, 22], [-0.5, 20]] as const) {
      const home = slowHome(heatPump('heat', 21, { target_temp_step: 1 }));
      void home.target(by);
      expect(home.sent[0]?.data.temperature).toBe(temperature);
      expect(home.bridge.state.target).toBe(temperature);
    }
  });

  test('All off includes a light switched on a moment ago', async () => {
    const home = slowHome();
    void home.bridge.send({ type: 'light', id: 'studio', on: true, brightness: 0 });
    expect(home.bridge.state.rooms[1]?.light).toBe(true);
    void home.scene('off');
    expect(home.sent.map(({ service, data }) => [service, data.entity_id])).toEqual([
      ['turn_on', 'light.example_studio'],
      ['turn_off', 'light.example_living'],
      ['turn_off', 'light.example_studio'],
    ]);
    // The late report of the first command does not bring the light back.
    home.report({ 'light.example_studio': entity('on', { supported_color_modes: ['onoff'] }) });
    expect(home.bridge.state.rooms.map((room) => room.light)).toEqual([false, false]);
  });

  test('Good morning sets the volume before it plays', async () => {
    const home = slowHome(speaker('paused', 0.6));
    void home.scene('morning');
    const media = (): string[] => services(home.sent).filter((name) => /volume_set|media_play$/.test(name));
    expect(media()).toEqual(['media_player.volume_set']);
    home.answers.forEach((answer) => answer.ok());
    await flush();
    expect(media()).toEqual(['media_player.volume_set', 'media_player.media_play']);
  });

  test('does not play when the volume was refused', async () => {
    const home = slowHome(speaker('paused', 0.6));
    const outcome = home.bridge.send({ type: 'media', playing: true, volume: 20 });
    home.answers[0]!.fail();
    expect(await outcome).toBe('rejected');
    expect(services(home.sent)).toEqual(['media_player.volume_set']);
    expect(home.bridge.state).toMatchObject({ playing: false, volume: 60 });
  });

  test('opposite lock, cover and vacuum commands do not wait for a slow device', () => {
    for (const type of ['locked', 'blinds', 'vacuum'] as const) {
      const home = slowHome();
      void home.bridge.send({ type, on: true });
      void home.bridge.send({ type, on: false });
      expect(home.sent.length).toBe(2);
    }
  });

  test('never shows a lock state that was not reported', async () => {
    const home = slowHome();
    void home.bridge.send({ type: 'locked', on: false });
    expect(home.bridge.state.locked).toBe(true);
    home.answers[0]!.ok();
    await flush();
    expect(home.bridge.state.locked).toBe(true);
    home.report({ 'lock.example_front_door': entity('unlocked') });
    expect(home.bridge.state.locked).toBe(false);
  });

  test('a report ends the wait, so later changes elsewhere show at once', () => {
    const home = slowHome();
    void home.play(false);
    home.report(speaker('paused', 0.35));
    home.report(speaker('playing', 0.35));
    expect(home.bridge.state.playing).toBe(true);
  });

  test('a refused command goes back to the reported value', async () => {
    const home = slowHome();
    const outcome = home.volume(50);
    const before = home.changes();
    home.answers[0]!.fail();
    expect(await outcome).toBe('rejected');
    expect(home.bridge.state.volume).toBe(35);
    expect(home.changes()).toBe(before + 1);
  });

  test('an accepted command that is never reported expires', async () => {
    jest.useFakeTimers();
    const home = slowHome();
    void home.volume(50);
    home.answers[0]!.ok();
    await flush();
    const before = home.changes();
    jest.advanceTimersByTime(2900);
    expect(home.bridge.state.volume).toBe(50);
    jest.advanceTimersByTime(200);
    expect(home.bridge.state.volume).toBe(35);
    expect(home.changes()).toBe(before + 1);
  });

  test('a service that never answers does not block the control for good', async () => {
    jest.useFakeTimers();
    const home = slowHome();
    void home.volume(50);
    jest.advanceTimersByTime(10_000);
    expect(home.bridge.state.volume).toBe(35);
    void home.volume(60);
    await flush();
    expect(home.sent.map(({ data }) => data.volume_level)).toEqual([0.5, 0.6]);
  });

  test('a lost connection, a lost device or a new config stops waiting commands', async () => {
    const cases: [(home: ReturnType<typeof slowHome>) => void, Outcome][] = [
      [(home) => { home.connect(false); home.connect(true); }, 'waiting'],
      [(home) => { home.report(speaker('unavailable')); home.report(speaker('playing', 0.35)); }, 'unavailable'],
      [(home) => home.bridge.dispose(), 'waiting'],
    ];
    for (const [interrupt, expected] of cases) {
      const home = slowHome();
      void home.volume(50);
      const waiting = home.volume(60);
      interrupt(home);
      expect(home.bridge.state.volume).toBe(35);
      home.answers[0]!.ok();
      expect(await waiting).toBe(expected);
      expect(home.sent.length).toBe(1);
    }
  });
});

describe('climate modes and fan', () => {
  const full = {
    supported_features: 393, hvac_modes: ['off', 'heat', 'cool', 'dry'], hvac_action: 'heating',
    current_temperature: 19.4, fan_mode: 'auto', fan_modes: ['auto', 'low', 'high'],
  };
  const id = 'climate.example_heat_pump';
  const view = (overrides: States, unit?: string) => new Bridge(parseConfig(base), home(overrides, { unit }).hass).state;

  test('maps what the thermostat reports', () => {
    expect(view(heatPump('heat', 21, full))).toMatchObject({
      climate: true, target: 21, mode: 'heat', modes: ['off', 'heat', 'cool', 'dry'], action: 'heating', inside: 19.4,
      fan: 'auto', fans: ['auto', 'low', 'high'], minTarget: 16, maxTarget: 30, targetStep: 0.5, canPower: true,
    });
  });

  test('leaves out what is missing, malformed or not supported', () => {
    const bare = view({ [id]: entity('heat', { temperature: 21, supported_features: 1, fan_mode: 'low', fan_modes: ['low'] }) });
    expect(bare).toMatchObject({ mode: 'heat', canPower: false });
    for (const key of ['modes', 'fan', 'fans', 'action', 'inside', 'minTarget', 'maxTarget', 'targetStep'] as const) {
      expect(bare[key]).toBeUndefined();
    }
    const odd = view(heatPump('turbo', 21, {
      ...full, hvac_modes: ['heat', 'turbo', 7], fan_modes: ['low', null, ''], hvac_action: 3, target_temp_step: 0,
    }));
    expect(odd).toMatchObject({ climate: true, modes: ['heat'], fans: ['low'] });
    expect([odd.mode, odd.action, odd.targetStep]).toEqual([undefined, undefined, undefined]);
    const gone = view(heatPump('unavailable', 21, full));
    expect([gone.mode, gone.modes, gone.fans, gone.action, gone.canPower]).toEqual(Array(5).fill(undefined));
  });

  test('power is only offered in the direction that works', () => {
    expect(view(heatPump('heat', 21, { supported_features: 129 })).canPower).toBe(true);
    expect(view(heatPump('off', 21, { supported_features: 129 })).canPower).toBe(false);
  });

  test('converts readings, limits and steps from Fahrenheit', () => {
    const extra = { ...full, current_temperature: 68, min_temp: 59, max_temp: 86, target_temp_step: 1 };
    expect(view(heatPump('heat', 70, extra), '°F')).toMatchObject({
      target: 21.1, inside: 20, minTarget: 15, maxTarget: 30, targetStep: 0.56,
    });
  });

  test('sends one call to the thermostat and nothing for the current choice', async () => {
    const overrides = heatPump('heat', 21, full);
    expect((await run({ type: 'mode', mode: 'cool' }, overrides)).sent).toEqual([
      { domain: 'climate', service: 'set_hvac_mode', data: { entity_id: id, hvac_mode: 'cool' } },
    ]);
    expect((await run({ type: 'fan', fan: 'high' }, overrides)).sent).toEqual([
      { domain: 'climate', service: 'set_fan_mode', data: { entity_id: id, fan_mode: 'high' } },
    ]);
    for (const command of [{ type: 'mode', mode: 'heat' }, { type: 'fan', fan: 'auto' }] as const) {
      expect(await run(command, overrides)).toEqual({ outcome: 'sent', sent: [] });
    }
  });

  test('refuses modes and fan speeds that are not offered', async () => {
    const cases: [Command, States][] = [
      [{ type: 'mode', mode: 'heat_cool' }, heatPump('heat', 21, full)],
      [{ type: 'mode', mode: 'cool' }, heatPump('heat', 21)],
      [{ type: 'mode', mode: 'cool' }, heatPump('unavailable', 21, full)],
      [{ type: 'mode', mode: 'turbo' as string as 'cool' }, heatPump('heat', 21, { ...full, hvac_modes: ['heat', 'turbo'] })],
      [{ type: 'fan', fan: 'turbo' }, heatPump('heat', 21, full)],
      [{ type: 'fan', fan: 'low' }, heatPump('heat', 21, { ...full, supported_features: 385 })],
      [{ type: 'fan', fan: 'low' }, heatPump('unknown', 21, full)],
    ];
    for (const [command, overrides] of cases) {
      expect(await run(command, overrides)).toEqual({ outcome: 'unavailable', sent: [] });
    }
  });

  test('shows a new mode at once without the old action, and goes back when refused', async () => {
    const home = slowHome(heatPump('heat', 21, full));
    const outcome = home.bridge.send({ type: 'mode', mode: 'cool' });
    expect(home.bridge.state).toMatchObject({ climate: true, mode: 'cool' });
    expect(home.bridge.state.action).toBeUndefined();
    home.answers[0]!.fail();
    expect(await outcome).toBe('rejected');
    expect(home.bridge.state).toMatchObject({ mode: 'heat', action: 'heating' });
  });

  test('tapping through modes sends only the first and last, and off does not wait', async () => {
    const home = slowHome(heatPump('heat', 21, full));
    void home.bridge.send({ type: 'mode', mode: 'cool' });
    void home.bridge.send({ type: 'mode', mode: 'dry' });
    void home.bridge.send({ type: 'mode', mode: 'off' });
    expect(home.sent.map(({ data }) => data.hvac_mode)).toEqual(['cool', 'off']);
    home.answers.forEach((answer) => answer.ok());
    await flush();
    expect(home.sent.length).toBe(2);
    expect(home.bridge.state).toMatchObject({ climate: false, mode: 'off' });
  });

  test('the power switch and the mode never disagree', () => {
    const home = slowHome(heatPump('off', 21, { ...full, hvac_action: 'off' }));
    void home.heat(true);
    expect(home.bridge.state.climate).toBe(true);
    expect([home.bridge.state.mode, home.bridge.state.action]).toEqual([undefined, undefined]);
    void home.heat(false);
    expect(home.bridge.state).toMatchObject({ climate: false, mode: 'off' });
    // The late report of the first command does not bring the heating back.
    home.report(heatPump('heat', 21, full));
    expect(home.bridge.state).toMatchObject({ climate: false, mode: 'off' });
    home.report(heatPump('off', 21, { ...full, hvac_action: 'off' }));
    home.report(heatPump('cool', 21, { ...full, hvac_action: 'cooling' }));
    expect(home.bridge.state).toMatchObject({ climate: true, mode: 'cool', action: 'cooling' });
  });

  test('power on takes the mode the thermostat reports', () => {
    const home = slowHome(heatPump('off', 21, full));
    void home.heat(true);
    home.report(heatPump('dry', 21, { ...full, hvac_action: 'drying' }));
    expect(home.bridge.state).toMatchObject({ climate: true, mode: 'dry', action: 'drying' });
  });
});

describe('devices with missing values', () => {
  test('refuses entities without a known state', async () => {
    const commands: [Command, string][] = [
      [{ type: 'light', id: 'living', on: true, brightness: 50 }, 'light.example_living'],
      [{ type: 'climate', on: false, target: 21.5 }, 'climate.example_heat_pump'],
      [{ type: 'media', playing: true, volume: 35 }, 'media_player.example_speaker'],
      [{ type: 'blinds', on: true }, 'cover.example_blinds'],
      [{ type: 'locked', on: true }, 'lock.example_front_door'],
      [{ type: 'vacuum', on: true }, 'vacuum.example_robot'],
      [{ type: 'tv', on: true }, 'media_player.example_tv'],
    ];
    for (const [command, id] of commands) {
      for (const state of ['unknown', 'unavailable']) {
        const { outcome, sent } = await run(command, { [id]: entity(state, states()[id]?.attributes) });
        expect(outcome).toBe('unavailable');
        expect(sent).toEqual([]);
      }
    }
  });

  test('a lock that is moving, open or jammed is unavailable', async () => {
    for (const state of ['locking', 'unlocking', 'opening', 'open', 'jammed']) {
      const overrides = { 'lock.example_front_door': entity(state) };
      const bridge = new Bridge(parseConfig(base), home(overrides).hass);
      expect(bridge.state).toMatchObject({ locked: false, unavailable: ['lock'] });
      for (const on of [true, false]) {
        const { outcome, sent } = await run({ type: 'locked', on }, overrides);
        expect(outcome).toBe('unavailable');
        expect(sent).toEqual([]);
      }
    }
  });

  test('a thermostat without a target still switches on and off', async () => {
    const home = slowHome(heatPump('off', null));
    expect(home.bridge.state.unavailable).toEqual(['target']);
    expect(await home.target(0.5)).toBe('unavailable');
    void home.heat(true);
    void home.heat(false);
    expect(services(home.sent)).toEqual(['climate.turn_on', 'climate.turn_off']);
  });

  test('a speaker without a volume still plays, also from a scene', async () => {
    const home = slowHome(speaker('paused'));
    expect(home.bridge.state.unavailable).toEqual(['volume']);
    expect(await home.volume(50)).toBe('unavailable');
    const morning = scenes.find((scene) => scene.id === 'morning')!;
    expect(effects(morning, home.bridge.state).at(-1)).toBe('Play');
    void home.scene('morning');
    await flush();
    const media = home.sent.filter(({ data }) => data.entity_id === 'media_player.example_speaker');
    expect(services(media)).toEqual(['media_player.media_play']);
  });

  test('a speaker that cannot set its volume lists it as unavailable', () => {
    const fixed = entity('playing', { volume_level: 0.35, supported_features: 16385 });
    const { state } = new Bridge(parseConfig(base), home({ 'media_player.example_speaker': fixed }).hass);
    expect(state.unavailable).toEqual(['volume']);
  });
});

function glb(json: unknown): ArrayBuffer {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const length = Math.ceil(text.length / 4) * 4;
  const data = new ArrayBuffer(20 + length);
  const view = new DataView(data);
  [0x46546c67, 2, data.byteLength, length, 0x4e4f534a].forEach((value, index) => view.setUint32(index * 4, value, true));
  new Uint8Array(data, 20).fill(0x20);
  new Uint8Array(data, 20).set(text);
  return data;
}

describe('model', () => {
  const model = { nodes: [{ name: 'attic', mesh: 0 }], meshes: [{}], scenes: [{ nodes: [0] }] };

  test('accepts only plain .glb paths under /local/', () => {
    for (const path of ['/local/home.glb', '/local/serrin/home-1.2.glb', '/local/home.glb?v=3']) {
      expect(isModelPath(path)).toBe(true);
    }
    for (const path of [
      'https://files.example/home.glb', '//files.example/local/home.glb', '/local//home.glb', '/local/../api/home.glb',
      '/local/%2e%2e/home.glb', '/local/a\\home.glb', '/local/home.gltf', '/local/home.glb#x', '/local/home.glb\n',
      '/api/home.glb', 'local/home.glb', 'data:model/gltf-binary;base64,', '/local/.glb', 7, undefined,
    ]) expect(isModelPath(path)).toBe(false);
  });

  test('requires a self-contained file with every room mesh', () => {
    const embedded = { ...model, buffers: [{ byteLength: 0 }], images: [{ uri: 'data:image/png;base64,' }] };
    expect(() => checkModel(glb(embedded), ['attic'])).not.toThrow();
    expect(() => checkModel(glb(model), ['cellar'])).toThrow(messages.config);
    for (const json of [
      { ...model, buffers: [{ uri: 'home.bin' }] },
      { ...model, images: [{ uri: 'https://files.example/wall.png' }] },
      { ...model, extensionsUsed: ['KHR_draco_mesh_compression'] },
      [],
    ]) expect(() => checkModel(glb(json), ['attic'])).toThrow(messages.model);
    expect(() => checkModel(new ArrayBuffer(4), [])).toThrow(messages.model);
    expect(() => checkModel(glb(model).slice(0, -4), ['attic'])).toThrow(messages.model);
  });

  test('offers only unique objects with geometry in the default scene', () => {
    const data = glb({
      scene: 1, scenes: [{ nodes: [0] }, { nodes: [1, 3, 4, 5, 6] }], meshes: [{}],
      nodes: [
        { name: 'unused', mesh: 0 }, { name: 'suite', children: [2] }, { name: 'floor', mesh: 0 },
        { name: 'camera', camera: 0 }, { name: 'empty' }, { name: 'duplicate', mesh: 0 }, { name: 'duplicate' },
      ],
    });
    expect([...checkModel(data, [])]).toEqual(['suite', 'floor']);
    for (const name of ['camera', 'empty', 'unused', 'duplicate']) {
      expect(() => checkModel(data, [name])).toThrow(messages.config);
    }
  });

  test('the example is ready for both room mappings', async () => {
    const data = await Bun.file('docs/two-rooms.glb').arrayBuffer();
    expect([...checkModel(data, ['living', 'kitchen'])].sort()).toEqual(['kitchen', 'living']);
  });

  test('fetches from this origin without following redirects', async () => {
    const { signal } = new AbortController();
    const seen: [string, RequestInit][] = [];
    const data = await loadModel('/local/home.glb', ['attic'], origin, signal, async (url, init) => {
      seen.push([url, init]);
      return new Response(glb(model));
    });
    expect(data.byteLength).toBeGreaterThan(20);
    expect(seen[0]?.[0]).toBe(`${origin}/local/home.glb`);
    expect(seen[0]?.[1]).toMatchObject({ mode: 'same-origin', redirect: 'error' });
  });

  test('opens a model kept in the dashboard config', async () => {
    const { signal } = new AbortController();
    const rooms = [{ id: 'attic', light: 'light.example_attic' }];
    const modelData = Buffer.from(glb(model)).toString('base64');
    // YAML block text can arrive with line breaks.
    const wrapped = `${modelData.slice(0, 40)}\n${modelData.slice(40)}\n`;
    const data = await openModel(parseConfig({ rooms, modelData: wrapped }), origin, signal);
    expect(data).toEqual(glb(model));
    expect(() => parseConfig({ rooms, modelData, model: '/local/home.glb' })).toThrow(messages.config);
    expect(() => parseConfig({ rooms, modelData: 'aGVsbG8=' })).toThrow(messages.config);
    const broken = parseConfig({ rooms, modelData: `${modelData.slice(0, 20)}!!` });
    expect(openModel(broken, origin, signal)).rejects.toThrow(messages.model);
  });

  test('gives one clear message for any failed download', async () => {
    const { signal } = new AbortController();
    const answers = [
      async () => new Response('', { status: 404 }),
      async () => new Response('<html>'),
      async () => { throw new TypeError('network'); },
    ];
    for (const answer of answers) {
      expect(loadModel('/local/home.glb', ['attic'], origin, signal, answer)).rejects.toThrow(messages.model);
    }
  });
});
