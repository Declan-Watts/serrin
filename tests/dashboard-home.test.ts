import { describe, expect, test } from 'bun:test';
import type { HassEntity } from '../src/bridge/hass';
import { agenda, calendarFeed, conditions, doorbell, FRESH_MS, home } from '../src/dashboard/home';
import type { Family, FamilyEvent } from '../src/family';

const reported = (state: string, attributes: Record<string, unknown> = {}): HassEntity => ({ state, attributes });
const at = (day: string, time: string): Date => new Date(`${day}T${time}:00`);
const event = (title: string, day: string, time?: string, endTime?: string, endDay = day): FamilyEvent =>
  ({ title, day, endDay, time, endTime });

describe('configuration', () => {
  test('keeps only what was asked for', () => {
    const config = home.parse({ weather: 'weather.example', upcoming: true, doorbell: { id: 'event.example_bell', name: ' Front gate ' } });
    expect(config).toEqual({
      weather: { id: 'weather.example' }, upcoming: true, doorbell: { id: 'event.example_bell', name: 'Front gate' },
    });
    expect(home.ids(config)).toEqual(['weather.example', 'event.example_bell']);
    expect(home.parse({})).toEqual({});
    expect(home.ids({ upcoming: true })).toEqual([]);
  });

  test('refuses other domains, types and keys', () => {
    for (const value of [
      null, [], 'weather.example', { weather: 'sensor.example' }, { doorbell: 'camera.example' }, { doorbell: 'lock.example' },
      { upcoming: 'yes' }, { upcoming: null }, { calendar: 'calendar.example' },
    ]) expect(() => home.parse(value)).toThrow();
  });
});

describe('weather', () => {
  test('shows the reported figures', () => {
    expect(conditions(reported('rainy', { temperature: 11.6, humidity: 82, wind_speed: 14.4, wind_speed_unit: 'km/h' })))
      .toMatchObject({ word: 'Rain', temperature: '12°', humidity: '82%', wind: '14 km/h' });
    expect(conditions(reported('snowy', { temperature: -0.3 }))?.temperature).toBe('0°');
  });

  test('leaves out what is missing', () => {
    expect(conditions(reported('sunny', { temperature: '20', humidity: null })))
      .toMatchObject({ word: 'Clear', temperature: '', humidity: '', wind: '' });
    expect(conditions(reported('constructor'))?.word).toBe('Weather');
    for (const entity of [undefined, reported('unavailable'), reported('unknown')]) expect(conditions(entity)).toBeUndefined();
  });
});

describe('doorbell', () => {
  const start = Date.parse('2027-03-04T10:00:00Z');
  const stamp = (offset: number): string => new Date(start + offset).toISOString();
  function bell() {
    let now = start;
    return { ...doorbell(() => now), pass: (ms: number) => { now += ms; } };
  }

  test('shows a new press for a minute', () => {
    const b = bell();
    b.read(reported(stamp(-3_600_000)));
    expect(b.pressed()).toBe(0);
    b.read(reported(stamp(-1000), { event_type: 'ring' }));
    expect(b.pressed()).toBe(start - 1000);
    b.pass(FRESH_MS);
    expect(b.pressed()).toBe(0);
  });

  test('a dismissed or older press does not come back', () => {
    const b = bell();
    b.read(reported(stamp(-1000)));
    b.dismiss();
    b.read(undefined);
    b.read(reported(stamp(-1000)));
    b.read(reported(stamp(-5000)));
    expect(b.pressed()).toBe(0);
    b.pass(2000);
    b.read(reported(stamp(1500)));
    expect(b.pressed()).toBe(start + 1500);
  });

  test('hides while offline or without access, and returns if still fresh', () => {
    const b = bell();
    b.read(reported(stamp(0)));
    b.read(undefined);
    expect(b.pressed()).toBe(0);
    b.read(reported('unavailable'));
    expect(b.pressed()).toBe(0);
    b.pass(5000);
    b.read(reported(stamp(0)));
    expect(b.pressed()).toBe(start);
  });

  test('ignores motion, plain numbers and times far in the future', () => {
    const b = bell();
    b.read(reported(stamp(0), { event_type: 'motion' }));
    b.read(reported('12'));
    b.read(reported(stamp(FRESH_MS * 5)));
    expect(b.pressed()).toBe(0);
    b.read(reported(stamp(0), { event_type: 'ring' }));
    expect(b.pressed()).toBe(start);
  });

  test('a binary sensor counts only when it is seen to turn on', () => {
    const b = bell();
    b.read(reported('on'));
    expect(b.pressed()).toBe(0);
    b.read(reported('off'));
    b.read(undefined);
    b.read(reported('on'));
    expect(b.pressed()).toBe(0);
    b.read(reported('off'));
    b.read(reported('on'));
    expect(b.pressed()).toBe(start);
  });
});

describe('plans', () => {
  const day = '2027-03-04';

  test('drops what is over and puts the soonest first', () => {
    const result = agenda([
      event('Later', '2027-03-06', '09:00', '10:00'),
      event('Evening', day, '18:00', '19:00'),
      event('Morning', day, '08:00', '09:00'),
      event('Yesterday', '2027-03-03'),
      event('Trip', '2027-03-02', undefined, undefined, '2027-03-05'),
      event('Fourth', '2027-03-07'),
    ], at(day, '12:00'));
    expect(result.plans.map((plan) => plan.title)).toEqual(['Trip', 'Evening', 'Later']);
    expect(result.today).toBe(true);
    expect(result.dinner).toBeUndefined();
  });

  test('an event that ends at midnight lasts all evening, then goes', () => {
    const late = [event('Party', day, '20:00', '00:00')];
    expect(agenda(late, at(day, '23:59')).today).toBe(true);
    expect(agenda(late, at('2027-03-05', '00:00')).plans).toEqual([]);
  });

  test('an overnight event stays until it ends', () => {
    const shift = [event('Night shift', day, '22:00', '06:00', '2027-03-05')];
    expect(agenda(shift, at('2027-03-05', '05:59')).today).toBe(true);
    expect(agenda(shift, at('2027-03-05', '06:00')).plans).toEqual([]);
  });

  test('only today’s dinner is a meal', () => {
    const events = [
      event('Dinner: Tacos', day), event('Dinner: Soup', '2027-03-05'), event('Dinner with friends', '2027-03-06', '18:00', '20:00'),
    ];
    const today = agenda(events, at(day, '12:00'));
    expect(today).toMatchObject({ dinner: 'Tacos', today: false });
    expect(today.plans.map((plan) => plan.title)).toEqual(['Dinner with friends']);
    expect(agenda(events, at('2027-03-05', '00:00')).dinner).toBe('Soup');
  });
});

describe('calendar reads', () => {
  /** Reads finish only when a test says so. */
  function open() {
    const reads: { range: string[]; done(events: FamilyEvent[]): Promise<void>; fail(): Promise<void> }[] = [];
    const page = { now: at('2027-03-04', '23:50'), available: true, changes: 0 };
    const refuse = async (): Promise<never> => { throw new Error('Not used'); };
    const family: Family = {
      tabs: ['calendar'], calendars: ['calendar'], canEdit: () => false, name: () => undefined,
      now: () => '2027-03-04T23:50', updateEvent: refuse,
      available: () => page.available,
      canAdd: () => false,
      canCheck: () => false,
      events: (first, last) => new Promise((resolve, reject) => {
        reads.push({
          range: [first, last],
          done: async (events) => { resolve(events); await Bun.sleep(0); },
          fail: async () => { reject(new Error('Private dentist visit')); await Bun.sleep(0); },
        });
      }),
      addEvent: refuse, items: refuse, addItem: refuse, check: refuse,
    };
    const feed = calendarFeed(family, () => { page.changes++; }, () => page.now);
    const titles = (): string[] => feed.events().map((item) => item.title);
    return { reads, page, feed, titles };
  }

  test('reads two weeks once, then waits until that is due', async () => {
    const { reads, page, feed, titles } = open();
    feed.check(true);
    feed.check(true);
    expect(reads.map((read) => read.range)).toEqual([['2027-03-04', '2027-03-17']]);
    expect(feed.status()).toBe('loading');
    await reads[0].done([event('Swim', '2027-03-04')]);
    expect(feed.status()).toBe('ready');
    page.now = at('2027-03-04', '23:56');
    feed.check(false);
    expect(reads).toHaveLength(1);
    feed.check(true);
    expect(reads).toHaveLength(2);
    // The old plans stay on show while they are refreshed.
    expect(titles()).toEqual(['Swim']);
  });

  test('reads again after midnight and when the cards come back', async () => {
    const { reads, page, feed } = open();
    feed.check(true);
    await reads[0].done([]);
    feed.check(true, true);
    expect(reads).toHaveLength(2);
    page.now = at('2027-03-05', '00:00');
    feed.check(true);
    expect(reads[2].range).toEqual(['2027-03-05', '2027-03-18']);
  });

  test('an older read cannot replace a newer one', async () => {
    const { reads, feed, titles } = open();
    feed.check(true);
    void feed.load();
    await reads[1].done([event('New', '2027-03-04')]);
    await reads[0].done([event('Old', '2027-03-04')]);
    expect(titles()).toEqual(['New']);
  });

  test('losing access clears the plans at once, and getting it back reads again', async () => {
    const { reads, page, feed, titles } = open();
    feed.check(true);
    await reads[0].done([event('Swim', '2027-03-04')]);
    feed.check(true, true);
    page.available = false;
    feed.check(false);
    expect(feed.status()).toBe('unavailable');
    expect(titles()).toEqual([]);
    await reads[1].done([event('Late answer', '2027-03-04')]);
    expect(titles()).toEqual([]);
    page.available = true;
    feed.check(true);
    expect(feed.status()).toBe('loading');
    expect(reads).toHaveLength(3);
  });

  test('access lost during a read drops its answer', async () => {
    const { reads, page, feed, titles } = open();
    feed.check(true);
    page.available = false;
    await reads[0].done([event('Swim', '2027-03-04')]);
    expect(feed.status()).toBe('unavailable');
    expect(titles()).toEqual([]);
  });

  test('a failed refresh clears the plans and is tried again', async () => {
    const { reads, page, feed, titles } = open();
    feed.check(true);
    await reads[0].done([event('Swim', '2027-03-04')]);
    feed.check(true, true);
    await reads[1].fail();
    expect(feed.status()).toBe('failed');
    expect(titles()).toEqual([]);
    feed.check(true);
    expect(reads).toHaveLength(2);
    page.now = at('2027-03-04', '23:51');
    feed.check(true);
    expect(reads).toHaveLength(3);
  });

  test('nothing happens after it is closed', async () => {
    const { reads, page, feed, titles } = open();
    feed.check(true);
    feed.dispose();
    const { changes } = page;
    await reads[0].done([event('Swim', '2027-03-04')]);
    feed.check(true, true);
    await feed.load();
    expect(page.changes).toBe(changes);
    expect(titles()).toEqual([]);
    expect(reads).toHaveLength(1);
  });
});
