import { afterEach, beforeEach, expect, spyOn, test, type Mock } from 'bun:test';
import type { HassEntity } from '../src/bridge/hass';
import { appliances } from '../src/dashboard/appliances';
import {
  activity, cameras, climateExtras, powerService, reading, share, snapshots, vacuum, vacuumReady,
} from '../src/dashboard/equipment';

const reported = (state: string, attributes: Record<string, unknown> = {}): HassEntity => ({ state, attributes });

let made = 0;
let create: Mock<typeof URL.createObjectURL>;
let revoke: Mock<typeof URL.revokeObjectURL>;
beforeEach(() => {
  made = 0;
  create = spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:example-${++made}`);
  revoke = spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});
afterEach(() => {
  create.mockRestore();
  revoke.mockRestore();
});

/** Image requests that finish only when a test says so. */
function camera() {
  const open: { id: string; signal: AbortSignal; done(): Promise<void>; fail(): Promise<void> }[] = [];
  const load = (id: string, signal: AbortSignal): Promise<Blob> => new Promise((resolve, reject) => {
    open.push({
      id, signal,
      done: async () => { resolve(new Blob(['x'])); await Bun.sleep(0); },
      fail: async () => { reject(new Error('private detail')); await Bun.sleep(0); },
    });
  });
  return { open, load };
}

test('sections accept only their own domains', () => {
  expect(cameras.parse(['camera.example_porch', { id: 'camera.example_drive', name: 'Drive' }]))
    .toEqual([{ id: 'camera.example_porch' }, { id: 'camera.example_drive', name: 'Drive' }]);
  expect(() => cameras.parse(['image.example_porch'])).toThrow();
  expect(() => cameras.parse([])).toThrow();
  expect(appliances.parse(['sensor.a', 'binary_sensor.b', 'switch.c'])).toHaveLength(3);
  expect(() => appliances.parse(['lock.example_door'])).toThrow();
  expect(climateExtras.parse(['climate.a', 'fan.b', 'switch.c', 'light.d', 'sensor.e'])).toHaveLength(5);
  expect(() => climateExtras.parse(['cover.example_window'])).toThrow();
});

test('the vacuum lists every entity it reads and refuses anything else', () => {
  const config = vacuum.parse({ device: 'vacuum.example', map: 'image.example_map', readings: ['sensor.example_filter'] });
  expect(vacuum.ids(config)).toEqual(['vacuum.example', 'image.example_map', 'sensor.example_filter']);
  expect(vacuum.parse({ device: 'vacuum.example' })).toEqual({ device: { id: 'vacuum.example' } });
  expect(() => vacuum.parse({ map: 'image.example_map' })).toThrow();
  expect(() => vacuum.parse({ device: 'vacuum.example', map: 'sensor.example_map' })).toThrow();
  expect(() => vacuum.parse({ device: 'vacuum.example', command: 'start' })).toThrow();
});

test('a switch is controlled only when the owner names it', () => {
  expect(powerService({ id: 'switch.example' }, reported('off', { friendly_name: 'Example' }), true)).toBeNull();
  expect(powerService({ id: 'switch.example', name: 'Kettle' }, reported('off'), true)).toBe('turn_on');
  expect(powerService({ id: 'switch.example', name: 'Kettle' }, reported('on'), false)).toBe('turn_off');
});

test('power needs a live device that supports it', () => {
  const heater = { id: 'climate.example' };
  const fan = { id: 'fan.example' };
  expect(powerService(heater, reported('off', { supported_features: 256 }), true)).toBe('turn_on');
  expect(powerService(heater, reported('heat', { supported_features: 256 }), false)).toBeNull();
  expect(powerService(fan, reported('on', { supported_features: 16 }), false)).toBe('turn_off');
  expect(powerService(fan, reported('off', { supported_features: 1 }), true)).toBeNull();
  expect(powerService({ id: 'light.example' }, reported('off'), true)).toBe('turn_on');
  expect(powerService({ id: 'light.example' }, reported('unavailable'), true)).toBeNull();
  expect(powerService({ id: 'light.example' }, undefined, true)).toBeNull();
  expect(powerService({ id: 'sensor.example', name: 'Named' }, reported('on'), false)).toBeNull();
  expect(powerService({ id: 'binary_sensor.example', name: 'Named' }, reported('on'), false)).toBeNull();
});

test('vacuum controls follow its features and state', () => {
  const all = { supported_features: 8192 | 4 | 16 };
  expect(vacuumReady(reported('docked', all), 'start')).toBe(true);
  expect(vacuumReady(reported('docked', all), 'pause')).toBe(false);
  expect(vacuumReady(reported('docked', all), 'return_to_base')).toBe(false);
  expect(vacuumReady(reported('cleaning', all), 'start')).toBe(false);
  expect(vacuumReady(reported('cleaning', all), 'pause')).toBe(true);
  expect(vacuumReady(reported('paused', all), 'return_to_base')).toBe(true);
  expect(vacuumReady(reported('cleaning', { supported_features: 8192 }), 'pause')).toBeNull();
  expect(vacuumReady(reported('cleaning'), 'return_to_base')).toBeNull();
});

test('only a running appliance shows heat or water', () => {
  expect(activity(reported('on'), 'binary_sensor.example_dryer')).toBe('heat');
  expect(activity(reported('Running'), 'sensor.example_dishwasher')).toBe('water');
  expect(activity(reported('drying'), 'sensor.example_dishwasher')).toBe('heat');
  expect(activity(reported('printing'), 'sensor.example_printer')).toBe('busy');
  for (const state of ['off', 'paused', 'completed', '42', 'unavailable']) {
    expect(activity(reported(state), 'sensor.example_dryer')).toBeNull();
  }
});

test('readings keep their unit and percentages stay in range', () => {
  expect(reading(reported('41.257', { unit_of_measurement: '%' }), 'UTC')).toBe('41.26%');
  expect(reading(reported('35', { unit_of_measurement: 'min' }), 'UTC')).toBe('35 min');
  expect(reading(reported('21.5', { unit_of_measurement: '°C' }), 'UTC')).toBe('21.5°C');
  expect(reading(reported('delay_start'), 'UTC')).toBe('Delay start');
  const finish = reported('2027-01-04T10:30:00+00:00', { device_class: 'timestamp' });
  expect(reading(finish, 'UTC')).toContain('10:30');
  expect(reading(finish, 'Asia/Tokyo')).toContain('19:30');
  expect(share(reported('140', { unit_of_measurement: '%' }))).toBe(100);
  expect(share(reported('40', { unit_of_measurement: 'min' }))).toBeNull();
  expect(share(reported('', { unit_of_measurement: '%' }))).toBeNull();
});

test('two snapshots load at a time and the rest wait', async () => {
  const { open, load } = camera();
  const shots = snapshots(load, () => {});
  shots.request(['a', 'b', 'c']);
  expect(open.map((item) => item.id)).toEqual(['a', 'b']);
  expect(shots.get('c').status).toBe('loading');
  await open[0]!.done();
  expect(shots.get('a')).toMatchObject({ status: 'ready', url: 'blob:example-1' });
  expect(open.map((item) => item.id)).toEqual(['a', 'b', 'c']);
  await open[1]!.fail();
  expect(shots.get('b')).toEqual({ status: 'failed' });
});

test('hiding aborts loads, clears every picture and ignores late answers', async () => {
  const { open, load } = camera();
  const shots = snapshots(load, () => {});
  shots.request(['a', 'b', 'c']);
  await open[0]!.done();
  shots.drop();
  expect(revoke.mock.calls).toEqual([['blob:example-1']]);
  expect(open.slice(1).every((item) => item.signal.aborted)).toBe(true);
  await open[1]!.done();
  await open[2]!.done();
  expect(create).toHaveBeenCalledTimes(1);
  for (const id of ['a', 'b', 'c']) expect(shots.get(id)).toEqual({ status: 'idle' });
});

test('a load that ignores its abort still counts towards the limit', async () => {
  const { open, load } = camera();
  const shots = snapshots(load, () => {});
  shots.request(['a', 'b']);
  shots.drop();
  shots.request(['a', 'b']);
  expect(open).toHaveLength(2);
  await open[0]!.done();
  expect(open).toHaveLength(3);
  expect(shots.get('a').status).toBe('loading');
});

test('refresh keeps the old picture until the new one arrives, and a failure removes it', async () => {
  const { open, load } = camera();
  const shots = snapshots(load, () => {});
  shots.request(['a']);
  await open[0]!.done();
  shots.request(['a']);
  expect(shots.get('a')).toMatchObject({ status: 'loading', url: 'blob:example-1' });
  expect(revoke).not.toHaveBeenCalled();
  await open[1]!.done();
  expect(shots.get('a').url).toBe('blob:example-2');
  expect(revoke.mock.calls).toEqual([['blob:example-1']]);
  shots.request(['a']);
  await open[2]!.fail();
  expect(shots.get('a')).toEqual({ status: 'failed' });
  expect(revoke).toHaveBeenLastCalledWith('blob:example-2');
});

test('a picture that cannot be shown fails, but an older one does not fail its replacement', async () => {
  const { open, load } = camera();
  const shots = snapshots(load, () => {});
  shots.request(['a']);
  await open[0]!.done();
  shots.fail('a', 'blob:older');
  expect(shots.get('a').status).toBe('ready');
  shots.fail('a', 'blob:example-1');
  expect(shots.get('a')).toEqual({ status: 'failed' });
  expect(revoke.mock.calls).toEqual([['blob:example-1']]);
});
