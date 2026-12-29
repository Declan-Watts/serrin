import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import type { HassEntity } from '../src/bridge/hass';
import type { StoredButton } from '../src/dashboard/actions';
import { appliances } from '../src/dashboard/appliances';
import { search } from '../src/dashboard/button-editor';
import { buttonTools } from '../src/dashboard/button-row';
import type { Buttons, Outcome, ShownButton } from '../src/dashboard/buttons';
import { copy } from '../src/dashboard/copy';
import type { Source } from '../src/dashboard/shared';
import { sample } from '../src/simulator';

type Fired = Record<string, unknown> & { stopped: boolean };

/** Just enough of a page to press the buttons, with capture before bubble and dialogs that report closing. */
class Fake {
  static active: Fake | undefined;
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style = { setProperty() {}, translate: '' };
  readonly nodes: (Fake | string)[] = [];
  parent: Fake | undefined;
  value = '';
  checked = false;
  open = false;
  title = '';
  scrollTop = 0;
  box = { left: 0, right: 0, top: 0, bottom: 0 };
  /** How often it was put somewhere. */
  placed = 0;
  private readonly listeners: { type: string; capture: boolean; run(event: Fired): void }[] = [];
  constructor(readonly tag: string) {}
  get children(): Fake[] { return this.nodes.filter(node => typeof node !== 'string'); }
  get hidden(): boolean { return this.attrs.has('hidden'); }
  set hidden(on: boolean) { this.toggleAttribute('hidden', on); }
  get disabled(): boolean { return this.attrs.has('disabled'); }
  set disabled(on: boolean) { this.toggleAttribute('disabled', on); }
  get textContent(): string { return this.nodes.map(node => typeof node === 'string' ? node : node.textContent).join(''); }
  set textContent(value: string) { this.replaceChildren(value); }
  remove(): void {
    const at = this.parent?.nodes.indexOf(this) ?? -1;
    if (at >= 0) this.parent!.nodes.splice(at, 1);
    this.parent = undefined;
    if (Fake.active && (Fake.active === this || this.all().includes(Fake.active))) Fake.active = undefined;
  }
  insertBefore(node: Fake, before: Fake | null): void {
    node.remove();
    this.nodes.splice(before ? this.nodes.indexOf(before) : this.nodes.length, 0, node);
    node.parent = this;
    node.placed++;
  }
  append(...nodes: (Fake | string)[]): void {
    for (const node of nodes) if (typeof node === 'string') this.nodes.push(node); else this.insertBefore(node, null);
  }
  appendChild(node: Fake): void { this.append(node); }
  replaceChildren(...nodes: (Fake | string)[]): void {
    for (const child of this.children) child.remove();
    this.nodes.length = 0;
    this.append(...nodes);
  }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  setAttribute(name: string, value: string): void { this.attrs.set(name, value); }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  toggleAttribute(name: string, on: boolean): void { if (on) this.attrs.set(name, ''); else this.attrs.delete(name); }
  addEventListener(type: string, run: (event: Fired) => void, capture = false): void { this.listeners.push({ type, capture, run }); }
  focus(): void { Fake.active = this; }
  blur(): void { Fake.active = undefined; }
  showModal(): void { this.open = true; }
  close(): void {
    if (!this.open) return;
    this.open = false;
    this.fire('close');
  }
  measure: (() => Fake['box']) | undefined;
  getBoundingClientRect() { return this.measure?.() ?? this.box; }
  all(): Fake[] { return this.children.flatMap(child => [child, ...child.all()]); }
  fire(type: string, extra: object = {}): Fired {
    const event: Fired = { type, target: this, stopped: false, preventDefault() { event.prevented = true; },
      stopImmediatePropagation() { event.stopped = true; }, ...extra };
    const path: Fake[] = [];
    for (let at: Fake | undefined = this; at; at = at.parent) path.push(at);
    const visit = (at: Fake, capture: boolean): void => {
      for (const item of at.listeners) if (item.type === type && item.capture === capture && !event.stopped) item.run(event);
    };
    for (const at of [...path].reverse()) visit(at, true);
    if (type === 'click' || type === 'pointerdown') for (const at of path) visit(at, false);
    else visit(this, false);
    return event;
  }
  /** A finger. `click()` in the tests below is a keyboard. */
  tap(x = 500, y = 500): void {
    if (this.disabled) return;
    this.fire('pointerdown');
    this.fire('click', { detail: 1, clientX: x, clientY: y });
  }
  click(): void { if (!this.disabled) this.fire('click', { detail: 0 }); }
  type(value: string): void { this.value = value; this.fire('input'); }
}

const hadDocument = 'document' in globalThis;
let now = 0;
let clock: { mockRestore(): void };
beforeAll(() => {
  if (hadDocument) throw new Error('These tests bring their own document.');
  Object.assign(globalThis, { innerHeight: 800, document: {
    createElement: (tag: string): Fake => new Fake(tag), createElementNS: (_space: string, tag: string): Fake => new Fake(tag),
  } });
});
afterAll(() => { for (const name of ['document', 'innerHeight']) Reflect.deleteProperty(globalThis, name); });
beforeEach(() => {
  now = 10_000;
  clock = spyOn(performance, 'now').mockImplementation(() => now);
  Fake.active = undefined;
});
afterEach(() => { clock.mockRestore(); jest.useRealTimers(); });

const settled = (): Promise<void> => Bun.sleep(1);
const shown = (id: string, extra: Partial<ShownButton> = {}): ShownButton =>
  ({ id, name: 'Button ' + id, primary: false, confirm: false, enabled: true, busy: false, own: false, revision: 'r1', ...extra });

function open(items: ShownButton[], { admin = true, manage = true } = {}) {
  const now = {
    items, admin, online: true, next: 0, answer: { ok: true } as Outcome, reads: 0,
    stored: undefined as StoredButton | undefined,
    save: async (): Promise<Outcome> => ({ ok: true }),
  };
  const pressed: string[] = [], notes: string[] = [], removed: string[] = [];
  const saved: { key: string; button: StoredButton; opened: string | null }[] = [];
  const watchers = new Set<() => void>();
  const desk: Buttons = {
    list: () => ({ buttons: now.items, ...(now.next && { next: now.next }) }),
    async press(key, id, revision) { pressed.push(key + ' ' + id + (revision === 'r1' ? '' : ' ' + revision)); return now.answer; },
    watch(run) { watchers.add(run); return () => { watchers.delete(run); }; },
    refresh() { now.reads++; },
    editable: () => now.admin,
    stored: () => now.stored && { button: now.stored, revision: 'r1' },
    save(key, button, opened) { saved.push({ key, button, opened }); return now.save(); },
    async remove(_key, id, opened) { removed.push(id + ' ' + opened); return now.save(); },
    choices: () => ({
      things: [
        { id: 'script.goodnight', name: 'Goodnight', kind: 'Script', actions: [{ action: 'script.turn_on', name: 'Run' }] },
        { id: 'lock.front', name: 'Front door', kind: 'Lock', actions: [{ action: 'lock.lock', name: 'Lock' }, { action: 'lock.unlock', name: 'Unlock' }] },
      ],
      actions: [{ id: 'light.turn_on', name: 'Turn on light' }, { id: 'homeassistant.restart', name: 'Restart' }],
      targets: Array.from({ length: 1200 }, (_, i) => ({ id: 'light.lamp_' + i, name: 'Lamp ' + i })),
    }),
  };
  const source = { online: () => now.online, notify: (note: string) => notes.push(note), timeZone: 'UTC' } as unknown as Source;
  const tools = buttonTools(source, desk);
  const row = tools.row('fan.vent', manage);
  const el = row.el as unknown as Fake;
  const [editor, ask] = tools.nodes as unknown as [Fake, Fake];
  const within = (root: Fake, name: string, value?: string): Fake => {
    const found = root.all().find(item => item.attrs.get(name) === value || value === undefined && item.attrs.has(name));
    if (!found) throw new Error(`Missing ${name} ${value}`);
    return found;
  };
  return {
    now, row, el, editor, ask, pressed, notes, removed, saved, watchers, tools,
    face: (id: string) => within(el, 'data-button', id), act: (id: string) => within(el, 'data-act', id),
    answer: (id: string) => within(ask, 'data-act', id), field: (name: string, value: string) => within(editor, name, value),
    faces: () => el.all().filter(item => item.attrs.has('data-button')).map(item => item.textContent),
  };
}
const later = (): void => { now += 1000; };

test('an update keeps the element and focus of every button that stays', () => {
  const { now: home, row, face, faces } = open([shown('a'), shown('b', { icon: 'play' }), shown('c')]);
  const [a, b] = [face('a'), face('b')];
  b.focus();
  const placed = b.placed;
  home.items = [shown('a', { enabled: false, hint: 'Not yet' }), shown('b', { icon: 'pause', name: 'Renamed' }), shown('c')];
  row.sync();
  row.sync();
  expect([face('a'), face('b')]).toEqual([a, b]);
  expect(Fake.active).toBe(b);
  expect(b.placed).toBe(placed);
  expect(a.disabled).toBe(true);
  home.items = [shown('b'), shown('c'), shown('d')];
  row.sync();
  expect(faces()).toEqual(['Button b', 'Button c', 'Button d']);
  expect(face('b')).toBe(b);
  expect(b.placed).toBe(placed);
});

test('a press runs once, and Home Assistant’s answer is shown with the button’s name', async () => {
  const { now: home, row, face, pressed, notes } = open([shown('a')]);
  later();
  home.answer = { ok: false, message: 'Close the door first' };
  face('a').tap();
  await settled();
  expect(pressed).toEqual(['fan.vent a']);
  expect(notes).toEqual(['Button a: Close the door first']);
  home.items = [shown('a', { busy: true })];
  row.sync();
  expect(face('a').getAttribute('aria-busy')).toBe('true');
  face('a').tap();
  await settled();
  expect(pressed).toHaveLength(1);
});

test('the second half of a double tap presses nothing that has just appeared', () => {
  const { now: home, row, face, pressed } = open([shown('a')]);
  face('a').tap();
  expect(pressed).toHaveLength(0);
  later();
  // Another button takes this one's place.
  home.items = [shown('b')];
  row.sync();
  face('b').tap();
  expect(pressed).toHaveLength(0);
  later();
  face('b').tap();
  expect(pressed).toEqual(['fan.vent b']);
});

test('a question needs its own, later press, away from where the first one was', () => {
  const { face, ask, answer, pressed } = open([shown('a', { confirm: true })]);
  later();
  const yes = answer('ask-confirm');
  yes.box = { left: 480, right: 600, top: 480, bottom: 530 };
  face('a').tap(500, 500);
  expect(ask.open).toBe(true);
  expect(ask.attrs.has('data-flip')).toBe(true);
  // The browser's late click for the press that opened it.
  yes.fire('click', { detail: 1 });
  yes.tap();
  expect(pressed).toHaveLength(0);
  expect(ask.open).toBe(true);
  expect(Fake.active).toBe(answer('ask-cancel'));
  later();
  yes.tap();
  expect(ask.open).toBe(false);
  expect(pressed).toEqual(['fan.vent a']);
  // A tap that also lands on the button below the closed question.
  face('a').tap(100, 100);
  expect(ask.open).toBe(false);
  later();
  face('a').tap(100, 100);
  expect(ask.attrs.has('data-flip')).toBe(false);
  later();
  answer('ask-cancel').tap();
  expect(pressed).toHaveLength(1);
});

/** Lays the two answers out as the style sheet does, so flipping and moving the dialog change what is measured. */
function layout(ask: Fake, answer: (id: string) => Fake, { left = 440, width = 180, gap = 10, top = 400 } = {}): void {
  const by = (): number => Number(/ (-?\d+)px/.exec(ask.style.translate)?.[1] ?? 0);
  const at = (second: boolean) => () => {
    const from = left + (second ? width + gap : 0);
    return { left: from, right: from + width, top: top + by(), bottom: top + 52 + by() };
  };
  answer('ask-confirm').measure = () => at(!ask.attrs.has('data-flip'))();
  answer('ask-cancel').measure = () => at(ask.attrs.has('data-flip'))();
  ask.measure = () => ({ left: left - 20, right: left + 2 * width + gap + 20, top: top - 120 + by(), bottom: top + 74 + by() });
}

test('the confirming answer ends up clear of the press, wherever that was', () => {
  for (const [name, size] of Object.entries({ tablet: {}, phone: { left: 36, width: 154 }, high: { top: 130 }, low: { top: 720 } })) {
    const { face, ask, answer } = open([shown('a', { confirm: true })]);
    later();
    layout(ask, answer, size);
    const yes = answer('ask-confirm');
    for (let x = 0; x <= 1280; x += 7) for (let y = 0; y <= 800; y += 9) {
      face('a').tap(x, y);
      const box = yes.getBoundingClientRect(), dialog = ask.getBoundingClientRect();
      const clear = Math.max(box.left - x, x - box.right, box.top - y, y - box.bottom);
      if (!(clear >= 24) || dialog.top < 0 || dialog.bottom > 800) throw new Error(`${name} ${x},${y}: ${JSON.stringify([box, dialog])}`);
      ask.close();
      later();
    }
    // In the gap between the answers neither order is enough, so the dialog moves.
    face('a').tap((size as { left?: number }).left === 36 ? 195 : 625, ('top' in size ? size.top! : 400) + 20);
    expect(ask.style.translate).not.toBe('');
  }
});

test('a question goes away when its button changes or leaves, and never runs something else', () => {
  const { now: home, row, face, ask, answer, pressed } = open([shown('a', { confirm: true })]);
  const cases: [ShownButton[], boolean][] = [[[shown('a', { confirm: true, revision: 'r2' })], false], [[], false],
    [[shown('a', { confirm: true, enabled: false }), shown('b')], true]];
  for (const [items, stays] of cases) {
    home.items = [shown('a', { confirm: true })];
    row.sync();
    later();
    face('a').tap();
    expect(ask.open).toBe(true);
    home.items = items;
    row.sync();
    expect(ask.open).toBe(stays);
    if (!stays) { later(); answer('ask-confirm').tap(); }
  }
  expect(pressed).toHaveLength(0);
  row.dispose();
  expect(ask.open).toBe(false);
});

test('a button that becomes another action under a finger does not run', () => {
  const { now: home, row, face, pressed } = open([shown('a')]);
  later();
  face('a').fire('pointerdown');
  home.items = [shown('a', { revision: 'r2' })];
  row.sync();
  face('a').fire('click', { detail: 1 });
  expect(pressed).toHaveLength(0);
  face('a').tap();
  expect(pressed).toEqual(['fan.vent a r2']);
});

test('a button that becomes another action under a held key does not run', () => {
  const { now: home, row, face, pressed } = open([shown('a')]);
  later();
  face('a').fire('keydown', { key: ' ', repeat: false });
  home.items = [shown('a', { revision: 'r2' })];
  row.sync();
  face('a').fire('keydown', { key: 'Shift', repeat: false });
  face('a').fire('click', { detail: 0 });
  expect(pressed).toHaveLength(0);
  // A screen reader presses without a key.
  face('a').fire('click', { detail: 0 });
  expect(pressed).toEqual(['fan.vent a r2']);
});

test('a held key presses once', () => {
  const { face, ask } = open([shown('a')]);
  for (const target of [face('a'), ask]) for (const key of ['Enter', ' ']) {
    expect(target.fire('keydown', { key, repeat: false }).prevented).toBeUndefined();
    expect(target.fire('keydown', { key, repeat: true }).prevented).toBe(true);
  }
  expect(face('a').fire('keydown', { key: 'Tab', repeat: true }).prevented).toBeUndefined();
});

test('a short disconnect does not turn editing into running', () => {
  const { now: home, row, act, face, editor, pressed, notes } = open([shown('a', { own: true })]);
  later();
  act('button-edit').click();
  // The press that ends edit mode must not run the button on its second tap either.
  home.online = home.admin = false;
  home.items = [shown('a', { own: true, enabled: false })];
  row.sync();
  later();
  face('a').tap();
  expect([editor.open, notes.length]).toEqual([false, 0]);
  home.online = home.admin = true;
  home.items = [shown('a', { own: true })];
  row.sync();
  home.stored = { id: 'a', name: 'Button a', action: 'planner.go' };
  face('a').tap();
  expect(editor.open).toBe(true);
  editor.close();
  later();
  act('button-edit').tap();
  face('a').tap();
  expect(pressed).toHaveLength(0);
  later();
  face('a').tap();
  expect(pressed).toEqual(['fan.vent a']);
});

test('only an administrator sees the controls, and an empty row takes no space', () => {
  const guest = open([shown('a', { own: true })], { admin: false });
  expect(guest.act('button-add').parent!.hidden).toBe(true);
  expect(guest.el.hidden).toBe(false);
  guest.now.items = [];
  guest.row.sync();
  expect(guest.el.hidden).toBe(true);
  expect(open([], { manage: false }).el.hidden).toBe(true);
  const admin = open([shown('a')]);
  expect(admin.act('button-add').parent!.hidden).toBe(false);
  // Buttons from the configuration cannot be edited here.
  expect(admin.act('button-edit').hidden).toBe(true);
});

test('while editing, a press opens the editor and runs nothing', () => {
  const { now: home, act, face, editor, pressed, field, saved } = open([shown('#0'), shown('a', { own: true })]);
  later();
  home.stored = { id: 'a', name: 'Button a', action: 'lock.unlock', target: ['lock.front'], icon: 'star' };
  act('button-edit').click();
  expect(face('#0').disabled).toBe(true);
  later();
  face('a').tap();
  expect(editor.open).toBe(true);
  expect(field('data-field', 'name').value).toBe('Button a');
  expect(field('data-verb', 'lock.unlock').getAttribute('aria-pressed')).toBe('true');
  expect(field('data-icon', 'star').getAttribute('aria-pressed')).toBe('true');
  // Its maker turned the question off, so opening it leaves that alone.
  expect(field('data-field', 'confirm').checked).toBe(false);
  field('data-act', 'button-save').click();
  expect(saved).toEqual([{ key: 'fan.vent', button: home.stored, opened: 'r1' }]);
  expect(pressed).toHaveLength(0);
});

test('a new button is found, named and saved without running', async () => {
  const { act, editor, field, saved, pressed, row, now: home } = open([]);
  act('button-add').click();
  expect(editor.open).toBe(true);
  // Opening must not bring up a keyboard over the form.
  expect(Fake.active?.tag).toBe('h2');
  const save = field('data-act', 'button-save');
  save.click();
  expect(field('role', 'alert').textContent).toBe(copy.needName);
  field('data-find', 'lock.front').tap();
  const name = field('data-field', 'name');
  expect(name.value).toBe('Front door');
  save.click();
  expect(field('role', 'alert').textContent).toBe(copy.needAction);
  field('data-verb', 'lock.lock').tap();
  expect(field('data-field', 'confirm').checked).toBe(true);
  name.type('  Lock up ');
  // Reports from Home Assistant leave the draft alone.
  home.items = [shown('z')];
  row.sync();
  expect(name.value).toBe('  Lock up ');
  field('data-icon', 'lock').tap();
  // A stray press outside keeps the draft too, as does Escape.
  editor.tap();
  expect(editor.open).toBe(true);
  expect(editor.fire('cancel').prevented).toBe(true);
  save.click();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ key: 'fan.vent', opened: null,
    button: { name: 'Lock up', action: 'lock.lock', target: ['lock.front'], icon: 'lock', confirm: true } });
  expect(saved[0]!.button.id).toMatch(/^[0-9a-f]{24}$/);
  await settled();
  expect(editor.open).toBe(false);
  expect(pressed).toHaveLength(0);
});

test('any action takes targets and data, explains bad JSON, and keeps the draft when saving fails', async () => {
  const { act, field, editor, saved, now: home } = open([]);
  act('button-add').click();
  field('data-field', 'name').type('Dim');
  field('data-what', 'any').tap();
  field('data-find', 'homeassistant.restart').tap();
  expect(field('data-field', 'confirm').checked).toBe(true);
  field('data-what', 'home').tap();
  field('data-what', 'any').tap();
  field('data-find', 'light.turn_on').tap();
  // A long list is cut short, and typing reaches the rest.
  const lamps = () => editor.all().filter(item => item.attrs.get('data-find')?.startsWith('light.lamp_'));
  expect(lamps()).toHaveLength(30);
  field('placeholder', copy.findTarget).type('lamp 1187');
  expect(lamps()).toHaveLength(1);
  lamps()[0]!.tap();
  const data = field('data-field', 'data');
  const save = field('data-act', 'button-save');
  for (const wrong of ['{', '[1]', '4', 'null']) {
    data.type(wrong);
    save.click();
    expect(field('role', 'alert').textContent).toBe(copy.badJson);
    expect(data.getAttribute('aria-invalid')).toBe('true');
  }
  data.type(JSON.stringify({ a: 'x'.repeat(5000) }));
  save.click();
  expect(field('role', 'alert').textContent).toBe(copy.bigJson);
  expect(saved).toHaveLength(0);
  data.type('{"brightness_pct": 40}');
  home.save = async () => ({ ok: false, message: copy.saveNoAnswer });
  save.click();
  await settled();
  expect(editor.open).toBe(true);
  expect(field('role', 'alert').textContent).toBe(copy.saveNoAnswer);
  home.save = async () => ({ ok: true });
  save.click();
  await settled();
  expect(editor.open).toBe(false);
  expect(saved[1]!.button).toMatchObject({ action: 'light.turn_on', target: ['light.lamp_1187'], data: { brightness_pct: 40 } });
  // The same id, so a save that did arrive the first time is not made twice.
  expect(saved[1]!.button.id).toBe(saved[0]!.button.id);
});

test('deleting asks first', async () => {
  const { now: home, act, face, field, ask, answer, editor, removed } = open([shown('a', { own: true })]);
  home.stored = { id: 'a', name: 'Button a', action: 'planner.go' };
  later();
  act('button-edit').click();
  later();
  face('a').tap();
  field('data-act', 'button-delete').tap();
  expect(ask.open).toBe(true);
  answer('ask-confirm').tap();
  expect(removed).toHaveLength(0);
  later();
  answer('ask-confirm').tap();
  await settled();
  expect(removed).toEqual(['a r1']);
  expect(editor.open).toBe(false);
});

test('a row reads again when it opens, and stops when it goes', () => {
  const { now: home, row, watchers } = open([shown('a')]);
  expect(home.reads).toBe(1);
  row.sync();
  expect(home.reads).toBe(1);
  row.dispose();
  expect(watchers.size).toBe(0);
});

test('another action or mode starts without the old targets and data', () => {
  const { act, field, editor, saved } = open([]);
  act('button-add').click();
  field('data-field', 'name').type('Dim');
  const pick = (id: string): void => field('data-find', id).tap();
  const chips = (): number => editor.all().filter(item => item.attrs.has('data-target')).length;
  const change = (): void => editor.all().filter(item => item.tag === 'button' && item.textContent === copy.change).at(-1)!.tap();
  const fill = (): void => { pick('light.lamp_1'); field('data-field', 'data').type('{"a": 1}'); };
  field('data-what', 'any').tap();
  pick('light.turn_on');
  fill();
  change();
  pick('light.turn_on');
  expect([chips(), field('data-field', 'data').value]).toEqual([1, '{"a": 1}']);
  change();
  pick('homeassistant.restart');
  expect([chips(), field('data-field', 'data').value]).toEqual([0, '']);
  fill();
  field('data-what', 'home').tap();
  field('data-what', 'any').tap();
  pick('homeassistant.restart');
  expect([chips(), field('data-field', 'data').value]).toEqual([0, '']);
  field('data-act', 'button-save').click();
  expect(saved[0]!.button).not.toHaveProperty('target');
  expect(saved[0]!.button).not.toHaveProperty('data');
});

test('a suggested name says what happens, and a typed one stays', () => {
  const { act, field, editor } = open([]);
  act('button-add').click();
  const name = field('data-field', 'name');
  field('data-find', 'script.goodnight').tap();
  expect(name.value).toBe('Goodnight');
  editor.all().filter(item => item.tag === 'button' && item.textContent === copy.change)[0]!.tap();
  field('data-find', 'lock.front').tap();
  field('data-verb', 'lock.unlock').tap();
  expect(name.value).toBe('Unlock Front door');
  field('data-verb', 'lock.lock').tap();
  expect(name.value).toBe('Lock Front door');
  name.type('Night');
  field('data-verb', 'lock.unlock').tap();
  expect(name.value).toBe('Night');
});

test('nothing in the form can change while a save or delete is on its way', async () => {
  const { now: home, act, face, field, editor, answer, saved, removed } = open([shown('a', { own: true })]);
  home.stored = { id: 'a', name: 'Button a', action: 'planner.go' };
  later();
  act('button-edit').click();
  later();
  face('a').tap();
  const save = field('data-act', 'button-save'), erase = field('data-act', 'button-delete'), shut = field('data-act', 'button-editor-close');
  const body = editor.all().find(item => item.attrs.get('class') === 'editor-body')!;
  const locked = (): boolean[] => [body.attrs.has('inert'), erase.disabled, shut.disabled];
  let done: (value: Outcome) => void = () => {};
  home.save = () => new Promise(resolve => { done = resolve; });
  save.click();
  expect(locked()).toEqual([true, true, true]);
  shut.tap();
  editor.tap();
  save.click();
  expect(editor.fire('cancel').prevented).toBe(true);
  expect([editor.open, saved.length]).toEqual([true, 1]);
  done({ ok: false, message: copy.clash });
  await settled();
  expect(locked()).toEqual([false, false, false]);
  expect(field('role', 'alert').textContent).toBe(copy.clash);
  erase.tap();
  later();
  answer('ask-confirm').tap();
  expect(locked()).toEqual([true, true, true]);
  done({ ok: true });
  await settled();
  expect([editor.open, removed]).toEqual([false, ['a r1']]);
});

test('a row draws again when a time passes, without a report from Home Assistant', () => {
  jest.useFakeTimers();
  const { now: home, row, faces } = open([shown('a')]);
  home.next = Date.now() + 5000;
  row.sync();
  home.items = [shown('b')];
  home.next = 0;
  jest.advanceTimersByTime(4900);
  expect(faces()).toEqual(['Button a']);
  jest.advanceTimersByTime(200);
  expect(faces()).toEqual(['Button b']);
  row.dispose();
});

test('search needs every word and puts names that start with it first', () => {
  const items = ['kitchen light', 'light kitchen', 'lamp'].map(text => ({ text }));
  expect(search(items, ' Light  kit').map(item => item.text)).toEqual(['light kitchen', 'kitchen light']);
  expect(search(items, 'LÁMP')).toHaveLength(1);
  expect(search(items, '')).toHaveLength(3);
});

test('a card shows its status, progress and only the readings that say something', () => {
  const states: Record<string, HassEntity> = {
    'sensor.dishes': { state: 'running', attributes: {} }, 'sensor.percent': { state: '40', attributes: { unit_of_measurement: '%' } },
    'sensor.left': { state: '35', attributes: { unit_of_measurement: 'min' } }, 'sensor.start': { state: 'unknown', attributes: {} },
  };
  const source = { timeZone: 'UTC', online: () => true, state: (id: string) => states[id] } as unknown as Source;
  const view = appliances.build(appliances.parse([{ id: 'sensor.dishes', name: 'Dishwasher', labels: { running: 'Washing' }, progress: 'sensor.percent',
    readings: [{ id: 'sensor.left', name: 'Time left' }, { id: 'sensor.start', name: 'Starts' },
      { id: 'sensor.left', name: 'Late', show: [{ id: 'sensor.dishes', is: 'idle' }] }] }]), source);
  view.sync(sample());
  const card = (view.nodes[0] as unknown as Fake).children[0]!;
  const find = (name: string): Fake => card.all().find(item => item.attrs.get('class') === name)!;
  const facts = (): string[] => find('equipment-lines').children.filter(item => !item.hidden).map(item => item.textContent);
  expect(find('device-status').textContent).toBe('Washing');
  expect(card.dataset.activity).toBe('water');
  expect([find('equipment-bar').hidden, find('appliance-percent').textContent]).toEqual([false, '40%']);
  expect(facts()).toEqual(['Time left35 min']);
  states['sensor.dishes'] = { state: 'idle', attributes: {} };
  states['sensor.percent'] = { state: '100', attributes: { unit_of_measurement: '%' } };
  states['sensor.left'] = { state: 'unavailable', attributes: {} };
  view.sync(sample());
  expect([find('equipment-bar').hidden, find('appliance-percent').hidden, find('equipment-lines').hidden]).toEqual([true, true, true]);
  view.dispose!();
});
