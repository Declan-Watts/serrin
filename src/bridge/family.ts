import { displayItem, familyLocale, localDay, shiftDay, type Family, type FamilyEvent, type FamilyItem, type FamilyTab } from '../family';
import { familyTabs, isFields, type FamilyConfig } from './config';
import { calendarBit, entityOf, isReachable, supports, todoBit, type Hass } from './hass';
import { messages } from './messages';

const HOUR_MS = 3_600_000;
const MIDNIGHT = '00:00';
/** Marks an item Home Assistant gave no uid. It can be shown but not changed. */
const NO_UID = 'serrin-no-uid:';

/** Fixed text only. Home Assistant's own errors can quote titles and entity names. */
const refusal = (reason: 'waiting' | 'unavailable' | 'rejected'): Error => new Error(messages[reason]);

function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  // Some engines roll 30 February over instead of refusing it.
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}
const isTime = (value: unknown): value is string =>
  typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const titleOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** A date-time without an offset is read as the browser's local time. */
const localDate = (day: string, time = MIDNIGHT): Date => new Date(`${day}T${time}`);
const clock = (date: Date): string =>
  [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':');

function toInstant(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** Keeps the title and times. Descriptions, places and guests never leave this function. */
function toEvent(value: unknown): FamilyEvent | undefined {
  if (!isFields(value) || !isFields(value.start) || !isFields(value.end)) return undefined;
  const title = titleOf(value.summary);
  const { date: day } = value.start;
  const { date: until } = value.end;
  // Home Assistant's end date is the day after the last one.
  if (isDay(day) && isDay(until)) return { title, day, endDay: until > day ? shiftDay(until, -1) : day };
  const start = toInstant(value.start.dateTime);
  const end = toInstant(value.end.dateTime);
  if (!start || !end) return undefined;
  const event = { title, day: localDay(start), time: clock(start) };
  if (end <= start) return { ...event, endDay: event.day };
  // An event that ends at midnight is not shown on the day that midnight starts.
  return { ...event, endDay: localDay(new Date(end.getTime() - 1)), endTime: clock(end) };
}

/** `calendar.create_event` data, or undefined when the event makes no sense. */
function toEventData({ title, day, time, endDay, endTime }: FamilyEvent): Record<string, unknown> | undefined {
  const summary = titleOf(title);
  if (!summary || !isDay(day) || !isDay(endDay) || endDay < day) return undefined;
  if (time === undefined) {
    return endTime === undefined ? { summary, start_date: day, end_date: shiftDay(endDay, 1) } : undefined;
  }
  if (!isTime(time)) return undefined;
  const start = localDate(day, time);
  let end: Date;
  if (endTime === undefined) {
    if (endDay !== day) return undefined;
    end = new Date(start.getTime() + HOUR_MS);
  } else {
    if (!isTime(endTime)) return undefined;
    // As when reading, midnight closes the last day.
    end = endTime === MIDNIGHT ? localDate(shiftDay(endDay, 1)) : localDate(endDay, endTime);
  }
  if (end <= start) return undefined;
  // Both in UTC, because Home Assistant refuses a start and end with different offsets.
  return { summary, start_date_time: start.toISOString(), end_date_time: end.toISOString() };
}

function dueText(due: unknown): string | undefined {
  const allDay = isDay(due);
  const date = allDay ? localDate(due, '12:00') : toInstant(due);
  return date?.toLocaleString(familyLocale, {
    day: 'numeric',
    month: 'short',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    ...(allDay ? {} : { hour: 'numeric', minute: '2-digit' }),
  });
}

/** Keeps the due date but not the description, which can hold private notes. */
function toItem(value: unknown, index: number): FamilyItem | undefined {
  if (!isFields(value)) return undefined;
  const title = titleOf(value.summary);
  if (!title) return undefined;
  const id = typeof value.uid === 'string' && value.uid ? value.uid : NO_UID + index;
  const detail = dueText(value.due);
  return { id, title, ...(id.startsWith(NO_UID) ? { readOnly: true } : {}), done: value.status === 'completed', ...(detail ? { detail } : {}) };
}

/**
 * The family sources named in the card config, read through the signed-in owner's own `hass`.
 * Nothing is fetched until asked for and nothing is kept. Every failure is one of `messages`.
 */
export function openFamily(
  config: FamilyConfig | undefined, hass: () => Hass | undefined, signal: AbortSignal, notifyFailure?: () => void,
): Family | undefined {
  const tabs = familyTabs.filter((tab) => config?.[tab] !== undefined);
  if (!config || !tabs.length) return undefined;

  const live = (): Hass | undefined => {
    const home = hass();
    return signal.aborted || home?.connected === false ? undefined : home;
  };
  const can = (tab: FamilyTab, bit: number): boolean => {
    const home = live();
    const entity = home && entityOf(home, config[tab]);
    return isReachable(entity) && supports(entity, bit);
  };
  const source = (tab: FamilyTab): { home: Hass; id: string } => {
    const home = live();
    if (!home) throw refusal('waiting');
    const id = config[tab];
    if (id === undefined || !isReachable(entityOf(home, id))) throw refusal('unavailable');
    return { home, id };
  };
  const ask = async (
    request: () => Promise<unknown> | undefined, reason: 'unavailable' | 'rejected',
  ): Promise<unknown> => {
    let answer: unknown;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(refusal('waiting')), 15_000);
      });
      answer = await Promise.race([request(), timeout]);
    } catch {
      throw refusal(live() ? reason : 'waiting');
    } finally {
      clearTimeout(timer);
    }
    if (!live()) throw refusal('waiting');
    return answer;
  };
  const write = async (
    tab: FamilyTab, bit: number, service: string, data: Record<string, unknown>,
  ): Promise<void> => {
    const { home, id } = source(tab);
    if (!can(tab, bit)) throw refusal('unavailable');
    const domain = id.slice(0, id.indexOf('.'));
    // The caller reports failures, so Home Assistant's more detailed toast stays off.
    await ask(() => home.callService(domain, service, { entity_id: id, ...data }, undefined, false), 'rejected');
  };

  return {
    tabs,
    notifyFailure() { if (!signal.aborted) notifyFailure?.(); },
    canAdd: (tab) => can(tab, tab === 'calendar' ? calendarBit.create : todoBit.create),
    canCheck: (list) => can(list, todoBit.update),

    async events(first, last) {
      if (!isDay(first) || !isDay(last) || last < first) throw refusal('rejected');
      const { home, id } = source('calendar');
      const range = new URLSearchParams({
        start: localDate(first).toISOString(),
        end: localDate(shiftDay(last, 1)).toISOString(),
      });
      const answer = await ask(() => home.callApi?.('GET', `calendars/${id}?${range}`), 'unavailable');
      if (!Array.isArray(answer)) throw refusal('unavailable');
      const order = (event: FamilyEvent): string => event.day + (event.time ?? '');
      return answer
        .map(toEvent)
        .filter((event) => event !== undefined)
        // All-day events follow the server's time zone, so a neighbouring day can slip in.
        .filter((event) => event.day <= last && event.endDay >= first)
        .sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
    },

    async addEvent(event) {
      const data = toEventData(event);
      if (!data) throw refusal('rejected');
      await write('calendar', calendarBit.create, 'create_event', data);
    },

    async items(list) {
      const { home, id } = source(list);
      const answer = await ask(() => home.callWS?.({ type: 'todo/item/list', entity_id: id }), 'unavailable');
      if (!isFields(answer) || !Array.isArray(answer.items)) throw refusal('unavailable');
      return answer.items.map(toItem).filter((item) => item !== undefined).map(item => displayItem(list, item));
    },

    async addItem(list, title) {
      const item = titleOf(title);
      if (!item) throw refusal('rejected');
      await write(list, todoBit.create, 'add_item', { item });
    },

    /** Sends only the status, so Home Assistant keeps the due date and description. */
    async check(list, id, done) {
      if (!id || id.startsWith(NO_UID) || typeof done !== 'boolean') throw refusal('rejected');
      await write(list, todoBit.update, 'update_item', { item: id, status: done ? 'completed' : 'needs_action' });
    },
  };
}
