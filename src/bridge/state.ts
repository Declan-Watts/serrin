import type { Circuit, Room, State } from '../types';
import type { CardConfig, DeviceKey, RoomConfig } from './config';
import {
  climateBit, entityOf, fansOf, hasTarget, hasVolume, isClimateMode, isDimmable, isLockSettled, isReachable, modesOf, numberAttr,
  supports, textAttr, toCelsius, usesFahrenheit, type Hass, type HassEntity,
} from './hass';

/** Shown until a thermostat reports a target. Never sent to Home Assistant by itself. */
const PLACEHOLDER_TARGET = 20;
const kilowatts: Readonly<Record<string, number>> = { W: 0.001, kW: 1, MW: 1000 };

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
const round = (value: number, places: number): number => Number(value.toFixed(places));

const isState = (entity: HassEntity | undefined, ...states: string[]): boolean =>
  entity !== undefined && states.includes(entity.state);
const isActive = (entity: HassEntity | undefined): boolean =>
  entity !== undefined && !isState(entity, 'off', 'standby', 'unavailable', 'unknown');

/** A light and where the UI shows it: `key` is the room id, plus the circuit when the room has several. */
export interface RoomLight {
  readonly entity: string;
  readonly key: string;
  readonly name?: string;
}

/** Every light of a room, each entity once. An empty list means none, whatever `light` says. */
export function lightsOf(room: RoomConfig): RoomLight[] {
  const listed: NonNullable<RoomConfig['lights']> = room.lights ?? (room.light ? [{ id: room.light }] : []);
  const unique = listed.filter(({ id }, index) => listed.findIndex((other) => other.id === id) === index);
  return unique.map(({ id, name }, index) => ({
    entity: id, name, key: unique.length > 1 ? `${room.id}:${index}` : room.id,
  }));
}

type Lamp = Pick<Circuit, 'light' | 'brightness' | 'dimmable'>;

/** Home Assistant drops brightness while a light is off, so the last known level is kept. */
function toLamp(id: string, hass: Hass, previous?: Partial<Lamp>): Lamp {
  const entity = entityOf(hass, id);
  const light = isState(entity, 'on');
  const level = numberAttr(entity, 'brightness');
  const brightness = !light ? previous?.brightness ?? 0 : level === undefined ? 100 : clamp(Math.round(level / 2.55), 1, 100);
  const dimmable = isReachable(entity) ? isDimmable(entity) : previous?.dimmable ?? false;
  return { light, brightness, dimmable };
}

/** What a room with several circuits shows as a whole. While any is on, the others count as dark. */
function summary(circuits: Circuit[]): Lamp & { circuits: Circuit[] } {
  const light = circuits.some((circuit) => circuit.light);
  const total = circuits.reduce((sum, circuit) => sum + (circuit.light || !light ? circuit.brightness : 0), 0);
  return {
    circuits, light,
    brightness: clamp(Math.round(total / circuits.length), light ? 1 : 0, 100),
    dimmable: circuits.some((circuit) => circuit.dimmable),
  };
}

function toRoom(room: RoomConfig, hass: Hass, previous?: Room): Room {
  const lights = lightsOf(room);
  const place = { id: room.id, name: room.name, mesh: room.mesh };
  const [first] = lights;
  if (!first) return { ...place, light: false, brightness: 0, dimmable: false, circuits: [] };
  if (lights.length === 1) return { ...place, ...toLamp(first.entity, hass, previous) };
  return {
    ...place,
    ...summary(lights.map(({ entity, name }, index) => ({
      id: String(index),
      name: name ?? textAttr(entityOf(hass, entity), 'friendly_name')
        ?? entity.slice(entity.indexOf('.') + 1).replaceAll('_', ' '),
      ...toLamp(entity, hass, previous?.circuits?.[index]),
    }))),
  };
}

/** A room acts as one only while all of its lights can, so a missing circuit makes it unavailable too. */
function missingLights(room: RoomConfig, hass: Hass): string[] {
  const lights = lightsOf(room);
  const missing = lights.filter(({ entity }) => !isReachable(entityOf(hass, entity))).map(({ key }) => key);
  if (lights.length && !missing.length) return [];
  return [...new Set([room.id, ...missing])].map((key) => `light:${key}`);
}

type ClimateDetails = Pick<State,
  'mode' | 'modes' | 'fan' | 'fans' | 'action' | 'inside' | 'minTarget' | 'maxTarget' | 'targetStep' | 'canPower'>;

/** Everything here is optional, so what the thermostat does not report stays unset. */
function toClimate(entity: HassEntity | undefined, hass: Hass): ClimateDetails {
  if (!isReachable(entity)) return {};
  const celsius = (name: string): number | undefined => {
    const value = numberAttr(entity, name);
    return value === undefined ? undefined : toCelsius(value, hass);
  };
  const modes = modesOf(entity);
  const fans = fansOf(entity);
  const size = numberAttr(entity, 'target_temp_step');
  return {
    mode: isClimateMode(entity.state) ? entity.state : undefined,
    modes: modes.length ? modes : undefined,
    fan: fans.length ? textAttr(entity, 'fan_mode') : undefined,
    fans: fans.length ? fans : undefined,
    action: textAttr(entity, 'hvac_action'),
    inside: celsius('current_temperature'),
    minTarget: celsius('min_temp'),
    maxTarget: celsius('max_temp'),
    // A step is a difference, so only the size of a degree matters.
    targetStep: size !== undefined && size > 0 ? round(usesFahrenheit(hass) ? size / 1.8 : size, 2) : undefined,
    canPower: supports(entity, isActive(entity) ? climateBit.off : climateBit.on),
  };
}

function toKilowatts(entity: HassEntity | undefined): number | undefined {
  const unit = entity?.attributes.unit_of_measurement;
  const factor = typeof unit === 'string' && Object.hasOwn(kilowatts, unit) ? kilowatts[unit] : undefined;
  const value = entity?.state.trim() ? Number(entity.state) : NaN;
  return factor !== undefined && Number.isFinite(value) ? round(value * factor, 3) : undefined;
}

/** Device bindings in the order the UI contract lists them. `night` is not a device. */
const reported = ['climate', 'media', 'blinds', 'lock', 'vacuum', 'tv'] as const satisfies readonly DeviceKey[];

/**
 * Maps Home Assistant to the UI state. Anything without a real value is listed in
 * `unavailable`, and its field falls back to off, closed, unlocked or zero. `target` and `volume`
 * are listed on their own when the device works but that one value is missing or cannot be set.
 */
export function toState(config: CardConfig, hass: Hass, previous?: State): State {
  const { devices } = config;
  const climate = entityOf(hass, devices.climate);
  const media = entityOf(hass, devices.media);
  const night = entityOf(hass, devices.night);
  const temperature = numberAttr(climate, 'temperature');
  const volume = numberAttr(media, 'volume_level');
  const solar = toKilowatts(entityOf(hass, devices.solar));
  const usage = toKilowatts(entityOf(hass, devices.usage));
  const hasNoState = (id: string | undefined): boolean => !isReachable(entityOf(hass, id));
  return {
    rooms: config.rooms.map((room, index) => toRoom(room, hass, previous?.rooms[index])),
    night: isState(night, 'below_horizon', 'on'),
    ...toClimate(climate, hass),
    climate: isActive(climate),
    target: temperature === undefined
      ? previous?.target ?? PLACEHOLDER_TARGET
      : toCelsius(temperature, hass),
    playing: isState(media, 'playing', 'buffering'),
    volume: volume === undefined ? previous?.volume ?? 0 : clamp(Math.round(volume * 100), 0, 100),
    blinds: isState(entityOf(hass, devices.blinds), 'open', 'opening'),
    vacuum: isState(entityOf(hass, devices.vacuum), 'cleaning'),
    locked: isState(entityOf(hass, devices.lock), 'locked'),
    tv: isActive(entityOf(hass, devices.tv)),
    solar: solar ?? 0,
    usage: usage ?? 0,
    unavailable: [
      ...reported.filter((key) =>
        hasNoState(devices[key]) || (key === 'lock' && !isLockSettled(entityOf(hass, devices.lock)))),
      ...(isReachable(climate) && !hasTarget(climate) ? ['target'] : []),
      ...(isReachable(media) && !hasVolume(media) ? ['volume'] : []),
      ...(solar === undefined ? ['solar'] : []),
      ...(usage === undefined ? ['usage'] : []),
      ...config.rooms.flatMap((room) => missingLights(room, hass)),
    ],
  };
}

const deviceFields = ['climate', 'target', 'fan', 'playing', 'volume', 'blinds', 'vacuum', 'tv'] as const;
type DeviceField = (typeof deviceFields)[number];
/**
 * A value that may be shown before it is reported. The lock is left out on purpose. Lights use the
 * `key` from `lightsOf`.
 */
export type Field = DeviceField | `light:${string}` | `level:${string}`;
/** `climate` holds the mode, or true for "on" while the mode is not known. */
export type Value = boolean | number | string;

const isDeviceField = (field: Field): field is DeviceField => deviceFields.some((name) => name === field);

/** Whether a reported value is what `wanted` stands for. A thermostat that is "on" may be in any active mode. */
export const meets = (now: Value | undefined, wanted: Value | undefined): boolean =>
  now === wanted || (wanted === true && typeof now === 'string' && now !== 'off');

export function readField(state: State, field: Field): Value | undefined {
  if (field === 'climate') return state.mode ?? state.climate;
  if (isDeviceField(field)) return state[field];
  const [kind, roomId, circuitId] = field.split(':');
  const room = state.rooms.find(({ id }) => id === roomId);
  const lamp = circuitId === undefined ? room : room?.circuits?.find(({ id }) => id === circuitId);
  return kind === 'light' ? lamp?.light : lamp?.brightness;
}

export function withField(state: State, field: Field, value: Value): State {
  if (field === 'climate') {
    if (meets(readField(state, field), value)) return state;
    // The reported action belongs to the previous mode.
    return { ...state, climate: value !== 'off', mode: isClimateMode(value) ? value : undefined, action: undefined };
  }
  if (isDeviceField(field)) return { ...state, [field]: value };
  const [kind, roomId, circuitId] = field.split(':');
  const set = <T extends Room | Circuit>(lamp: T): T => (kind === 'level'
    ? { ...lamp, brightness: Number(value) }
    // As in `toLamp`, a light that is on without a known level counts as full.
    : { ...lamp, light: value === true, brightness: value === true ? lamp.brightness || 100 : lamp.brightness });
  return {
    ...state,
    rooms: state.rooms.map((room) => {
      if (room.id !== roomId) return room;
      if (circuitId === undefined) return set(room);
      if (!room.circuits) return room;
      return { ...room, ...summary(room.circuits.map((circuit) => (circuit.id === circuitId ? set(circuit) : circuit))) };
    }),
  };
}
