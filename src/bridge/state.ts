import type { Room, State } from '../types';
import type { CardConfig, DeviceKey, RoomConfig } from './config';
import {
  climateBit, entityOf, fansOf, hasTarget, hasVolume, isClimateMode, isLockSettled, isReachable, modesOf, numberAttr,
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

/** Home Assistant drops brightness while a light is off, so the last known level is kept. */
function toRoom(room: RoomConfig, hass: Hass, previous?: Room): Room {
  const entity = entityOf(hass, room.light);
  const light = isState(entity, 'on');
  const level = numberAttr(entity, 'brightness');
  const brightness = !light ? previous?.brightness ?? 0 : level === undefined ? 100 : clamp(Math.round(level / 2.55), 1, 100);
  return { id: room.id, name: room.name, mesh: room.mesh, light, brightness };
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
      ...config.rooms.filter((room) => hasNoState(room.light)).map((room) => `light:${room.id}`),
    ],
  };
}

const deviceFields = ['climate', 'target', 'fan', 'playing', 'volume', 'blinds', 'vacuum', 'tv'] as const;
type DeviceField = (typeof deviceFields)[number];
/** A value that may be shown before it is reported. The lock is left out on purpose. */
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
  const room = state.rooms.find(({ id }) => field === `light:${id}` || field === `level:${id}`);
  return field.startsWith('light:') ? room?.light : room?.brightness;
}

export function withField(state: State, field: Field, value: Value): State {
  if (field === 'climate') {
    if (meets(readField(state, field), value)) return state;
    // The reported action belongs to the previous mode.
    return { ...state, climate: value !== 'off', mode: isClimateMode(value) ? value : undefined, action: undefined };
  }
  if (isDeviceField(field)) return { ...state, [field]: value };
  return {
    ...state,
    rooms: state.rooms.map((room) => {
      if (field === `level:${room.id}`) return { ...room, brightness: Number(value) };
      if (field !== `light:${room.id}`) return room;
      // As in `toRoom`, a light that is on without a known level counts as full.
      return { ...room, light: value === true, brightness: value === true ? room.brightness || 100 : room.brightness };
    }),
  };
}
