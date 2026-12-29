import { isFields } from '../bridge/config';
import type { Hass } from '../bridge/hass';
import {
  allHold, holds, MOST_BUTTONS, nextChange, storedButton, type ButtonIcon, type ConfigButton, type StoredButton,
} from './actions';
import type { DashboardConfig } from './config';
import { copy } from './copy';
import type { Source } from './shared';
import { choicesOf, type Choices } from './things';

/** What a row needs to draw a button. */
export interface ShownButton {
  id: string;
  name: string;
  icon?: ButtonIcon;
  primary: boolean;
  /** Ask before running it. */
  confirm: boolean;
  enabled: boolean;
  /** Sent and not answered yet. */
  busy: boolean;
  /** Made in Serrin, so an administrator can edit it. */
  own: boolean;
  /** Why it is disabled, in the owner's words. */
  hint?: string;
  /** Changes with anything about what it does. It only means something to `press`, `save` and `remove`. */
  revision: string;
}
export interface ButtonList {
  buttons: ShownButton[];
  /** When a condition next changes by itself, in milliseconds since 1970. */
  next?: number;
}
/** Never an exception, because an error from outside the frame is not an `Error` inside it. */
export type Outcome = { ok: true } | { ok: false; message?: string };

/** `key` is an entity id, or `room:` and the id of a room. */
export interface Buttons {
  list(key: string): ButtonList;
  /** Runs a button once, if it is still the one with this revision. The answer to a repeat has no message. */
  press(key: string, id: string, revision: string): Promise<Outcome>;
  /** Runs when a list may have changed without a report from Home Assistant. */
  watch(run: () => void): () => void;
  /** Reads the shared buttons again. */
  refresh(): void;
  /** Whether this person may make buttons here. */
  editable(key: string): boolean;
  /** What a button made in Serrin does, for its editor. */
  stored(key: string, id: string): { button: StoredButton; revision: string } | undefined;
  /**
   * `opened` is the revision the change is based on, or null for a new button. If the button has changed since, nothing
   * is written. Saving never runs it, and saving the same id twice makes one button.
   */
  save(key: string, button: StoredButton, opened: string | null): Promise<Outcome>;
  remove(key: string, id: string, opened: string): Promise<Outcome>;
  choices(): Choices;
}

const STORE = 'serrin_buttons';
const PRESS_MS = 30_000;
const STORE_MS = 15_000;
/** A second tap this soon after the first is the same press, even when Home Assistant has answered already. */
const AGAIN_MS = 1000;
/** Waits between reads that fail. The last one repeats. */
const RETRY_MS = [2000, 5000, 15_000, 30_000, 60_000];
/** The revision of a button that is not there. */
const GONE = '';

type Answer = { status: 'done'; value: unknown } | { status: 'late' } | { status: 'refused'; error: unknown };

/** Late means there is no answer yet. What was asked may still happen, so nothing here ever asks again. */
function settle(run: () => Promise<unknown> | undefined, wait: number, signal: AbortSignal): Promise<Answer> {
  return new Promise(resolve => {
    const finish = (answer: Answer): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', late);
      resolve(answer);
    };
    const late = (): void => finish({ status: 'late' });
    const timer = setTimeout(late, wait);
    signal.addEventListener('abort', late, { once: true });
    (async () => run())().then(value => finish({ status: 'done', value }), (error: unknown) => finish({ status: 'refused', error }));
  });
}

/** ERR_CONNECTION_LOST in home-assistant-js-websocket. It arrives bare, or inside the answer it stands in for. */
function dropped(error: unknown): boolean {
  if (!isFields(error)) return error === 3;
  return error.code === 3 || isFields(error.error) && error.error.code === 3;
}

/** The same text for the same content, whatever the order of its keys. */
const canonical = (value: unknown): string => JSON.stringify(value, (_, item: unknown) =>
  isFields(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : 1)) : item);

/** Home Assistant's own words, such as "Close the door first". */
function reason(error: unknown, fallback: string): string {
  const message = error && typeof error === 'object' && 'message' in error ? error.message : undefined;
  const words = typeof message === 'string' ? message.replace(/\s+/g, ' ').trim() : '';
  return words.length > 200 ? words.slice(0, 199) + '…' : words || fallback;
}

type Shelf = { buttons: Record<string, unknown> } & Record<string, unknown>;

/** What Home Assistant keeps for Serrin, or undefined when this version cannot read it and so must not change it. */
function shelf(answer: unknown): Shelf | undefined {
  if (!isFields(answer) || !Object.hasOwn(answer, 'value')) return;
  const { value } = answer;
  if (value === null) return { v: 1, buttons: {} };
  return isFields(value) && value.v === 1 && isFields(value.buttons) ? value as Shelf : undefined;
}

function valid(value: unknown): StoredButton | undefined {
  try { return storedButton(value); } catch { return; }
}

/** Entries this version cannot read are left out here and kept when writing. */
function onShelf({ buttons }: Shelf, key: string): StoredButton[] {
  const entries = Object.hasOwn(buttons, key) ? buttons[key] : undefined;
  const found = Array.isArray(entries) ? entries.map(valid).filter(item => item !== undefined) : [];
  return found.filter((item, index) => found.findIndex(({ id }) => id === item.id) === index);
}

/**
 * Lives outside the frame, for one card session. `home` must not be an object the frame can reach, because conditions
 * are checked with it. `onConnection` is told what to run when the connection drops or returns.
 */
export function buttonDesk(config: DashboardConfig, rooms: readonly string[], get: () => Hass | undefined,
  home: Pick<Source, 'state' | 'timeZone'>, signal: AbortSignal, onConnection: (run: () => void) => void = () => {}): Buttons {
  const { state, timeZone: zone } = home;
  const own = config.customButtons === true;
  // The frame holds the configuration too, so what a press runs comes from a copy it cannot reach.
  const fixed = new Map((config.appliances ?? []).map(({ id, buttons = [] }): [string, ConfigButton[]] => [id, structuredClone(buttons)]));
  const keys = new Set([
    ...fixed.keys(), ...(config.climate ?? []).map(item => item.id), ...(config.vacuum ? [config.vacuum.device.id] : []),
    ...(config.equipmentPins ?? []).map(pin => pin.item.id), ...rooms.map(id => 'room:' + id),
  ]);
  const running = new Set<string>();
  const sent = new Map<string, number>();
  const watchers = new Set<() => void>();
  let shared: Shelf | undefined;
  /** What has been read from the shelf since it last changed. A list is asked for on every report. */
  const parsed = new Map<string, StoredButton[]>();
  /** The shelf was read since the connection was last lost. Until then another screen may have changed any button. */
  let current = false;
  let connected = !!get();
  /** Goes up whenever the connection is lost, so nothing from before it counts as current. */
  let losses = 0;
  /** Goes up with every write and loss, so an older read that arrives late is ignored. */
  let version = 0;
  /** The read on its way. `young` until the code that asked for it has finished, when asking again would add nothing. */
  let reading: object | undefined;
  let young = false;
  let again = false;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<unknown> = Promise.resolve();
  /** What an editor sent without hearing back, so its next try does not take that for the work of another screen. */
  const unsure = new Map<string, string[]>();
  const revisions = new Map<string, string>();
  const known = new WeakMap<object, string>();

  const changed = (): void => { if (!signal.aborted) for (const run of [...watchers]) run(); };
  const admin = (key: string): boolean => own && keys.has(key) && get()?.user?.is_admin === true;
  function revisionOf(item: ConfigButton | StoredButton): string {
    let found = known.get(item);
    if (found === undefined) {
      const content = canonical(item);
      found = revisions.get(content) ?? 'r' + (revisions.size + 1);
      revisions.set(content, found);
      known.set(item, found);
    }
    return found;
  }
  function ownOf(key: string): StoredButton[] {
    if (!own || !shared || !keys.has(key)) return [];
    const found = parsed.get(key) ?? onShelf(shared, key);
    parsed.set(key, found);
    return found;
  }
  function keep(next: Shelf | undefined, before = losses): void {
    shared = next;
    parsed.clear();
    current = before === losses;
    changed();
  }
  // The place in the configuration. A stored id never has this mark, so one cannot pass for the other.
  const fixedId = (index: number): string => '#' + index;

  /** The connection was lost, so what is on the shelf now is anyone's guess. */
  function lost(): void {
    current = false;
    losses++;
    version++;
    reading = undefined;
    clearTimeout(retry);
  }
  /** Home Assistant, after noticing whether the connection dropped or returned since the last look. */
  function live(): Hass | undefined {
    const hass = get();
    if (!hass) {
      if (connected) lost();
      connected = false;
    } else if (!connected) {
      connected = true;
      failures = 0;
      refresh();
    }
    return hass;
  }

  const read = (hass: Hass): Promise<Answer> =>
    ask(hass, { type: 'frontend/get_system_data', key: STORE });
  const ask = (hass: Hass, message: { type: string } & Record<string, unknown>): Promise<Answer> =>
    settle(() => hass.callWS ? hass.callWS(message) : Promise.reject(new Error()), STORE_MS, signal);

  function refresh(): void {
    const hass = live();
    if (!own || !hass?.callWS) return;
    if (reading) {
      if (!young) again = true;
      return;
    }
    clearTimeout(retry);
    const turn = reading = {}, started = version, before = losses;
    young = true;
    again = false;
    queueMicrotask(() => { young = false; });
    void read(hass).then(answer => {
      if (reading !== turn) return;
      reading = undefined;
      const repeat = again || started !== version;
      if (started === version) {
        if (answer.status === 'done') {
          failures = 0;
          // An answer this version cannot read clears the buttons. Without an answer the last ones stay.
          keep(shelf(answer.value), before);
        } else if (answer.status === 'refused' && dropped(answer.error)) {
          current = false;
          changed();
        }
        if (answer.status !== 'done' && !repeat) later();
      }
      if (repeat) refresh();
    });
  }
  function later(): void {
    if (signal.aborted) return;
    clearTimeout(retry);
    retry = setTimeout(() => {
      // Nobody is looking, so wait without asking.
      if (typeof document !== 'undefined' && document.hidden) return later();
      failures++;
      refresh();
    }, RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]);
  }

  /** A call can find the connection gone before Home Assistant's own flag says so. */
  function cutOff(answer: Answer): boolean {
    if (answer.status !== 'refused' || !dropped(answer.error)) return false;
    lost();
    refresh();
    return true;
  }

  /** Reads again, changes one button in what came back, writes that and looks once whether it is there. */
  function change(key: string, id: string, opened: string | null, next?: StoredButton): Promise<Outcome> {
    const run = async (): Promise<Outcome> => {
      const fail = (message: string): Outcome => ({ ok: false, message });
      const allowed = (): string | undefined => !live() ? copy.offline : !admin(key) ? copy.notAdmin : undefined;
      const first = allowed();
      if (first) return fail(first);
      const before = losses;
      const answer = await read(get()!);
      cutOff(answer);
      const now = answer.status === 'done' ? shelf(answer.value) : undefined;
      if (!now || !Object.values(now.buttons).every(Array.isArray)) return fail(copy.unreadable);
      const refused = allowed();
      if (refused) return fail(refused);

      const entries = (Object.hasOwn(now.buttons, key) ? now.buttons[key] : []) as unknown[];
      const at = entries.findIndex(entry => valid(entry)?.id === id);
      const found = at < 0 ? GONE : revisionOf(valid(entries[at])!);
      const wanted = next ? revisionOf(next) : GONE;
      const attempt = [key, id, opened].join(' ');
      const mine = unsure.get(attempt) ?? [];
      const stop = found === wanted && (next || mine.includes(GONE)) ? ''
        : at >= 0 ? found === opened || mine.includes(found) ? undefined : copy.changedElsewhere
          : !next || opened !== null ? copy.gone
            : entries.filter(valid).length >= MOST_BUTTONS ? copy.full : undefined;
      if (stop !== undefined) {
        version++;
        keep(now, before);
        return stop ? fail(stop) : { ok: true };
      }

      const edited = at < 0 ? [...entries, next] : next ? entries.map((entry, index) => index === at ? next : entry)
        : entries.filter(entry => valid(entry)?.id !== id);
      const { [key]: _, ...others } = now.buttons;
      const value: Shelf = { ...now, buttons: edited.length ? { ...others, [key]: edited } : others };
      version++;
      const written = await ask(get()!, { type: 'frontend/set_system_data', key: STORE, value });
      version++;
      const late = written.status === 'late' || cutOff(written) || written.status === 'refused' && !get();
      if (written.status === 'refused' && !late) {
        refresh();
        return fail(reason(written.error, copy.saveFailed));
      }
      if (late) unsure.set(attempt, [...mine, wanted]);

      const hass = live(), since = losses;
      const back = hass && await read(hass);
      version++;
      if (back?.status === 'done') {
        const after = shelf(back.value);
        keep(after, since);
        const there = after && onShelf(after, key).find(item => item.id === id);
        if (after && (there ? revisionOf(there) : GONE) === wanted) {
          unsure.delete(attempt);
          return { ok: true };
        }
        return fail(late ? copy.saveNoAnswer : copy.clash);
      }
      if (back) cutOff(back);
      // Home Assistant took the change, and only the second look went unanswered.
      if (!late) keep(value, before);
      refresh();
      return late ? fail(copy.saveNoAnswer) : { ok: true };
    };
    // One at a time, or the second would start from what the first is about to replace.
    const result = writing.then(run);
    writing = result;
    return result;
  }

  const desk: Buttons = {
    list(key) {
      const now = Date.now(), online = !!live();
      const rules = (fixed.get(key) ?? []).flatMap(({ show = [], when = [] }) => [...show, ...when]);
      const shown = (item: ConfigButton | StoredButton, id: string, mine: boolean): ShownButton => ({
        id, name: item.name, ...(item.icon && { icon: item.icon }), primary: false, confirm: item.confirm === true,
        enabled: online && (!mine || current), busy: running.has(key + ' ' + id), own: mine, revision: revisionOf(item),
      });
      const next = nextChange(rules, state, zone, now);
      return {
        buttons: [
          ...(fixed.get(key) ?? []).flatMap((item, index) => {
            if (!allHold(item.show, state, zone, now)) return [];
            const missing = item.when?.filter(rule => !holds(rule, state, zone, now)) ?? [];
            const hint = online ? missing.find(rule => rule.hint)?.hint : undefined;
            return [{
              ...shown(item, fixedId(index), false), primary: item.primary === true, enabled: online && !missing.length,
              ...(hint && { hint }),
            }];
          }),
          ...ownOf(key).map(item => shown(item, item.id, true)),
        ],
        ...(next === undefined ? {} : { next }),
      };
    },

    async press(key, id, revision) {
      const hass = live();
      if (!hass) return { ok: false, message: copy.offline };
      const planned = fixed.get(key)?.find((_, index) => fixedId(index) === id);
      const item = planned ?? ownOf(key).find(button => button.id === id);
      if (!item) return { ok: false, message: copy.notNow };
      if (revisionOf(item) !== revision) return { ok: false, message: copy.changed };
      if (planned ? !allHold([...planned.show ?? [], ...planned.when ?? []], state, zone) : !current)
        return { ok: false, message: copy.notNow };
      const run = key + ' ' + id;
      if (running.has(run) || performance.now() - (sent.get(run) ?? -Infinity) < AGAIN_MS) return { ok: false };
      running.add(run);
      sent.set(run, performance.now());
      changed();
      const [domain, service] = item.action.split('.');
      const data = { ...structuredClone(item.data), ...(item.target && { entity_id: [...item.target] }) };
      const { services } = hass;
      const group = services && Object.hasOwn(services, domain) ? services[domain] : undefined;
      const info = group && Object.hasOwn(group, service) ? group[service] : undefined;
      // Some services refuse to run unless their answer is asked for. Nothing here reads it.
      const answer = await settle(() => info?.response?.optional === false
        ? hass.callService(domain, service, data, undefined, false, true)
        : hass.callService(domain, service, data, undefined, false), PRESS_MS, signal);
      running.delete(run);
      const cut = cutOff(answer);
      changed();
      if (answer.status === 'done') return { ok: true };
      // A lost connection says nothing about whether the action ran.
      return { ok: false, message: answer.status === 'late' || cut || !get() ? copy.noAnswer : reason(answer.error, copy.failed) };
    },

    watch(run) {
      watchers.add(run);
      return () => { watchers.delete(run); };
    },

    refresh,
    editable: admin,
    stored(key, id) {
      const item = admin(key) ? ownOf(key).find(button => button.id === id) : undefined;
      return item && { button: structuredClone(item), revision: revisionOf(item) };
    },

    async save(key, button, opened) {
      const item = valid(button);
      return item ? change(key, item.id, opened, item) : { ok: false, message: copy.invalid };
    },
    remove: (key, id, opened) => change(key, id, opened),
    choices() {
      const hass = get();
      return hass && own && hass.user?.is_admin === true ? choicesOf(hass) : { things: [], actions: [], targets: [] };
    },
  };
  signal.addEventListener('abort', () => clearTimeout(retry), { once: true });
  onConnection(() => { live(); });
  refresh();
  return desk;
}
