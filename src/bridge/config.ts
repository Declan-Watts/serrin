import type { FamilyTab } from '../family';
import { messages } from './messages';
import { isModelData, isModelPath } from './model';

export interface RoomConfig {
  readonly id: string;
  readonly name: string;
  readonly mesh: string;
  readonly light: string;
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

export type FamilyConfig = Readonly<Partial<Record<FamilyTab, string>>>;

export interface CardConfig {
  readonly rooms: readonly RoomConfig[];
  readonly devices: DeviceConfig;
  /** Left out unless at least one source is named. */
  readonly family?: FamilyConfig;
  /** Path under /local/. Home Assistant serves that folder without sign-in. */
  readonly model?: string;
  /** Base64 GLB kept in the dashboard config, which needs sign-in to read. */
  readonly modelData?: string;
  readonly height?: number;
}

/** Rooms in the bundled model. Each mesh has the same name as its id. */
export const defaultRooms = ['living', 'kitchen', 'bedroom', 'studio', 'bath'] as const;

const MAX_ROOMS = 64;
const roomKeys = new Set(['id', 'name', 'mesh', 'light']);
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
  const { id, light } = value;
  if (id === undefined || light === undefined) throw new Error(messages.rooms);
  const name = value.name ?? id;
  const mesh = value.mesh ?? id;
  if (
    !Object.keys(value).every((key) => roomKeys.has(key)) ||
    typeof id !== 'string' || !slug.test(id) ||
    typeof mesh !== 'string' || !slug.test(mesh) ||
    typeof name !== 'string' || !name.trim() || name.length > 80 ||
    !isEntity(light, ['light'])
  ) throw new Error(messages.config);
  if (!customModel && (mesh !== id || !defaultRooms.some((room) => room === id))) {
    throw new Error(messages.config);
  }
  return { id, name: name.trim(), mesh, light };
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
  const family: Partial<Record<FamilyTab, string>> = {};
  for (const [key, entity] of Object.entries(value)) {
    if (!isFamilyTab(key) || !isEntity(entity, [familyDomains[key]])) throw new Error(messages.config);
    family[key] = entity;
  }
  return Object.keys(family).length ? family : undefined;
}

/**
 * Validates untrusted YAML. Throws with a message Home Assistant shows on its error card.
 * Extra top-level keys are ignored because Home Assistant adds its own (grid_options, visibility).
 */
export function parseConfig(value: unknown): CardConfig {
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
  const customModel = model !== undefined || modelData !== undefined;
  const rooms = value.rooms.map((room: unknown) => parseRoom(room, customModel));
  for (const key of ['id', 'mesh'] as const) {
    if (new Set(rooms.map((room) => room[key])).size !== rooms.length) throw new Error(messages.config);
  }
  return {
    rooms, devices: parseDevices(value.devices), family: parseFamily(value.family), model, modelData, height,
  };
}

/** Observe Family permission changes too. Items and events still load only on request. */
export function configuredEntities(config: CardConfig): string[] {
  return [...new Set([...config.rooms.map((room) => room.light), ...Object.values(config.devices), ...Object.values(config.family ?? {})])];
}
