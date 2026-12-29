import type { ClimateMode } from '../types';

/** The small part of Home Assistant's frontend `hass` object that Serrin reads. */
export interface HassEntity {
  readonly state: string;
  readonly attributes: Readonly<Record<string, unknown>>;
}
export interface Hass {
  readonly states: Readonly<Record<string, HassEntity | undefined>>;
  readonly connected?: boolean;
  readonly user?: { readonly is_admin?: boolean };
  /** By domain, then by service. */
  readonly services?: Readonly<Record<string, Readonly<Record<string, {
    readonly name?: string;
    /** Set when the service can answer. It must be asked for the answer unless that is optional. */
    readonly response?: { readonly optional?: boolean };
  } | undefined>> | undefined>>;
  readonly config?: { readonly time_zone?: string; readonly unit_system?: { readonly temperature?: string } };
  /** Home Assistant shows its own error toast unless `notifyOnError` is false. */
  callService(
    domain: string, service: string, data: Record<string, unknown>, target?: undefined, notifyOnError?: boolean,
    returnResponse?: boolean,
  ): Promise<unknown>;
  fetchWithAuth?(path: string, init?: RequestInit): Promise<Response>;
  /** REST, with a path relative to `/api/`. */
  callApi?(method: 'GET', path: string): Promise<unknown>;
  callWS?(message: { readonly type: string } & Readonly<Record<string, unknown>>): Promise<unknown>;
}

/** Entity lookup that never falls through to Object.prototype. */
export function entityOf(hass: Hass, id: string | undefined): HassEntity | undefined {
  return id !== undefined && Object.hasOwn(hass.states, id) ? hass.states[id] : undefined;
}

/** Only an entity with a real state can be shown or commanded. */
export function isReachable(entity: HassEntity | undefined): entity is HassEntity {
  return entity !== undefined && entity.state !== 'unavailable' && entity.state !== 'unknown';
}

/** False while a lock is moving, jammed or open. It is then neither shown as a fact nor commanded. */
export const isLockSettled = (entity: HassEntity | undefined): boolean =>
  entity?.state === 'locked' || entity?.state === 'unlocked';

export function numberAttr(entity: HassEntity | undefined, name: string): number | undefined {
  const value = entity?.attributes[name];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function textAttr(entity: HassEntity | undefined, name: string): string | undefined {
  const value = entity?.attributes[name];
  return typeof value === 'string' && value ? value : undefined;
}

function listAttr(entity: HassEntity, name: string): readonly unknown[] {
  const value = entity.attributes[name];
  return Array.isArray(value) ? value : [];
}

export const isDimmable = (entity: HassEntity): boolean =>
  listAttr(entity, 'supported_color_modes').some(mode => typeof mode === 'string' && mode !== 'onoff' && mode !== 'unknown');

/** Home Assistant `supported_features` bits. */
export const climateBit = { target: 1, fan: 8, off: 128, on: 256 } as const;
export const coverBit = { open: 1, close: 2 } as const;
export const mediaBit = { pause: 1, volume: 4, on: 128, off: 256, stop: 4096, play: 16384 } as const;
export const vacuumBit = { stop: 8, home: 16, start: 8192 } as const;
export const calendarBit = { create: 1 } as const;
export const todoBit = { create: 1, update: 4 } as const;

export const supports = (entity: HassEntity, bit: number): boolean =>
  ((numberAttr(entity, 'supported_features') ?? 0) & bit) !== 0;

/** A thermostat or player can work without these, for example a speaker that is off has no volume. */
export const hasTarget = (entity: HassEntity): boolean =>
  numberAttr(entity, 'temperature') !== undefined && supports(entity, climateBit.target);
export const hasVolume = (entity: HassEntity): boolean =>
  numberAttr(entity, 'volume_level') !== undefined && supports(entity, mediaBit.volume);

const climateModes: readonly ClimateMode[] = ['heat', 'cool', 'fan_only', 'dry', 'auto', 'heat_cool', 'off'];
export const isClimateMode = (value: unknown): value is ClimateMode => climateModes.some((mode) => mode === value);
/** Only what the thermostat itself advertises. */
export const modesOf = (entity: HassEntity): ClimateMode[] => listAttr(entity, 'hvac_modes').filter(isClimateMode);
export const fansOf = (entity: HassEntity): string[] => (supports(entity, climateBit.fan)
  ? listAttr(entity, 'fan_modes').filter((fan): fan is string => typeof fan === 'string' && fan !== '')
  : []);

export const usesFahrenheit = (hass: Hass): boolean => hass.config?.unit_system?.temperature === '°F';
/** From the home's own unit to the °C the UI uses. */
export const toCelsius = (value: number, hass: Hass): number =>
  Number((usesFahrenheit(hass) ? (value - 32) / 1.8 : value).toFixed(1));
