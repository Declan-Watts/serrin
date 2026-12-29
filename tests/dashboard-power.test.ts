import { describe, expect, test } from 'bun:test';
import type { HassEntity } from '../src/bridge/hass';
import {
  historyReader, money, nearest, netCost, paths, points, power, powerSummary, range, readLive, shares, startOfDay, type PowerConfig,
} from '../src/dashboard/power';
import type { Source } from '../src/dashboard/shared';

const MINUTE = 60_000;
const at = (iso: string): number => Date.parse(iso);
const sensor = (state: string, unit?: string): HassEntity => ({ state, attributes: unit ? { unit_of_measurement: unit } : {} });

function home(states: Record<string, HassEntity>, options: Partial<Source> = {}): Source {
  return {
    state: (id) => states[id],
    online: () => true,
    call: async () => { throw new Error('The power panel only reads'); },
    image: async () => new Blob(),
    statistics: async () => ({}),
    notify: () => {},
    timeZone: 'UTC',
    ...options,
  };
}

const config: PowerConfig = {
  solar: { id: 'sensor.sample_solar' },
  grid: { id: 'sensor.sample_grid' },
  battery: { id: 'sensor.sample_battery' },
  home: { id: 'sensor.sample_home' },
};

describe('configuration', () => {
  test('accepts ids and named entries, and lists each sensor once', () => {
    const parsed = power.parse({ solar: 'sensor.sample_solar', cost: { id: 'sensor.sample_cost', name: ' Sample ' } });
    expect(parsed).toEqual({ solar: { id: 'sensor.sample_solar' }, cost: { id: 'sensor.sample_cost', name: 'Sample' } });
    expect(power.ids(parsed)).toEqual(['sensor.sample_solar', 'sensor.sample_cost']);
  });

  test('rejects anything it would have to guess about', () => {
    for (const value of [
      undefined, null, [], {}, 'sensor.sample_solar',
      { solar: 'light.sample' }, { solar: null }, { solar: { id: 'sensor.sample', extra: 1 } },
      { wind: 'sensor.sample_wind' },
      { charged: 'sensor.sample', discharged: 'sensor.sample' },
    ]) expect(() => power.parse(value)).toThrow();
  });
});

describe('live readings', () => {
  test('converts units and keeps the sign', () => {
    const live = readLive(config, home({
      'sensor.sample_solar': sensor('2500', 'W'),
      'sensor.sample_grid': sensor('-1.5', 'kW'),
      'sensor.sample_battery': sensor('0.001', 'MW'),
      'sensor.sample_home': sensor('0', 'W'),
    }));
    expect(live).toEqual({ solar: 2.5, grid: -1.5, battery: 1, home: 0 });
  });

  test('a reading without a value or a known unit is missing, not zero', () => {
    const live = readLive(config, home({
      'sensor.sample_solar': sensor('unavailable', 'W'),
      'sensor.sample_grid': sensor('12'),
      'sensor.sample_battery': sensor(' ', 'W'),
    }));
    expect(live).toEqual({ solar: null, grid: null, battery: null, home: null });
    expect(readLive({ solar: { id: 'sensor.sample_solar' } }, home({}))).toEqual({ solar: null });
  });
});

describe('shares of home use', () => {
  test('splits use between solar, the battery and the grid', () => {
    expect(shares({ solar: 1, battery: 0.5, grid: 0.5, home: 2 })).toEqual([50, 25, 25]);
    expect(shares({ solar: 5, battery: -2, grid: -1, home: 2 })).toEqual([100, 0, 0]);
    expect(shares({ solar: 1, battery: 1, grid: 1, home: 3 })?.reduce((sum, part) => sum + part, 0)).toBe(100);
  });

  test('works without a battery or without solar', () => {
    expect(shares({ solar: 1, grid: 1, home: 2 })).toEqual([50, 0, 50]);
    expect(shares({ battery: 1, grid: 1, home: 2 })).toEqual([0, 50, 50]);
  });

  test('does not blame the grid for a small difference between meters', () => {
    expect(shares({ solar: 0.2, battery: 0, grid: 0, home: 0.3 })).toEqual([100, 0, 0]);
  });

  test('gives nothing when a meter is missing or they disagree', () => {
    expect(shares({ solar: 1, battery: null, grid: 1, home: 2 })).toBeNull();
    expect(shares({ solar: 1, battery: 0, home: 1 })).toBeNull();
    expect(shares({ solar: 1, battery: 0, grid: 0 })).toBeNull();
    expect(shares({ grid: 2, home: 2 })).toBeNull();
    expect(shares({ solar: 1, battery: 0, grid: 0, home: 2 })).toBeNull();
    expect(shares({ solar: 0, battery: 0, grid: 0, home: 0 })).toBeNull();
  });
});

describe('money', () => {
  const cost = { id: 'sensor.sample_cost' };
  const credit = { id: 'sensor.sample_credit' };
  const net = (paid: HassEntity, earned: HassEntity): string | null =>
    netCost(cost, credit, home({ [cost.id]: paid, [credit.id]: earned }));

  test('takes credit off the cost, in the currency reported', () => {
    expect(net(sensor('3.5', 'USD'), sensor('1.25', 'USD'))).toBe('$2.25');
    expect(net(sensor('1', '€'), sensor('2.5', '€'))).toBe('-€1.50');
    expect(net(sensor('1', 'USD'), sensor('1.001', 'USD'))).toBe('$0.00');
  });

  test('needs both amounts in one currency', () => {
    expect(net(sensor('3.5', 'USD'), sensor('unknown', 'USD'))).toBeNull();
    expect(net(sensor('3.5', 'USD'), sensor('1', 'EUR'))).toBeNull();
    expect(money(cost, home({ [cost.id]: sensor('0.3', 'USD/kWh') }))).toBeNull();
    expect(money(cost, home({ [cost.id]: sensor('0.3') }))).toBeNull();
  });
});

describe('start of the day at home', () => {
  const start = (now: string, zone: string): string => new Date(startOfDay(at(now), zone)).toISOString();

  test('uses the home time zone, not the viewer’s', () => {
    expect(start('2026-06-10T12:30:00Z', 'Asia/Tokyo')).toBe('2026-06-09T15:00:00.000Z');
    expect(start('2026-06-10T15:00:00Z', 'Asia/Tokyo')).toBe('2026-06-10T15:00:00.000Z');
    expect(start('2026-06-10T14:59:59Z', 'Asia/Tokyo')).toBe('2026-06-09T15:00:00.000Z');
    expect(start('2026-06-10T03:00:00Z', 'Asia/Kathmandu')).toBe('2026-06-09T18:15:00.000Z');
  });

  test('handles 23 and 25 hour days, and a day that starts at one', () => {
    expect(start('2026-03-29T21:30:00Z', 'Europe/London')).toBe('2026-03-29T00:00:00.000Z');
    expect(start('2026-10-25T23:59:00Z', 'Europe/London')).toBe('2026-10-24T23:00:00.000Z');
    expect(start('2024-09-08T12:00:00Z', 'America/Santiago')).toBe('2024-09-08T04:00:00.000Z');
  });
});

describe('statistics', () => {
  const begin = at('2026-06-10T00:00:00Z');
  const end = begin + 60 * MINUTE;

  test('keeps real means from today, in order and in kW', () => {
    expect(points([
      { start: begin + 5 * MINUTE, mean: 500 },
      { start: '2026-06-10T00:00:00+00:00', mean: -250 },
      { start: begin - 5 * MINUTE, mean: 900 },
      { start: end, mean: 900 },
      { start: begin + 10 * MINUTE, mean: null },
      { mean: 900 },
    ], 0.001, begin, end)).toEqual([{ at: begin, value: -0.25 }, { at: begin + 5 * MINUTE, value: 0.5 }]);
    expect(points(undefined, 1, begin, end)).toEqual([]);
    expect(() => points('broken', 1, begin, end)).toThrow();
  });

  test('finds the closest reading', () => {
    const list = [0, 5, 60].map((minute) => ({ at: begin + minute * MINUTE, value: 1 }));
    expect(nearest(list, begin - MINUTE)).toBe(0);
    expect(nearest(list, begin + 20 * MINUTE)).toBe(1);
    expect(nearest(list, end + MINUTE)).toBe(2);
  });

  test('always includes zero in the chart range', () => {
    const list = (...values: number[]) => values.map((value, i) => ({ at: i, value }));
    expect(range(list(1.2, 2.4))).toEqual({ high: 3, low: 0 });
    expect(range(list(-1.8, -0.4))).toEqual({ high: 0, low: -2 });
    expect(range(list(4, -0.1))).toEqual({ high: 4, low: -0.8 });
    expect(range(list(0, 0))).toEqual({ high: 0.1, low: 0 });
  });

  test('breaks the line where readings are missing', () => {
    const list = [0, 5, 30].map((minute) => ({ at: minute * MINUTE, value: 1 }));
    const { line, area } = paths(list, (time) => time / MINUTE, (value) => 10 - value);
    expect(line).toBe('M0.00 9.00L0.00 9.00L5.00 9.00M30.00 9.00L30.00 9.00');
    expect(area.match(/Z/g)).toHaveLength(2);
  });
});

describe('history reader', () => {
  const only: PowerConfig = { solar: { id: 'sensor.sample_solar' } };
  const states = { 'sensor.sample_solar': sensor('1', 'kW') };
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  test('asks for the time since midnight at home', async () => {
    const asked: unknown[] = [];
    const now = at('2026-06-10T01:00:00Z');
    const reader = historyReader(only, home(states, {
      timeZone: 'Asia/Tokyo',
      statistics: async (ids, start, end) => {
        asked.push([ids, start.toISOString(), end.toISOString()]);
        return { 'sensor.sample_solar': [{ start: now - 10 * MINUTE, mean: 2 }] };
      },
    }), () => {}, () => now);
    await reader.load();
    expect(asked).toEqual([[['sensor.sample_solar'], '2026-06-09T15:00:00.000Z', '2026-06-10T01:00:00.000Z']]);
    expect(reader.data?.points.solar).toEqual([{ at: now - 10 * MINUTE, value: 2 }]);
    expect(reader.loading).toBe(false);
  });

  test('tells an empty history from a failed one and from an unknown unit', async () => {
    const empty = historyReader(only, home(states), () => {});
    await empty.load();
    expect(empty.data?.points).toEqual({ solar: [] });
    const failing = historyReader(only, home(states, { statistics: async () => { throw new Error('No recorder'); } }), () => {});
    await failing.load();
    expect([failing.failed, failing.data]).toEqual([true, null]);
    const odd = historyReader(only, home({ 'sensor.sample_solar': sensor('1', 'hp') }), () => {});
    await odd.load();
    expect(odd.data?.points).toEqual({});
  });

  test('refreshes every five minutes and drops yesterday at midnight', async () => {
    let now = at('2026-06-10T23:57:00Z');
    let calls = 0;
    const reader = historyReader(only, home(states, { statistics: async () => { calls++; return {}; } }), () => {}, () => now);
    reader.tick();
    await settle();
    now += 2 * MINUTE;
    reader.tick();
    expect(calls).toBe(1);
    now += 2 * MINUTE;
    reader.tick();
    expect(calls).toBe(2);
    expect(reader.data).toBeNull();
    await settle();
    expect(reader.data?.begin).toBe(at('2026-06-11T00:00:00Z'));
    now += 5 * MINUTE;
    reader.tick();
    expect(calls).toBe(3);
  });

  test('waits while offline, ignores older answers, and stays quiet once closed', async () => {
    let online = false;
    let paints = 0;
    const answers: ((value: unknown) => void)[] = [];
    const now = at('2026-06-10T12:00:00Z');
    const reader = historyReader(only, home(states, {
      online: () => online,
      statistics: () => new Promise((resolve) => answers.push(resolve)),
    }), () => { paints++; }, () => now);
    reader.tick();
    expect(answers).toHaveLength(0);
    online = true;
    void reader.load();
    void reader.load();
    const row = (mean: number) => ({ 'sensor.sample_solar': [{ start: now - 5 * MINUTE, mean }] });
    answers[1]!(row(2));
    await settle();
    answers[0]!(row(1));
    await settle();
    expect(reader.data?.points.solar?.[0]?.value).toBe(2);
    void reader.load();
    const before = paints;
    reader.dispose();
    answers[2]!(row(3));
    await settle();
    expect(paints).toBe(before);
    expect(reader.data?.points.solar?.[0]?.value).toBe(2);
  });
});

describe('Power now', () => {
  const meters = { ...config, charge: { id: 'sensor.level' } };
  const readings = (solar: number, battery: number, grid: number, charge = '66.56') => home({
    'sensor.sample_solar': sensor(String(solar), 'W'), 'sensor.sample_battery': sensor(String(battery), 'W'),
    'sensor.sample_grid': sensor(String(grid), 'W'), 'sensor.sample_home': sensor('1000', 'W'),
    'sensor.level': sensor(charge, '%'),
  });
  test('distinguishes supply from connection, export and charging', () => {
    expect(powerSummary(meters, readings(0, 1000, 0))).toEqual({ supply: 'Using battery', level: 'Battery 67%' });
    expect(powerSummary(meters, readings(2000, -500, -500)).supply).toBe('Using solar');
    expect(powerSummary(meters, readings(0, -500, 1500)).supply).toBe('Using grid');
    expect(powerSummary(config, readings(550, 450, 0))).toEqual({ supply: 'Solar + battery', level: '' });
  });
  test('withholds uncertain supply and stale or invalid percentages independently', () => {
    expect(powerSummary(meters, readings(0, 0, 0, '0'))).toEqual({ supply: 'Source unavailable', level: 'Battery 0%' });
    expect(powerSummary(meters, readings(0, 0, 1000, '101')).level).toBe('Battery —');
    expect(powerSummary(meters, { ...readings(0, 0, 1000), online: () => false })).toEqual({ supply: 'Source unavailable', level: 'Battery —' });
    expect(powerSummary({ home: config.home }, readings(0, 0, 1000))).toEqual({ supply: '', level: '' });
  });
});
