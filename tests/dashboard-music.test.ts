import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { HassEntity } from '../src/bridge/hass';
import { clock, currentPlayer, music, permits, position, tvs, type MusicConfig, type Station } from '../src/dashboard/music';
import type { Fields, Section, Source } from '../src/dashboard/shared';
import { sample } from '../src/simulator';

/** Just enough of a page to press the controls. */
class Fake {
  static active: Fake | undefined;
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style = { setProperty: () => {} };
  children: (Fake | string)[] = [];
  hidden = false;
  disabled = false;
  value = '';
  src = '';
  private readonly listeners = new Map<string, (() => void)[]>();
  constructor(readonly tag: string) {}
  get valueAsNumber(): number { return Number(this.value); }
  get textContent(): string {
    return this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join('');
  }
  set textContent(value: string) { this.children = [value]; }
  append(...nodes: (Fake | string)[]): void { this.children.push(...nodes); }
  appendChild(node: Fake): void { this.children.push(node); }
  replaceChildren(...nodes: (Fake | string)[]): void { this.children = nodes; }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'hidden') this.hidden = true;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === 'src') this.src = '';
  }
  toggleAttribute(name: string, on: boolean): void {
    if (on) this.attrs.set(name, '');
    else this.attrs.delete(name);
  }
  addEventListener(type: string, run: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), run]);
  }
  fire(type: string): void { for (const run of this.listeners.get(type) ?? []) run(); }
  click(): void { if (!this.disabled) this.fire('click'); }
  focus(): void { Fake.active = this; }
  all(): Fake[] {
    return this.children.flatMap((child) => (typeof child === 'string' ? [] : [child, ...child.all()]));
  }
  matches(): boolean { return Fake.active === this || this.all().some((child) => child === Fake.active); }
  querySelector(tag: string): Fake | null { return this.all().find((child) => child.tag === tag) ?? null; }
}

const hadDocument = 'document' in globalThis;
beforeAll(() => {
  if (hadDocument) throw new Error('These tests bring their own document.');
  const createElement = (tag: string): Fake => new Fake(tag);
  Object.assign(globalThis, {
    document: { createElement, createElementNS: (_space: string, tag: string): Fake => new Fake(tag) },
  });
});
afterAll(() => { Reflect.deleteProperty(globalThis, 'document'); });

let now = 0;
let clockSpy: { mockRestore(): void };
let cleanups: (() => void)[] = [];
beforeEach(() => {
  now = Date.parse('2030-01-01T00:00:00Z');
  clockSpy = spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => {
  cleanups.forEach((run) => run());
  cleanups = [];
  clockSpy.mockRestore();
  Fake.active = undefined;
});

const ALL = 1 | 2 | 4 | 16 | 32 | 128 | 256 | 512 | 4096 | 16384 | 524288;
const A = 'media_player.example_a';
const B = 'media_player.example_b';
const R = 'media_player.example_remote';
const url = 'https://radio.example/stream';
const player = (state: string, attributes: Fields = {}): HassEntity =>
  ({ state, attributes: { supported_features: ALL, ...attributes } });
const config: MusicConfig = { players: [{ id: A, name: 'Speaker A' }, { id: B, name: 'Speaker B' }], stations: [{ name: 'Example FM', url }] };

function open<T>(section: Section<T>, value: T, initial: Record<string, HassEntity>, radio?: () => Promise<Station[]>) {
  const calls: [string, string, Fields | undefined][] = [];
  const notices: string[] = [];
  const signals: AbortSignal[] = [];
  const home = { states: initial, online: true, fail: false };
  const source: Source = {
    state: (id) => home.states[id],
    online: () => home.online,
    call: async (id, service, data) => {
      calls.push([id, service, data]);
      if (home.fail) throw new Error('private detail');
    },
    image: async (_id, signal) => {
      signals.push(signal);
      return new Blob(['x'], { type: 'image/png' });
    },
    statistics: async () => undefined,
    notify: (message) => { notices.push(message); },
    timeZone: 'Etc/UTC',
    ...(radio && { radio }),
  };
  const view = section.build(value, source);
  const dispose = (): void => view.dispose?.();
  cleanups.push(dispose);
  const root = view.nodes[0] as unknown as Fake;
  const find = (name: string, wanted: string): Fake => {
    const found = root.all().find((el) => el.getAttribute(name) === wanted);
    if (!found) throw new Error(`Missing ${name}=${wanted}`);
    return found;
  };
  return { calls, notices, signals, home, source, root, find, dispose, sync: () => view.sync(sample()) };
}
const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

describe('music config', () => {
  test('accepts ids, names and HTTPS stations', () => {
    expect(music.parse({ players: [A, { id: B, name: ' Den ' }] })).toEqual({ players: [{ id: A }, { id: B, name: 'Den' }] });
    expect(music.parse({ players: [A], stations: [{ name: ' Example FM ', url }] }).stations).toEqual([{ name: 'Example FM', url }]);
    expect(music.ids(config)).toEqual([A, B]);
    expect(tvs.ids(tvs.parse([A]))).toEqual([A]);
    const paired = music.parse({ players: [A], remote: { id: B, name: ' Remote ' }, radioCountry: 'NZ' });
    expect(paired).toEqual({ players: [{ id: A }], remote: { id: B, name: 'Remote' }, radioCountry: 'NZ' });
    expect(music.ids(paired)).toEqual([A, B]);
  });

  test('refuses anything else', () => {
    const station = (item: unknown): unknown => ({ players: [A], stations: [item] });
    for (const value of [
      undefined, [], {}, { players: [] }, { players: ['light.example'] }, { players: [A, A] }, { players: [A], extra: 1 },
      { players: [A], stations: {} }, { players: [A], stations: null },
      station({ name: 'Radio', url: 'http://radio.example/' }), station({ name: 'Radio', url: 'javascript:alert(1)' }),
      station({ name: 'Radio', url: 'https://user:pass@radio.example/' }), station({ name: 'Radio', url: 'radio' }),
      station({ name: ' ', url }), station({ name: 'Radio' }), station({ name: 'Radio', url, type: 'x' }), station(url),
      { players: [A], stations: [{ name: 'One', url }, { name: 'Two', url }] },
      { players: [A], remote: A }, { players: [A], remote: 'remote.example' }, { players: [A], remote: null },
      { players: [A], radioCountry: 'nz' }, { players: [A], radioCountry: 'NZL' }, { players: [A], radioCountry: 'NZ/..' },
      { players: [A], radioCountry: null },
    ]) expect(() => music.parse(value)).toThrow();
    expect(() => tvs.parse(['switch.example'])).toThrow();
  });
});

describe('playback checks', () => {
  test('need a configured, reachable and capable player with sound values', () => {
    const { source, home } = open(music, config, { [A]: player('playing', { media_duration: 100 }), [B]: player('idle') });
    const ok = (...rest: [Parameters<typeof permits>[3], Fields?]): boolean => permits(config, source, A, ...rest);
    expect(ok('media_pause')).toBe(true);
    expect(ok('volume_up')).toBe(false);
    expect(ok('volume_set', { volume_level: 1 })).toBe(true);
    for (const volume_level of [-0.1, 1.1, NaN, '1', undefined]) expect(ok('volume_set', { volume_level })).toBe(false);
    expect(ok('media_seek', { seek_position: 100 })).toBe(true);
    expect(ok('media_seek', { seek_position: 101 })).toBe(false);
    expect(ok('play_media', { media_content_id: url, media_content_type: 'music' })).toBe(true);
    expect(ok('play_media', { media_content_id: 'https://other.example/', media_content_type: 'music' })).toBe(false);
    expect(ok('join', { group_members: [B] })).toBe(true);
    for (const group_members of [[], [A], ['media_player.other'], undefined]) expect(ok('join', { group_members })).toBe(false);
    expect(ok('turn_on')).toBe(false);
    expect(permits(config, source, 'media_player.other', 'media_pause')).toBe(false);
    home.states = { ...home.states, [B]: player('unavailable') };
    expect(ok('join', { group_members: [B] })).toBe(false);
    home.online = false;
    expect(ok('media_pause')).toBe(false);
  });

  test('position counts on while playing and stays in range', () => {
    const at = { media_position: 10, media_duration: 60, media_position_updated_at: '2030-01-01T00:00:00Z' };
    expect(position(player('playing', at), now + 5000)).toBe(15);
    expect(position(player('paused', at), now + 5000)).toBe(10);
    expect(position(player('playing', at), now + 500_000)).toBe(60);
    expect(position(player('playing', at), now - 5000)).toBe(10);
    expect(position(player('playing'), now)).toBe(0);
    expect([clock(0), clock(65.9), clock(3661)]).toEqual(['0:00', '1:05', '1:01:01']);
  });
});

describe('music panel', () => {
  test('starts on the playing output and controls the chosen one', async () => {
    const view = open(music, config, { [A]: player('idle'), [B]: player('playing', { media_title: 'Song' }) });
    expect(view.root.textContent).toContain('Song');
    view.find('data-act', 'play').click();
    view.find('data-output', A).click();
    expect(view.find('data-act', 'output').textContent).toContain('Speaker A');
    view.home.states = { ...view.home.states, [A]: player('paused') };
    view.sync();
    view.find('data-act', 'play').click();
    await settle();
    expect(view.calls).toEqual([[B, 'media_pause', {}], [A, 'media_play', {}]]);
  });

  test('a station plays only after confirmation', async () => {
    const view = open(music, config, { [A]: player('idle'), [B]: player('idle') });
    const library = view.find('aria-label', 'Library');
    const pick = (): void => { library.querySelector('button')?.click(); };
    const confirm = view.find('data-act', 'confirm-playback');
    view.find('data-act', 'library').click();
    pick();
    expect(Fake.active).toBe(view.find('data-act', 'cancel-playback'));
    // The second half of a double press.
    confirm.click();
    view.find('data-act', 'cancel-playback').click();
    now += 1000;
    confirm.click();
    await settle();
    expect(view.calls).toEqual([]);

    pick();
    now += 1000;
    confirm.click();
    confirm.click();
    await settle();
    expect(view.calls).toEqual([[A, 'play_media', { media_content_id: url, media_content_type: 'music' }]]);
  });

  test('choosing another output drops a waiting station', async () => {
    const view = open(music, config, { [A]: player('idle'), [B]: player('idle') });
    view.find('aria-label', 'Library').querySelector('button')?.click();
    now += 1000;
    view.find('data-output', B).click();
    view.find('data-act', 'confirm-playback').click();
    await settle();
    expect(view.calls).toEqual([]);
  });

  test('seek and volume send once and hold until the player reports', async () => {
    const view = open(music, config, { [A]: player('paused', { media_duration: 100, media_position: 5, volume_level: 0.2 }) });
    const move = (name: string, value: string): Fake => {
      const input = view.find('aria-label', name);
      input.value = value;
      input.fire('input');
      input.fire('change');
      return input;
    };
    const seek = move('Seek', '40');
    const volume = move('Volume', '55');
    await settle();
    expect(view.calls).toEqual([[A, 'media_seek', { seek_position: 40 }], [A, 'volume_set', { volume_level: 0.55 }]]);
    view.sync();
    expect([seek.value, volume.value]).toEqual(['40', '55']);
    view.home.states = { [A]: player('paused', { media_duration: 100, media_position: 41, volume_level: 0.5 }) };
    view.sync();
    expect([seek.value, volume.value]).toEqual(['41', '50']);
  });

  test('groups and ungroups against the chosen output', async () => {
    const view = open(music, config, { [A]: player('playing', { group_members: [A] }), [B]: player('idle') });
    const group = view.find('data-group', B);
    expect(group.textContent).toBe('Group');
    group.click();
    view.home.states = { ...view.home.states, [A]: player('playing', { group_members: [A, B] }) };
    view.sync();
    expect(group.textContent).toBe('Ungroup');
    group.click();
    await settle();
    expect(view.calls).toEqual([[A, 'join', { group_members: [B] }], [B, 'unjoin', {}]]);
    expect(view.find('data-group', A).hidden).toBe(true);
  });

  test('hides what a player cannot do', () => {
    const view = open(music, { players: [{ id: A }] }, { [A]: player('playing', { supported_features: 1 | 1024, volume_level: 0.4 }) });
    expect(view.find('data-act', 'play').hidden).toBe(false);
    for (const act of ['media_stop', 'media_next_track', 'media_previous_track', 'library']) {
      expect(view.find('data-act', act).hidden).toBe(true);
    }
    expect(view.find('aria-label', 'Volume').disabled).toBe(true);
    view.find('data-act', 'volume_up').click();
    expect(view.calls).toEqual([[A, 'volume_up', {}]]);
  });

  test('a rejected call shows only the plain message', async () => {
    const view = open(music, config, { [A]: player('playing') });
    view.home.fail = true;
    view.find('data-act', 'play').click();
    await settle();
    expect(view.notices).toEqual(['Couldn’t update playback.']);
  });

  test('artwork comes from the source and is released', async () => {
    const made = spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:example');
    const freed = spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    cleanups.push(() => { made.mockRestore(); freed.mockRestore(); });
    const view = open(music, config, { [A]: player('playing', { entity_picture: '/one' }) });
    const image = view.root.querySelector('img');
    await settle();
    expect(image?.src).toBe('blob:example');
    view.sync();
    expect(view.signals).toHaveLength(1);
    view.home.states = { [A]: player('playing', { entity_picture: '/two' }) };
    view.sync();
    expect(freed).toHaveBeenCalledTimes(1);
    // Closed while the second picture is still loading.
    view.dispose();
    await settle();
    expect(view.signals[1]?.aborted).toBe(true);
    expect(made).toHaveBeenCalledTimes(1);
    expect(image?.hidden).toBe(true);
  });
});

describe('paired TV', () => {
  const paired: MusicConfig = { players: [{ id: A, name: 'Example TV' }, { id: B, name: 'Speaker B' }], remote: { id: R } };

  test('the remote stands in only for an idle first player', () => {
    const { source, home } = open(music, paired, { [A]: player('idle'), [B]: player('idle'), [R]: player('playing') });
    expect(currentPlayer(paired, source, A)).toBe(R);
    expect(currentPlayer(paired, source, B)).toBe(B);
    home.states = { ...home.states, [A]: player('paused') };
    expect(currentPlayer(paired, source, A)).toBe(A);
    home.states = { [A]: player('idle'), [R]: player('idle') };
    expect(currentPlayer(paired, source, A)).toBe(A);
  });

  test('the remote can be controlled but never started, grouped or switched', () => {
    const { source } = open(music, paired, { [A]: player('idle'), [B]: player('idle'), [R]: player('playing') });
    const full = { ...paired, stations: [{ name: 'Example FM', url }] };
    expect(permits(full, source, R, 'media_pause')).toBe(true);
    expect(permits(full, source, R, 'volume_set', { volume_level: 0.5 })).toBe(true);
    expect(permits(full, source, R, 'play_media', { media_content_id: url, media_content_type: 'music' })).toBe(false);
    expect(permits(full, source, R, 'join', { group_members: [A] })).toBe(false);
    expect(permits(full, source, A, 'join', { group_members: [R] })).toBe(false);
    for (const service of ['unjoin', 'turn_on', 'turn_off'] as const) expect(permits(full, source, R, service)).toBe(false);
  });

  test('shows the remote session under the TV and lends its volume', async () => {
    const view = open(music, paired, {
      [A]: player('idle', { supported_features: 512 }), [B]: player('idle'),
      [R]: player('playing', { media_title: 'Film', supported_features: 1 | 1024 }),
    });
    expect(view.root.textContent).toContain('Film');
    expect(view.find('data-act', 'output').textContent).toContain('Example TV');
    expect(view.root.all().some((el) => el.getAttribute('data-output') === R)).toBe(false);
    view.find('data-act', 'play').click();
    view.home.states = { ...view.home.states, [A]: player('playing', { supported_features: 1 }) };
    view.sync();
    view.find('data-act', 'play').click();
    view.find('data-act', 'volume_up').click();
    await settle();
    expect(view.calls).toEqual([[R, 'media_pause', {}], [A, 'media_pause', {}], [R, 'volume_up', {}]]);
  });
});

describe('radio library', () => {
  const uuid = (n: number): string => `media-source://radio_browser/00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const found: Station[] = Array.from({ length: 12 }, (_, n) => ({ name: n === 3 ? 'Māori Example' : `Example ${n}`, url: uuid(n) }));
  const both: MusicConfig = { ...config, radioCountry: 'NZ' };
  const idle = { [A]: player('idle'), [B]: player('idle') };
  const rows = (list: Fake): string[] => list.all().filter((el) => el.tag === 'button').map((el) => el.textContent);

  test('loads only when the library opens, and only with a country', async () => {
    let asked = 0;
    const radio = async (): Promise<Station[]> => { asked += 1; return found; };
    const without = open(music, config, idle, radio);
    without.find('data-act', 'library').click();
    const view = open(music, both, idle, radio);
    await settle();
    expect(asked).toBe(0);
    view.find('data-act', 'library').click();
    expect(view.root.textContent).toContain('Loading stations…');
    await settle();
    expect(view.root.textContent).not.toContain('Loading stations…');
    expect(rows(view.find('aria-label', 'Library'))).toEqual(['Example FM']);
    expect(rows(view.find('aria-label', 'Radio Browser'))).toHaveLength(12);
    view.find('data-act', 'library').click();
    view.find('data-act', 'library').click();
    await settle();
    expect(asked).toBe(1);
    expect(view.calls).toEqual([]);
  });

  test('search covers both lists and ignores case and accents', async () => {
    const view = open(music, both, idle, async () => found);
    view.find('data-act', 'library').click();
    await settle();
    const search = view.find('aria-label', 'Search stations');
    const type = (value: string): void => { search.value = value; search.fire('input'); };
    type(' maori ');
    expect(rows(view.find('aria-label', 'Radio Browser'))).toEqual(['Māori Example']);
    expect(view.find('aria-label', 'Library').hidden).toBe(true);
    type('example fm');
    expect(rows(view.find('aria-label', 'Library'))).toEqual(['Example FM']);
    type('nothing');
    expect(view.root.textContent).toContain('No matching stations');
    type('');
    expect(view.root.textContent).not.toContain('No matching stations');
  });

  test('a radio station plays only after confirmation', async () => {
    const view = open(music, both, idle, async () => found);
    view.find('data-act', 'library').click();
    await settle();
    view.find('aria-label', 'Radio Browser').querySelector('button')?.click();
    now += 1000;
    await settle();
    expect(view.calls).toEqual([]);
    view.find('data-act', 'confirm-playback').click();
    await settle();
    expect(view.calls).toEqual([[A, 'play_media', { media_content_id: uuid(0), media_content_type: 'music' }]]);
  });

  test('a failed list can be tried again', async () => {
    let fail = true;
    const view = open(music, both, idle, async () => {
      if (fail) throw new Error('private detail');
      return found;
    });
    view.find('data-act', 'library').click();
    await settle();
    expect(view.root.textContent).toContain('Stations unavailable');
    expect(view.root.textContent).not.toContain('private detail');
    const retry = view.find('data-act', 'retry-stations');
    expect(retry.hidden).toBe(false);
    fail = false;
    retry.click();
    await settle();
    expect(retry.hidden).toBe(true);
    expect(rows(view.find('aria-label', 'Radio Browser'))).toHaveLength(12);
  });
});

describe('TVs', () => {
  test('show status and send only supported power calls', async () => {
    const view = open(tvs, [{ id: A, name: 'Example TV' }], { [A]: player('off') });
    const power = view.find('aria-label', 'Example TV Power');
    expect(view.root.textContent).toContain('Off');
    power.click();
    view.home.states = { [A]: player('idle') };
    view.sync();
    power.click();
    await settle();
    expect(view.calls).toEqual([[A, 'turn_on', undefined], [A, 'turn_off', undefined]]);
    view.home.states = { [A]: player('off', { supported_features: 256 }) };
    view.sync();
    expect(power.disabled).toBe(true);
    view.home.online = false;
    view.sync();
    expect(view.root.textContent).toContain('Unavailable');
    expect(power.disabled).toBe(true);
  });
});
