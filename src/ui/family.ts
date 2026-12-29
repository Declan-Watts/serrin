import { Check, ChevronLeft, ChevronRight, ListTodo, Pencil, Plus, RefreshCw, ShoppingCart } from 'lucide';
import { dinnerPlanner } from '../dashboard/calendar';
import {
  calendarOf, familyLocale as locale, sameEvent, shiftDay,
  type Family, type FamilyCalendar, type FamilyEvent, type FamilyItem, type FamilyList, type FamilyTab,
} from '../family';
import { button, h, icon, segmented, text, type Choice } from './dom';
import type { View } from './panels';

const tabs: Choice<FamilyTab>[] = [
  { value: 'calendar', label: 'Calendar' },
  { value: 'todo', label: 'To-do' },
  { value: 'shopping', label: 'Shopping' },
  { value: 'chores', label: 'Chores' },
];
const lists: Record<FamilyList, { title: string; add: string }> = {
  todo: { title: 'To-do list', add: 'Add a task' },
  shopping: { title: 'Shopping list', add: 'Add an item' },
  chores: { title: 'Chores', add: 'Add a chore' },
};
const LOAD_FAILED = 'Couldn’t load this view.';
const SAVE_FAILED = 'Couldn’t save that change.';

// Days are formatted at noon UTC, so no time zone can move one to the day before.
const dayFormat = (options: Intl.DateTimeFormatOptions): ((day: string) => string) => {
  const format = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
  return (day) => format.format(new Date(day + 'T12:00:00Z'));
};
const monthName = dayFormat({ month: 'long', year: 'numeric' });
const dayName = dayFormat({ weekday: 'short', day: 'numeric', month: 'long' });
const fullDay = dayFormat({ weekday: 'long', day: 'numeric', month: 'long' });
const weekday = dayFormat({ weekday: 'short' });
const shortDay = dayFormat({ weekday: 'short', day: 'numeric' });
const clockFormat = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
const clock = (time: string): string => {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return clockFormat.format(Date.UTC(2000, 0, 1, hour, minute));
};

/** The first day of the month `by` months away. */
const monthOf = (day: string, by = 0): string =>
  new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 10);
/** The Monday on or before a day. */
const weekOf = (day: string): string => shiftDay(day, -((new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7));

interface Pane {
  el: HTMLElement;
  load(): Promise<boolean>;
  sync(): void;
  /** Reads again without clearing what is on show. */
  refresh(): void;
}

/** What is still waiting on a list. `open` is null until the list has been read. */
interface Waiting {
  open: FamilyItem[] | null;
  failed: boolean;
}

/** What the calendar shows from, and tells, the lists beside it. */
interface Beside {
  nodes: HTMLElement[];
  refresh(): void;
  shopped(): void;
}

/** Keeps only the newest read. Older ones, and any that finish after the panel closes, are dropped. */
function reader<T>(read: () => Promise<T>, changed: () => void, live: () => boolean) {
  let turn = 0;
  const state = {
    data: null as T | null,
    loading: false,
    failed: false,
    /** Resolves true when this read succeeded and is the one on show. */
    async load(): Promise<boolean> {
      const mine = ++turn;
      state.loading = true;
      state.failed = false;
      changed();
      let data: T | null = null;
      let failed = false;
      try {
        data = await read();
      } catch {
        failed = true;
      }
      if (!live() || mine !== turn) return false;
      // A failed refresh may mean the viewer has lost access to this source.
      state.data = data;
      state.failed = failed;
      state.loading = false;
      changed();
      return !failed;
    },
  };
  return state;
}

function heading(title: string, refresh: () => void, ...actions: Node[]) {
  const sub = h('span', { class: 'family-sub' });
  const again = button(
    { class: 'icon-button family-refresh', 'aria-label': 'Refresh', title: 'Refresh', 'data-act': 'family-refresh' },
    refresh,
    icon(RefreshCw, 18),
  );
  const el = h(
    'header',
    { class: 'family-head' },
    h('div', { class: 'family-title' }, h('h3', {}, title), sub),
    ...actions,
    again,
  );
  return { el, sub, refresh: again };
}

/** Loading, empty and failed reads. The live region stays in place so each change is announced. */
function notice(retry: () => void) {
  const words = h('p', { role: 'status' });
  const again = button({ class: 'button', 'data-act': 'family-retry' }, retry, 'Try again');
  const el = h('div', { class: 'family-notice' }, words, again);
  return {
    el,
    set(read: { data: unknown; loading: boolean; failed: boolean }, empty: string, fault = LOAD_FAILED) {
      const waiting = read.loading && read.data === null;
      text(words, waiting ? 'Loading…' : read.failed ? fault : empty);
      again.hidden = !read.failed;
      el.toggleAttribute('data-waiting', waiting);
      el.toggleAttribute('data-empty', !words.textContent);
    },
  };
}

function alertLine(attrs: Record<string, string> = {}) {
  const el = h('p', { class: 'family-error', role: 'alert', hidden: true, ...attrs });
  return {
    el,
    set(message: string) {
      text(el, message);
      el.hidden = !message;
    },
  };
}

/** A small number. It stays away at zero, and `label` says what it counts to a screen reader. */
function counter(label = '') {
  const number = h('span');
  const el = h('span', { class: 'family-count', hidden: true }, label && h('span', { class: 'family-unseen' }, ` ${label} `), number);
  return {
    el,
    set(count: number) {
      el.hidden = count === 0;
      text(number, count > 99 ? '99+' : String(count));
    },
  };
}

/** Shopping is a list, but not a list of tasks. */
const isTasks = (key: FamilyList): boolean => key !== 'shopping';
const TASKS_SHOWN = 5;

/** The open tasks of one list, beside the calendar. It only reads. Tasks are ticked off on their own list. */
function taskCard(key: FamilyList, open: () => void) {
  const { title } = lists[key];
  const shopping = key === 'shopping';
  const count = counter(shopping ? 'Items to buy' : 'Open tasks');
  const action = shopping ? 'All items' : 'All tasks';
  const status = h('p', { class: 'family-detail' }, 'Loading…');
  const list = h('ul', { class: 'family-tasks', hidden: true });
  const el = h(
    'section',
    { class: 'family-more', 'aria-label': title, 'data-family-tasks': key },
    h(
      'div',
      { class: 'family-day-head' },
      icon(shopping ? ShoppingCart : ListTodo, 18),
      h('h4', {}, title, count.el),
      button({ class: 'button', 'aria-label': `${action}, ${title}`, 'data-act': 'family-all-tasks' }, open, action),
    ),
    status,
    list,
  );
  return {
    el,
    set({ open: items, failed }: Waiting) {
      // A list being read again keeps its last tasks until the answer arrives.
      if (!items && !failed) return;
      count.set(items?.length ?? 0);
      text(status, failed ? 'Unavailable' : items?.length ? '' : shopping ? 'Nothing to buy' : 'No open tasks');
      list.replaceChildren(...(items ?? []).slice(0, TASKS_SHOWN).map((item) =>
        h('li', {}, button({ class: 'family-task-link', 'data-act': 'family-open-task' }, open,
          h('span', { class: 'family-item-text' }, h('span', { class: 'family-event-title' }, item.title),
            h('span', { class: 'family-detail' }, item.detail)), icon(ChevronRight, 16)))));
      list.hidden = !items?.length;
    },
  };
}

function listPane(source: Family, key: FamilyList, live: () => boolean, changed: (waiting: Waiting) => void): Pane {
  const copy = lists[key];
  const rows = new Map<string, { li: HTMLElement; box: HTMLButtonElement; title: HTMLElement; detail: HTMLElement }>();
  const pending = new Map<string, boolean>();
  let showDone = false;
  let adding = false;
  let painted = '';

  const read = reader<FamilyItem[]>(() => source.items(key), paint, live);
  const reload = (): void => {
    error.set('');
    void read.load();
  };
  const head = heading(copy.title, reload);
  const status = notice(() => {
    reload();
    head.refresh.focus({ preventScroll: true });
  });
  const error = alertLine();
  const input = h('input', {
    class: 'family-input',
    type: 'text',
    placeholder: copy.add,
    'aria-label': copy.add,
    maxlength: 255,
    autocomplete: 'off',
    enterkeyhint: 'done',
    'data-family-input': key,
  });
  const plus = h(
    'button',
    { class: 'button primary family-plus', type: 'submit', 'aria-label': 'Add', title: 'Add', 'data-act': 'family-add' },
    icon(Plus),
  );
  const form = h('form', { class: 'family-add' }, input, plus);
  const openCount = counter();
  const openHead = h('div', { class: 'family-group', hidden: true }, h('h4', {}, 'Open tasks', openCount.el));
  const list = h('ul', { class: 'family-items', 'data-family-items': 'open' });
  const doneId = `family-completed-${key}`;
  const doneCount = counter();
  const doneWord = h('span');
  const doneToggle = button(
    { class: 'button family-completed', 'aria-controls': doneId, 'data-act': 'family-completed', hidden: true },
    () => {
      showDone = !showDone;
      paint();
    },
    doneWord,
    doneCount.el,
  );
  const doneList = h('ul', { class: 'family-items', id: doneId, 'aria-label': 'Completed', 'data-family-items': 'completed', hidden: true });
  const el = h(
    'section',
    { class: 'family-pane', 'aria-label': copy.title, 'data-family-view': key },
    head.el,
    form,
    error.el,
    status.el,
    openHead,
    list,
    doneToggle,
    doneList,
  );

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    input.focus({ preventScroll: true });
    void add();
  });
  // The first Escape clears a draft. With nothing typed it closes the panel as usual.
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing || !input.value) return;
    event.preventDefault();
    input.value = '';
  });

  async function add(): Promise<void> {
    const title = input.value.trim();
    if (!title || adding || !source.canAdd(key) || read.failed) return;
    adding = true;
    error.set('');
    paint();
    let saved = true;
    try {
      await source.addItem(key, title);
    } catch {
      saved = false;
    }
    if (!saved && (!live() || el.hidden)) source.notifyFailure?.();
    if (!live()) return;
    adding = false;
    // Leaves anything typed while this was saving.
    if (saved && input.value.trim() === title) input.value = '';
    if (!saved) error.set(SAVE_FAILED);
    void read.load();
  }

  async function check(id: string): Promise<void> {
    const item = read.data?.find((entry) => entry.id === id);
    if (!item || item.readOnly || pending.has(id) || !source.canCheck(key)) return;
    const done = !item.done;
    pending.set(id, done);
    error.set('');
    paint();
    let saved = true;
    try {
      await source.check(key, id, done);
    } catch {
      saved = false;
    }
    if (!saved && (!live() || el.hidden)) source.notifyFailure?.();
    if (!live()) return;
    pending.delete(id);
    if (saved) read.data = read.data?.map((entry) => (entry.id === id ? { ...entry, done } : entry)) ?? null;
    else error.set(SAVE_FAILED);
    // A read that began before this write finished may hold the old value. A failed write may still have landed.
    if (!saved || read.loading) void read.load();
    else paint();
  }

  function row(id: string) {
    const title = h('span', { class: 'family-item-title' });
    const detail = h('span', { class: 'family-detail' });
    const box = button(
      { class: 'family-item', role: 'checkbox', 'aria-checked': 'false', 'data-family-item': id },
      () => void check(id),
      h('span', { class: 'family-check' }, icon(Check, 16)),
      h('span', { class: 'family-item-text' }, title, detail),
    );
    return { li: h('li', {}, box), box, title, detail };
  }

  function permissions(): string {
    return `${source.canAdd(key)} ${source.canCheck(key)}`;
  }

  function paint(): void {
    painted = permissions();
    const canAdd = source.canAdd(key);
    const canCheck = source.canCheck(key);
    const items = read.data ?? [];
    const isDone = (item: FamilyItem): boolean => pending.get(item.id) ?? item.done;
    const focused = [...rows].find(([, { box }]) => box.matches(':focus'));

    const ids = new Set(items.map((item) => item.id));
    for (const [id, { li }] of rows) {
      if (ids.has(id)) continue;
      li.remove();
      rows.delete(id);
    }
    for (const item of items) {
      const entry = rows.get(item.id) ?? row(item.id);
      rows.set(item.id, entry);
      text(entry.title, item.title);
      text(entry.detail, item.detail ?? '');
      entry.box.setAttribute('aria-checked', String(isDone(item)));
      entry.box.disabled = !canCheck || !!item.readOnly;
    }
    const under = (completed: boolean): FamilyItem[] => items.filter((item) => isDone(item) === completed);
    const [opened, completed] = [under(false), under(true)];
    for (const [parent, group] of [[doneList, completed], [list, opened]] as const) {
      group.forEach((item, index) => {
        const li = rows.get(item.id)?.li;
        // Rows already in place are left alone.
        if (li && parent.children[index] !== li) parent.insertBefore(li, parent.children[index] ?? null);
      });
    }
    list.hidden = opened.length === 0;
    doneToggle.hidden = completed.length === 0;
    doneList.hidden = !showDone || completed.length === 0;
    text(doneWord, showDone ? 'Hide completed' : 'Show completed');
    doneCount.set(completed.length);
    if (focused && !focused[1].box.matches(':focus')) {
      const [id, { box }] = focused;
      const folded = !showDone && completed.some(item => item.id === id);
      (folded ? doneToggle : rows.has(id) ? box : head.refresh).focus({ preventScroll: true });
    }

    const waiting = opened;
    openHead.hidden = !isTasks(key) || opened.length === 0;
    openCount.set(waiting.length);
    const progress = items.length ? `${items.filter(isDone).length} of ${items.length} done` : '';
    text(head.sub, [progress, !read.failed && !canAdd && !canCheck && 'Read only'].filter(Boolean).join(' · '));
    form.hidden = !canAdd || read.failed;
    plus.setAttribute('aria-disabled', String(adding));
    head.refresh.setAttribute('aria-busy', String(read.loading));
    status.set(read, !items.length ? 'Nothing on this list yet' : opened.length ? '' : isTasks(key) ? 'No open tasks' : 'All items bought');
    changed({ open: read.data && waiting, failed: read.failed });
  }

  return {
    el,
    load() {
      read.data = null;
      return read.load();
    },
    sync() {
      if (painted !== permissions()) paint();
    },
    refresh: reload,
  };
}

/** What the time column says about an event on one of its days. */
function when(event: FamilyEvent, day: string): [string, string] {
  if (!event.time || (event.day < day && event.endDay > day)) return ['All day', ''];
  if (event.day < day) return event.endTime ? ['Ends', clock(event.endTime)] : ['All day', ''];
  const ends = event.endDay === day && event.endTime && event.endTime !== event.time;
  return [clock(event.time), ends && event.endTime ? clock(event.endTime) : ''];
}

interface Plans {
  events: FamilyEvent[];
  /** Calendars that could not be read. The others still show. */
  failed: FamilyCalendar[];
}
type Span = readonly [first: string, last: string];

const MIDNIGHT = '00:00';
const SOON_DAYS = 14;

const isOn = (event: FamilyEvent, day: string): boolean => event.day <= day && event.endDay >= day;

/** The days on show and the coming fortnight, joined when they touch. */
function spansOf(shown: Span, today: string): Span[] {
  const soon: Span = [today, shiftDay(today, SOON_DAYS - 1)];
  if (soon[0] > shiftDay(shown[1], 1) || soon[1] < shiftDay(shown[0], -1)) return [shown, soon];
  return [[shown[0] < soon[0] ? shown[0] : soon[0], shown[1] > soon[1] ? shown[1] : soon[1]]];
}

/** Replaces rows without dropping keyboard focus. */
function refill(list: HTMLElement, rows: HTMLElement[], fallback: HTMLElement): void {
  const held = list.querySelector<HTMLElement>(':focus');
  list.replaceChildren(...rows);
  list.hidden = rows.length === 0;
  if (!held) return;
  const next = [...list.querySelectorAll<HTMLElement>('[data-key]')].find((row) => row.dataset.key === held.dataset.key);
  (next ?? fallback).focus({ preventScroll: true });
}

function calendarPane(source: Family, live: () => boolean, beside: Beside): Pane {
  const today = (): string => source.now().slice(0, 10);
  const plannable = source.calendars.filter((calendar) => calendar !== 'dinners');
  const hasDinners = source.calendars.includes('dinners');
  let selected = today();
  let month = false;
  /** The event just saved, highlighted until another day is picked. */
  let added: FamilyEvent | null = null;
  let editing: FamilyEvent | null = null;
  let session = 0;
  let saving = false;
  let painted = '';
  let reachable = '';

  const spanOf = (day: string): Span => {
    const first = month ? monthOf(day) : weekOf(day);
    return [first, month ? shiftDay(monthOf(day, 1), -1) : shiftDay(first, 6)];
  };
  const read = reader<Plans>(
    async () => {
      const shown = spanOf(selected);
      const [near, far] = spansOf(shown, today());
      const failed: FamilyCalendar[] = [];
      const found = await Promise.all(source.calendars.map(async (calendar) => {
        try {
          if (calendar === 'dinners') return await source.events(...shown, calendar);
          const [first, second] = await Promise.all([
            source.events(...near, calendar), far ? source.events(...far, calendar) : [],
          ]);
          // A long event can touch both spans.
          return [...first, ...second.filter((event) => event.day > near[1] || event.endDay < near[0])];
        } catch {
          failed.push(calendar);
          return [];
        }
      }));
      if (failed.length === source.calendars.length) throw new Error(LOAD_FAILED);
      return { events: found.flat(), failed };
    },
    paint,
    live,
  );
  const reload = (): void => {
    error.set('');
    void read.load();
  };
  const isBroken = (calendar: FamilyCalendar): boolean => read.failed || !!read.data?.failed.includes(calendar);
  const writable = (): FamilyCalendar[] =>
    plannable.filter((calendar) => source.canAdd(calendar) && !isBroken(calendar));
  const nameOf = (calendar: FamilyCalendar): string =>
    source.name(calendar) ?? (calendar === 'extra' ? 'Additional calendar' : 'Family calendar');
  const keyOf = (event: FamilyEvent): string => JSON.stringify([calendarOf(event), event.id, event.day, event.time, event.title]);

  const step = (id: string, glyph: typeof ChevronLeft, by: number): HTMLButtonElement =>
    button({ class: 'icon-button', 'data-act': id },
      () => pick(month ? monthOf(selected, by) : shiftDay(selected, by * 7)), icon(glyph));
  const previous = step('family-previous', ChevronLeft, -1);
  const next = step('family-next', ChevronRight, 1);
  const refreshAll = (): void => {
    reload();
    beside.refresh();
  };
  const head = heading('Family calendar', refreshAll, previous, next);
  const retryRead = (): void => {
    refreshAll();
    head.refresh.focus({ preventScroll: true });
  };
  const status = notice(retryRead);
  const partial = notice(retryRead);
  const error = alertLine();
  const range = segmented<'week' | 'month'>(
    'family-range', 'Calendar', [{ value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }],
    (value) => {
      if (month === (value === 'month')) return;
      month = value === 'month';
      read.data = null;
      void read.load();
    },
  );
  const todayButton = button({ class: 'button', 'data-act': 'family-today' }, () => pick(today()), 'Today');
  const names = h(
    'div', { class: 'family-week family-weekdays', 'aria-hidden': 'true' },
    ...Array.from({ length: 7 }, (_, index) => h('span', { class: 'family-weekday' }, weekday(shiftDay('2024-01-01', index)))),
  );
  const days = Array.from({ length: 31 }, (_, index) => {
    const name = h('span', { class: 'family-weekday' });
    const number = h('span', { class: 'family-date' });
    const dots = h('span', { class: 'family-dots' });
    const chips = h('span', { class: 'family-chips' });
    const el = button({ class: 'family-day' }, () => pick(shiftDay(spanOf(selected)[0], index)), name, number, dots, chips);
    return { el, name, number, dots, chips };
  });
  const grid = h('div', { class: 'family-week' }, ...days.map((day) => day.el));
  const dayTitle = h('h4', {});
  const open = button(
    { class: 'button primary family-open', title: 'Add event', 'data-act': 'family-add-event' },
    () => edit(null),
    icon(Plus, 18),
    h('span', { class: 'family-word' }, 'Add event'),
  );
  const agenda = h('ul', { class: 'family-agenda family-events' });
  let change: { before: FamilyEvent; after: FamilyEvent } | undefined;
  const remember = (before: FamilyEvent | undefined | null, after: FamilyEvent) => {
    change = before?.id ? { before, after: { ...after, id: before.id } } : undefined;
  };
  const undo = button({ class: 'button', 'data-act': 'family-undo', hidden: true }, async () => {
    const prior = change;
    if (!prior || undo.disabled) return;
    undo.disabled = true;
    try {
      // updateEvent re-reads the current version and refuses conflicting edits.
      await source.updateEvent(prior.after, prior.before);
      if (prior === change) change = undefined;
      if (live()) reload();
    } catch {
      if (live()) error.set('Couldn’t undo the change. Refresh the calendar and check the event.');
    } finally { undo.disabled = false; }
  }, 'Undo change');
  const share = button({ class: 'button', 'data-act': 'family-share', hidden: true }, async () => {
    if (!source.available('dinners') || !read.data || isBroken('dinners')) return;
    const start = month ? selected : weekOf(selected);
    const lines = Array.from({ length: month ? 1 : 7 }, (_, i) => shiftDay(start, i))
      .map(day => shortDay(day) + ' · ' + (dinnerOn(day)?.title || 'No dinner planned'));
    const text = lines.join('\n');
    try {
      if (navigator.share) await navigator.share({ title: 'Dinners', text });
      else await navigator.clipboard.writeText(text);
    } catch (failure) {
      if (live() && !(failure instanceof DOMException && failure.name === 'AbortError')) error.set('Couldn’t share dinners.');
    }
  }, typeof navigator !== 'undefined' && typeof navigator.share === 'function' ? 'Share dinners' : 'Copy dinners');
  const dinnerStatus = notice(retryRead);
  const dinnerList = h('ul', { class: 'family-agenda' });
  const dinnerSub = h('span', { class: 'family-sub' });
  const dinners = h(
    'section', { class: 'family-more', 'aria-label': 'Dinners', hidden: true },
    h('div', { class: 'family-title' }, h('h4', {}, 'Dinners'), dinnerSub), dinnerStatus.el, dinnerList, share,
  );
  const soonList = h('ul', { class: 'family-agenda' });
  const soon = h('section', { class: 'family-more', 'aria-label': 'Coming up', hidden: true }, h('h4', {}, 'Coming up'), soonList);
  const browse = h(
    'div',
    { class: 'family-part' },
    head.el, undo,
    h(
      'div',
      { class: 'family-columns' },
      h(
        'div',
        { class: 'family-part' },
        h('div', { class: 'family-range' }, range.el, todayButton),
        names,
        grid,
        h('div', { class: 'family-day-head' }, dayTitle, open),
        error.el,
        status.el,
        partial.el,
        agenda,
      ),
      h('div', { class: 'family-part' }, ...beside.nodes, soon, dinners),
    ),
  );

  // Editor
  const control = (type: string, name: string, attrs: Record<string, string | number> = {}): HTMLInputElement =>
    h('input', { class: 'family-input', type, required: true, 'data-family-field': name, ...attrs });
  const title = control('text', 'title', { maxlength: 255, autocomplete: 'off', enterkeyhint: 'done' });
  const to = h('select', { class: 'family-input', 'data-family-field': 'calendar' });
  const toField = h('label', { class: 'family-field' }, h('span', {}, 'Save to'), to);
  const date = control('date', 'date', { max: '9999-12-31', 'aria-label': 'Starts · Date' });
  const starts = control('time', 'start', { 'aria-label': 'Starts' });
  const until = control('date', 'end-date', {
    max: '9999-12-31', 'aria-label': 'Ends · Date', 'aria-describedby': 'family-editor-error',
  });
  const ends = control('time', 'end', { 'aria-label': 'Ends', 'aria-describedby': 'family-editor-error' });
  const allDay = h('input', { type: 'checkbox', 'data-family-field': 'all-day' });
  const moment = (label: string, ...inputs: HTMLInputElement[]): HTMLElement =>
    h('div', { class: 'family-field', role: 'group', 'aria-label': label }, h('span', {}, label), h('div', { class: 'family-times' }, ...inputs));
  const fault = alertLine({ id: 'family-editor-error' });
  const access = alertLine();
  const retry = button({ class: 'button' }, reload, 'Try again');
  const save = h('button', { class: 'button primary', type: 'submit', 'data-act': 'family-save' }, 'Save event');
  const formTitle = h('h3', {});
  const form = h(
    'form',
    { class: 'family-part family-editor', hidden: true },
    formTitle,
    h('label', { class: 'family-field family-name' }, h('span', {}, 'Event name'), title),
    h('label', { class: 'family-all-day' }, allDay, 'All day'),
    toField,
    moment('Starts', date, starts),
    moment('Ends', until, ends),
    fault.el,
    access.el,
    retry,
    h(
      'div',
      { class: 'family-actions' },
      button({ class: 'button', 'data-act': 'family-cancel' }, () => close(true), 'Cancel'),
      save,
    ),
  );
  const planner = dinnerPlanner(source, {
    live,
    cancel: closePlanner,
    saved(current, previous, next) {
      if (!live()) return;
      remember(previous, next);
      if (current) closePlanner();
      void read.load();
    },
    failed(current) {
      if (!live() || el.hidden) source.notifyFailure?.();
      if (!live()) return;
      if (!current) error.set(SAVE_FAILED);
      void read.load();
    },
    shopped: beside.shopped,
  });
  const el = h(
    'section',
    { class: 'family-pane', 'aria-label': 'Family calendar', 'data-family-view': 'calendar' },
    browse,
    form,
    planner.el,
  );

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit();
  });
  // Marked as handled, so the panel behind the editor stays open.
  form.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
    event.preventDefault();
    close(true);
  });
  const clearFault = (): void => {
    fault.set('');
    for (const input of [until, ends]) input.removeAttribute('aria-invalid');
  };
  const showTimes = (): void => {
    starts.hidden = ends.hidden = starts.disabled = ends.disabled = allDay.checked;
  };
  allDay.addEventListener('change', () => {
    clearFault();
    // An all-day event ends on its last day, not on the midnight after it.
    if (allDay.checked && ends.value === MIDNIGHT && until.value > date.value) until.value = shiftDay(until.value, -1);
    showTimes();
  });
  for (const input of [starts, until, ends]) input.addEventListener('input', clearFault);
  let lastDate = '';
  date.addEventListener('change', () => {
    clearFault();
    if (!date.value) return;
    if (until.value === lastDate || until.value < date.value) until.value = date.value;
    lastDate = date.value;
  });
  to.addEventListener('change', paint);

  function pick(day: string): void {
    added = null;
    go(day);
  }

  /** Reads again only when the week or month changes. */
  function go(day: string): void {
    const moved = spanOf(day)[0] !== spanOf(selected)[0];
    selected = day;
    if (moved) {
      read.data = null;
      void read.load();
    } else paint();
  }

  function edit(event: FamilyEvent | null): void {
    session++;
    editing = event;
    const label = event ? 'Edit event' : 'Add event';
    text(formTitle, label);
    form.setAttribute('aria-label', label);
    const hour = Math.min(Number(source.now().slice(11, 13)) + 1, 22);
    const from = event?.time ?? `${String(hour).padStart(2, '0')}:00`;
    title.value = event?.title ?? '';
    date.value = lastDate = event?.day ?? selected;
    starts.value = from;
    ends.value = event?.endTime ?? `${String(Math.min(Number(from.slice(0, 2)) + 1, 23)).padStart(2, '0')}:${from.slice(3, 5)}`;
    const last = event?.endDay ?? selected;
    // Midnight closes the last day, and the form shows it as the start of the next one.
    until.value = event?.endTime === MIDNIGHT ? shiftDay(last, 1) : last;
    allDay.checked = !!event && event.time === undefined;
    const choices = writable();
    to.replaceChildren(...choices.map((calendar) => h('option', { value: calendar }, nameOf(calendar))));
    toField.hidden = !!event || choices.length < 2;
    showTimes();
    clearFault();
    error.set('');
    browse.hidden = true;
    form.hidden = false;
    paint();
    title.focus();
  }

  /** The row for a plan, or whatever is closest to it. */
  function restore(key: string | undefined): void {
    const row = [...browse.querySelectorAll<HTMLElement>('button[data-key]:not(:disabled)')].find((entry) => entry.dataset.key === key);
    (row ?? (open.hidden ? head.refresh : open)).focus({ preventScroll: true });
  }

  function close(focus: boolean): void {
    const key = editing ? keyOf(editing) : undefined;
    session++;
    editing = null;
    form.hidden = true;
    browse.hidden = false;
    if (focus) restore(key);
  }

  function plan(day: string): void {
    error.set('');
    browse.hidden = true;
    planner.open(day, fullDay(day), dinnerOn(day));
  }

  function closePlanner(): void {
    planner.close();
    browse.hidden = false;
    restore(selected);
  }

  /** Anything without a start on this day comes first, then by start time. Dinners are kept apart. */
  function plansOn(day: string): FamilyEvent[] {
    const start = (event: FamilyEvent): string => (event.day === day && event.time) || '';
    return (read.data?.events ?? []).filter((event) => event.calendar !== 'dinners' && isOn(event, day))
      .sort((a, b) => start(a).localeCompare(start(b)) || a.title.localeCompare(b.title));
  }

  const dinnerOn = (day: string): FamilyEvent | undefined =>
    read.data?.events.find((event) => event.calendar === 'dinners' && isOn(event, day));
  const target = (): FamilyCalendar =>
    editing ? calendarOf(editing) : plannable.find((calendar) => calendar === to.value) ?? 'calendar';
  const allowed = (): boolean => (editing ? source.canEdit(target()) : source.canAdd(target()));

  async function submit(): Promise<void> {
    if (saving || isBroken(target()) || !allowed()) return;
    clearFault();
    const name = title.value.trim();
    if (!name) {
      // The browser's own required message covers a name made of spaces.
      title.value = '';
      form.reportValidity();
      return;
    }
    const timed = !allDay.checked;
    // An end of 00:00 is the midnight that closes the day.
    const midnight = ends.value === MIDNIGHT && starts.value > MIDNIGHT;
    const early = until.value < date.value;
    if (early || (timed && until.value === date.value && ends.value <= starts.value && !midnight)) {
      const wrong = early ? until : ends;
      fault.set('Choose an end time after the start.');
      wrong.setAttribute('aria-invalid', 'true');
      wrong.focus();
      return;
    }
    const calendar = target();
    const event: FamilyEvent = {
      ...(calendar === 'calendar' ? {} : { calendar }),
      title: name,
      day: date.value,
      endDay: timed && ends.value === MIDNIGHT && until.value > date.value ? shiftDay(until.value, -1) : until.value,
      ...(timed ? { time: starts.value, endTime: ends.value } : {}),
    };
    const before = editing;
    if (before && sameEvent(before, event)) {
      close(true);
      return;
    }
    const mine = session;
    saving = true;
    save.setAttribute('aria-disabled', 'true');
    let saved = true;
    try {
      await (before ? source.updateEvent(before, event) : source.addEvent(event));
    } catch {
      saved = false;
    }
    if (!saved && (!live() || el.hidden)) source.notifyFailure?.();
    if (!live()) return;
    saving = false;
    save.removeAttribute('aria-disabled');
    if (mine !== session) {
      // The editor was closed or reopened meanwhile, so only the calendar behind it changes.
      if (!saved) error.set(SAVE_FAILED);
      void read.load();
      return;
    }
    if (!saved) {
      fault.set(SAVE_FAILED);
      // Someone else may have changed the event, so the calendar behind the draft is read again.
      if (before) void read.load();
      return;
    }
    remember(before, event);
    const focused = form.matches(':focus-within');
    close(focused);
    if (spanOf(event.day)[0] !== spanOf(selected)[0]) read.data = null;
    selected = event.day;
    added = event;
    if (!(await read.load()) || added !== event || el.hidden) return;
    const row = agenda.querySelector<HTMLElement>('[data-selected]');
    row?.scrollIntoView({ block: 'nearest' });
    if (focused && browse.matches(':focus-within')) row?.focus({ preventScroll: true });
  }

  const reach = (): string => source.calendars.map((calendar) => source.available(calendar)).join();
  function conditions(): string {
    return JSON.stringify([
      today(), source.calendars.map((calendar) => [source.canAdd(calendar), source.canEdit(calendar), source.name(calendar)]),
    ]);
  }

  function agendaRow(event: FamilyEvent, marked: boolean): HTMLElement {
    const [time, end] = when(event, selected);
    const calendar = calendarOf(event);
    const attrs = { class: 'family-event', 'data-key': keyOf(event), 'data-selected': marked };
    const parts = [
      h('span', { class: 'family-time' }, h('span', {}, time), end && h('span', { class: 'family-detail' }, end)),
      h('span', { class: 'family-item-text' },
        h('span', { class: 'family-event-title' }, event.title || 'Untitled event'),
        h('span', { class: 'family-detail' }, calendar === 'calendar' ? '' : nameOf(calendar))),
    ];
    if (event.id === undefined || !source.canEdit(calendar)) return h('li', { ...attrs, tabindex: marked ? -1 : null }, ...parts);
    return h('li', {}, button({ ...attrs, title: 'Edit event', 'data-act': 'family-edit-event' }, () => edit(event), ...parts, icon(Pencil, 16)));
  }

  function dinnerRow(day: string): HTMLElement {
    const dinner = dinnerOn(day);
    return h('li', {}, button(
      { class: 'family-event', 'data-key': day, 'data-family-dinner': day, disabled: !read.data || (!dinner && !source.canAdd('dinners')) },
      () => {
        // Focus returns to this day's row afterwards.
        selected = day;
        paint();
        plan(day);
      },
      h('span', { class: 'family-time' }, shortDay(day)),
      h('span', { class: dinner ? 'family-event-title' : 'family-detail' },
        dinner ? dinner.title || 'Dinner' : read.data ? 'No dinner planned' : ''),
    ));
  }

  function soonRow(event: FamilyEvent, now: string): HTMLElement {
    const day = event.day < now ? now : event.day;
    const [time] = when(event, day);
    return h('li', {}, button(
      { class: 'family-event', 'data-key': keyOf(event) },
      () => pick(day),
      h('span', { class: 'family-time' }, shortDay(day)),
      h('span', { class: 'family-item-text' },
        h('span', { class: 'family-event-title' }, event.title || 'Untitled event'),
        h('span', { class: 'family-detail' }, time)),
    ));
  }

  function paint(): void {
    painted = conditions();
    reachable = reach();
    const [now = '', clockNow = ''] = source.now().split('T');
    const [first, last] = spanOf(selected);
    const events = (read.data?.events ?? []).filter((event) => event.calendar !== 'dinners');
    const broken = plannable.filter(isBroken);
    const lost = broken.length === plannable.length;
    const canAdd = plannable.some((calendar) => source.canAdd(calendar));

    range.set(month ? 'month' : 'week');
    for (const [el, label] of [
      [previous, month ? 'Previous month' : 'Previous week'], [next, month ? 'Next month' : 'Next week'],
    ] as const) {
      el.setAttribute('aria-label', label);
      el.title = label;
    }
    text(head.sub, monthName(selected) + (canAdd || lost ? '' : ' · Read only'));
    text(dayTitle, (selected === now ? 'Today · ' : '') + dayName(selected));
    open.hidden = !writable().length;
    head.refresh.setAttribute('aria-busy', String(read.loading));

    const usable = allowed();
    const unread = isBroken(target());
    save.disabled = !usable || unread;
    retry.hidden = !unread || !usable;
    access.set(usable ? (unread ? LOAD_FAILED : '')
      : editing ? 'Unavailable' : 'You can’t add events to this calendar right now. Your draft is still here.');

    names.hidden = !month;
    grid.toggleAttribute('data-month', month);
    days.forEach(({ el: cell, name, number, dots, chips }, index) => {
      const day = shiftDay(first, index);
      cell.hidden = day > last;
      if (cell.hidden) return;
      const plans = plansOn(day);
      const count = plans.length;
      const dinner = dinnerOn(day);
      if (index === 0) cell.style.gridColumnStart = String((new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7 + 1);
      cell.dataset.familyDay = day;
      cell.setAttribute('aria-pressed', String(day === selected));
      cell.setAttribute('aria-label', fullDay(day) + (count ? `, ${count} ${count === 1 ? 'event' : 'events'}` : '') + (dinner ? ', Dinner' : ''));
      if (day === now) cell.setAttribute('aria-current', 'date');
      else cell.removeAttribute('aria-current');
      name.hidden = month;
      text(name, weekday(day));
      text(number, String(Number(day.slice(8))));
      const marks = Array.from({ length: Math.min(count, 3) }, () => h('i'));
      if (dinner) marks.push(h('i', { 'data-dinner': true }));
      dots.replaceChildren(...marks);
      // Shown instead of the dots where there is room. The day's label already counts them.
      const room = month ? 2 : 4;
      const titles = plans.slice(0, room).map((event) => h('span', {}, event.title || 'Untitled event'));
      if (count > room) titles.push(h('span', { 'data-more': true }, `+${count - room}`));
      if (dinner) titles.push(h('span', { 'data-dinner': true }, dinner.title || 'Dinner'));
      chips.replaceChildren(...titles);
    });

    const plans = plansOn(selected);
    const mark = added && plans.find((event) => added && sameEvent(event, added));
    refill(agenda, plans.map((event) => agendaRow(event, event === mark)), head.refresh);
    const reading = { data: read.data, loading: read.loading };
    status.set({ ...reading, failed: lost }, plans.length || broken.length ? '' : 'No plans for this day');
    const some = !lost && broken.length > 0;
    partial.set({ ...reading, loading: false, failed: some }, '', `${broken.map(nameOf).join(', ')} · Unavailable`);

    undo.hidden = !change || !source.canEdit(calendarOf(change.before)) || isBroken(calendarOf(change.before));
    share.hidden = !source.available('dinners') || isBroken('dinners') || !read.data || read.loading ||
      typeof navigator === 'undefined' || (!navigator.share && !navigator.clipboard);
    dinners.hidden = !hasDinners || read.failed;
    if (!dinners.hidden) {
      const missing = isBroken('dinners');
      text(dinnerSub, source.canAdd('dinners') || source.canEdit('dinners') || missing ? '' : 'Read only');
      dinnerStatus.set({ ...reading, loading: false, failed: missing }, '');
      const week = month ? [selected] : Array.from({ length: 7 }, (_, index) => shiftDay(first, index));
      refill(dinnerList, missing ? [] : week.map(dinnerRow), head.refresh);
    }

    const ended = ({ endDay, time, endTime }: FamilyEvent): boolean =>
      endDay < now || (endDay === now && !!time && endTime !== MIDNIGHT && (endTime ?? time) <= clockNow);
    const coming = events
      .filter((event) => !ended(event) && event.day <= shiftDay(now, SOON_DAYS - 1) && !isOn(event, selected))
      .sort((a, b) => (a.day + (a.time ?? '')).localeCompare(b.day + (b.time ?? '')))
      .slice(0, 3);
    refill(soonList, coming.map((event) => soonRow(event, now)), head.refresh);
    soon.hidden = !coming.length;
  }

  return {
    el,
    load() {
      read.data = null;
      return read.load();
    },
    sync() {
      planner.sync();
      // One calendar can come or go while the main one stays.
      if (reachable !== reach()) void read.load();
      else if (painted !== conditions()) paint();
    },
    refresh: reload,
  };
}

export function familyPanel(source: Family): View {
  let disposed = false;
  const live = (): boolean => !disposed;
  const choices = tabs.filter((tab) => source.tabs.includes(tab.value));
  // Every view is kept, so a draft or a save in progress survives a switch.
  const panes = new Map<FamilyTab, Pane>();
  const reachable = new Map<FamilyTab, boolean>();
  const listKeys = choices.map(({ value }) => value).filter((tab) => tab !== 'calendar');
  let current: FamilyTab | null = null;

  const picker = segmented('family-tab', 'Family', choices, show);
  picker.el.classList.add('family-tabs');
  picker.el.hidden = choices.length < 2;
  const tabButton = (tab: FamilyTab): HTMLButtonElement | undefined =>
    picker.el.querySelector<HTMLButtonElement>(`[data-family-tab="${tab}"]`) ?? undefined;

  // Some homes have just one list. Show what is on it without relabelling groceries as chores.
  const previews = listKeys.some(isTasks) ? listKeys.filter(isTasks) : listKeys;
  const cards = new Map(previews.map((key) => [key, taskCard(key, () => {
    show(key);
    // The button just pressed is now hidden.
    tabButton(key)?.focus({ preventScroll: true });
  })]));
  const beside: Beside = {
    nodes: [...cards.values()].map(({ el }) => el),
    refresh() {
      for (const key of cards.keys()) panes.get(key)?.refresh();
    },
    shopped() {
      panes.get('shopping')?.refresh();
    },
  };
  const listOf = (key: FamilyList): Pane => {
    const badge = counter(isTasks(key) ? 'Open tasks' : 'Items to buy');
    tabButton(key)?.append(badge.el);
    return listPane(source, key, live, (waiting) => {
      if (waiting.open || waiting.failed) badge.set(waiting.open?.length ?? 0);
      cards.get(key)?.set(waiting);
    });
  };
  for (const { value: tab } of choices) {
    const pane = tab === 'calendar' ? calendarPane(source, live, beside) : listOf(tab);
    pane.el.hidden = true;
    panes.set(tab, pane);
  }
  const bar = h('div', { class: 'family-tab-bar', hidden: picker.el.hidden }, picker.el);
  const root = h('div', { class: 'family' }, bar, ...[...panes.values()].map(({ el }) => el));

  function load(tab: FamilyTab): void {
    reachable.set(tab, source.available(tab));
    void panes.get(tab)?.load();
  }

  function show(tab: FamilyTab): void {
    if (tab === current) return;
    current = tab;
    picker.set(tab);
    if (root.parentElement) root.parentElement.scrollTop = 0;
    for (const [key, { el }] of panes) el.hidden = key !== tab;
    load(tab);
  }

  const first = choices[0];
  if (first) show(first.value);
  // The other lists are read once for their counts.
  for (const key of listKeys) if (key !== current) load(key);

  return {
    nodes: [root],
    sync() {
      for (const [tab, pane] of panes) {
        // A hidden calendar is read when it is next shown.
        if (tab === 'calendar' && tab !== current) continue;
        if (source.available(tab) !== reachable.get(tab)) load(tab);
        else pane.sync();
      }
    },
    dispose() {
      disposed = true;
    },
  };
}
