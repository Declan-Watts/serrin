import { afterEach, expect, test } from 'bun:test';
import { listenForReconnect } from '../src/bridge/reconnect';

const raw = { views: [{ cards: [{ type: 'custom:serrin-card', height: 700 }] }, { title: 'Other' }] };

class Panel {
  localName = 'ha-panel-lovelace';
  urlPath = null;
  hass = { locale: {} };
  lovelace = { rawConfig: raw, urlPath: null, mode: 'storage', editMode: false, locale: this.hass.locale };
  _loading = true;
  applied: unknown[] = [];
  _setLovelaceConfig(_config: unknown, value: unknown, _mode: string) { this.applied.push(value); }
}

function fixture() {
  const panel = new Panel();
  const card = {
    parentNode: panel, panel: true, isConnected: true,
    hasAttribute: () => card.panel,
    getBoundingClientRect: () => ({ width: 390, height: 844, top: 0, left: 0, right: 390, bottom: 844 }),
  };
  let expire = () => {};
  const page = Object.assign(new EventTarget(), {
    setTimeout(run: () => void) { expire = run; return 1; }, clearTimeout() { expire = () => {}; },
  });
  Object.assign(globalThis, { window: page, document: { hidden: false }, innerWidth: 390, innerHeight: 844,
    HTMLElement: Panel, ShadowRoot: class {} });
  const session = new AbortController();
  listenForReconnect(card as unknown as HTMLElement, session.signal);
  const heard: string[] = [];
  page.addEventListener('connection-status', e => heard.push((e as CustomEvent<string>).detail));
  const status = async (detail = 'connected') => {
    page.dispatchEvent(Object.assign(new Event('connection-status'), { detail }));
    await Promise.resolve();
  };
  const apply = (value: unknown = structuredClone(raw)) => panel._setLovelaceConfig(value, value, 'storage');
  return { panel, card, status, heard, apply, expire: () => expire(), session };
}

afterEach(() => {
  for (const key of ['window', 'document', 'innerWidth', 'innerHeight', 'HTMLElement', 'ShadowRoot'])
    Reflect.deleteProperty(globalThis, key);
});

test('only a matching reconnect skips replacing the dashboard, with every status delivered once', async () => {
  const { panel, status, heard, apply } = fixture();
  await status();
  apply();
  expect(panel.applied).toEqual([]);
  apply();
  await status('disconnected');
  await status();
  await status('disconnected');
  await status();
  apply();
  expect(heard).toEqual(['connected', 'disconnected', 'connected', 'disconnected', 'connected']);
  expect(panel.applied).toEqual([raw]);
  expect(Object.hasOwn(panel, '_setLovelaceConfig')).toBe(false);
});

test('HA applies changes to the card or another view, transformed config and unexpected data once', async () => {
  const { panel, status, apply } = fixture();
  const card = structuredClone(raw);
  card.views[0].cards![0].height++;
  const other = structuredClone(raw);
  other.views[1].title = 'New title';
  for (const value of [card, other, null]) {
    await status();
    apply(value);
  }
  await status();
  panel._setLovelaceConfig({}, raw, 'storage');
  expect(panel.applied).toEqual([card, other, null, raw]);
});

test('timeout, hidden or non-panel card, editor, missing fetch and ended session leave HA in control', async () => {
  const { panel, card, status, apply, expire, session } = fixture();
  await status();
  expire();
  apply();
  card.isConnected = false;
  await status();
  apply();
  card.isConnected = true;
  card.panel = false;
  await status();
  apply();
  card.panel = true;
  panel.lovelace.editMode = true;
  await status();
  apply();
  panel.lovelace.editMode = false;
  panel._loading = false;
  await status();
  apply();
  panel._loading = true;
  await status();
  session.abort();
  apply();
  await status();
  apply();
  expect(panel.applied).toHaveLength(7);
});
