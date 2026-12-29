import { Ban, Check, X } from 'lucide';
import { button, dismissable, h, icon, segmented, text } from '../ui/dom';
import { glyphs, isButtonIcon, jsonObject, risky, type ButtonIcon, type JsonObject, type StoredButton } from './actions';
import { pressAt, type Ask } from './button-row';
import type { Buttons } from './buttons';
import { copy } from './copy';
import type { Choices, Thing } from './things';

/** A home can have thousands of entities. The rest is found by typing. */
const SHOWN = 30;
const MOST_TARGETS = 32;

interface Found { id: string; name: string; detail: string }

const fold = (value: string): string => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Every word must match somewhere. Names that start with what was typed come first. */
export function search<T extends { text: string }>(items: readonly T[], query: string): T[] {
  const parts = fold(query).split(/\s+/).filter(Boolean);
  const typed = parts.join(' ');
  if (!parts.length) return [...items];
  const matches = items.filter(item => parts.every(part => item.text.includes(part)));
  return [...matches.filter(item => item.text.startsWith(typed)), ...matches.filter(item => !item.text.startsWith(typed))];
}

/** A search box over a list. It draws only when asked or typed in, so nothing moves while a finger is on it. */
function finder(label: string, pick: (id: string) => void) {
  const input = h('input', { type: 'search', class: 'family-input', placeholder: label, 'aria-label': label, maxlength: 80,
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search' });
  const list = h('ul', { class: 'find-list' });
  const note = h('p', { class: 'note', role: 'status' });
  let items: (Found & { text: string })[] = [];
  function draw(): void {
    const found = search(items, input.value);
    list.replaceChildren(...found.slice(0, SHOWN).map(({ id, name, detail }) => h('li', {},
      button({ class: 'find-item', 'data-find': id }, () => pick(id),
        h('span', { class: 'find-name' }, name), h('span', { class: 'find-detail' }, detail)))));
    text(note, !found.length ? copy.noMatches : found.length > SHOWN ? copy.more(found.length - SHOWN) : '');
    note.hidden = !note.textContent;
  }
  input.addEventListener('input', draw);
  return {
    el: h('div', { class: 'find' }, input, note, list),
    fill(next: Found[]): void {
      items = next.map(item => ({ ...item, text: fold(`${item.name} ${item.detail} ${item.id}`) }));
      input.value = '';
      draw();
    },
  };
}

/** Ids only have to differ. `randomUUID` is missing on the plain HTTP addresses many homes use. */
const newId = (): string =>
  [...crypto.getRandomValues(new Uint8Array(12))].map(byte => byte.toString(16).padStart(2, '0')).join('');

type Mode = 'home' | 'any';

export function buttonEditor(desk: Buttons, ask: Ask, notify: (message: string) => void) {
  let key = '';
  let id = '';
  /** The revision this editor started from, or null for a new button. */
  let opened: string | null = null;
  let choices: Choices = { things: [], actions: [], targets: [] };
  let mode: Mode = 'home';
  let thing: Thing | undefined;
  let action = '';
  let targets: string[] = [];
  /** The action that the targets and data were given for. */
  let detailed = '';
  let glyph: ButtonIcon | undefined;
  /** Somebody typed or chose something, so a stray tap outside must not throw it away. */
  let dirty = false;
  let named = false;
  let saving = false;
  /** Goes up with every opening, so an answer for an earlier one leaves this one alone. */
  let session = 0;

  const title = h('h2', { id: 'button-editor-title', tabindex: -1 });
  const problem = h('p', { class: 'editor-problem', role: 'alert', hidden: true });
  const saveButton = button({ class: 'button primary', 'data-act': 'button-save' }, () => void save(), copy.save);

  const name = h('input', { type: 'text', class: 'family-input', maxlength: 40, autocomplete: 'off', enterkeyhint: 'done', 'data-field': 'name' });
  name.addEventListener('input', () => { dirty = named = true; });
  name.addEventListener('keydown', event => { if (event.key === 'Enter') name.blur(); });

  const confirm = h('input', { type: 'checkbox', 'data-field': 'confirm' });
  confirm.addEventListener('change', () => { dirty = true; });

  const icons = [undefined, ...Object.keys(glyphs).filter(isButtonIcon)].map(value => ({
    value,
    el: button({ class: 'icon-choice', 'data-icon': value ?? '', title: value ? copy.icons[value] : copy.noIcon,
      'aria-label': value ? copy.icons[value] : copy.noIcon }, () => {
      glyph = value;
      dirty = true;
      drawIcons();
    }, icon(value ? glyphs[value] : Ban, 21)),
  }));
  function drawIcons(): void {
    for (const { value, el } of icons) el.setAttribute('aria-pressed', String(value === glyph));
  }

  const modes = segmented<Mode>('what', copy.what, [{ value: 'home', label: copy.fromHome }, { value: 'any', label: copy.anyAction }], value => {
    if (value === mode) return;
    mode = value;
    thing = undefined;
    action = '';
    clearDetails('');
    dirty = true;
    drawWhat();
  });

  // Something in the home
  const things = finder(copy.findThing, picked => {
    thing = choices.things.find(item => item.id === picked);
    if (!thing) return;
    dirty = true;
    choose(thing.actions.length === 1 ? thing.actions[0].action : '');
  });
  const pickedThing = picked(() => {
    thing = undefined;
    choose('');
  });
  const verbs = h('div', { class: 'verbs', role: 'group', 'aria-label': copy.what });

  // Any action
  const actions = finder(copy.findAction, value => {
    dirty = true;
    choose(value);
  });
  const pickedAction = picked(() => choose(''));
  const chips = h('ul', { class: 'chips' });
  const targetFinder = finder(copy.findTarget, value => {
    if (targets.includes(value)) return;
    if (targets.length >= MOST_TARGETS) return complain(copy.tooManyTargets);
    targets.push(value);
    dirty = true;
    drawTargets();
  });
  const data = h('textarea', { class: 'family-input', rows: 4, placeholder: copy.dataExample, autocomplete: 'off', autocapitalize: 'off',
    autocorrect: 'off', spellcheck: 'false', 'data-field': 'data' });
  data.addEventListener('input', () => {
    dirty = true;
    data.removeAttribute('aria-invalid');
  });
  const details = h('div', { class: 'editor-group' },
    h('div', { class: 'editor-field' }, h('span', { class: 'field-label' }, copy.target), chips, targetFinder.el),
    h('label', { class: 'editor-field' }, h('span', { class: 'field-label' }, copy.data), data));

  const erase = h('button', { type: 'button', class: 'button quiet', 'data-act': 'button-delete' }, copy.remove);
  erase.addEventListener('click', event => {
    const [place, which, from, now] = [key, id, opened ?? '', session];
    ask({
      title: copy.removeTitle(name.value.trim() || copy.name), note: copy.removeNote, confirm: copy.removeConfirm, danger: true, at: pressAt(event),
      run: () => void finish(now, () => desk.remove(place, which, from)),
    });
  });

  const body = h('div', { class: 'editor-body' },
    h('div', { class: 'editor-group' },
      h('label', { class: 'editor-field' }, h('span', { class: 'field-label' }, copy.name), name),
      h('label', { class: 'editor-check' }, confirm, copy.ask),
      h('div', { class: 'editor-field' }, h('span', { class: 'field-label' }, copy.icon),
        h('div', { class: 'icon-choices', role: 'group', 'aria-label': copy.icon }, ...icons.map(item => item.el))),
      erase),
    h('div', { class: 'editor-group' },
      h('div', { class: 'editor-field' }, h('span', { class: 'field-label' }, copy.what), modes.el),
      things.el, pickedThing.el, verbs, actions.el, pickedAction.el, details));
  // A touch keyboard covers the lower half without resizing the page, so the field being typed in moves to the top.
  body.addEventListener('focusin', event => {
    const field = event.target as HTMLElement;
    if (field.matches('input:not([type=checkbox]), textarea') && matchMedia('(pointer: coarse)').matches)
      (field.closest('.editor-field, .find') ?? field).scrollIntoView({ block: 'start' });
  });

  const shut = button({ class: 'icon-button', 'aria-label': copy.close, title: copy.close, 'data-act': 'button-editor-close' },
    () => el.close(), icon(X));
  const el = h('dialog', { class: 'room-dialog button-editor', 'aria-labelledby': 'button-editor-title' },
    h('div', { class: 'editor-frame' },
      h('header', { class: 'panel-head' }, title, saveButton,
        shut),
      problem, body));
  const reveal = dismissable(el, () => { if (!dirty && !saving) el.close(); });
  el.addEventListener('cancel', event => { if ((dirty || saving) && event.target === el) event.preventDefault(); });

  /** What was found, with a way back to the search. */
  function picked(change: () => void) {
    const title = h('strong', {});
    const detail = h('span', { class: 'find-detail' });
    return {
      el: h('div', { class: 'picked' }, icon(Check, 19), h('div', {}, title, detail), button({ class: 'button' }, () => {
        dirty = true;
        change();
      }, copy.change)),
      set(next: string, more: string): void {
        text(title, next);
        text(detail, more);
      },
    };
  }

  function complain(message: string): void {
    text(problem, message);
    problem.hidden = !message;
  }
  function clearDetails(next: string): void {
    detailed = next;
    targets = [];
    data.value = '';
    data.removeAttribute('aria-invalid');
  }
  function choose(value: string): void {
    if (value && value !== action) confirm.checked = risky(value) || confirm.checked && !risky(action);
    // Looking for another action and coming back to the same one keeps what was filled in.
    if (value && value !== detailed) clearDetails(value);
    action = value;
    if (!named && mode === 'home' && thing) {
      const verb = thing.actions.find(item => item.action === value)?.name;
      const plain = !verb || verb === copy.actions.run || verb === copy.actions.press;
      name.value = (plain ? thing.name : copy.autoName(verb, thing.name)).slice(0, 40).trim();
    }
    complain('');
    drawWhat();
  }
  function drawTargets(): void {
    chips.replaceChildren(...targets.map(value => {
      const label = choices.targets.find(item => item.id === value)?.name ?? value;
      return h('li', {}, button({ class: 'button chip-target', 'data-target': value, 'aria-label': copy.dropTarget(label) }, () => {
        targets = targets.filter(item => item !== value);
        dirty = true;
        drawTargets();
      }, label, icon(X, 16)));
    }));
    chips.hidden = !targets.length;
  }
  function drawWhat(): void {
    modes.set(mode);
    const home = mode === 'home';
    things.el.hidden = !home || !!thing;
    pickedThing.el.hidden = verbs.hidden = !home || !thing;
    actions.el.hidden = home || !!action;
    pickedAction.el.hidden = details.hidden = home || !action;
    if (thing) {
      pickedThing.set(thing.name, `${thing.kind} · ${thing.id}`);
      verbs.replaceChildren(...thing.actions.map(item => button(
        { class: 'button', 'data-verb': item.action, 'aria-pressed': String(item.action === action) }, () => {
          dirty = true;
          choose(item.action);
        }, item.name)));
    }
    if (!home) pickedAction.set(choices.actions.find(item => item.id === action)?.name ?? action, action);
    drawTargets();
  }

  /** The button as it stands, or what is missing. */
  function draft(): StoredButton | string {
    const words = name.value.trim();
    if (!words || words.length > 40) return copy.needName;
    if (!action) return copy.needAction;
    let extra: JsonObject | null | undefined;
    if (mode === 'any' && data.value.trim()) {
      try { extra = jsonObject(JSON.parse(data.value)); } catch { extra = undefined; }
      if (!extra) {
        data.setAttribute('aria-invalid', 'true');
        return extra === null ? copy.bigJson : copy.badJson;
      }
    }
    const target = mode === 'home' && thing ? [thing.id] : targets;
    return {
      id, name: words, action, ...(glyph && { icon: glyph }), ...(target.length ? { target: [...target] } : {}),
      ...(extra && { data: extra }), ...(confirm.checked ? { confirm: true } : {}),
    };
  }

  /** What is on its way must be what is on the screen until the answer is in. */
  function lock(on: boolean): void {
    saving = on;
    body.toggleAttribute('inert', on);
    erase.disabled = shut.disabled = on;
  }
  async function finish(from: number, work: () => ReturnType<Buttons['save']>): Promise<void> {
    if (saving) return;
    lock(true);
    text(saveButton, copy.saving);
    saveButton.setAttribute('aria-busy', 'true');
    complain('');
    const answer = await work();
    lock(false);
    text(saveButton, copy.save);
    saveButton.removeAttribute('aria-busy');
    const here = from === session && el.open;
    if (answer.ok) {
      if (here) el.close();
    } else if (here) complain(answer.message ?? copy.saveFailed);
    else notify(answer.message ?? copy.saveFailed);
  }
  async function save(): Promise<void> {
    if (saving) return;
    const item = draft();
    if (typeof item === 'string') return complain(item);
    const [place, from] = [key, opened];
    await finish(session, () => desk.save(place, item, from));
  }

  return {
    el,
    /** Without an id it makes a new button. */
    open(place: string, existing?: string): void {
      if (el.open) return;
      const found = existing === undefined ? undefined : desk.stored(place, existing);
      if (existing !== undefined && !found) return notify(copy.gone);
      const stored = found?.button;
      session++;
      key = place;
      id = stored?.id ?? newId();
      opened = found?.revision ?? null;
      choices = desk.choices();
      glyph = stored?.icon;
      action = detailed = stored?.action ?? '';
      targets = [...stored?.target ?? []];
      // Shown as the thing it uses when the simple form can say all of it.
      thing = stored && !stored.data && targets.length === 1
        ? choices.things.find(item => item.id === targets[0] && item.actions.some(option => option.action === action)) : undefined;
      mode = stored && !thing ? 'any' : 'home';
      if (thing) targets = [];
      name.value = stored?.name ?? '';
      confirm.checked = stored?.confirm === true;
      data.value = stored?.data ? JSON.stringify(stored.data, null, 2) : '';
      data.removeAttribute('aria-invalid');
      named = !!stored;
      dirty = false;
      erase.hidden = !stored;
      text(title, stored ? copy.editTitle : copy.newTitle);
      things.fill(choices.things.map(item => ({ id: item.id, name: item.name, detail: `${item.kind} · ${item.id}` })));
      actions.fill(choices.actions.map(item => ({ ...item, detail: item.id })));
      targetFinder.fill(choices.targets.map(item => ({ ...item, detail: item.id })));
      complain('');
      drawIcons();
      drawWhat();
      reveal();
      body.scrollTop = 0;
      // Not a field, or the keyboard would cover the form before it has been seen.
      title.focus({ preventScroll: true });
    },
    close(): void { if (el.open) el.close(); },
  };
}
