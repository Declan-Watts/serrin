import { expect, test } from 'bun:test';
import { sampleFamily } from '../src/demo-family';
import { displayItem, shiftDay } from '../src/family';

test('calendar follows the current local date across weeks and years', async () => {
  const demo = sampleFamily('2027-12-31');
  expect(shiftDay('2028-02-28', 1)).toBe('2028-02-29');
  expect(shiftDay('2028-01-01', -1)).toBe('2027-12-31');
  expect((await demo.events('2027-12-31', '2027-12-31'))[1].title).toBe('Picnic in the park');
  const event = { title: 'Camping trip', day: '2027-12-31', endDay: '2028-01-02' };
  await demo.addEvent(event);
  expect((await demo.events('2028-01-01', '2028-01-02'))[0]).toEqual(event);
  expect(await demo.events('2028-01-03', '2028-01-05')).not.toContainEqual(event);
  expect(await sampleFamily().events(event.day, event.endDay)).not.toContainEqual(event);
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
