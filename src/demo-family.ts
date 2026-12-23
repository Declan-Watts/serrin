import { displayItem, localDay, shiftDay, type Family, type FamilyEvent, type FamilyItem, type FamilyList } from './family';

/** One fictional household per demo session. Resetting the dashboard creates a fresh one. */
export function sampleFamily(today = localDay()): Family {
  let serial = 0;
  const item = (title: string, done = false): FamilyItem =>
    ({ id: String(++serial), title, done });
  const lists: Record<FamilyList, FamilyItem[]> = {
    todo: [
      item('Pack the picnic blanket'), item('Return library books'), item('Book a bike service'),
      item('Charge the speaker', true),
    ],
    shopping: [
      item('Sourdough'), item('Cheddar'), item('Sparkling water'), item('Apples', true),
    ],
    chores: [
      item('Feed the cat @Sam'), item('Water the herbs @Robin'),
      item('Take out the recycling @Kit'), item('Empty the dishwasher @Alex', true),
    ],
  };
  const plan = (offset: number, title: string, time?: string, endTime?: string): FamilyEvent => {
    const day = shiftDay(today, offset);
    return { title, day, endDay: day, time, endTime };
  };
  const calendar = [
    plan(-3, 'School concert', '17:00', '18:30'),
    plan(-1, 'Book club', '18:00', '19:00'),
    plan(0, 'Swimming lessons', '09:00', '10:00'),
    plan(0, 'Picnic in the park', '12:30', '14:30'),
    plan(0, 'Piano practice', '16:00', '16:30'),
    plan(1, 'Library day'),
    plan(1, 'Basketball', '16:30', '17:30'),
    plan(3, 'Pizza night', '18:00', '19:30'),
    plan(5, 'Bike ride', '10:00', '11:30'),
    plan(7, 'Swimming lessons', '09:00', '10:00'),
  ];
  return {
    tabs: ['calendar', 'todo', 'shopping', 'chores'],
    canAdd: () => true,
    canCheck: () => true,
    async events(first, last) {
      return structuredClone(calendar.filter(e => e.day <= last && e.endDay >= first)
        .sort((a, b) => a.day.localeCompare(b.day) || (a.time ?? '').localeCompare(b.time ?? '')));
    },
    async addEvent(event) { calendar.push({ ...event }); },
    async items(list) { return structuredClone(lists[list]).map(entry => displayItem(list, entry)); },
    async addItem(list, title) { lists[list].unshift(item(title)); },
    async check(list, id, done) {
      const entry = lists[list].find(i => i.id === id);
      if (!entry) throw new Error('Unknown item');
      entry.done = done;
    },
  };
}
