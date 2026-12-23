import { Check, ChevronLeft, ChevronRight, Plus, RefreshCw } from 'lucide';
import { familyLocale as locale, localDay, shiftDay, type Family, type FamilyEvent, type FamilyItem, type FamilyList, type FamilyTab } from '../family';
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
const clockFormat = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
const clock = (time: string): string => {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return clockFormat.format(Date.UTC(2000, 0, 1, hour, minute));
};

/** The Monday on or before a day. */
const weekOf = (day: string): string => shiftDay(day, -((new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7));

interface Pane {
  el: HTMLElement;
  load(): Promise<boolean>;
  sync(): void;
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
      if (!failed) state.data = data;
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
    set(read: { data: unknown; loading: boolean; failed: boolean }, empty: string) {
      const waiting = read.loading && read.data === null;
      text(words, waiting ? 'Loading…' : read.failed ? LOAD_FAILED : empty);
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

function listPane(source: Family, key: FamilyList, live: () => boolean): Pane {
  const copy = lists[key];
  const rows = new Map<string, { li: HTMLElement; box: HTMLButtonElement; title: HTMLElement; detail: HTMLElement }>();
  const pending = new Map<string, boolean>();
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
  const list = h('ul', { class: 'family-items' });
  const el = h(
    'section',
    { class: 'family-pane', 'aria-label': copy.title, 'data-family-view': key },
    head.el,
    form,
    error.el,
    status.el,
    list,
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
    if (!title || adding) return;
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
    if (!item || pending.has(id) || !source.canCheck(key)) return;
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
    const focused = [...rows.values()].find(({ box }) => box.matches(':focus'));

    const ids = new Set(items.map((item) => item.id));
    for (const [id, { li }] of rows) {
      if (ids.has(id)) continue;
      li.remove();
      rows.delete(id);
    }
    items.forEach((item, index) => {
      const entry = rows.get(item.id) ?? row(item.id);
      rows.set(item.id, entry);
      text(entry.title, item.title);
      text(entry.detail, item.detail ?? '');
      entry.box.setAttribute('aria-checked', String(isDone(item)));
      entry.box.disabled = !canCheck || !!item.readOnly;
      // Rows already in place are left alone, so checking one never moves it.
      if (list.children[index] !== entry.li) list.insertBefore(entry.li, list.children[index] ?? null);
    });
    if (focused && !focused.box.matches(':focus')) {
      (focused.box.isConnected ? focused.box : head.refresh).focus({ preventScroll: true });
    }

    const progress = items.length ? `${items.filter(isDone).length} of ${items.length} done` : '';
    text(head.sub, [progress, !canAdd && !canCheck && 'Read only'].filter(Boolean).join(' · '));
    form.hidden = !canAdd;
    plus.setAttribute('aria-disabled', String(adding));
    list.hidden = items.length === 0;
    head.refresh.setAttribute('aria-busy', String(read.loading));
    status.set(read, items.length ? '' : 'Nothing on this list yet');
  }

  return {
    el,
    load: read.load,
    sync() {
      if (painted !== permissions()) paint();
    },
  };
}

/** What the time column says about an event on one of its days. */
function when(event: FamilyEvent, day: string): [string, string] {
  if (!event.time || (event.day < day && event.endDay > day)) return ['All day', ''];
  if (event.day < day) return event.endTime ? ['Ends', clock(event.endTime)] : ['All day', ''];
  const ends = event.endDay === day && event.endTime && event.endTime !== event.time;
  return [clock(event.time), ends && event.endTime ? clock(event.endTime) : ''];
}

const sameEvent = (a: FamilyEvent, b: FamilyEvent): boolean =>
  a.title === b.title &&
  a.day === b.day &&
  a.endDay === b.endDay &&
  a.time?.slice(0, 5) === b.time?.slice(0, 5) &&
  a.endTime?.slice(0, 5) === b.endTime?.slice(0, 5);

function calendarPane(source: Family, live: () => boolean): Pane {
  let selected = localDay();
  /** The event just saved, highlighted until another day is picked. */
  let added: FamilyEvent | null = null;
  let session = 0;
  let saving = false;
  let painted = '';

  const read = reader<FamilyEvent[]>(
    () => {
      const first = weekOf(selected);
      return source.events(first, shiftDay(first, 6));
    },
    paint,
    live,
  );
  const reload = (): void => {
    error.set('');
    void read.load();
  };

  const step = (id: string, label: string, glyph: typeof ChevronLeft, by: number): HTMLButtonElement =>
    button({ class: 'icon-button', 'aria-label': label, title: label, 'data-act': id }, () => pick(shiftDay(selected, by)), icon(glyph));
  const head = heading(
    'Family calendar',
    reload,
    step('family-previous', 'Previous week', ChevronLeft, -7),
    step('family-next', 'Next week', ChevronRight, 7),
  );
  const status = notice(() => {
    reload();
    head.refresh.focus({ preventScroll: true });
  });
  const error = alertLine();
  const days = Array.from({ length: 7 }, (_, index) => {
    const name = h('span', { class: 'family-weekday' });
    const number = h('span', { class: 'family-date' });
    const dots = h('span', { class: 'family-dots' });
    const el = button({ class: 'family-day' }, () => pick(shiftDay(weekOf(selected), index)), name, number, dots);
    return { el, name, number, dots };
  });
  const dayTitle = h('h4', {});
  const today = button({ class: 'button', 'data-act': 'family-today' }, () => pick(localDay()), 'Today');
  const open = button(
    { class: 'button primary family-open', title: 'Add event', 'data-act': 'family-add-event' },
    edit,
    icon(Plus, 18),
    h('span', { class: 'family-word' }, 'Add event'),
  );
  const agenda = h('ul', { class: 'family-agenda' });
  const browse = h(
    'div',
    { class: 'family-part' },
    head.el,
    h('div', { class: 'family-week' }, ...days.map((day) => day.el)),
    h('div', { class: 'family-day-head' }, dayTitle, today, open),
    error.el,
    status.el,
    agenda,
  );

  // Editor
  const field = (label: string, input: HTMLInputElement): HTMLElement =>
    h('label', { class: 'family-field' }, h('span', {}, label), input);
  const control = (type: string, name: string, attrs: Record<string, string | number> = {}): HTMLInputElement =>
    h('input', { class: 'family-input', type, required: true, 'data-family-field': name, ...attrs });
  const title = control('text', 'title', { maxlength: 255, autocomplete: 'off', enterkeyhint: 'done' });
  const date = control('date', 'date', { max: '9999-12-31' });
  const starts = control('time', 'start');
  const ends = control('time', 'end', { 'aria-describedby': 'family-editor-error' });
  const allDay = h('input', { type: 'checkbox', 'data-family-field': 'all-day' });
  const times = h('div', { class: 'family-times' }, field('Starts', starts), field('Ends', ends));
  const fault = alertLine({ id: 'family-editor-error' });
  const save = h('button', { class: 'button primary', type: 'submit', 'data-act': 'family-save' }, 'Save event');
  const form = h(
    'form',
    { class: 'family-part family-editor', 'aria-label': 'Add event', hidden: true },
    h('h3', {}, 'Add event'),
    field('Event name', title),
    field('Date', date),
    h('label', { class: 'family-all-day' }, allDay, 'All day'),
    times,
    fault.el,
    h(
      'div',
      { class: 'family-actions' },
      button({ class: 'button', 'data-act': 'family-cancel' }, () => close(true), 'Cancel'),
      save,
    ),
  );
  const el = h(
    'section',
    { class: 'family-pane', 'aria-label': 'Family calendar', 'data-family-view': 'calendar' },
    browse,
    form,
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
    ends.removeAttribute('aria-invalid');
  };
  const showTimes = (): void => {
    times.hidden = starts.disabled = ends.disabled = allDay.checked;
  };
  allDay.addEventListener('change', () => {
    clearFault();
    showTimes();
  });
  for (const input of [starts, ends]) input.addEventListener('input', clearFault);

  function pick(day: string): void {
    added = null;
    go(day);
  }

  /** Reads again only when the week changes. */
  function go(day: string): void {
    const moved = weekOf(day) !== weekOf(selected);
    selected = day;
    if (moved) {
      read.data = null;
      void read.load();
    } else paint();
  }

  function edit(): void {
    session++;
    const hour = Math.min(new Date().getHours() + 1, 22);
    title.value = '';
    date.value = selected;
    starts.value = `${String(hour).padStart(2, '0')}:00`;
    ends.value = `${String(hour + 1).padStart(2, '0')}:00`;
    allDay.checked = false;
    showTimes();
    clearFault();
    error.set('');
    browse.hidden = true;
    form.hidden = false;
    title.focus();
  }

  function close(focus: boolean): void {
    session++;
    form.hidden = true;
    browse.hidden = false;
    if (focus) (open.hidden ? head.refresh : open).focus({ preventScroll: true });
  }

  async function submit(): Promise<void> {
    if (saving) return;
    clearFault();
    const name = title.value.trim();
    if (!name) {
      // The browser's own required message covers a name made of spaces.
      title.value = '';
      form.reportValidity();
      return;
    }
    // An end of 00:00 is the midnight that closes the day.
    const midnight = ends.value === '00:00' && starts.value > '00:00';
    if (!allDay.checked && ends.value <= starts.value && !midnight) {
      fault.set('Choose an end time after the start.');
      ends.setAttribute('aria-invalid', 'true');
      ends.focus();
      return;
    }
    const event: FamilyEvent = {
      title: name,
      day: date.value,
      endDay: date.value,
      ...(allDay.checked ? {} : { time: starts.value, endTime: ends.value }),
    };
    const mine = session;
    saving = true;
    save.setAttribute('aria-disabled', 'true');
    let saved = true;
    try {
      await source.addEvent(event);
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
      return;
    }
    const focused = form.matches(':focus-within');
    close(focused);
    if (weekOf(event.day) !== weekOf(selected)) read.data = null;
    selected = event.day;
    added = event;
    if (!(await read.load()) || added !== event || el.hidden) return;
    const row = agenda.querySelector<HTMLElement>('[data-selected]');
    row?.scrollIntoView({ block: 'nearest' });
    if (open.matches(':focus')) row?.focus({ preventScroll: true });
  }

  function conditions(): string {
    return `${localDay()} ${source.canAdd('calendar')}`;
  }

  function paint(): void {
    painted = conditions();
    const now = localDay();
    const canAdd = source.canAdd('calendar');
    const first = weekOf(selected);
    const on = (day: string): FamilyEvent[] => (read.data ?? []).filter((event) => event.day <= day && event.endDay >= day);

    text(head.sub, monthName(selected) + (canAdd ? '' : ' · Read only'));
    text(dayTitle, dayName(selected));
    open.hidden = !canAdd;
    head.refresh.setAttribute('aria-busy', String(read.loading));

    days.forEach(({ el: cell, name, number, dots }, index) => {
      const day = shiftDay(first, index);
      const count = on(day).length;
      cell.dataset.familyDay = day;
      cell.setAttribute('aria-pressed', String(day === selected));
      cell.setAttribute('aria-label', fullDay(day) + (count ? `, ${count} ${count === 1 ? 'event' : 'events'}` : ''));
      if (day === now) cell.setAttribute('aria-current', 'date');
      else cell.removeAttribute('aria-current');
      text(name, weekday(day));
      text(number, String(Number(day.slice(8))));
      const shown = Math.min(count, 3);
      if (dots.childElementCount !== shown) dots.replaceChildren(...Array.from({ length: shown }, () => h('i')));
    });

    // Anything without a start on this day comes first, then by start time.
    const start = (event: FamilyEvent): string => (event.day === selected && event.time) || '';
    const plans = on(selected).sort((a, b) => start(a).localeCompare(start(b)) || a.title.localeCompare(b.title));
    const mark = added && plans.find((event) => added && sameEvent(event, added));
    agenda.replaceChildren(
      ...plans.map((event) => {
        const [time, end] = when(event, selected);
        return h(
          'li',
          { class: 'family-event', tabindex: event === mark ? -1 : null, 'data-selected': event === mark },
          h('span', { class: 'family-time' }, h('span', {}, time), end && h('span', { class: 'family-detail' }, end)),
          h('span', { class: 'family-event-title' }, event.title || 'Untitled event'),
        );
      }),
    );
    agenda.hidden = plans.length === 0;
    status.set(read, plans.length ? '' : 'No plans for this day');
  }

  return {
    el,
    load: read.load,
    sync() {
      if (painted !== conditions()) paint();
    },
  };
}

export function familyPanel(source: Family): View {
  let disposed = false;
  const live = (): boolean => !disposed;
  const choices = tabs.filter((tab) => source.tabs.includes(tab.value));
  // Each view is kept once opened, so a draft or a save in progress survives a switch.
  const panes = new Map<FamilyTab, Pane>();
  let current: FamilyTab | null = null;

  const picker = segmented('family-tab', 'Family', choices, show);
  picker.el.classList.add('family-tabs');
  picker.el.hidden = choices.length < 2;
  const root = h('div', { class: 'family' }, picker.el);

  function show(tab: FamilyTab): void {
    if (tab === current) return;
    current = tab;
    picker.set(tab);
    let pane = panes.get(tab);
    if (!pane) {
      pane = tab === 'calendar' ? calendarPane(source, live) : listPane(source, tab, live);
      panes.set(tab, pane);
      root.append(pane.el);
    }
    for (const [key, { el }] of panes) el.hidden = key !== tab;
    void pane.load();
  }

  const first = choices[0];
  if (first) show(first.value);

  return {
    nodes: [root],
    sync() {
      if (current) panes.get(current)?.sync();
    },
    dispose() {
      disposed = true;
    },
  };
}
