import { expect, test } from 'bun:test';
import { parseConfig } from '../src/bridge/config';
import type { HassEntity } from '../src/bridge/hass';
import { equipment, solarPeriod, resolveSky } from '../src/dashboard/environment';
import type { Source } from '../src/dashboard/shared';
import { sample } from '../src/simulator';

test('automatic light follows twilight and the two golden periods', () => {
  const hour = 3600000;
  const sun = [5, 6, 18, 19].map(t => t * hour);
  expect([4,5,6,7.99,8,16.99,17,18,19].map(t => solarPeriod(sun, false, t * hour)))
    .toEqual(['night','morning','morning','morning','day','day','evening','evening','night']);
  expect(solarPeriod(sun, false, 48*hour)).toBe('day');
  expect(solarPeriod([NaN], true)).toBe('night');
});

test('live weather and temporary previews resolve independently', () => {
  expect(['rainy','lightning-rainy','pouring','snowy','snowy-rainy','hail','fog','partlycloudy','cloudy','unavailable']
    .map(value => resolveSky('live',value))).toEqual(['rain','rain','rain','snow','snow','snow','fog','partly','cloud','clear']);
  expect(resolveSky('clear','rainy')).toBe('clear');
  expect(resolveSky('snow','sunny')).toBe('snow');
});

test('equipment pins reference only the existing room and climate bindings', () => {
  const base = { rooms:[{ id:'living', light:'light.example' }], devices:{climate:'climate.example'},
    dashboard:{climate:['fan.vent', 'sensor.humidity', 'light.extract', 'climate.heater']} };
  const pin = {room:'living',kind:'fan',id:'light.extract'};
  const read = (equipmentPins: unknown[]) => parseConfig({...base, equipmentPins}).dashboard?.equipmentPins;
  expect(parseConfig(base).dashboard?.equipmentPins).toBeUndefined();
  expect(read([])).toEqual([]);
  expect(read([pin, {room:'living',kind:'heatpump'}, {...pin,kind:'heater',id:'climate.heater'}])).toHaveLength(3);
  for (const invalid of [{...pin,id:'light.example'}, {...pin,room:'unknown'}, {...pin,kind:'lamp'}, {...pin,id:'sensor.humidity'}, {...pin,kind:'heatpump'}])
    expect(() => read([invalid])).toThrow();
  expect(() => read([pin,pin])).toThrow();
  const { dashboard: _, ...old } = base;
  expect(parseConfig(old).dashboard).toBeUndefined();
  expect(parseConfig({...old, equipmentPins:[{room:'living',kind:'heatpump'}]}).dashboard?.equipmentPins).toHaveLength(1);
  expect(() => parseConfig({...old, equipmentPins:[pin]})).toThrow();
});

test('appliance pins reference a configured appliance, keep their order and look active only while it runs', () => {
  const base = { rooms: [{ id: 'kitchen', light: 'light.example' }], devices: { climate: 'climate.example' }, dashboard: {
    climate: ['fan.vent'], appliances: [{ id: 'sensor.dishes', name: 'Dishwasher', labels: { idle: 'Ready' } }, 'sensor.dryer'],
  } };
  const pin = { room: 'kitchen', kind: 'dishwasher', id: 'sensor.dishes' };
  const read = (equipmentPins: unknown[]) => parseConfig({ ...base, equipmentPins }).dashboard!;
  const config = read([{ room: 'kitchen', kind: 'dryer', id: 'sensor.dryer' }, { room: 'kitchen', kind: 'heatpump' }, pin]);
  expect(config.equipmentPins!.map(({ kind, item }) => [kind, item.id]))
    .toEqual([['dryer', 'sensor.dryer'], ['heatpump', 'climate.example'], ['dishwasher', 'sensor.dishes']]);
  for (const invalid of [{ ...pin, id: 'fan.vent' }, { ...pin, id: 'sensor.other' }, { ...pin, id: undefined }, { ...pin, room: 'attic' },
    { ...pin, kind: 'oven' }, { ...pin, kind: 'fan' }]) expect(() => read([invalid])).toThrow();
  expect(() => read([pin, { ...pin, kind: 'appliance' }])).toThrow();

  const states: Record<string, HassEntity> = {
    'sensor.dishes': { state: 'idle', attributes: {} }, 'sensor.dryer': { state: 'drying', attributes: { friendly_name: 'Tumbler' } },
  };
  const source = { timeZone: 'UTC', online: () => true, state: (id: string) => states[id] } as unknown as Source;
  const pins = () => equipment({ config, source, assist() {} }, sample())!;
  expect(pins()[0]).toEqual({ room: 'kitchen', kind: 'dryer', name: 'Tumbler', on: true, unavailable: false, status: 'Drying' });
  expect(pins()[2]).toMatchObject({ name: 'Dishwasher', on: false, unavailable: false, status: 'Ready' });
  states['sensor.dishes'] = { state: 'unavailable', attributes: {} };
  expect(pins()[2]).toMatchObject({ on: false, unavailable: true });
});
