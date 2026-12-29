import {
  Airplay, Check, ChevronDown, ChevronLeft, Disc3, Minus, Pause, Play, Plus, Radio, Search, SkipBack, SkipForward, Speaker,
  Square, Tv, Volume1,
} from 'lucide';
import { isReachable, numberAttr, supports, textAttr, type HassEntity } from '../bridge/hass';
import { button, clamp, h, icon, percent, slider, text, toggle, type Icon, type Slider } from '../ui/dom';
import { entities, entity, fields, invalid, label, type Entity, type Fields, type Section, type Source } from './shared';

export interface Station {
  name: string;
  url: string;
}
export interface MusicConfig {
  players: Entity[];
  stations?: Station[];
  /** The same screen as the first player, seen through its own remote. It reports and controls what the first cannot. */
  remote?: Entity;
  /** Two uppercase letters. Adds that country's Radio Browser stations to the library. */
  radioCountry?: string;
}

/** Every service this file can send, with the `supported_features` bit it needs. */
const bits = {
  media_play: 16384,
  media_pause: 1,
  media_stop: 4096,
  media_previous_track: 16,
  media_next_track: 32,
  media_seek: 2,
  volume_set: 4,
  volume_up: 1024,
  volume_down: 1024,
  play_media: 512,
  join: 524288,
  unjoin: 524288,
  turn_on: 128,
  turn_off: 256,
} as const;
export type MediaService = keyof typeof bits;

const FAILED = 'Couldn’t update playback.';
const STATION_LIMIT = 100;
/** Some countries have thousands of stations. Search still covers all of them. */
const SHOWN_LIMIT = 500;
/** A list this short needs no search. */
const SEARCH_FROM = 9;
/** Ignores the second half of a double press on a station. */
const ARM_MS = 500;
/** How long a sent value is shown before Home Assistant reports one. */
const HOLD_MS = 5000;

const reach = (source: Source, id: string): HassEntity | undefined => {
  const found = source.online() ? source.state(id) : undefined;
  return isReachable(found) ? found : undefined;
};
const can = (source: Source, id: string, service: MediaService): boolean => {
  const found = reach(source, id);
  return found !== undefined && supports(found, bits[service]);
};
const isOn = (entity: HassEntity): boolean => entity.state !== 'off' && entity.state !== 'standby';
const isPlaying = (entity: HassEntity | undefined): boolean => entity?.state === 'playing' || entity?.state === 'buffering';
const isActive = (entity: HassEntity | undefined): boolean => isPlaying(entity) || entity?.state === 'paused';
const within = (value: unknown, max: number): boolean => typeof value === 'number' && value >= 0 && value <= max;
const members = (entity: HassEntity | undefined): readonly unknown[] => {
  const list = entity?.attributes.group_members;
  return Array.isArray(list) ? list : [];
};

/** The remote stands in for the first player only, and only while it alone has something playing or paused. */
export function currentPlayer(config: MusicConfig, source: Source, output: string): string {
  const { players: [first], remote } = config;
  return remote && output === first?.id && !isActive(reach(source, output)) && isActive(reach(source, remote.id))
    ? remote.id : output;
}

/** The last check before a call. Power belongs to `tvs`, so it is always refused here. */
export function permits(
  config: MusicConfig, source: Source, id: string, service: MediaService, data: Fields = {},
): boolean {
  const known = (item: unknown): item is string => config.players.some((player) => player.id === item);
  // The remote is never an output, so nothing can be started on it or grouped with it.
  const paired = id === config.remote?.id && service !== 'play_media' && service !== 'join' && service !== 'unjoin';
  if (!(known(id) || paired) || !can(source, id, service)) return false;
  switch (service) {
    case 'turn_on': case 'turn_off':
      return false;
    case 'volume_set':
      return within(data.volume_level, 1);
    case 'media_seek':
      return within(data.seek_position, numberAttr(source.state(id), 'media_duration') ?? 0);
    case 'play_media':
      return data.media_content_type === 'music' &&
        (config.stations ?? []).some((station) => station.url === data.media_content_id);
    case 'join': {
      const joining = data.group_members;
      return Array.isArray(joining) && joining.length > 0 &&
        joining.every((item: unknown) => known(item) && item !== id && can(source, item, 'join'));
    }
    default:
      return true;
  }
}

/** Home Assistant reports a position only now and then, so a playing track is counted on from there. */
export function position(entity: HassEntity, now: number): number {
  const since = (now - Date.parse(textAttr(entity, 'media_position_updated_at') ?? '')) / 1000;
  const elapsed = entity.state === 'playing' && since > 0 ? since : 0;
  return clamp((numberAttr(entity, 'media_position') ?? 0) + elapsed, 0, numberAttr(entity, 'media_duration') ?? 0);
}

const two = (value: number): string => String(value).padStart(2, '0');
export function clock(seconds: number): string {
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  return minutes < 60
    ? `${minutes}:${two(total % 60)}`
    : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(total % 60)}`;
}

function station(value: unknown): Station {
  const { name, url } = fields(value, ['name', 'url']);
  if (typeof name !== 'string' || !name.trim() || name.length > 80 || typeof url !== 'string' || url.length > 2048) invalid();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return invalid();
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) invalid();
  return { name: name.trim(), url: parsed.href };
}

function parse(value: unknown): MusicConfig {
  const row = fields(value, ['players', 'stations', 'remote', 'radioCountry']);
  const config: MusicConfig = { players: entities(row.players, ['media_player']) };
  if (row.stations !== undefined) {
    if (!Array.isArray(row.stations) || row.stations.length > STATION_LIMIT) invalid();
    config.stations = row.stations.map(station);
    if (new Set(config.stations.map((item) => item.url)).size !== config.stations.length) invalid();
  }
  if (row.remote !== undefined) {
    const remote = entity(row.remote, ['media_player']);
    if (config.players.some((player) => player.id === remote.id)) invalid();
    config.remote = remote;
  }
  if (row.radioCountry !== undefined) {
    if (typeof row.radioCountry !== 'string' || !/^[A-Z]{2}$/.test(row.radioCountry)) invalid();
    config.radioCountry = row.radioCountry;
  }
  return config;
}

/** Lets "Maori" find "Māori". */
const fold = (value: string): string => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Swaps an icon only when it changes, so a press is never interrupted. */
function draw(glyph: HTMLElement, name: string, node: Icon, size = 20): void {
  if (glyph.dataset.icon === name) return;
  glyph.dataset.icon = name;
  glyph.replaceChildren(icon(node, size));
}

/** Panels are rebuilt as devices come and go. The chosen output lasts as long as the card session. */
const chosen = new WeakMap<Source, string>();

function firstOutput(config: MusicConfig, source: Source): string {
  const ids = config.players.map((player) => player.id);
  const last = chosen.get(source);
  if (last !== undefined && ids.includes(last)) return last;
  return ids.find((id) => isPlaying(reach(source, currentPlayer(config, source, id)))) ?? ids.find((id) => reach(source, id)) ?? ids[0] ?? invalid();
}

type Pane = 'now' | 'outputs' | 'library';
interface Held {
  id: string;
  value: number;
  from: string;
  until: number;
}

function build(config: MusicConfig, source: Source) {
  const configured = config.stations ?? [];
  const browse = config.radioCountry ? source.radio : undefined;
  let radio: Station[] = [];
  let radioState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';
  let output = firstOutput(config, source);
  let pane: Pane = 'now';
  let pending: { station: Station; id: string; at: number } | undefined;
  let disposed = false;
  let focusLost = false;

  const current = (): string => currentPlayer(config, source, output);
  /** An exact level wins over steps, and the playing side of a paired TV wins over the other. */
  const volumeId = (): string => {
    const id = current();
    const ids = config.remote && output === config.players[0]?.id ? [id, config.remote.id] : [id];
    return ids.find((item) => can(source, item, 'volume_set') && numberAttr(source.state(item), 'volume_level') !== undefined) ??
      ids.find((item) => can(source, item, 'volume_up')) ?? id;
  };
  const nameOf = (id: string): string => label(config.players.find((player) => player.id === id) ?? { id }, source);
  const reveal = (el: HTMLElement, visible: boolean): void => {
    if (!visible && !el.hidden && el.matches(':focus-within')) focusLost = true;
    el.hidden = !visible;
  };

  async function send(id: string, service: MediaService, data: Fields = {}): Promise<void> {
    try {
      if (!permits({ ...config, stations: [...configured, ...radio] }, source, id, service, data)) throw new Error(FAILED);
      await source.call(id, service, data);
    } catch {
      held.clear();
      source.notify(FAILED);
    }
    if (!disposed) update();
  }

  // A sent value stays on screen until the player reports a new one.
  const held = new Map<'seek' | 'volume', Held>();
  const hold = (kind: 'seek' | 'volume', id: string, value: number, from: string): void => {
    held.set(kind, { id, value, from, until: Date.now() + HOLD_MS });
  };
  const shown = (kind: 'seek' | 'volume', id: string, reported: number, from: string): number => {
    const sent = held.get(kind);
    if (sent && sent.id === id && sent.from === from && Date.now() < sent.until) return sent.value;
    held.delete(kind);
    return reported;
  };
  const seekStamp = (): string => {
    const now = source.state(current())?.attributes;
    return JSON.stringify([now?.media_title, now?.media_position, now?.media_position_updated_at]);
  };
  const volumeStamp = (): string => String(source.state(volumeId())?.attributes.volume_level);

  // Heading
  const navGlyph = h('span', { class: 'glyph' });
  const navWord = h('span', {});
  const nav = button({ class: 'button', 'data-act': 'library' }, () => {
    if (pending) cancel();
    else go(pane === 'now' ? 'library' : 'now');
  }, navGlyph, navWord);
  const outputName = h('span', { class: 'music-name' });
  const outputButton = button(
    { class: 'button music-output', 'data-act': 'output', 'aria-expanded': 'false' },
    () => go(!pending && pane === 'outputs' ? 'now' : 'outputs'),
    icon(Airplay, 18), outputName, icon(ChevronDown, 16),
  );
  const head = h('div', { class: 'music-head' }, nav, outputButton);

  // Artwork
  const image = h('img', { alt: '', hidden: true });
  const noArt = h('span', { class: 'music-no-art' }, icon(Disc3, 40), 'No artwork');
  const art = h('div', { class: 'music-art' }, image, noArt);
  let artKey = '';
  let artUrl = '';
  let artLoad: AbortController | undefined;
  const clearArt = (): void => {
    artLoad?.abort();
    artLoad = undefined;
    if (artUrl) URL.revokeObjectURL(artUrl);
    artUrl = '';
    image.hidden = true;
    image.removeAttribute('src');
    noArt.hidden = false;
  };
  image.addEventListener('error', clearArt);

  function syncArt(entity: HassEntity | undefined): void {
    const picture = textAttr(entity, 'entity_picture');
    const id = current();
    const key = picture ? `${id} ${picture}` : '';
    if (key === artKey) return;
    artKey = key;
    clearArt();
    if (!key) return;
    const load = new AbortController();
    artLoad = load;
    noArt.hidden = true;
    source.image(id, load.signal).then((blob) => {
      if (load.signal.aborted) return;
      if (!blob.type.startsWith('image/')) return clearArt();
      artUrl = URL.createObjectURL(blob);
      image.src = artUrl;
      image.hidden = false;
    }).catch(() => {
      if (!load.signal.aborted) clearArt();
    });
  }

  // Track and seek
  const title = h('strong', {});
  const detail = h('span', { class: 'note' });
  const elapsed = h('span', {});
  const total = h('span', {});
  const seekSlot = h('div', {});
  const seekField = h('div', { class: 'music-seek' }, seekSlot, h('div', { class: 'music-times' }, elapsed, total));
  let seek: Slider | undefined;
  let seekLength = 0;

  function syncSeek(entity: HassEntity | undefined): void {
    const length = entity && isActive(entity) ? Math.floor(numberAttr(entity, 'media_duration') ?? 0) : 0;
    reveal(seekField, length > 0);
    if (!entity || length <= 0) return;
    // The range is fixed when a slider is made, so a track of another length gets a new one.
    if (!seek || seekLength !== length) {
      const focused = seekSlot.matches(':focus-within');
      seekLength = length;
      seek = slider({
        label: 'Seek', tone: 'coral', min: 0, max: length, step: 1, live: false, format: clock,
        preview: (value) => text(elapsed, clock(value)),
        commit(value) {
          const id = current();
          hold('seek', id, value, seekStamp());
          void send(id, 'media_seek', { seek_position: value });
        },
      });
      seekSlot.replaceChildren(seek.el);
      if (focused) seek.el.querySelector('input')?.focus();
    }
    text(total, clock(length));
    seek.set(shown('seek', current(), position(entity, Date.now()), seekStamp()), true);
    const input = seek.el.querySelector('input');
    if (input) input.disabled = !can(source, current(), 'media_seek');
  }

  // Transport
  const control = (service: MediaService, name: string, node: Icon): HTMLButtonElement =>
    button({ class: 'icon-button round', 'aria-label': name, title: name, 'data-act': service }, () => void send(current(), service),
      icon(node));
  const previous = control('media_previous_track', 'Previous', SkipBack);
  const next = control('media_next_track', 'Next', SkipForward);
  const stop = control('media_stop', 'Stop', Square);
  const playGlyph = h('span', { class: 'glyph' });
  const play = button({ class: 'icon-button round music-play', 'data-act': 'play' }, () => {
    const id = current();
    void send(id, isPlaying(reach(source, id)) ? 'media_pause' : 'media_play');
  }, playGlyph);
  const transport = h('div', { class: 'music-transport' }, previous, play, next, stop);

  function syncTransport(entity: HassEntity | undefined): void {
    const id = current();
    const playing = isPlaying(entity);
    const word = playing ? 'Pause' : 'Play';
    draw(playGlyph, word, playing ? Pause : Play, 24);
    play.setAttribute('aria-label', word);
    play.setAttribute('title', word);
    reveal(play, can(source, id, playing ? 'media_pause' : 'media_play'));
    reveal(previous, can(source, id, 'media_previous_track'));
    reveal(next, can(source, id, 'media_next_track'));
    reveal(stop, can(source, id, 'media_stop'));
    reveal(transport, isActive(entity) && [play, previous, next, stop].some((el) => !el.hidden));
  }

  // Volume. Some players only move it one step at a time.
  const volumeValue = h('span', { class: 'field-value' });
  const volume = slider({
    label: 'Volume', tone: 'coral', min: 0, max: 100, step: 1, live: false, format: percent,
    preview: (value) => text(volumeValue, percent(value)),
    commit(value) {
      const id = volumeId();
      hold('volume', id, value, volumeStamp());
      void send(id, 'volume_set', { volume_level: value / 100 });
    },
  });
  const volumeStep = (service: 'volume_down' | 'volume_up', name: string, node: Icon): HTMLButtonElement =>
    button({ class: 'icon-button round', 'aria-label': name, 'data-act': service }, () => void send(volumeId(), service), icon(node));
  const steps = h('div', { class: 'music-steps' },
    volumeStep('volume_down', 'Volume −', Minus), volumeStep('volume_up', 'Volume +', Plus));
  const volumeField = h('div', { class: 'field' },
    h('span', { class: 'field-label' }, icon(Volume1, 18), 'Volume', volumeValue), volume.el, steps);

  function syncVolume(): void {
    const id = volumeId();
    const level = numberAttr(reach(source, id), 'volume_level');
    const exact = level !== undefined && can(source, id, 'volume_set');
    const stepped = !exact && can(source, id, 'volume_up');
    reveal(volumeField, exact || stepped);
    reveal(volume.el, exact);
    reveal(steps, stepped);
    volumeValue.hidden = !exact;
    volume.set(exact ? shown('volume', id, clamp(Math.round(level * 100), 0, 100), volumeStamp()) : null, true);
  }

  const nowPane = h('div', { class: 'music-pane' },
    art, h('div', { class: 'track' }, title, detail), seekField, transport, volumeField);

  // Outputs
  const rows = config.players.map(({ id }) => {
    const glyph = h('span', { class: 'glyph' });
    const name = h('span', { class: 'row-name' });
    const status = h('span', { class: 'note' });
    const tick = h('span', { class: 'music-tick' }, icon(Check, 18));
    const pick = button({ class: 'music-row', 'data-output': id, 'aria-pressed': 'false' }, () => {
      output = id;
      chosen.set(source, id);
      held.clear();
      go('now');
      outputButton.focus();
    }, glyph, name, status, tick);
    const group = button({ class: 'button', 'data-group': id }, () => {
      if (members(source.state(output)).includes(id)) void send(id, 'unjoin');
      else void send(output, 'join', { group_members: [id] });
    });
    return {
      el: h('li', { class: 'music-choice' }, pick, group),
      sync(): void {
        const entity = reach(source, id);
        const picked = id === output;
        const tv = source.state(id)?.attributes.device_class === 'tv';
        draw(glyph, tv ? 'tv' : 'speaker', tv ? Tv : Speaker);
        text(name, nameOf(id));
        text(status, entity ? '' : 'Unavailable');
        pick.disabled = !entity;
        pick.setAttribute('aria-pressed', String(picked));
        tick.hidden = !picked;
        const word = members(reach(source, output)).includes(id) ? 'Ungroup' : 'Group';
        text(group, word);
        group.setAttribute('aria-label', `${word} ${nameOf(id)}`);
        reveal(group, !picked && can(source, output, 'join') && can(source, id, 'join'));
      },
    };
  });
  const outputPane = h('div', { class: 'music-pane' },
    h('ul', { class: 'music-list', 'aria-label': 'Choose output' }, ...rows.map((row) => row.el)));

  // Library. Choosing a station only opens the confirm step.
  const stationRows = new Map<Station, HTMLButtonElement>();
  const stationRow = (item: Station): HTMLButtonElement => {
    const made = stationRows.get(item);
    if (made) return made;
    const el = button({ class: 'music-station' }, () => {
      pending = { station: item, id: output, at: Date.now() };
      update();
      cancelButton.focus();
    }, h('span', { class: 'music-sleeve' }, icon(Radio, 28)), h('span', { class: 'music-station-name' }, item.name));
    stationRows.set(item, el);
    return el;
  };
  const search = h('input', {
    type: 'search', class: 'music-search', placeholder: 'Search stations', 'aria-label': 'Search stations', maxlength: 80,
    autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search',
  });
  const searchField = h('div', { class: 'music-find' }, icon(Search, 18), search);
  const ownList = h('ul', { class: 'music-stations', 'aria-label': 'Library' });
  const radioTitle = h('p', { class: 'note' }, 'Radio Browser');
  const radioList = h('ul', { class: 'music-stations', 'aria-label': 'Radio Browser' });
  const libraryStatus = h('p', { class: 'note', role: 'status' });
  const retry = button({ class: 'button', 'data-act': 'retry-stations' }, () => void loadRadio(), 'Try again');
  const libraryPane = h('div', { class: 'music-pane' }, searchField, ownList, radioTitle, radioList, libraryStatus, retry);
  let matched = 0;

  function filterStations(): void {
    const wanted = fold(search.value.trim());
    // Moving a row drops its focus, for example when the radio list arrives.
    const focused = [...stationRows.values()].find((el) => el.matches(':focus'));
    const fill = (list: HTMLElement, from: Station[]): number => {
      const matches = from.filter((item) => fold(item.name).includes(wanted));
      list.replaceChildren(...matches.slice(0, SHOWN_LIMIT).map((item) => h('li', {}, stationRow(item))));
      list.hidden = matches.length === 0;
      return matches.length;
    };
    const own = fill(ownList, configured);
    const found = fill(radioList, radio);
    radioTitle.hidden = found === 0;
    matched = own + found;
    focused?.focus();
  }
  search.addEventListener('input', () => {
    filterStations();
    update();
  });

  async function loadRadio(): Promise<void> {
    if (!browse || radioState === 'loading' || radioState === 'ready') return;
    radioState = 'loading';
    update();
    try {
      radio = await browse.call(source);
    } catch {
      radio = [];
    }
    if (disposed) return;
    radioState = radio.length ? 'ready' : 'failed';
    filterStations();
    update();
  }

  function syncLibrary(): void {
    const failed = radioState === 'failed';
    const playable = can(source, output, 'play_media');
    for (const el of stationRows.values()) el.disabled = !playable;
    reveal(searchField, configured.length + radio.length >= SEARCH_FROM);
    text(libraryStatus, radioState === 'loading' ? 'Loading stations…' : failed ? 'Stations unavailable'
      : matched === 0 && search.value.trim() ? 'No matching stations' : '');
    reveal(retry, failed);
  }

  const askTitle = h('strong', {});
  const askStation = h('span', {});
  const cancelButton = button({ class: 'button', 'data-act': 'cancel-playback' }, cancel, 'Cancel');
  const confirmButton = button({ class: 'button primary', 'data-act': 'confirm-playback' }, () => {
    if (!pending || Date.now() - pending.at < ARM_MS) return;
    const { station: { url }, id } = pending;
    go('now');
    outputButton.focus();
    void send(id, 'play_media', { media_content_id: url, media_content_type: 'music' });
  }, 'Confirm playback');
  const confirmPane = h('div', { class: 'music-pane', role: 'group', 'aria-label': 'Confirm playback' },
    h('div', { class: 'track' }, askTitle, askStation),
    h('p', { class: 'note' }, 'This may interrupt playback or wake the TV.'),
    h('div', { class: 'music-confirm' }, cancelButton, confirmButton));

  function cancel(): void {
    const from = pending && stationRows.get(pending.station);
    pending = undefined;
    update();
    from?.focus();
  }

  function go(to: Pane): void {
    pending = undefined;
    pane = to;
    update();
    if (to === 'library') void loadRadio();
  }

  function update(): void {
    const entity = reach(source, current());
    const active = isActive(entity);
    focusLost = false;

    const home = !pending && pane === 'now';
    draw(navGlyph, home ? 'library' : 'back', home ? Radio : ChevronLeft, 18);
    text(navWord, home ? 'Library' : 'Back');
    reveal(nav, !home || configured.length > 0 || browse !== undefined);
    text(outputName, nameOf(output));
    outputButton.setAttribute('aria-label', `Choose output, ${nameOf(output)}`);
    outputButton.setAttribute('aria-expanded', String(!pending && pane === 'outputs'));

    syncArt(entity);
    const app = textAttr(entity, 'app_name');
    const heading = active ? textAttr(entity, 'media_title') ?? app ?? 'Music' : 'Music';
    const by = textAttr(entity, 'media_artist') ?? textAttr(entity, 'media_album_name') ?? app ?? '';
    text(title, entity ? heading : 'Unavailable');
    text(detail, active ? (by === heading ? '' : by) : entity && !isOn(entity) ? 'Off' : '');
    art.toggleAttribute('data-playing', isPlaying(entity));
    syncSeek(entity);
    syncTransport(entity);
    syncVolume();
    for (const row of rows) row.sync();
    syncLibrary();
    if (pending) {
      text(askTitle, `Play on ${nameOf(pending.id)}`);
      text(askStation, pending.station.name);
      confirmButton.disabled = !can(source, pending.id, 'play_media');
    }

    reveal(nowPane, home);
    reveal(outputPane, !pending && pane === 'outputs');
    reveal(libraryPane, !pending && pane === 'library');
    reveal(confirmPane, pending !== undefined);
    // Whatever had focus is gone, so it moves to the one control that never is.
    if (focusLost) outputButton.focus();
  }

  filterStations();
  const timer = setInterval(update, 1000);
  update();
  return {
    nodes: [h('div', { class: 'music' }, head, nowPane, outputPane, libraryPane, confirmPane)],
    sync: update,
    dispose(): void {
      disposed = true;
      pending = undefined;
      clearInterval(timer);
      clearArt();
    },
  };
}

export const music: Section<MusicConfig> = {
  parse,
  ids: (config) => [...config.players, ...(config.remote ? [config.remote] : [])].map((player) => player.id),
  build,
};

export const tvs: Section<Entity[]> = {
  parse: (value) => entities(value, ['media_player']),
  ids: (config) => config.map((item) => item.id),
  build(config, source) {
    let disposed = false;
    const rows = config.map((item) => {
      const name = h('span', { class: 'row-name' });
      const status = h('span', { class: 'device-status' });
      const power = toggle('Power', 'sky', (on) => void change(on));
      const el = h('li', { class: 'device', 'data-tv': item.id }, icon(Tv, 24),
        h('div', { class: 'device-text' }, name, status), h('div', { class: 'device-controls' }, power.el));

      async function change(on: boolean): Promise<void> {
        const service = on ? 'turn_on' : 'turn_off';
        try {
          if (!can(source, item.id, service)) throw new Error(FAILED);
          await source.call(item.id, service);
        } catch {
          source.notify(FAILED);
        }
        if (!disposed) sync();
      }
      function sync(): void {
        const entity = reach(source, item.id);
        const on = entity !== undefined && isOn(entity);
        text(name, label(item, source));
        text(status, !entity ? 'Unavailable' : on ? 'On' : 'Off');
        el.toggleAttribute('data-on', on);
        power.set(entity ? on : null);
        // Some TVs can be turned off but not on.
        power.el.disabled = !can(source, item.id, on ? 'turn_off' : 'turn_on');
        power.el.setAttribute('aria-label', `${label(item, source)} Power`);
      }
      return { el, sync };
    });
    const update = (): void => rows.forEach((row) => row.sync());
    update();
    return {
      nodes: [h('ul', { class: 'devices music-tvs', 'aria-label': 'TVs' }, ...rows.map((row) => row.el))],
      sync: update,
      dispose(): void {
        disposed = true;
      },
    };
  },
};
