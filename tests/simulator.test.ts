import { expect, test } from 'bun:test';
import { airflow } from '../src/scene/vent';
import { sample, simulate } from '../src/simulator';

test('tapping a room only changes its light and the simulated load', () => {
  const before = sample();
  const after = simulate(before, { type:'light', id:'kitchen', on:true, brightness:150 });
  expect(after.usage).toBeGreaterThan(before.usage);
  expect(after.rooms.filter(r => r !== before.rooms.find(b => b.id === r.id)).map(r => r.id)).toEqual(['kitchen']);
  expect(after.rooms[1]!.brightness).toBe(100);
  expect(before).toEqual(sample());
  const off = simulate(after, { type:'light', id:'kitchen', on:false, brightness:0 });
  expect(off.rooms[1]!.brightness).toBe(100);
  expect(off.usage).toBe(before.usage);
});

test('unknown rooms are ignored and reset starts fresh', () => {
  const start = sample();
  expect(simulate(start, {type:'light', id:'missing', on:true, brightness:80})).toEqual(start);
  let next=simulate(start, {type:'climate', on:true, target:26});
  next=simulate(next, {type:'media', playing:true, volume:38});
  for (const type of ['tv','vacuum','blinds','locked'] as const) {
    next=simulate(next, {type, on:!start[type]});
    expect(next[type]).toBe(!start[type]);
  }
  expect(next.usage).toBeGreaterThan(start.usage);
  expect(sample()).toEqual(start);
});

test('the sample heat pump starts by heating a 19 degree room to 21', () => {
  expect(sample()).toMatchObject({
    climate: true, mode: 'heat', action: 'heating', target: 21, inside: 19, fan: 'auto',
    modes: ['heat', 'cool', 'fan_only', 'dry', 'auto', 'off'], fans: ['auto', 'low', 'medium', 'high'],
  });
});

test('each mode shows what the heat pump really does', () => {
  const actions = { cool: 'cooling', fan_only: 'fan', dry: 'drying', auto: 'heating', off: 'off' } as const;
  for (const mode of ['cool', 'fan_only', 'dry', 'auto', 'off'] as const) {
    const after = simulate(sample(), { type: 'mode', mode });
    expect(after).toMatchObject({ mode, action: actions[mode], climate: mode !== 'off' });
  }
  const cool = simulate(sample(), { type: 'mode', mode: 'cool' });
  expect(cool.target).toBeLessThan(cool.inside!);
  expect(simulate(cool, { type: 'mode', mode: 'heat' })).toEqual(sample());
  expect(simulate(cool, { type: 'climate', on: true, target: 24 })).toMatchObject({ mode: 'cool', action: 'idle' });
});

test('power off stops the air and power on works towards the target', () => {
  for (const mode of ['heat', 'cool'] as const) {
    const on = simulate(sample(), { type: 'mode', mode });
    const off = simulate(on, { type: 'climate', on: false, target: on.target });
    expect(off).toMatchObject({ climate: false, mode: 'off', action: 'off' });
    expect(off.usage).toBeLessThan(on.usage);
    expect(simulate(off, { type: 'climate', on: false, target: 25 })).toMatchObject({ climate: false, action: 'off' });
    expect(simulate(off, { type: 'climate', on: true, target: off.target })).toEqual(on);
  }
});

test('the load follows the action', () => {
  const usage = (mode: 'cool' | 'dry' | 'fan_only' | 'off'): number => simulate(sample(), { type: 'mode', mode }).usage;
  expect(usage('cool')).toBeGreaterThan(usage('dry'));
  expect(usage('dry')).toBeGreaterThan(usage('fan_only'));
  expect(usage('fan_only')).toBeGreaterThan(usage('off'));
});

test('only offered modes and fan speeds are accepted', () => {
  const start = sample();
  expect(simulate(start, { type: 'fan', fan: 'high' })).toEqual({ ...start, fan: 'high' });
  expect(simulate(start, { type: 'fan', fan: 'turbo' })).toEqual(start);
  expect(simulate(start, { type: 'mode', mode: 'heat_cool' })).toEqual(start);
});

test('the air stream follows the measured action and stops when the unit is idle', () => {
  const heat = sample();
  expect(airflow(heat)?.air).toBe('heat');
  const cool = simulate(heat, { type: 'mode', mode: 'cool' });
  expect(airflow(cool)?.air).toBe('cool');
  expect(airflow({ ...cool, fan: 'high' })!.speed).toBeGreaterThan(airflow(cool)!.speed);
  expect(airflow({ ...heat, mode: 'auto', action: 'cooling' })?.air).toBe('cool');
  expect(airflow({ ...heat, action: 'idle' })).toBeNull();
  expect(airflow({ ...heat, unavailable: ['climate'] })).toBeNull();
  expect(airflow(simulate(heat, { type: 'mode', mode: 'off' }))).toBeNull();
});
