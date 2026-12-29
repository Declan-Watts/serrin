import { familyLocale, wallClock } from '../family';
import type { HassEntity } from '../bridge/hass';

const stamp = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/** Dates only reach this far from 1970. Formatting one beyond it throws. */
const inRange = (at: number): number | undefined => Math.abs(at) <= 8.64e15 ? at : undefined;

/**
 * The moment in a text such as 2026-04-08T23:00:00+12:00, or undefined for one that does not exist, such as 31 February.
 * One without an offset is in the home's own time zone.
 */
export function parseTime(value: string, timeZone: string): number | undefined {
  const [, day, time, seconds = '00', fraction = '', offset] = stamp.exec(value.trim()) ?? [];
  if (!day || !time) return;
  const wall = Date.parse(`${day}T${time}:${seconds}Z`);
  // Some engines roll an impossible date over instead of refusing it.
  if (Number.isNaN(wall) || !new Date(wall).toISOString().startsWith(`${day}T${time}:${seconds}`)) return;
  const rest = Number((fraction.slice(1) + '000').slice(0, 3));
  if (offset === undefined) {
    try {
      const clock = wallClock(timeZone), minute = clock.at(day, time);
      // The clocks skip this time when daylight saving starts.
      return clock.of(minute) === `${day}T${time}` ? inRange(minute.getTime() + Number(seconds) * 1000 + rest) : undefined;
    } catch { return; }
  }
  const [, sign, hours, minutes] = /^([+-])(\d{2}):?(\d{2})$/.exec(offset) ?? ['', '+', '0', '0'];
  if (Number(hours) > 23 || Number(minutes) > 59) return;
  return inRange(wall + rest - Number(sign + '1') * (Number(hours) * 60 + Number(minutes)) * 60_000);
}

/** Looks up an attribute without ever reaching Object.prototype. */
export const attributeOf = (found: HassEntity, name: string): unknown =>
  Object.hasOwn(found.attributes, name) ? found.attributes[name] : undefined;

/** The moment an entity or one of its attributes stands for. Numbers are seconds since 1970, as in Home Assistant. */
export function momentOf(id: string, found: HassEntity, attribute: string | undefined, timeZone: string): number | undefined {
  const helper = attribute === undefined && id.startsWith('input_datetime.');
  // A helper that only has a time of day repeats every day, so it is no moment.
  if (helper && found.attributes.has_date === false) return;
  const value = helper ? attributeOf(found, 'timestamp') ?? found.state
    : attribute === undefined ? found.state : attributeOf(found, attribute);
  if (typeof value === 'number') return inRange(value * 1000);
  return typeof value === 'string' ? parseTime(value, timeZone) : undefined;
}

/** A local time, with the weekday unless it is today, and the date when the weekday alone could be another week. */
export function moment(at: number, timeZone: string, now = Date.now(), dayOnly = false): string {
  const day = (time: number): string => new Intl.DateTimeFormat('sv-SE', { timeZone }).format(time);
  const today = day(at) === day(now);
  const far = Math.abs(at - now) > 6 * 86_400_000;
  return new Intl.DateTimeFormat(familyLocale, {
    timeZone,
    ...(today && !dayOnly ? {} : { weekday: 'short' }),
    ...(far || dayOnly ? { day: 'numeric', month: 'short' } : {}),
    ...(dayOnly ? {} : { hour: 'numeric', minute: '2-digit' }),
  }).format(at);
}

const LONGEST = 60_000;

/**
 * Runs again when a condition's time passes, because Home Assistant reports nothing then. It also runs every minute,
 * so "today" stays right and a sleeping tablet catches up.
 */
export function alarm(run: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    set(next?: number): void {
      clearTimeout(timer);
      timer = setTimeout(run, Math.min(LONGEST, Math.max(0, (next ?? Infinity) - Date.now()) + 20));
    },
    clear(): void { clearTimeout(timer); },
  };
}
