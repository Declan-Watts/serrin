import { ShoppingBasket } from 'lucide';
import {
  addToShopping, itemKey, type Family, type FamilyEvent, type FamilyItem, type Recipe,
} from '../family';
import { button, h, icon, text } from '../ui/dom';

const SAVE_FAILED = 'Couldn’t save that change.';

export interface DinnerPlanner {
  el: HTMLFormElement;
  open(day: string, label: string, dinner?: FamilyEvent): void;
  /** Forgets the draft. A save in progress still finishes. */
  close(): void;
  sync(): void;
}

export interface PlannerOptions {
  live(): boolean;
  /** The viewer asked to go back to the calendar. */
  cancel(): void;
  /** `current` is false when the planner was closed or reopened while saving. */
  saved(current: boolean, previous: FamilyEvent | undefined, next: FamilyEvent): void;
  failed(current: boolean): void;
  /** The shopping list may have changed. */
  shopped(): void;
}

/** One day's dinner, with the recipe it came from and what to buy for it. */
export function dinnerPlanner(source: Family, options: PlannerOptions): DinnerPlanner {
  let session = 0;
  let day = '';
  let before: FamilyEvent | undefined;
  /** Kept when the library cannot be read, so saving never loses it. */
  let recipe: string | undefined;
  let recipes: Recipe[] | null = null;
  let loading = false;
  let failed = false;
  let shopping: FamilyItem[] = [];
  let saving = false;
  let adding = false;
  const wanted = new Set<string>();

  const title = h('h3', {}, 'Dinner');
  const sub = h('span', { class: 'family-sub' });
  const choice = h('select', { class: 'family-input', 'data-family-field': 'recipe' });
  const choose = h('label', { class: 'family-field' }, h('span', {}, 'Choose a recipe'), choice);
  const status = h('p', { role: 'status' });
  const again = button({ class: 'button', 'data-act': 'family-recipes-retry' }, () => void loadRecipes(), 'Try again');
  const notice = h('div', { class: 'family-notice' }, status, again);
  const name = h('input', {
    class: 'family-input', type: 'text', required: true, maxlength: 255, autocomplete: 'off', enterkeyhint: 'done',
    'data-family-field': 'dinner',
  });
  const error = h('p', { class: 'family-error', role: 'alert', hidden: true });
  const save = h('button', { class: 'button primary', type: 'submit', 'data-act': 'family-save-dinner' }, 'Save dinner');
  const list = h('ul', { class: 'family-ingredients' });
  const add = button(
    { class: 'button wide', 'data-act': 'family-add-ingredients' }, () => void addSelected(), icon(ShoppingBasket, 18), 'Add to shopping',
  );
  const ingredients = h('section', { class: 'family-part', 'aria-label': 'Ingredients' }, h('h4', {}, 'Ingredients'), list, add);
  const el = h(
    'form',
    { class: 'family-part family-dinner', 'aria-label': 'Dinner', hidden: true },
    h('div', { class: 'family-title' }, title, sub),
    choose,
    notice,
    h('label', { class: 'family-field' }, h('span', {}, 'Dinner'), name),
    error,
    h(
      'div',
      { class: 'family-actions' },
      button({ class: 'button', 'data-act': 'family-cancel-dinner' }, options.cancel, 'Cancel'),
      save,
    ),
    ingredients,
  );

  el.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit();
  });
  // Marked as handled, so the panel behind the planner stays open.
  el.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
    event.preventDefault();
    options.cancel();
  });
  choice.addEventListener('change', () => {
    const old = current();
    recipe = choice.value || undefined;
    const next = current();
    // A name typed by hand stays when the recipe is taken away.
    if (next) name.value = next.name;
    else if (name.value === old?.name) name.value = '';
    fail('');
    pickMissing();
    paint();
    if (!next) name.focus();
  });

  const current = (): Recipe | undefined => recipes?.find(({ id }) => id === recipe);
  const canSave = (): boolean => (before ? before.id !== undefined && source.canEdit('dinners') : source.canAdd('dinners'));
  const canShop = (): boolean => source.tabs.includes('shopping') && source.canAdd('shopping');
  const waiting = (): Set<string> => new Set(shopping.filter((item) => !item.done).map((item) => itemKey(item.title)));

  function fail(message: string): void {
    text(error, message);
    error.hidden = !message;
  }

  /** Pantry items start unticked. */
  function pickMissing(): void {
    wanted.clear();
    for (const item of current()?.ingredients ?? []) if (!item.pantry) wanted.add(itemKey(item.name));
  }

  async function loadRecipes(): Promise<void> {
    if (!source.recipes) return;
    const mine = session;
    loading = true;
    failed = false;
    paint();
    let found: Recipe[] | null = null;
    try {
      found = await source.recipes();
    } catch {
      // Reported below.
    }
    if (!options.live() || mine !== session) return;
    loading = false;
    failed = !found;
    recipes = found;
    choice.replaceChildren(
      h('option', { value: '' }, 'Add a meal'),
      ...(recipes ?? []).map(({ id, name: label }) => h('option', { value: id }, label)),
    );
    pickMissing();
    paint();
  }

  /** Only marks what is already on the list. Adding checks the list again for itself. */
  async function loadShopping(): Promise<void> {
    if (!source.tabs.includes('shopping')) return;
    const mine = session;
    let items: FamilyItem[] = [];
    try {
      items = await source.items('shopping');
    } catch {
      // The marks are left out.
    }
    if (!options.live() || mine !== session) return;
    shopping = items;
    paint();
  }

  async function submit(): Promise<void> {
    if (saving || !canSave()) return;
    const value = name.value.trim();
    if (!value) {
      // The browser's own required message covers a name made of spaces.
      name.value = '';
      el.reportValidity();
      return;
    }
    const mine = session;
    const previous = before;
    const next: FamilyEvent = { calendar: 'dinners', title: value, day, endDay: day, ...(recipe ? { recipe } : {}) };
    saving = true;
    fail('');
    paint();
    let done = true;
    try {
      await (before ? source.updateEvent(before, next) : source.addEvent(next));
    } catch {
      done = false;
    }
    saving = false;
    if (options.live()) {
      if (!done && mine === session) fail(SAVE_FAILED);
      paint();
    }
    if (done) options.saved(mine === session, previous, next);
    else options.failed(mine === session);
  }

  async function addSelected(): Promise<void> {
    if (adding || !canShop()) return;
    const known = waiting();
    const titles = (current()?.ingredients ?? [])
      .map((item) => item.name)
      .filter((item) => wanted.has(itemKey(item)) && !known.has(itemKey(item)));
    if (!titles.length) return;
    const mine = session;
    adding = true;
    fail('');
    paint();
    let done = true;
    try {
      await addToShopping(source, titles);
    } catch {
      done = false;
    }
    adding = false;
    if (options.live()) {
      options.shopped();
      if (!done && mine === session) fail(SAVE_FAILED);
      paint();
      // Some may have been added before a failure, so the marks are read again either way.
      if (mine === session) await loadShopping();
    }
    if (!done) options.failed(mine === session);
  }

  function paint(): void {
    const library = source.recipes !== undefined;
    const editable = canSave();
    const items = current()?.ingredients ?? [];
    const known = waiting();
    const shop = canShop();

    choose.hidden = !library || !recipes?.length;
    choice.disabled = !editable;
    choice.value = current() ? recipe ?? '' : '';
    const words = !library || (recipes?.length && !failed) ? ''
      : loading ? 'Loading…' : failed ? 'Unavailable' : recipes ? 'No recipes available' : '';
    text(status, words);
    notice.toggleAttribute('data-empty', !words);
    again.hidden = !failed;

    name.disabled = !editable;
    save.hidden = before !== undefined && !editable;
    save.disabled = !editable;
    save.setAttribute('aria-disabled', String(saving || !editable));
    text(sub, [el.dataset.label, !editable && 'Read only'].filter(Boolean).join(' · '));

    ingredients.hidden = !items.length;
    // Rebuilt only when the recipe changes, so ticking one never moves focus.
    const shape = JSON.stringify(items);
    if (list.dataset.shape !== shape) {
      list.dataset.shape = shape;
      list.replaceChildren(...items.map((item) => {
        const key = itemKey(item.name);
        const box = h('input', { type: 'checkbox', 'data-ingredient': key });
        box.addEventListener('change', () => {
          if (box.checked) wanted.add(key);
          else wanted.delete(key);
          paint();
        });
        return h('li', {}, h('label', { class: 'family-all-day' }, box,
          h('span', { class: 'family-item-text' }, h('span', {}, item.name), h('span', { class: 'family-detail' }))));
      }));
    }
    for (const box of list.querySelectorAll<HTMLInputElement>('[data-ingredient]')) {
      const key = box.dataset.ingredient ?? '';
      const listed = known.has(key);
      box.checked = listed || wanted.has(key);
      box.disabled = listed || !shop;
      const detail = box.parentElement?.querySelector('.family-detail');
      if (detail) text(detail, listed ? 'Already on the list' : '');
    }
    add.hidden = !shop;
    const ready = items.some((item) => wanted.has(itemKey(item.name)) && !known.has(itemKey(item.name)));
    // Stays focusable, so the keyboard keeps its place once everything is on the list.
    add.setAttribute('aria-disabled', String(adding || !ready));
  }

  return {
    el,
    open(date, label, dinner) {
      session++;
      day = date;
      before = dinner;
      recipe = dinner?.recipe;
      recipes = null;
      shopping = [];
      loading = failed = false;
      el.dataset.label = label;
      name.value = dinner?.title ?? '';
      fail('');
      wanted.clear();
      el.hidden = false;
      paint();
      if (!name.disabled) name.focus();
      else el.querySelector<HTMLElement>('[data-act="family-cancel-dinner"]')?.focus();
      void loadRecipes();
      void loadShopping();
    },
    close() {
      session++;
      el.hidden = true;
    },
    sync() {
      if (!el.hidden) paint();
    },
  };
}
