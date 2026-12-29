import { expect, test } from 'bun:test';
import { sampleFamily } from '../src/demo-family';
import { addToShopping, displayItem, missingItems, shiftDay, wallClock } from '../src/family';

test('calendar follows the current local date across weeks and years', async () => {
  const demo = sampleFamily('2027-12-31');
  expect(shiftDay('2028-02-28', 1)).toBe('2028-02-29');
  expect(shiftDay('2028-01-01', -1)).toBe('2027-12-31');
  expect((await demo.events('2027-12-31', '2027-12-31'))[1].title).toBe('Picnic in the park');
  const event = { title: 'Camping trip', day: '2027-12-31', endDay: '2028-01-02' };
  await demo.addEvent(event);
  expect((await demo.events('2028-01-01', '2028-01-02'))[0]).toMatchObject(event);
  const titles = async (first: string, last: string, family = demo): Promise<string[]> =>
    (await family.events(first, last)).map(({ title }) => title);
  expect(await titles('2028-01-03', '2028-01-05')).not.toContain(event.title);
  expect(await titles(event.day, event.endDay, sampleFamily('2027-12-31'))).not.toContain(event.title);
});

test('shopping, to-dos and chores are separate and resettable', async () => {
  const demo = sampleFamily();
  for (const list of ['shopping', 'todo', 'chores'] as const) {
    const start = await demo.items(list);
    await demo.addItem(list, 'Test entry');
    const current = (await demo.items(list))[0];
    expect(current.title).toBe('Test entry');
    await demo.check(list, current.id, true);
    expect((await demo.items(list))[0].done).toBe(true);
    expect(current.done).toBe(false);
    await demo.check(list, current.id, false);
    expect((await demo.items(list))[0]).toEqual(current);
    expect(await sampleFamily().items(list)).toEqual(start);
  }
});

test('chore labels use the same plain title format as a connected list', async () => {
  const demo = sampleFamily();
  await demo.addItem('chores', 'Set the table @Renée');
  expect((await demo.items('chores'))[0]).toMatchObject({title:'Set the table',detail:'Renée'});
  const task = {title:'Water plants @Lee', id:'1', done:false, detail:'Jun 3'};
  expect(displayItem('chores', task)).toMatchObject({title:'Water plants', detail:'Lee · Jun 3'});
  expect(displayItem('shopping', task)).toBe(task);
  expect(displayItem('chores', {...task, title:'Email a@b.test'}).title).toBe('Email a@b.test');
});

test('demo events can be edited, but not over a newer change', async () => {
  const demo = sampleFamily('2027-06-01');
  const [before] = await demo.events('2027-06-01', '2027-06-01');
  await demo.updateEvent(before, { ...before, title: 'Diving lessons' });
  expect((await demo.events('2027-06-01', '2027-06-01'))[0]).toEqual({ ...before, title: 'Diving lessons' });
  await expect(demo.updateEvent(before, { ...before, title: 'Rowing' })).rejects.toThrow();
});

test('demo dinners stay out of the main calendar and hold one meal a day', async () => {
  const demo = sampleFamily('2027-06-01');
  const [meal] = await demo.events('2027-06-01', '2027-06-01', 'dinners');
  expect(meal).toMatchObject({ calendar: 'dinners', recipe: 'picnic' });
  expect((await demo.events('2027-06-01', '2027-06-01')).some((event) => event.calendar === 'dinners')).toBe(false);
  await expect(demo.addEvent({ calendar: 'dinners', title: 'Pizza', day: meal.day, endDay: meal.day })).rejects.toThrow();
});

test('ingredients already waiting on the list are not added twice', async () => {
  const demo = sampleFamily();
  const before = await demo.items('shopping');
  // Apples are ticked off, so they can be bought again.
  await addToShopping(demo, [' sourdough ', 'Apples', 'Strawberries', 'STRAWBERRIES', ' ']);
  await addToShopping(demo, ['Strawberries', 'apples']);
  const after = await demo.items('shopping');
  expect(after.length - before.length).toBe(2);
  expect(after.slice(0, 2).map(({ title }) => title)).toEqual(['Strawberries', 'Apples']);
  expect(missingItems(['Oat  milk', 'ｏａｔ milk'], [])).toEqual(['Oat  milk']);
});

test('wall times follow the chosen time zone through clock changes', () => {
  const clock = wallClock('America/New_York');
  expect(clock.of(new Date('2026-07-01T02:30:00Z'))).toBe('2026-06-30T22:30');
  expect(clock.at('2026-07-01').toISOString()).toBe('2026-07-01T04:00:00.000Z');
  expect(clock.at('2026-01-01', '09:15').toISOString()).toBe('2026-01-01T14:15:00.000Z');
  // 02:30 does not exist on this day, and 01:30 happens twice on the next one.
  expect(clock.of(clock.at('2026-03-08', '02:30'))).toBe('2026-03-08T03:30');
  expect(clock.at('2026-11-01', '01:30').toISOString()).toBe('2026-11-01T05:30:00.000Z');
  expect(clock.at('2026-11-01', '03:00').toISOString()).toBe('2026-11-01T08:00:00.000Z');
  // Midnight itself can be skipped. The day then starts an hour later.
  const santiago = wallClock('America/Santiago');
  expect(santiago.of(santiago.at('2024-09-08'))).toBe('2024-09-08T01:00');
});
