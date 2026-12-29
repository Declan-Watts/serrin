import type { Station } from './music';
import type { HassEntity } from '../bridge/hass';
import { messages } from '../bridge/messages';
import type { View } from '../ui/panels';
import type { Rows } from './button-row';
import type { Buttons } from './buttons';

export type Entity = { id: string; name?: string };
export type Fields = Record<string, unknown>;

/** Bound to one card session. Never pass the HA object, credentials or the state collection into the frame. */
export interface Source {
  state(id: string): HassEntity | undefined;
  online(): boolean;
  call(id: string, service: string, data?: Fields): Promise<void>;
  radio?(): Promise<Station[]>;
  image(id: string, signal: AbortSignal): Promise<Blob>;
  statistics(ids: string[], start: Date, end: Date): Promise<unknown>;
  notify(message: string): void;
  timeZone: string;
  /** Buttons from the configuration and those made in Serrin. A press names a button, never an action. */
  buttons?: Buttons;
}
export type Section<T> = {
  parse(value: unknown): T;
  ids(config: T): string[];
  build(config: T, source: Source, rows?: Rows): View;
};

export function invalid(): never {
  throw new Error(messages.config);
}

export function fields(value: unknown, keys: readonly string[]): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) invalid();
  return value as Fields;
}

/** Without domains, any kind of entity. */
export function entityId(value: unknown, domains?: readonly string[]): string {
  if (typeof value !== 'string' || value.length > 255 || !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(value) ||
      domains && !domains.includes(value.split('.')[0])) invalid();
  return value;
}

export function entity(value: unknown, domains?: readonly string[]): Entity {
  const { id: raw, name } = typeof value === 'string' ? { id: value, name: undefined } : fields(value, ['id', 'name']);
  const id = entityId(raw, domains);
  if (name === undefined) return { id };
  if (typeof name !== 'string' || !name.trim() || name.length > 80) invalid();
  return { id, name: name.trim() };
}

export function entities(value: unknown, domains: readonly string[], limit = 32): Entity[] {
  if (!Array.isArray(value) || !value.length || value.length > limit) invalid();
  const rows = value.map(item => entity(item, domains));
  if (new Set(rows.map(item => item.id)).size !== rows.length) invalid();
  return rows;
}

export function label(item: Entity, source: Source): string {
  const friendly = source.state(item.id)?.attributes.friendly_name;
  return item.name ?? (typeof friendly === 'string' && friendly.trim() ? friendly : item.id.split('.')[1].replaceAll('_', ' '));
}
