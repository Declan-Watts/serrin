/** Calendar days and wall times use the viewer's local time. All-day events have no time. */
export interface FamilyEvent {
  title: string;
  day: string;
  time?: string;
  endDay: string; // Inclusive last day displayed
  endTime?: string;
}
export type FamilyList = 'todo' | 'shopping' | 'chores';
export type FamilyTab = 'calendar' | FamilyList;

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
  canAdd(tab: FamilyTab): boolean;
  canCheck(list: FamilyList): boolean;
  /** Both dates are inclusive, YYYY-MM-DD. */
  events(first: string, last: string): Promise<FamilyEvent[]>;
  addEvent(event: FamilyEvent): Promise<void>;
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

/** A trailing @name in a chore title works with any Home Assistant to-do list. */
export function displayItem(list: FamilyList, item: FamilyItem): FamilyItem {
  if (list !== 'chores') return item;
  const match = /^(.+?)\s+@([\p{L}\p{M}\d_-]+)$/u.exec(item.title);
  if (!match) return item;
  return { ...item, title: match[1], detail: [match[2], item.detail].filter(Boolean).join(' · ') };
}
