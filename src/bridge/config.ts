import { dashboardIds, parseDashboard, type DashboardConfig } from '../dashboard/config';
import { parsePins } from '../dashboard/environment';
import { entities } from '../dashboard/shared';
import type { FamilyTab } from '../family';
import { messages } from './messages';
import { isModelData, isModelPath } from './model';

export interface RoomConfig {
  readonly id: string;
  readonly name: string;
  readonly mesh: string;
  readonly light: string;
  readonly lights?: readonly { id: string; name?: string }[];
}

/** Domains each optional device binding accepts. Anything else is refused. */
const deviceDomains = {
  climate: ['climate'],
  media: ['media_player'],
  blinds: ['cover'],
  lock: ['lock'],
  vacuum: ['vacuum'],
  tv: ['media_player'],
  solar: ['sensor'],
  usage: ['sensor'],
  night: ['sun', 'binary_sensor', 'input_boolean'],
} as const satisfies Record<string, readonly string[]>;

export type DeviceKey = keyof typeof deviceDomains;
export type DeviceConfig = Readonly<Partial<Record<DeviceKey, string>>>;

/** The domain each optional family source must have. The order is also the tab order. */
const familyDomains = {
  calendar: 'calendar',
  todo: 'todo',
  shopping: 'todo',
  chores: 'todo',
} as const satisfies Record<FamilyTab, string>;

export type FamilyConfig = Readonly<Partial<Record<FamilyTab | 'dinners' | 'extra' | 'library' | 'recipePrefix' | 'timeZone', string>>>;

export interface CardConfig {
  readonly rooms: readonly RoomConfig[];
  readonly devices: DeviceConfig;
  /** Left out unless at least one source is named. */
  readonly family?: FamilyConfig;
  readonly dashboard?: DashboardConfig;
  /** Path under /local/. Home Assistant serves that folder without sign-in. */
  readonly model?: string;
  /** Base64 GLB kept in the dashboard config, which needs sign-in to read. */
  readonly modelData?: string;
  readonly height?: number;
}

/** Rooms in the bundled model. Each mesh has the same name as its id. */
export const defaultRooms = ['living', 'kitchen', 'bedroom', 'studio', 'bath'] as const;

const MAX_ROOMS = 64;
const roomKeys = new Set(['id', 'name', 'mesh', 'light', 'lights']);
/** Also the characters three.js leaves alone in node names, so names survive loading. */
const slug = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const entityId = /^([a-z0-9_]+)\.[a-z0-9_]+$/;

type Fields = Record<string, unknown>;
export const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isDeviceKey = (key: string): key is DeviceKey => Object.hasOwn(deviceDomains, key);
const isFamilyTab = (key: string): key is FamilyTab => Object.hasOwn(familyDomains, key);
export const familyTabs: readonly FamilyTab[] = Object.keys(familyDomains).filter(isFamilyTab);

function isEntity(value: unknown, domains: readonly string[]): value is string {
  if (typeof value !== 'string' || value.length > 255) return false;
  const domain = entityId.exec(value)?.[1];
  return domain !== undefined && domains.includes(domain);
}

function parseRoom(value: unknown, customModel: boolean): RoomConfig {
  if (!isFields(value)) throw new Error(messages.rooms);
  const { id } = value;
  if (value.light !== undefined && value.lights !== undefined) throw new Error(messages.config);
  const lights = value.lights === undefined ? undefined :
    Array.isArray(value.lights) && !value.lights.length ? [] : entities(value.lights, ['light'], 16);
  const light = lights ? lights[0]?.id ?? '' : value.light;
  if (id === undefined || light === undefined) throw new Error(messages.rooms);
  const name = value.name ?? id;
  const mesh = value.mesh ?? id;
  if (
    !Object.keys(value).every((key) => roomKeys.has(key)) ||
    typeof id !== 'string' || !slug.test(id) ||
    typeof mesh !== 'string' || !slug.test(mesh) ||
    typeof name !== 'string' || !name.trim() || name.length > 80 ||
    !(lights && light === '') && !isEntity(light, ['light'])
  ) throw new Error(messages.config);
  if (!customModel && (mesh !== id || !defaultRooms.some((room) => room === id))) {
    throw new Error(messages.config);
  }
  return { id, name: name.trim(), mesh, light: light as string, ...(lights ? { lights } : {}) };
}

function parseDevices(value: unknown): DeviceConfig {
  if (value === undefined || value === null) return {};
  if (!isFields(value)) throw new Error(messages.config);
  const devices: Partial<Record<DeviceKey, string>> = {};
  for (const [key, entity] of Object.entries(value)) {
    if (!isDeviceKey(key) || !isEntity(entity, deviceDomains[key])) throw new Error(messages.config);
    devices[key] = entity;
  }
  return devices;
}

function parseFamily(value: unknown): FamilyConfig | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isFields(value)) throw new Error(messages.config);
  const family: Partial<Record<keyof FamilyConfig, string>> = {};
  for (const [key, entity] of Object.entries(value)) {
    if (typeof entity !== 'string') throw new Error(messages.config);
    if (key === 'timeZone') {
      try { new Intl.DateTimeFormat('en', { timeZone: entity }); } catch { throw new Error(messages.config); }
    } else if (key === 'recipePrefix') {
      if (!/^[a-z0-9]{1,32}-$/.test(entity)) throw new Error(messages.config);
    } else if (key === 'library') {
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(entity)) throw new Error(messages.config);
    } else if (key === 'extra' || key === 'dinners') {
      if (!isEntity(entity, ['calendar'])) throw new Error(messages.config);
    } else if (!isFamilyTab(key) || !isEntity(entity, [familyDomains[key]])) throw new Error(messages.config);
    family[key] = entity;
  }
  if (family.recipePrefix && !family.dinners) throw new Error(messages.config);
  if ((family.extra || family.dinners) && !family.calendar || family.library && !family.dinners) throw new Error(messages.config);
  const calendars = [family.calendar, family.dinners, family.extra].filter(Boolean);
  if (new Set(calendars).size !== calendars.length) throw new Error(messages.config);
  return Object.keys(family).length ? family : undefined;
}

/**
 * Validates untrusted YAML. Throws with a message Home Assistant shows on its error card.
 * Extra top-level keys are ignored because Home Assistant adds its own (grid_options, visibility).
 */
export function parseConfig(value: unknown, suppliedModel = false): CardConfig {
  if (!isFields(value)) throw new Error(messages.config);
  const { model, modelData, height } = value;
  if (model !== undefined && !isModelPath(model)) throw new Error(messages.config);
  if (modelData !== undefined && (model !== undefined || !isModelData(modelData))) {
    throw new Error(messages.config);
  }
  if (height !== undefined && !(typeof height === 'number' && height >= 320 && height <= 2000)) {
    throw new Error(messages.config);
  }
  if (!Array.isArray(value.rooms) || value.rooms.length === 0) throw new Error(messages.rooms);
  if (value.rooms.length > MAX_ROOMS) throw new Error(messages.config);
  const customModel = suppliedModel || model !== undefined || modelData !== undefined;
  const rooms = value.rooms.map((room: unknown) => parseRoom(room, customModel));
  for (const key of ['id', 'mesh'] as const) {
    if (new Set(rooms.map((room) => room[key])).size !== rooms.length) throw new Error(messages.config);
  }
  const devices = parseDevices(value.devices);
  // Icons open popups that belong to the dashboard, so asking for them turns it on.
  const dashboard = parseDashboard(value.dashboard === undefined && value.equipmentPins !== undefined ? {} : value.dashboard);
  if (dashboard && value.equipmentPins !== undefined) {
    dashboard.equipmentPins = parsePins(value.equipmentPins, rooms.map(room => room.id), devices.climate, dashboard.climate,
      dashboard.appliances);
  }
  return { rooms, devices, family: parseFamily(value.family), dashboard, model, modelData, height };
}

/** Observe Family permission changes too. Items and events still load only on request. */
export function configuredEntities(config: CardConfig): string[] {
  const { library, timeZone, recipePrefix, ...sources } = config.family ?? {};
  const lights = config.rooms.flatMap(room => room.lights?.map(item => item.id) ?? [room.light]);
  return [...new Set([...lights, ...Object.values(config.devices), ...Object.values(sources), ...dashboardIds(config.dashboard)])];
}
