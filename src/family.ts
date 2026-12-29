/** The main calendar, one more shared calendar, and dinners kept as all-day events. */
export type FamilyCalendar = 'calendar' | 'extra' | 'dinners';

/** Calendar days and wall times use the family's time zone. All-day events have no time. */
export interface FamilyEvent {
  /** Only an event that is safe to edit has one. Recurring events never do. */
  id?: string;
  /** Left out for the main calendar. */
  calendar?: FamilyCalendar;
  /** The recipe a dinner was planned from. */
  recipe?: string;
  title: string;
  day: string;
  time?: string;
  endDay: string; // Inclusive last day displayed
  endTime?: string;
}
export type FamilyList = 'todo' | 'shopping' | 'chores';
export type FamilyTab = 'calendar' | FamilyList;

export type FamilySource = FamilyTab | FamilyCalendar;

export interface Recipe {
  id: string;
  name: string;
  /** Pantry items are usually in the house already. */
  ingredients: { name: string; pantry: boolean }[];
}

export interface FamilyItem {
  id: string;
  title: string;
  done: boolean;
  detail?: string;
  readOnly?: boolean;
}

const language = globalThis.navigator?.language ?? '';
export const familyLocale = /^en\b/.test(language) ? language : 'en-GB';

export interface Family {
  /** A save may finish after the user closed its panel. */
  notifyFailure?(): void;
  tabs: readonly FamilyTab[];
  /** The calendars named in the config. */
  calendars: readonly FamilyCalendar[];
  /** The family's wall time, YYYY-MM-DDTHH:MM. */
  now(): string;
  /** What the owner calls a calendar. */
  name(calendar: FamilyCalendar): string | undefined;
  available(source: FamilySource): boolean;
  canAdd(source: FamilySource): boolean;
  canEdit(calendar: FamilyCalendar): boolean;
  canCheck(list: FamilyList): boolean;
  /** Both dates are inclusive, YYYY-MM-DD. */
  events(first: string, last: string, calendar?: FamilyCalendar): Promise<FamilyEvent[]>;
  /** Saves to `event.calendar`. A day holds one dinner. */
  addEvent(event: FamilyEvent): Promise<void>;
  /** Refuses when the event no longer matches `before`, so nobody else's change is lost. */
  updateEvent(before: FamilyEvent, after: FamilyEvent): Promise<void>;
  /** Left out when there is no recipe library. */
  recipes?(): Promise<Recipe[]>;
  items(list: FamilyList): Promise<FamilyItem[]>;
  addItem(list: FamilyList, title: string): Promise<void>;
  check(list: FamilyList, id: string, done: boolean): Promise<void>;
}

export function localDay(d = new Date()): string {
  return [String(d.getFullYear()).padStart(4, '0'), String(d.getMonth()+1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

export function shiftDay(day: string, offset: number): string {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

export interface WallClock {
  /** YYYY-MM-DDTHH:MM */
  of(date: Date): string;
  /** A time the clocks skip gives the moment just after the gap. A repeated one gives the first. */
  at(day: string, time?: string): Date;
}

/** Without a time zone this follows the browser. */
export function wallClock(timeZone?: string): WallClock {
  if (!timeZone) {
    return {
      of: (date) => `${localDay(date)}T${[date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':')}`,
      // A date-time without an offset is read as local time.
      at: (day, time = '00:00') => new Date(`${day}T${time}`),
    };
  }
  const format = new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const of = (date: Date): string => format.format(date).replace(' ', 'T');
  const offset = (instant: number): number => Date.parse(of(new Date(instant)) + ':00Z') - instant;
  return {
    of,
    at(day, time = '00:00') {
      const wall = Date.parse(`${day}T${time}:00Z`);
      const before = new Date(wall - offset(wall - 86_400_000));
      const after = new Date(wall - offset(wall + 86_400_000));
      return of(before) !== `${day}T${time}` && of(after) === `${day}T${time}` ? after : before;
    },
  };
}

export const calendarOf = (event: FamilyEvent): FamilyCalendar => event.calendar ?? 'calendar';

/** Compares what people see, not the id. */
export const sameEvent = (a: FamilyEvent, b: FamilyEvent): boolean =>
  calendarOf(a) === calendarOf(b) &&
  a.title === b.title &&
  a.recipe === b.recipe &&
  a.day === b.day &&
  a.endDay === b.endDay &&
  a.time?.slice(0, 5) === b.time?.slice(0, 5) &&
  a.endTime?.slice(0, 5) === b.endTime?.slice(0, 5);

/** Two spellings of one item differ only by case, width or spacing. */
export const itemKey = (title: string): string =>
  title.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

/** Titles not already waiting on the list. Something ticked off can be added again. */
export function missingItems(titles: readonly string[], items: readonly FamilyItem[]): string[] {
  const known = new Set(items.filter((item) => !item.done).map((item) => itemKey(item.title)));
  return titles.filter((title) => {
    const key = itemKey(title);
    if (!key || known.has(key)) return false;
    known.add(key);
    return true;
  });
}

/** Reads the list first, so trying again after a partial save adds only what is still missing. */
export async function addToShopping(source: Family, titles: readonly string[]): Promise<void> {
  for (const title of missingItems(titles, await source.items('shopping'))) await source.addItem('shopping', title);
}

/** A trailing @name in a chore title works with any Home Assistant to-do list. */
export function displayItem(list: FamilyList, item: FamilyItem): FamilyItem {
  if (list !== 'chores') return item;
  const match = /^(.+?)\s+@([\p{L}\p{M}\d_-]+)$/u.exec(item.title);
  if (!match) return item;
  return { ...item, title: match[1], detail: [match[2], item.detail].filter(Boolean).join(' · ') };
}
