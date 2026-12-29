import {
  calendarOf, displayItem, familyLocale, sameEvent, shiftDay, wallClock,
  type Family, type FamilyCalendar, type FamilyEvent, type FamilyItem, type FamilySource, type Recipe, type WallClock,
} from '../family';
import { familyTabs, isFields, type FamilyConfig } from './config';
import { calendarBit, entityOf, isReachable, supports, textAttr, todoBit, type Hass } from './hass';
import { messages } from './messages';

const HOUR_MS = 3_600_000;
const MIDNIGHT = '00:00';
/** Marks an item Home Assistant gave no uid. It can be shown but not changed. */
const NO_UID = 'serrin-no-uid:';
const calendars: readonly FamilyCalendar[] = ['calendar', 'extra', 'dinners'];
/** Home Assistant's `CalendarEntityFeature.UPDATE_EVENT`. */
const UPDATE_EVENT = 4;
const recipeId = /^[a-z0-9-]{1,128}$/;
/** A dinner's whole description. Another planner may put its own name in front. */
const recipeMark = /^(?:[a-z0-9]+-)?recipe:([a-z0-9-]{1,128})$/;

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

function toInstant(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

type Raw = Record<string, unknown>;

/** Keeps the title and times. Descriptions, places and guests never leave this file. */
function toEvent(value: Raw, calendar: FamilyCalendar, clock: WallClock): FamilyEvent | undefined {
  if (!isFields(value.start) || !isFields(value.end) || value.status === 'cancelled') return undefined;
  const title = titleOf(value.summary);
  const { date: day } = value.start;
  const { date: until } = value.end;
  const source = calendar === 'calendar' ? {} : { calendar };
  const single = typeof value.uid === 'string' && value.uid && !value.rrule && !value.recurrence_id;
  const id = single ? { id: String(value.uid) } : {};
  if (isDay(day) && isDay(until)) {
    // Home Assistant's end date is the day after the last one.
    const event = { ...source, title, day, endDay: until > day ? shiftDay(until, -1) : day };
    if (calendar !== 'dinners') return { ...id, ...event };
    const recipe = typeof value.description === 'string' ? recipeMark.exec(value.description)?.[1] : undefined;
    // Anything the dinner editor cannot show stays read-only, so saving never drops it.
    const plain = event.endDay === day && !value.location && (!value.description || recipe !== undefined);
    return { ...(plain ? id : {}), ...event, ...(recipe ? { recipe } : {}) };
  }
  const start = toInstant(value.start.dateTime);
  const end = toInstant(value.end.dateTime);
  if (!start || !end) return undefined;
  const [startDay = '', time] = clock.of(start).split('T');
  const event = { ...(calendar === 'dinners' ? {} : id), ...source, title, day: startDay, time };
  if (end <= start) return { ...event, endDay: startDay };
  // An event that ends at midnight is not shown on the day that midnight starts.
  return { ...event, endDay: clock.of(new Date(end.getTime() - 1)).slice(0, 10), endTime: clock.of(end).slice(11) };
}

interface Times { allDay: boolean; start: string; end: string }

/** What Home Assistant needs to save an event, or undefined when the event makes no sense. */
function toTimes({ title, day, time, endDay, endTime, calendar, recipe }: FamilyEvent, clock: WallClock): Times | undefined {
  if (!titleOf(title) || !isDay(day) || !isDay(endDay) || endDay < day) return undefined;
  if (calendar === 'dinners' && (time !== undefined || endDay !== day)) return undefined;
  if (recipe !== undefined && (calendar !== 'dinners' || !recipeId.test(recipe))) return undefined;
  if (time === undefined) {
    return endTime === undefined ? { allDay: true, start: day, end: shiftDay(endDay, 1) } : undefined;
  }
  if (!isTime(time)) return undefined;
  const start = clock.at(day, time);
  // The clocks skip this time, so it would be saved as a different one.
  if (clock.of(start) !== `${day}T${time}`) return undefined;
  let end: Date;
  if (endTime === undefined) {
    if (endDay !== day) return undefined;
    end = new Date(start.getTime() + HOUR_MS);
  } else {
    if (!isTime(endTime)) return undefined;
    // As when reading, midnight closes the last day.
    end = endTime === MIDNIGHT ? clock.at(shiftDay(endDay, 1)) : clock.at(endDay, endTime);
    if (endTime !== MIDNIGHT && clock.of(end) !== `${endDay}T${endTime}`) return undefined;
  }
  if (end <= start) return undefined;
  // Both in UTC, because Home Assistant refuses a start and end with different offsets.
  return { allDay: false, start: start.toISOString(), end: end.toISOString() };
}

/** The exact start or end of a stored event. Rounding to a wall time could move it. */
function exact(value: unknown): string | undefined {
  if (!isFields(value)) return undefined;
  return isDay(value.date) ? value.date : toInstant(value.dateTime)?.toISOString();
}

function toRecipes(value: unknown): Recipe[] | undefined {
  if (value === null || value === undefined) return [];
  if (!isFields(value) || value.v !== 1 || !isFields(value.recipes)) return undefined;
  const recipes: Recipe[] = [];
  for (const [id, entry] of Object.entries(value.recipes)) {
    if (!recipeId.test(id) || !isFields(entry) || !titleOf(entry.name)) continue;
    const items: unknown[] = Array.isArray(entry.items) ? entry.items : [];
    recipes.push({
      id,
      name: titleOf(entry.name),
      ingredients: items.flatMap((item) => {
        const [name, pantry]: unknown[] = Array.isArray(item) ? item : [];
        return titleOf(name) ? [{ name: titleOf(name), pantry: Boolean(pantry) }] : [];
      }),
    });
  }
  // This week's picks come first.
  const week: unknown[] = Array.isArray(value.week) ? value.week : [];
  const rank = ({ id }: Recipe): number => (week.includes(id) ? week.indexOf(id) : week.length);
  return recipes.sort((a, b) => rank(a) - rank(b));
}

function dueText(due: unknown, clock: WallClock, timeZone?: string): string | undefined {
  const allDay = isDay(due);
  const date = allDay ? new Date(`${due}T12:00:00Z`) : toInstant(due);
  if (!date) return undefined;
  const day = allDay ? due : clock.of(date);
  return date.toLocaleString(familyLocale, {
    day: 'numeric',
    month: 'short',
    year: day.slice(0, 4) === clock.of(new Date()).slice(0, 4) ? undefined : 'numeric',
    timeZone: allDay ? 'UTC' : timeZone,
    ...(allDay ? {} : { hour: 'numeric', minute: '2-digit' }),
  });
}

/** Keeps the due date but not the description, which can hold private notes. */
function toItem(value: unknown, index: number, clock: WallClock, timeZone?: string): FamilyItem | undefined {
  if (!isFields(value)) return undefined;
  const title = titleOf(value.summary);
  if (!title) return undefined;
  const id = typeof value.uid === 'string' && value.uid ? value.uid : NO_UID + index;
  const detail = dueText(value.due, clock, timeZone);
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
  const { library, timeZone, recipePrefix = '' } = config;
  const clock = wallClock(timeZone);

  const live = (): Hass | undefined => {
    const home = hass();
    return signal.aborted || home?.connected === false ? undefined : home;
  };
  const can = (tab: FamilySource, bit: number): boolean => {
    const home = live();
    const entity = home && entityOf(home, config[tab]);
    return isReachable(entity) && supports(entity, bit);
  };
  const source = (tab: FamilySource): { home: Hass; id: string } => {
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
    tab: FamilySource, bit: number, service: string, data: Record<string, unknown>,
  ): Promise<void> => {
    const { home, id } = source(tab);
    if (!can(tab, bit)) throw refusal('unavailable');
    const domain = id.slice(0, id.indexOf('.'));
    // The caller reports failures, so Home Assistant's more detailed toast stays off.
    await ask(() => home.callService(domain, service, { entity_id: id, ...data }, undefined, false), 'rejected');
  };

  /** Each stored event beside the version that may be shown. Both dates are inclusive. */
  const read = async (first: string, last: string, calendar: FamilyCalendar): Promise<{ raw: Raw; event: FamilyEvent }[]> => {
    if (!isDay(first) || !isDay(last) || last < first) throw refusal('rejected');
    const { home, id } = source(calendar);
    const range = new URLSearchParams({
      start: clock.at(first).toISOString(),
      end: clock.at(shiftDay(last, 1)).toISOString(),
    });
    const answer = await ask(() => home.callApi?.('GET', `calendars/${id}?${range}`), 'unavailable');
    source(calendar);
    if (!Array.isArray(answer)) throw refusal('unavailable');
    return answer.filter(isFields).flatMap((raw) => {
      const event = toEvent(raw, calendar, clock);
      // All-day events follow the server's time zone, so a neighbouring day can slip in.
      return event && event.day <= last && event.endDay >= first ? [{ raw, event }] : [];
    });
  };

  return {
    tabs,
    calendars: calendars.filter((calendar) => config[calendar] !== undefined),
    now: () => clock.of(new Date()),
    name(calendar) {
      const home = live();
      return (home && textAttr(entityOf(home, config[calendar]), 'friendly_name'))?.trim() || undefined;
    },
    available(tab) {
      const home = live();
      return !!home && isReachable(entityOf(home, config[tab]));
    },
    notifyFailure() { if (!signal.aborted) notifyFailure?.(); },
    canAdd: (tab) => can(tab, tab === 'calendar' || tab === 'extra' || tab === 'dinners' ? calendarBit.create : todoBit.create),
    canEdit: (calendar) => can(calendar, UPDATE_EVENT),
    canCheck: (list) => can(list, todoBit.update),

    async events(first, last, calendar = 'calendar') {
      const order = (event: FamilyEvent): string => event.day + (event.time ?? '');
      return (await read(first, last, calendar))
        .map(({ event }) => event)
        .sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
    },

    async addEvent(event) {
      const times = toTimes(event, clock);
      if (!times) throw refusal('rejected');
      const calendar = calendarOf(event);
      if (calendar === 'dinners') {
        source(calendar);
        if (!can(calendar, calendarBit.create)) throw refusal('unavailable');
        if ((await read(event.day, event.day, calendar)).length) throw refusal('rejected');
      }
      await write(calendar, calendarBit.create, 'create_event', {
        summary: titleOf(event.title),
        ...(times.allDay
          ? { start_date: times.start, end_date: times.end }
          : { start_date_time: times.start, end_date_time: times.end }),
        ...(event.recipe ? { description: `${recipePrefix}recipe:${event.recipe}` } : {}),
      });
    },

    async updateEvent(before, after) {
      const calendar = calendarOf(before);
      const times = toTimes(after, clock);
      if (!before.id || !times || calendarOf(after) !== calendar) throw refusal('rejected');
      source(calendar);
      if (!can(calendar, UPDATE_EVENT)) throw refusal('unavailable');
      const stored = (await read(before.day, before.endDay, calendar)).filter(({ raw }) => raw.uid === before.id);
      const found = stored[0];
      // A second entry with the same uid means a series, or an event that cannot be told apart.
      if (!found || stored.length > 1 || !found.event.id || !sameEvent(found.event, before)) throw refusal('rejected');
      const { raw } = found;
      const dtstart = after.day === before.day && after.time === before.time ? exact(raw.start) : times.start;
      const dtend = after.endDay === before.endDay && after.endTime === before.endTime && (after.time === undefined) === (before.time === undefined)
        ? exact(raw.end) : times.end;
      if (!dtstart || !dtend || dtend <= dtstart) throw refusal('rejected');
      // Read again, because access can change while the event is being checked.
      const { home, id } = source(calendar);
      if (!home.callWS || !can(calendar, UPDATE_EVENT)) throw refusal('unavailable');
      const kept = (key: 'description' | 'location'): Raw => (typeof raw[key] === 'string' && raw[key] ? { [key]: raw[key] } : {});
      await ask(() => home.callWS?.({
        type: 'calendar/event/update',
        entity_id: id,
        uid: before.id,
        event: {
          summary: titleOf(after.title),
          dtstart,
          dtend,
          // An empty description clears the old recipe. Leaving it out may keep it.
          ...(calendar === 'dinners'
            ? { description: after.recipe ? `${recipePrefix}recipe:${after.recipe}` : '' }
            : { ...kept('description'), ...kept('location') }),
        },
      }), 'rejected');
    },

    ...(library && config.dinners ? {
      async recipes() {
        const home = live();
        if (!home) throw refusal('waiting');
        const answer = await ask(() => home.callWS?.({ type: 'frontend/get_system_data', key: library }), 'unavailable');
        const recipes = isFields(answer) ? toRecipes(answer.value) : undefined;
        if (!recipes) throw refusal('unavailable');
        return recipes;
      },
    } : {}),

    async items(list) {
      const { home, id } = source(list);
      const answer = await ask(() => home.callWS?.({ type: 'todo/item/list', entity_id: id }), 'unavailable');
      source(list);
      if (!isFields(answer) || !Array.isArray(answer.items)) throw refusal('unavailable');
      return answer.items.map((item, index) => toItem(item, index, clock, timeZone)).filter((item) => item !== undefined).map(item => displayItem(list, item));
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
