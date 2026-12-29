import { climateBit, coverBit, mediaBit, numberAttr, textAttr, vacuumBit, type Hass, type HassEntity } from '../bridge/hass';
import { copy } from './copy';

/** Something in Home Assistant with the actions that make sense for it. */
export interface Thing { id: string; name: string; kind: string; actions: { action: string; name: string }[] }
export interface Choices {
  things: Thing[];
  /** Every action Home Assistant has, as `domain.service`. */
  actions: { id: string; name: string }[];
  /** Every entity, for an action that needs a target. */
  targets: { id: string; name: string }[];
}

/** Service, name, and the features the entity must have for it, all of them. */
type Option = [service: string, name: string, bit?: number];
const { actions: names } = copy;
const onOff: Option[] = [['turn_on', names.on], ['turn_off', names.off], ['toggle', names.toggle]];
const options: Readonly<Record<string, Option[]>> = {
  script: [['turn_on', names.run]],
  scene: [['turn_on', names.run]],
  automation: [['trigger', names.run], ...onOff],
  button: [['press', names.press]],
  input_button: [['press', names.press]],
  switch: onOff,
  light: onOff,
  input_boolean: onOff,
  fan: [['turn_on', names.on, 32], ['turn_off', names.off, 16], ['toggle', names.toggle, 48]],
  cover: [
    ['open_cover', names.open, coverBit.open], ['close_cover', names.close, coverBit.close],
    ['stop_cover', names.stop, 8], ['toggle', names.toggle, coverBit.open | coverBit.close],
  ],
  lock: [['lock', names.lock], ['unlock', names.unlock]],
  media_player: [
    ['media_play_pause', names.playPause, mediaBit.play | mediaBit.pause], ['media_stop', names.stop, mediaBit.stop],
    ['turn_on', names.on, mediaBit.on], ['turn_off', names.off, mediaBit.off],
  ],
  vacuum: [
    ['start', names.start, vacuumBit.start], ['pause', names.pause, 4], ['return_to_base', names.dock, vacuumBit.home],
    ['stop', names.stop, vacuumBit.stop],
  ],
  climate: [['turn_on', names.on, climateBit.on], ['turn_off', names.off, climateBit.off]],
  input_select: [['select_next', names.next], ['select_previous', names.previous]],
  input_number: [['increment', names.up], ['decrement', names.down]],
  counter: [['increment', names.up], ['decrement', names.down], ['reset', names.reset]],
  timer: [['start', names.start], ['pause', names.pause], ['cancel', names.cancel]],
};

/** Names only. States and attributes stay outside the frame. */
export function choicesOf(hass: Hass): Choices {
  const byName = (a: { name: string; id: string }, b: { name: string; id: string }): number =>
    a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  const { services } = hass;
  const has = (domain: string, service: string): boolean =>
    !services || Object.hasOwn(services, domain) && Object.hasOwn(services[domain] ?? {}, service);
  const can = (entity: HassEntity, bits = 0): boolean => ((numberAttr(entity, 'supported_features') ?? 0) & bits) === bits;
  const things: Thing[] = [];
  const targets: Choices['targets'] = [];
  for (const [id, entity] of Object.entries(hass.states)) {
    if (!entity) continue;
    const [domain, plain] = id.split('.');
    const name = textAttr(entity, 'friendly_name')?.trim() || plain.replaceAll('_', ' ');
    targets.push({ id, name });
    if (!Object.hasOwn(options, domain)) continue;
    const actions = options[domain].filter(([service, , bits]) => has(domain, service) && can(entity, bits))
      .map(([service, title]) => ({ action: domain + '.' + service, name: title }));
    if (actions.length) things.push({ id, name, kind: copy.kinds[domain] ?? domain, actions });
  }
  const actions = Object.entries(services ?? {}).flatMap(([domain, group]) =>
    Object.entries(group ?? {}).map(([service, info]) => ({
      id: domain + '.' + service,
      name: typeof info?.name === 'string' && info.name.trim() || service.replaceAll('_', ' '),
    })));
  return { things: things.sort(byName), targets: targets.sort(byName), actions: actions.sort((a, b) => a.id.localeCompare(b.id)) };
}
