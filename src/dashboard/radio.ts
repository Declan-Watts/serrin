import type { Station } from './music';

const STATION_URL = /^media-source:\/\/radio_browser\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const NAME_LIMIT = 80;

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};

/** Station names are written by the public, so they are kept to one short line. */
const clean = (name: string): string =>
  [...name.replace(/[\s\p{Cc}]+/gu, ' ').trim()].slice(0, NAME_LIMIT).join('').trim();

/** Reads Home Assistant's `media_source/browse_media` answer. Anything but a playable station is left out. */
export function radioStations(response: unknown): Station[] {
  const { children } = record(response);
  if (!Array.isArray(children)) return [];
  const found = new Map<string, Station>();
  for (const child of children) {
    const { title, can_play: playable, media_content_id: url } = record(child);
    if (playable !== true || typeof title !== 'string' || typeof url !== 'string' || !STATION_URL.test(url)) continue;
    const name = clean(title);
    if (name && !found.has(url)) found.set(url, { name, url });
  }
  return [...found.values()];
}
