import {
  BellRing, CalendarDays, ChevronRight, Clock3, Sunrise, Sunset, Cloud, CloudFog, CloudHail, CloudLightning, CloudRain, CloudSnow, CloudSun, Moon,
  Sun, Utensils, Video, Wind, X,
} from 'lucide';
import { isReachable, numberAttr, textAttr, type HassEntity } from '../bridge/hass';
import { familyLocale, localDay, shiftDay, type Family, type FamilyEvent } from '../family';
import { button, h, icon, percent, segmented, text, type Icon } from '../ui/dom';
import { periods, type TimeChoice, type WeatherChoice } from './environment';
import type { Period } from '../types';
import type { View } from '../ui/panels';
import { entity, fields, invalid, type Entity, type Source } from './shared';

export interface HomeConfig {
  weather?: Entity;
  /** Reads the Family calendar for the home screen. Off unless the owner asks for it. */
  upcoming?: boolean;
  doorbell?: Entity;
}

/** The home screen has no panel of its own, so it is built by `homeCards` and not by a section. */
export const home = {
  parse(value: unknown): HomeConfig {
    const row = fields(value, ['weather', 'upcoming', 'doorbell']);
    if (row.upcoming !== undefined && typeof row.upcoming !== 'boolean') invalid();
    return {
      ...(row.weather === undefined ? {} : { weather: entity(row.weather, ['weather']) }),
      ...(row.upcoming === undefined ? {} : { upcoming: row.upcoming }),
      ...(row.doorbell === undefined ? {} : { doorbell: entity(row.doorbell, ['event', 'binary_sensor', 'sensor']) }),
    };
  },
  ids: (config: HomeConfig): string[] => [config.weather, config.doorbell].flatMap((item) => (item ? [item.id] : [])),
};

const TICK_MS = 30_000;
const READ_MS = 300_000;
const RETRY_MS = 60_000;
/** How long a press stays on the home screen, and the oldest one worth showing. */
export const FRESH_MS = 60_000;
/** Days of plans to read, counting today. */
const DAYS = 14;
const ROWS = 3;

// Weather

export const lightChoices = {
  auto: { label: 'Follow sun', glyph: Clock3 },
  morning: { label: 'Morning', glyph: Sunrise },
  day: { label: 'Day', glyph: Sun },
  evening: { label: 'Evening', glyph: Sunset },
  night: { label: 'Night', glyph: Moon },
};
export interface EnvironmentControls {
  weather(value: WeatherChoice): void;
  time(value: TimeChoice): void;
  selected(): TimeChoice;
  automatic(): Period;
}
const skies = new Map<string, [Icon, string]>([
  ['sunny', [Sun, 'Clear']],
  ['clear-night', [Moon, 'Clear']],
  ['partlycloudy', [CloudSun, 'Cloud']],
  ['cloudy', [Cloud, 'Cloud']],
  ['fog', [CloudFog, 'Cloud']],
  ['lightning', [CloudLightning, 'Cloud']],
  ['rainy', [CloudRain, 'Rain']],
  ['pouring', [CloudRain, 'Rain']],
  ['lightning-rainy', [CloudLightning, 'Rain']],
  ['snowy', [CloudSnow, 'Snow']],
  ['snowy-rainy', [CloudSnow, 'Snow']],
  ['hail', [CloudHail, 'Weather']],
  ['windy', [Wind, 'Wind']],
  ['windy-variant', [Wind, 'Wind']],
]);

export interface Conditions {
  icon: Icon;
  word: string;
  temperature: string;
  humidity: string;
  wind: string;
}

/** Undefined when there is no current reading. A missing figure is an empty string, not a guess. */
export function conditions(reported: HassEntity | undefined): Conditions | undefined {
  if (!isReachable(reported)) return undefined;
  const [glyph, word] = skies.get(reported.state) ?? [Cloud, 'Weather'];
  const degrees = numberAttr(reported, 'temperature');
  const humidity = numberAttr(reported, 'humidity');
  const wind = numberAttr(reported, 'wind_speed');
  return {
    icon: glyph,
    word,
    temperature: degrees === undefined ? '' : `${Math.round(degrees)}°`,
    humidity: humidity === undefined ? '' : percent(humidity),
    wind: wind === undefined ? '' : [Math.round(wind), textAttr(reported, 'wind_speed_unit')].filter((part) => part !== undefined).join(' '),
  };
}

// Doorbell

/**
 * Follows one doorbell. Event entities and timestamp sensors say when they were pressed, so an old press is
 * never shown as new. A binary sensor does not, so only a change from off to on seen here counts.
 */
export function doorbell(now: () => number = Date.now) {
  let seen: string | undefined;
  let live = false;
  let latest = 0;
  let at = 0;
  return {
    /** Pass undefined while offline. */
    read(reported: HassEntity | undefined): void {
      live = isReachable(reported);
      const before = seen;
      seen = isReachable(reported) ? reported.state : undefined;
      if (!isReachable(reported) || seen === undefined || seen === before) return;
      if (seen === 'on') {
        if (before === 'off') at = now();
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}T/.test(seen) || /motion/i.test(textAttr(reported, 'event_type') ?? '')) return;
      const time = Date.parse(seen);
      // Allows for a clock that runs a little behind the server.
      if (!(time > latest) || Math.abs(now() - time) >= FRESH_MS) return;
      latest = time;
      at = Math.min(time, now());
    },
    /** When the bell was pressed, or 0 when there is nothing to show. */
    pressed: (): number => (live && at && now() - at < FRESH_MS ? at : 0),
    dismiss(): void {
      at = 0;
    },
  };
}

// Calendar

const minute = (time: string): string => time.slice(0, 5);
const clockOf = (date: Date): string =>
  [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':');

function finished(event: FamilyEvent, day: string, time: string): boolean {
  if (event.endDay !== day) return event.endDay < day;
  if (!event.time) return false;
  // An end of 00:00 is the midnight that closes the day.
  if (event.endTime) return minute(event.endTime) !== '00:00' && minute(event.endTime) <= time;
  return event.day < day || minute(event.time) <= time;
}

/** An event called "Dinner: Tacos" is a meal. "Dinner with friends" is a plan like any other. */
const mealOf = (event: FamilyEvent): string | undefined => event.calendar === 'dinners' ? event.title : /^dinner\s*[:–—-]\s*(\S.*)$/i.exec(event.title.trim())?.[1];

export interface Agenda {
  dinner?: string;
  /** Whether any plan is on today and not over yet. */
  today: boolean;
  plans: FamilyEvent[];
}

/** What is still to come at `now`, soonest first. Meals on other days stay in the calendar. */
export function agenda(events: readonly FamilyEvent[], now = new Date()): Agenda {
  const day = localDay(now);
  const time = clockOf(now);
  const order = (event: FamilyEvent): string => (event.day < day ? day : event.day + (event.time ?? ''));
  const left = events
    .filter((event) => !finished(event, day, time))
    .sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
  const plans = left.filter((event) => mealOf(event) === undefined);
  const dinner = left.filter((event) => event.day <= day).map(mealOf).find((meal) => meal !== undefined);
  return { ...(dinner ? { dinner } : {}), today: plans.some((event) => event.day <= day), plans: plans.slice(0, ROWS) };
}

export type FeedStatus = 'loading' | 'ready' | 'failed' | 'unavailable';

/** Keeps only the newest read, and drops everything as soon as the calendar cannot be read. */
export function calendarFeed(family: Family, changed: () => void, now: () => Date = () => new Date()) {
  let closed = false;
  let turn = 0;
  let day = '';
  let readAt = 0;
  let status: FeedStatus = 'loading';
  let events: FamilyEvent[] | null = null;

  function lose(): void {
    if (status === 'unavailable') return;
    turn++;
    day = '';
    events = null;
    status = 'unavailable';
    changed();
  }

  async function load(): Promise<void> {
    if (closed) return;
    const mine = ++turn;
    day = localDay(now());
    readAt = now().getTime();
    if (!events) status = 'loading';
    changed();
    let next: FamilyEvent[] | null = null;
    try {
      const end = shiftDay(day, DAYS - 1);
      const other = family.calendars.filter(key => key !== 'calendar' && family.available(key));
      const [primary, ...more] = await Promise.all([
        family.events(day, end), ...other.map(key => family.events(day, end, key).catch(() => [])),
      ]);
      next = [...primary, ...more.flat()].filter(event => family.available(event.calendar ?? 'calendar'));
    } catch {
      // Reported as `failed` below. The error itself can quote private titles.
    }
    if (closed || mine !== turn) return;
    if (!family.available('calendar')) return lose();
    // A failed refresh may mean the viewer has lost access, so the old plans go too.
    events = next;
    status = next ? 'ready' : 'failed';
    changed();
  }

  return {
    status: (): FeedStatus => status,
    events: (): readonly FamilyEvent[] => events ?? [],
    load,
    /** Reads again when that is due. `back` means the cards have just come back into view. */
    check(awake: boolean, back = false): void {
      if (closed) return;
      if (!family.available('calendar')) return lose();
      if (status === 'unavailable') {
        status = 'loading';
        changed();
      }
      const age = Math.abs(now().getTime() - readAt);
      const due = back || day !== localDay(now()) || age >= (status === 'failed' ? RETRY_MS : READ_MS);
      if (awake && due) void load();
    },
    dispose(): void {
      closed = true;
      turn++;
      events = null;
    },
  };
}

// Days are formatted at noon UTC, so no time zone can move one to the day before.
const dayFormat = new Intl.DateTimeFormat(familyLocale, { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
const clockFormat = new Intl.DateTimeFormat(familyLocale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
const clock = (time: string): string => {
  const [hours = 0, minutes = 0] = time.split(':').map(Number);
  return clockFormat.format(Date.UTC(2000, 0, 1, hours, minutes));
};

function when(event: FamilyEvent, today: string): string {
  const name = event.day <= today ? 'Today' : dayFormat.format(new Date(`${event.day}T12:00:00Z`));
  if (!event.time) return `${name} · All day`;
  return event.day < today ? name : `${name} · ${clock(event.time)}`;
}

// Cards

interface Card {
  el: HTMLElement;
  sync(): void;
  dispose?(): void;
}

function weatherCard(item: Entity, source: Source, controls: EnvironmentControls): Card & { button: HTMLButtonElement; dialog: HTMLDialogElement } {
  const name = item.name ?? 'Weather';
  let shown: Icon | undefined;
  let mode: WeatherChoice = 'live';

  const glyph = h('span', { class: 'home-icon' });
  const degrees = h('strong', { class: 'home-degrees' });
  const word = h('span', { class: 'home-word' });
  const open = button(
    { class: 'home-card home-row', title: name, 'aria-haspopup': 'dialog', 'data-act': 'home-weather' },
    () => {
      if (!dialog.open) dialog.showModal();
    },
    glyph, degrees, word, icon(ChevronRight, 18),
  );

  const dialogGlyph = h('span', { class: 'home-icon' });
  const figure = h('span', { class: 'figure' });
  const dialogWord = h('span', { class: 'home-word' });
  const fact = (label: string) => {
    const value = h('dd', {});
    return { el: h('div', {}, h('dt', {}, label), value), value };
  };
  const humidity = fact('Humidity');
  const wind = fact('Wind');
  const facts = h('dl', { class: 'home-facts' }, humidity.el, wind.el);
  const preview = segmented<WeatherChoice>(
    'weather',
    'Weather',
    [
      { value: 'live', label: 'Live' },
      { value: 'clear', label: 'Clear' },
      { value: 'rain', label: 'Rain' },
      { value: 'snow', label: 'Snow' },
      { value: 'cloud', label: 'Cloud' },
    ],
    (value) => {
      mode = value;
      preview.set(mode);
      controls.weather(mode);
      dialog.close();
    },
  );
  preview.set(mode);
  const sun = h('small');
  const times = periods.map(period => {
    const { label, glyph } = lightChoices[period];
    return button({ class: 'button', 'data-period': period }, () => {
      controls.time(period);
      dialog.close();
    }, icon(glyph, 19), label, period === 'auto' && sun);
  });
  const dialog = h(
    'dialog',
    { class: 'room-dialog home-weather', 'aria-labelledby': 'home-weather-title' },
    h(
      'div',
      { class: 'room-dialog-body' },
      h(
        'header',
        { class: 'panel-head' },
        dialogGlyph,
        h('h2', { id: 'home-weather-title' }, 'Weather and lighting'),
        button({ class: 'icon-button', 'aria-label': 'Close', title: 'Close', 'data-act': 'close-weather' }, () => dialog.close(), icon(X)),
      ),
      h('div', { class: 'reading' }, figure, dialogWord),
      facts,
      h('section', { class: 'sky-options' }, h('h3', {}, 'Weather effects'), preview.el,
        h('p', {}, 'Live follows Home Assistant. Previews only change the house.')),
      h('section', { class: 'sky-options' }, h('h3', {}, 'Lighting'),
        h('div', { class: 'period-options' }, ...times)),
    ),
  );
  // Only a press that starts on the backdrop closes it, as in the room dialog.
  let pressed = false;
  dialog.addEventListener('pointerdown', (event) => {
    pressed = event.target === dialog;
  });
  dialog.addEventListener('click', (event) => {
    if (pressed && event.target === dialog) dialog.close();
    pressed = false;
  });

  return {
    el: h('div', { class: 'home-slot' }, open),
    dialog,
    button: open,
    sync() {
      const now = source.online() ? conditions(source.state(item.id)) : undefined;
      const next = now?.icon ?? Cloud;
      if (next !== shown) {
        shown = next;
        glyph.replaceChildren(icon(next));
        dialogGlyph.replaceChildren(icon(next, 24));
      }
      const label = now?.word ?? 'Unavailable';
      text(degrees, now?.temperature ?? '');
      text(word, label);
      open.setAttribute('aria-label', [name, now?.temperature, label].filter(Boolean).join(', '));
      // Previews still work without a reading.
      text(sun, lightChoices[controls.automatic()].label);
      for (const el of times) el.setAttribute('aria-pressed', String(controls.selected() === el.dataset.period));
      text(figure, now?.temperature || label);
      figure.toggleAttribute('data-word', !now?.temperature);
      text(dialogWord, now?.temperature ? label : '');
      text(humidity.value, now?.humidity ?? '');
      text(wind.value, now?.wind ?? '');
      humidity.el.hidden = !now?.humidity;
      wind.el.hidden = !now?.wind;
      facts.hidden = humidity.el.hidden && wind.el.hidden;
    },
    dispose() {
      if (dialog.open) dialog.close();

    },
  };
}

function bellCard(item: Entity, source: Source, view: () => void, focusNext: () => void): Card & { left(): number } {
  const bell = doorbell();
  const time = h('span', { class: 'home-small' });
  const dismiss = (): void => {
    bell.dismiss();
    sync();
  };
  const el = h(
    'div',
    { class: 'home-card home-bell', role: 'alert', hidden: true },
    h('span', { class: 'home-icon' }, icon(BellRing)),
    h('span', { class: 'home-text' }, h('strong', {}, item.name ?? 'Doorbell'), time),
    button({ class: 'icon-button', 'aria-label': 'Dismiss', title: 'Dismiss', 'data-act': 'home-dismiss' }, dismiss, icon(X)),
    button(
      { class: 'button primary', 'data-act': 'home-camera' },
      () => {
        dismiss();
        view();
      },
      icon(Video, 18),
      'View camera',
    ),
  );

  function sync(): void {
    bell.read(source.online() ? source.state(item.id) : undefined);
    const at = bell.pressed();
    if (at) text(time, clock(clockOf(new Date(at))));
    if (el.hidden === !at) return;
    const focused = !at && el.matches(':focus-within');
    el.hidden = !at;
    if (focused) focusNext();
  }
  return {
    el,
    sync,
    left() {
      const at = bell.pressed();
      return at ? at + FRESH_MS - Date.now() : TICK_MS;
    },
  };
}

function agendaCards(family: Family, open: () => void) {
  const localNow = () => new Date(family.now());
  const feed = calendarFeed(family, paint, localNow);
  let painted = '';

  const title = button(
    { class: 'home-title', title: 'Calendar', 'data-act': 'home-calendar' },
    open,
    icon(CalendarDays, 18),
    h('span', {}, 'Coming up'),
  );
  const note = h('p', { class: 'home-note', role: 'status' });
  const again = button({ class: 'button', 'data-act': 'home-retry', hidden: true }, () => {
    title.focus({ preventScroll: true });
    void feed.load();
  }, 'Try again');
  const list = h('ul', { class: 'home-plans' });
  const el = h('div', { class: 'home-card home-agenda' }, h('h2', {}, title), note, again, list);
  const meal = h('span', { class: 'home-small' });
  const dinner = button(
    { class: 'home-card home-row', hidden: true, 'data-act': 'home-dinner' },
    open,
    h('span', { class: 'home-icon' }, icon(Utensils)),
    h('span', { class: 'home-text' }, h('strong', {}, 'Dinner'), meal),
    icon(ChevronRight, 18),
  );

  function paint(): void {
    const status = feed.status();
    const now = localNow();
    const next = agenda(feed.events().filter(event => family.available(event.calendar ?? 'calendar')), now);
    const today = localDay(now);
    const rows = next.plans.map((event) => [event.title || 'Untitled event', when(event, today)] as const);
    const key = JSON.stringify(rows);
    if (key !== painted) {
      painted = key;
      list.replaceChildren(...rows.map(([name, time]) =>
        h('li', { class: 'home-text' }, h('strong', {}, name), h('span', { class: 'home-small' }, time))));
    }
    list.hidden = rows.length === 0;
    text(note, status === 'loading' ? 'Loading…'
      : status !== 'ready' ? 'Unavailable'
        : next.today || next.dinner ? '' : 'No plans today');
    again.hidden = status !== 'failed';
    text(meal, next.dinner ?? '');
    if (!next.dinner && dinner.matches(':focus')) title.focus({ preventScroll: true });
    dinner.hidden = !next.dinner;
  }

  return { nodes: [el, dinner], feed, paint, title };
}

/** The cards above the lights. `show` opens a panel, and `weather` previews a sky on the stage. */
export function homeCards(
  config: HomeConfig,
  source: Source,
  family: Family | undefined,
  show: (id: 'family' | 'cameras') => void,
  controls: EnvironmentControls,
): View & { weatherDialog?: HTMLDialogElement } {
  const sky = config.weather && weatherCard(config.weather, source, controls);
  const plans = config.upcoming && family?.tabs.includes('calendar') ? agendaCards(family, () => show('family')) : undefined;
  const bell = config.doorbell && bellCard(config.doorbell, source, () => show('cameras'), () => {
    const next = sky && !sky.button.disabled ? sky.button : plans?.title;
    next?.focus({ preventScroll: true });
  });
  if (!sky && !plans && !bell) return { nodes: [], sync() {} };

  const strip = (sky || plans) && h('div', { class: 'home-strip' }, sky?.el, ...(plans?.nodes ?? []));
  const root = h('div', { class: 'dashboard-home' }, bell?.el, strip);
  let disposed = false;
  let inView = true;
  let timer = 0;

  /** Runs on every report, and by itself often enough to follow the clock past midnight. */
  function update(back = false): void {
    if (disposed) return;
    window.clearTimeout(timer);
    sky?.sync();
    bell?.sync();
    plans?.feed.check(inView && !document.hidden, back);
    plans?.paint();
    if (!document.hidden) timer = window.setTimeout(() => update(), Math.min(TICK_MS, Math.max(50, bell?.left() ?? TICK_MS)));
  }
  const onVisibility = (): void => update(!document.hidden);
  document.addEventListener('visibilitychange', onVisibility);
  // An open panel hides these cards. An event may have been added there, so read again on the way back.
  const observer = new ResizeObserver((entries) => {
    const next = (entries.at(-1)?.contentRect.height ?? 0) > 0;
    if (next === inView) return;
    inView = next;
    if (next) update(true);
  });
  observer.observe(root);
  update();

  return {
    nodes: [root],
    weatherDialog: sky?.dialog,
    sync: () => update(),
    dispose() {
      disposed = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      observer.disconnect();
      plans?.feed.dispose();
      sky?.dispose?.();
    },
  };
}
