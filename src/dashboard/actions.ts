import {
  Bell, Blinds, Bot, Clock, DoorOpen, Droplets, Fan, Flame, House, Lightbulb, Lock, LockOpen, Music2, Pause, Play, Power,
  Sparkles, Square, Star, Tv, X,
} from 'lucide';
import { isReachable, type HassEntity } from '../bridge/hass';
import type { Icon } from '../ui/dom';
import { entityId, fields, invalid } from './shared';
import { attributeOf, momentOf } from './time';

export const glyphs = {
  play: Play, pause: Pause, stop: Square, clock: Clock, cancel: X, power: Power, bell: Bell, light: Lightbulb, fan: Fan,
  heat: Flame, water: Droplets, sparkles: Sparkles, home: House, lock: Lock, unlock: LockOpen, door: DoorOpen,
  blinds: Blinds, tv: Tv, music: Music2, vacuum: Bot, star: Star,
} as const satisfies Record<string, Icon>;
export type ButtonIcon = keyof typeof glyphs;
export const isButtonIcon = (value: unknown): value is ButtonIcon => typeof value === 'string' && Object.hasOwn(glyphs, value);

type Scalar = string | number | boolean;
export type Condition = { id: string; attribute?: string; hint?: string } & ({ is: Scalar[] } | { future: boolean });

export type Json = null | string | number | boolean | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

/** What a button does. Only the card outside the frame acts on it. */
export interface Action {
  name: string;
  icon?: ButtonIcon;
  /** `domain.service` */
  action: string;
  target?: string[];
  data?: JsonObject;
  confirm?: boolean;
}
export interface ConfigButton extends Action {
  primary?: boolean;
  show?: Condition[];
  when?: Condition[];
}
/** A button made in Serrin, as kept in Home Assistant. */
export interface StoredButton extends Action { id: string }

export const MOST_BUTTONS = 12;
const DATA_BYTES = 4096;

// Parsing. Everything is copied, so nothing keeps a hold on the object it came from.

export function string(value: unknown, most: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > most) invalid();
  return value.trim();
}

export function list<T>(value: unknown, most: number, read: (item: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > most) invalid();
  return value.map(read);
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') invalid();
  return value;
}

function json(value: unknown, depth = 0): Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'object' || depth > 64) invalid();
  if (Array.isArray(value)) return value.map(item => json(item, depth + 1));
  if (Object.prototype.toString.call(value) !== '[object Object]' || Object.hasOwn(value, '__proto__')) invalid();
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, json(item, depth + 1)]));
}

/** A plain copy, or null when it is too long to send. Throws when it is not a JSON object. */
export function jsonObject(value: unknown): JsonObject | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const copy = json(value) as JsonObject;
  return new TextEncoder().encode(JSON.stringify(copy)).length > DATA_BYTES ? null : copy;
}

export function condition(value: unknown): Condition {
  const row = fields(value, ['id', 'attribute', 'is', 'future', 'hint']);
  if ((row.is === undefined) === (row.future === undefined)) invalid();
  const scalar = (item: unknown): Scalar => {
    if (typeof item === 'string' ? item.length > 255 : typeof item !== 'boolean' && !Number.isFinite(item)) invalid();
    return item as Scalar;
  };
  const is = row.is === undefined ? undefined : list(Array.isArray(row.is) ? row.is : [row.is], 32, scalar);
  if (is?.length === 0) invalid();
  return {
    id: entityId(row.id),
    ...(row.attribute === undefined ? {} : { attribute: string(row.attribute, 255) }),
    ...(row.hint === undefined ? {} : { hint: string(row.hint, 120) }),
    ...(is ? { is } : { future: flag(row.future) }),
  };
}

export const conditions = (value: unknown): Condition[] => list(value, 32, condition);

const actionKeys = ['name', 'icon', 'action', 'target', 'data', 'confirm'];

function action(row: Record<string, unknown>): Action {
  if (row.icon !== undefined && !isButtonIcon(row.icon)) invalid();
  const target = row.target === undefined ? undefined
    : [...new Set(list(Array.isArray(row.target) ? row.target : [row.target], 32, item => entityId(item)))];
  if (target?.length === 0) invalid();
  const data = row.data === undefined ? undefined : jsonObject(row.data) ?? invalid();
  return {
    name: string(row.name, 40),
    ...(row.icon === undefined ? {} : { icon: row.icon as ButtonIcon }),
    // A service has the same shape as an entity id.
    action: entityId(row.action),
    ...(target && { target }),
    ...(data && { data }),
    ...(row.confirm === undefined ? {} : { confirm: flag(row.confirm) }),
  };
}

export function configButton(value: unknown): ConfigButton {
  const row = fields(value, [...actionKeys, 'primary', 'show', 'when']);
  return {
    ...action(row),
    ...(row.primary === undefined ? {} : { primary: flag(row.primary) }),
    ...(row.show === undefined ? {} : { show: conditions(row.show) }),
    ...(row.when === undefined ? {} : { when: conditions(row.when) }),
  };
}

export function storedButton(value: unknown): StoredButton {
  const row = fields(value, ['id', ...actionKeys]);
  if (typeof row.id !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(row.id)) invalid();
  return { id: row.id, ...action(row) };
}

// Conditions

type Look = (id: string) => HassEntity | undefined;

/** A bare state is always text. YAML reads an unquoted on or off as true or false, so those count as the state. */
function sameState(state: string, wanted: Scalar): boolean {
  if (typeof wanted === 'string') return state === wanted;
  if (typeof wanted === 'number') return state.trim() !== '' && Number(state) === wanted;
  return state === (wanted ? 'on' : 'off') || state === String(wanted);
}

export function holds(rule: Condition, look: Look, timeZone: string, now = Date.now()): boolean {
  const found = look(rule.id);
  if (!isReachable(found)) return false;
  if ('future' in rule) {
    const at = momentOf(rule.id, found, rule.attribute, timeZone);
    return at !== undefined && at > now === rule.future;
  }
  const { attribute } = rule;
  return attribute === undefined ? rule.is.some(item => sameState(found.state, item))
    : rule.is.includes(attributeOf(found, attribute) as Scalar);
}

export const allHold = (rules: readonly Condition[] | undefined, look: Look, timeZone: string, now = Date.now()): boolean =>
  rules?.every(rule => holds(rule, look, timeZone, now)) ?? true;

/** When the next of these conditions changes by itself. */
export function nextChange(rules: readonly Condition[], look: Look, timeZone: string, now = Date.now()): number | undefined {
  const times = rules.flatMap(rule => {
    const found = 'future' in rule ? look(rule.id) : undefined;
    const at = isReachable(found) ? momentOf(rule.id, found, rule.attribute, timeZone) : undefined;
    return at !== undefined && at > now ? [at] : [];
  });
  return times.length ? Math.min(...times) : undefined;
}

/** Actions that open the house or stop it. A new button for these asks first unless its maker says otherwise. */
export const risky = (name: string): boolean => /^(lock|cover|alarm_control_panel|homeassistant|hassio)\./.test(name);
