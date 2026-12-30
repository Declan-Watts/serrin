import { expect, test } from 'bun:test';
import { listenForBack } from '../src/bridge/frame';
import { goBack } from '../src/ui/dom';

test('Back closes just the focused popup, then its editor, then the section, without clicking a control', () => {
  const closed: string[] = [];
  const dialogs = ['editor', 'confirm'].map(name => ({
    close() { closed.push(name); dialogs.splice(dialogs.indexOf(this), 1); },
    click() { throw Error('An action was pressed'); },
  }));
  const root = {
    querySelector: (selector: string) => selector.includes(':focus-within') ? dialogs[1] : null,
    querySelectorAll: () => dialogs,
  } as unknown as HTMLElement;
  const home = () => closed.push('section');
  expect(goBack(root, home)).toBe(true);
  expect(closed).toEqual(['confirm']);
  expect(goBack(root, home)).toBe(true);
  expect(closed).toEqual(['confirm', 'editor']);
  expect(goBack(root, home)).toBe(true);
  expect(goBack(root)).toBe(false);
  expect(closed).toEqual(['confirm', 'editor', 'section']);
});

test('Back uses the inline editor Escape handler before going Home', () => {
  const editor = new EventTarget();
  let escaped = false;
  editor.addEventListener('keydown', event => {
    escaped = (event as KeyboardEvent).key === 'Escape';
    event.preventDefault();
  });
  const root = {
    querySelector: (selector: string) => selector.includes('.family-editor') ? editor : null,
    querySelectorAll: () => [],
  } as unknown as HTMLElement;
  class Key extends Event {
    constructor(type: string, init: KeyboardEventInit) { super(type, init); Object.assign(this, { key: init.key }); }
  }
  Object.assign(globalThis, { KeyboardEvent: Key });
  try {
    expect(goBack(root, () => { throw Error('Section closed too'); })).toBe(true);
    expect(escaped).toBe(true);
  } finally { Reflect.deleteProperty(globalThis, 'KeyboardEvent'); }
});

test('only a visible, connected card consumes a handled Back, once per event and only until removal', () => {
  const page = new EventTarget();
  const session = new AbortController();
  const box = { top: 0, bottom: 844, left: 0, right: 390, width: 390, height: 844 };
  const view = { inert: false, isConnected: true, checkVisibility: () => true, getBoundingClientRect: () => box };
  const send = () => !page.dispatchEvent(new Event('serrin-back', { cancelable: true }));
  let calls = 0;
  Object.assign(globalThis, { window: page, document: { hidden: false }, innerHeight: 844, innerWidth: 390 });
  try {
    const listen = () => listenForBack(view as unknown as HTMLElement, session.signal, () => ++calls > 1);
    listen();
    view.inert = true;
    expect(send()).toBe(false);
    view.inert = false;
    view.isConnected = false;
    expect(send()).toBe(false);
    view.isConnected = true;
    view.checkVisibility = () => false;
    expect(send()).toBe(false);
    view.checkVisibility = () => true;
    box.top = 844;
    expect(send()).toBe(false);
    box.top = 0;
    expect(calls).toBe(0);
    expect(send()).toBe(false);
    listen();
    expect(send()).toBe(true);
    expect(calls).toBe(2);
    session.abort();
    expect(send()).toBe(false);
    expect(calls).toBe(2);
  } finally {
    for (const key of ['window', 'document', 'innerHeight', 'innerWidth']) Reflect.deleteProperty(globalThis, key);
  }
});

test('only kiosk panels cover the HA toolbar and fill the viewport', async () => {
  const source = await Bun.file('src/install.ts').text();
  expect(source).toContain("toggleAttribute('kiosk', hass.kioskMode === true)");
  expect(source).toMatch(/:host\(\[panel\]\) \.card \{[^}]*100dvh - var\(--header-height, 56px\)/);
  expect(source).toContain(':host([panel][kiosk]) { position: fixed; inset: 0;');
  expect(source).toContain(':host([panel][kiosk]) .card { height: 100%; }');
});
