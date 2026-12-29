import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { sampleFamily } from '../src/demo-family';
import { localDay, type Family, type FamilyItem } from '../src/family';
import { sample } from '../src/simulator';
import { familyPanel } from '../src/ui/family';

type Fired = { key?: string; defaultPrevented: boolean; preventDefault(): void };

/** Just enough of a page to press the family controls. Focus is lost when a focused element moves, as in a browser. */
class Fake {
  static active: Fake | undefined;
  static root: Fake;
  readonly attrs = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly classList = { add: (name: string): void => { this.attrs.set('class', `${this.attrs.get('class') ?? ''} ${name}`.trim()); } };
  readonly dataset: Record<string, string> = new Proxy({}, {
    get: (_, key) => this.attrs.get(attribute(String(key))),
    set: (_, key, value) => { this.attrs.set(attribute(String(key)), String(value)); return true; },
  });
  readonly childNodes: (Fake | string)[] = [];
  parent: Fake | undefined;
  value = '';
  checked = false;
  title = '';
  private readonly listeners = new Map<string, ((event: Fired) => void)[]>();
  constructor(readonly tag: string) {}

  get children(): Fake[] { return this.childNodes.filter((child) => typeof child !== 'string'); }
  get hidden(): boolean { return this.attrs.has('hidden'); }
  set hidden(on: boolean) { this.toggleAttribute('hidden', on); }
  get disabled(): boolean { return this.attrs.has('disabled'); }
  set disabled(on: boolean) { this.toggleAttribute('disabled', on); }
  get isConnected(): boolean { return this === Fake.root || !!this.parent?.isConnected; }
  /** Nothing above it, or itself, is hidden. */
  get shown(): boolean { return !this.hidden && (this === Fake.root || !!this.parent?.shown); }
  get textContent(): string { return this.childNodes.map((child) => (typeof child === 'string' ? child : child.textContent)).join(''); }
  set textContent(value: string) { this.replaceChildren(value); }

  remove(): void {
    if (Fake.active && this.contains(Fake.active)) Fake.active = undefined;
    const at = this.parent?.childNodes.indexOf(this) ?? -1;
    if (at >= 0) this.parent?.childNodes.splice(at, 1);
    this.parent = undefined;
  }
  insertBefore(node: Fake, before: Fake | null): void {
    node.remove();
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, node);
    node.parent = this;
  }
  append(...nodes: (Fake | string)[]): void {
    for (const node of nodes) {
      if (typeof node === 'string') this.childNodes.push(node);
      else this.insertBefore(node, null);
    }
  }
  appendChild(node: Fake): void { this.append(node); }
  replaceChildren(...nodes: (Fake | string)[]): void {
    for (const child of this.children) child.remove();
    this.childNodes.length = 0;
    this.append(...nodes);
  }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  setAttribute(name: string, value: string): void { this.attrs.set(name, value); }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  toggleAttribute(name: string, on: boolean): void {
    if (on) this.attrs.set(name, '');
    else this.attrs.delete(name);
  }
  addEventListener(type: string, run: (event: Fired) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), run]);
  }
  fire(type: string, key?: string): Fired {
    const event: Fired = { key, defaultPrevented: false, preventDefault() { event.defaultPrevented = true; } };
    for (const run of this.listeners.get(type) ?? []) run(event);
    return event;
  }
  click(): void { if (!this.disabled) this.fire('click'); }
  focus(): void { if (this.shown && !this.disabled) Fake.active = this; }
  scrollIntoView(): void {}
  contains(other: Fake): boolean { return other === this || this.children.some((child) => child.contains(other)); }
  all(): Fake[] { return this.children.flatMap((child) => [child, ...child.all()]); }
  matches(selector: string): boolean {
    if (selector === ':focus') return Fake.active === this;
    if (selector === ':focus-within') return !!Fake.active && this.contains(Fake.active);
    if (selector.endsWith(':not(:disabled)')) return !this.disabled && this.matches(selector.slice(0, -15));
    const [, tag, name, value] = /^(\w*)(?:\[([\w-]+)(?:="([^"]*)")?\])?$/.exec(selector) ?? [];
    if (tag === undefined) throw new Error('Unsupported selector ' + selector);
    return (!tag || tag === this.tag) && (!name || (this.attrs.has(name) && (value === undefined || this.attrs.get(name) === value)));
  }
  querySelectorAll(selector: string): Fake[] { return this.all().filter((child) => child.matches(selector)); }
  querySelector(selector: string): Fake | null { return this.querySelectorAll(selector)[0] ?? null; }
}
const attribute = (key: string): string => 'data-' + key.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase());

const hadDocument = 'document' in globalThis;
beforeAll(() => {
  if (hadDocument) throw new Error('These tests bring their own document.');
  Object.assign(globalThis, {
    document: {
      createElement: (tag: string): Fake => new Fake(tag),
      createElementNS: (_space: string, tag: string): Fake => new Fake(tag),
    },
  });
});
afterAll(() => { Reflect.deleteProperty(globalThis, 'document'); });
beforeEach(() => {
  Fake.active = undefined;
  Fake.root = new Fake('div');
});

const settle = (): Promise<void> => Bun.sleep(1);

async function open(family: Family) {
  const view = familyPanel(family);
  Fake.root.append(...(view.nodes as unknown as Fake[]));
  await settle();
  const find = (selector: string, within = Fake.root): Fake => {
    const found = within.querySelector(selector);
    if (!found) throw new Error('Missing ' + selector);
    return found;
  };
  const tab = (name: string): Fake => find(`[data-family-tab="${name}"]`);
  const pane = (name: string): Fake => find(`[data-family-view="${name}"]`);
  const rows = (name: string, group: string): string[] =>
    find(`[data-family-items="${group}"]`, pane(name)).children.map((li) => find('[data-family-item]', li).textContent);
  return { view, find, tab, pane, rows };
}

/** A family whose calls are recorded and whose access can be changed. */
function watched(overrides: Partial<Family> = {}) {
  const demo = sampleFamily();
  const reads: string[] = [];
  const writes: string[] = [];
  const family: Family = {
    ...demo,
    items(list) { reads.push(list); return demo.items(list); },
    addItem(list, title) { writes.push(`add ${list} ${title}`); return demo.addItem(list, title); },
    check(list, id, done) { writes.push(`check ${list} ${done}`); return demo.check(list, id, done); },
    ...overrides,
  };
  return { family, reads, writes };
}

test('opens on the calendar, counts what is still open on each list and writes nothing', async () => {
  const { family, reads, writes } = watched();
  const { tab, pane, find } = await open(family);
  expect(tab('calendar').getAttribute('aria-pressed')).toBe('true');
  expect(pane('calendar').shown).toBe(true);
  expect(['todo', 'shopping', 'chores'].some((name) => pane(name).shown)).toBe(false);
  expect(tab('todo').textContent).toBe('To-do Open tasks 3');
  expect(tab('chores').textContent).toBe('Chores Open tasks 3');
  // Shopping is counted, but never called tasks.
  expect(tab('shopping').textContent).toBe('Shopping Items to buy 3');
  expect(reads.sort()).toEqual(['chores', 'shopping', 'todo']);
  expect(writes).toEqual([]);

  const tasks = find('[data-family-tasks="todo"]');
  expect(tasks.querySelectorAll('li').map((li) => li.textContent)).toEqual(['Pack the picnic blanket', 'Return library books', 'Book a bike service']);
  expect(Fake.root.querySelector('[data-family-tasks="shopping"]')).toBeNull();
});

test('All tasks opens the list and moves focus to its tab', async () => {
  const { find, pane, tab } = await open(watched().family);
  const all = find('[data-act="family-all-tasks"]', find('[data-family-tasks="chores"]'));
  expect(all.getAttribute('aria-label')).toBe('All tasks, Chores');
  all.focus();
  all.click();
  expect(pane('chores').shown).toBe(true);
  expect(pane('calendar').shown).toBe(false);
  expect(Fake.active).toBe(tab('chores'));
});

test('ticking a task keeps both groups, the counts and the calendar in sync', async () => {
  const { family, writes } = watched();
  const { find, pane, rows, tab } = await open(family);
  tab('todo').click();
  await settle();
  const todo = pane('todo');
  expect(rows('todo', 'open')).toHaveLength(3);
  expect(rows('todo', 'completed')).toEqual(['Charge the speaker']);
  expect(find('[data-family-items="completed"]', todo).shown).toBe(false);

  const first = find('[data-family-item]', find('[data-family-items="open"]', todo));
  first.focus();
  first.click();
  expect(first.getAttribute('aria-checked')).toBe('true');
  expect(tab('todo').textContent).toBe('To-do Open tasks 2');
  await settle();
  expect(writes).toEqual(['check todo true']);
  const toggle = find('[data-act="family-completed"]', todo);
  expect(toggle.textContent).toBe('Show completed2');
  expect(Fake.active).toBe(toggle);
  expect(find('[data-family-tasks="todo"]').querySelectorAll('li')).toHaveLength(2);

  expect(rows('todo', 'open')).toEqual(['Return library books', 'Book a bike service']);
  expect(rows('todo', 'completed')).toEqual(['Pack the picnic blanket', 'Charge the speaker']);
  toggle.click();
  first.click();
  await settle();
  expect(rows('todo', 'open')).toHaveLength(3);
  expect(toggle.textContent).toBe('Hide completed1');
});

test('completed items fold away and stay checkboxes', async () => {
  const { find, pane, tab } = await open(watched().family);
  tab('shopping').click();
  await settle();
  const shopping = pane('shopping');
  const toggle = find('[data-act="family-completed"]', shopping);
  const done = find('[data-family-items="completed"]', shopping);
  expect(toggle.getAttribute('aria-controls')).toBe(done.getAttribute('id'));
  expect(toggle.textContent).toBe('Show completed1');
  toggle.click();
  expect(toggle.textContent).toBe('Hide completed1');
  expect(done.shown).toBe(true);
  const box = find('[data-family-item]', done);
  expect([box.getAttribute('role'), box.getAttribute('aria-checked')]).toEqual(['checkbox', 'true']);
  toggle.click();
  expect(done.shown).toBe(false);
});

test('a finished list says so, and an empty one keeps its own words', async () => {
  const lists: Record<string, FamilyItem[]> = { todo: [{ id: '1', title: 'Sweep', done: true }] };
  const { find, pane, tab } = await open(watched({ items: async (list) => lists[list] ?? [] }).family);
  const words = (name: string): string => pane(name).querySelectorAll('p').filter((p) => p.getAttribute('role') === 'status')[0].textContent;
  expect(words('todo')).toBe('No open tasks');
  expect(words('chores')).toBe('Nothing on this list yet');
  expect(tab('todo').querySelectorAll('span').some((span) => span.getAttribute('class') === 'family-count' && span.shown)).toBe(false);
  expect(find('[data-family-tasks="todo"]').textContent).toContain('No open tasks');
});

test('permissions still decide what can be added or ticked', async () => {
  const { family, writes } = watched({ canAdd: () => false, canCheck: () => false });
  const { find, pane, tab } = await open(family);
  expect(find('[data-act="family-add-event"]').shown).toBe(false);
  tab('todo').click();
  await settle();
  const box = find('[data-family-item]', pane('todo'));
  expect(box.disabled).toBe(true);
  box.click();
  expect(find('form', pane('todo')).shown).toBe(false);
  expect(writes).toEqual([]);
});

test('drafts survive switching views and reports from the home', async () => {
  const { family } = watched();
  const { find, pane, tab, view } = await open(family);
  find('[data-act="family-add-event"]').click();
  const title = find('[data-family-field="title"]');
  title.value = 'Dentist';
  tab('todo').click();
  await settle();
  const input = find('[data-family-input="todo"]', pane('todo'));
  input.value = 'Buy stamps';
  view.sync(sample());
  tab('calendar').click();
  await settle();
  view.sync(sample());
  expect(title.shown).toBe(true);
  expect(title.value).toBe('Dentist');
  expect(input.value).toBe('Buy stamps');
  // Escape leaves the draft, not the whole panel.
  expect(find('form', pane('calendar')).fire('keydown', 'Escape').defaultPrevented).toBe(true);
  expect(title.shown).toBe(false);
});

test('a list that goes away loses its count and its tasks', async () => {
  let up = true;
  const demo = sampleFamily();
  const { family } = watched({
    available: (source) => source !== 'todo' || up,
    items: (list) => (list === 'todo' && !up ? Promise.reject(new Error('Unavailable')) : demo.items(list)),
  });
  const { find, tab, view } = await open(family);
  const count = (): Fake => find('[data-family-tasks="todo"]');
  expect(count().querySelectorAll('li')).toHaveLength(3);
  up = false;
  view.sync(sample());
  await settle();
  expect(count().querySelectorAll('li')).toHaveLength(0);
  expect(count().textContent).toContain('Unavailable');
  expect(tab('todo').querySelectorAll('span').filter((span) => span.getAttribute('class') === 'family-count')[0].shown).toBe(false);
  expect(tab('chores').textContent).toBe('Chores Open tasks 3');
  up = true;
  view.sync(sample());
  await settle();
  expect(count().querySelectorAll('li')).toHaveLength(3);
});

test('today is named, and its events are titled in the week and counted for screen readers', async () => {
  const { find } = await open(watched().family);
  const today = find(`[data-family-day="${localDay()}"]`);
  expect(today.getAttribute('aria-label')).toMatch(/, 3 events, Dinner$/);
  expect(today.textContent).toContain('Swimming lessons');
  expect(find('h4', find('[data-family-view="calendar"]')).textContent).toMatch(/^Today · /);
});

test('ingredients added from a dinner reach the shopping count', async () => {
  const { find, tab } = await open(watched().family);
  find(`[data-family-dinner="${localDay()}"]`).click();
  await settle();
  find('[data-act="family-add-ingredients"]').click();
  await settle();
  // Sourdough is already waiting. Apples and strawberries are new.
  expect(tab('shopping').textContent).toBe('Shopping Items to buy 5');
});

test('full screen covers the home but never the dock', async () => {
  const css = await Bun.file('src/dashboard/full.css').text();
  expect(css).toMatch(/\.app\[data-panel-full\] > \.panel \{\s*grid-area: 1 \/ 1 \/ dock-start \/ -1;/);
  const covered = css.match(/\.app\[data-panel-full\] > :is\(([^)]*)\) \{\s*visibility: hidden;/)?.[1];
  expect(covered).toBe('.bar, .summary, .stage-area, .quick');
});

test('a calendar task opens its list without marking the task complete', async () => {
  const { family, writes } = watched();
  const { find, pane } = await open(family);
  find('[data-act="family-open-task"]', find('[data-family-tasks="todo"]')).click();
  await settle();
  expect(pane('todo').shown).toBe(true);
  expect(writes).toEqual([]);
});

test('a home with only shopping can see its actual list on the calendar', async () => {
  const { family, reads, writes } = watched({ tabs: ['calendar', 'shopping'] });
  const { find, pane } = await open(family);
  const preview = find('[data-family-tasks="shopping"]', pane('calendar'));
  expect(preview.textContent).toContain('Items to buy');
  expect(preview.textContent).toContain('All items');
  expect(preview.textContent).not.toContain('Open tasks');
  expect(reads).toEqual(['shopping']);
  find('[data-act="family-open-task"]', preview).click();
  expect(pane('shopping').shown).toBe(true);
  expect(writes).toEqual([]);
});
