import { radioStations } from './radio';
import type { Station } from './music';
import { entityOf, isReachable, mediaBit, supports, type Hass } from '../bridge/hass';
import { buttonDesk } from './buttons';
import { dashboardIds, type DashboardConfig } from './config';
import { powerService, vacuumReady } from './equipment';
import { permits, type MediaService } from './music';
import { power } from './power';
import type { Fields, Source } from './shared';

const mediaKeys: Record<MediaService, string[]> = {
  media_play: [], media_pause: [], media_stop: [], media_previous_track: [], media_next_track: [],
  volume_up: [], volume_down: [], unjoin: [], turn_on: [], turn_off: [],
  media_seek: ['seek_position'], volume_set: ['volume_level'], join: ['group_members'],
  play_media: ['media_content_id', 'media_content_type'],
};

function allowed(config: DashboardConfig, source: Source, id: string, service: string, data: Fields): boolean {
  const current = source.state(id);
  if (!isReachable(current)) return false;
  const keys = Object.keys(data);
  if (service === 'turn_on' || service === 'turn_off') {
    if (keys.length) return false;
    const on = service === 'turn_on';
    if (config.tvs?.some(tv => tv.id === id)) return supports(current, on ? mediaBit.on : mediaBit.off);
    const device = config.climate?.find(item => item.id === id) ?? config.appliances?.find(item => item.id === id);
    return !!device && powerService(device, current, on) === service;
  }
  if (config.vacuum?.device.id === id && !keys.length &&
    (service === 'start' || service === 'pause' || service === 'return_to_base')) return !!vacuumReady(current, service);
  if (!config.music || !Object.hasOwn(mediaKeys, service)) return false;
  const required = mediaKeys[service as MediaService];
  return required.length === keys.length && keys.every(key => required.includes(key)) &&
    permits(config.music, source, id, service as MediaService, data);
}

function refused(): never { throw new Error('Request unavailable'); }

async function bounded<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  let cancel: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    cancel = () => reject(new Error('Request stopped'));
    if (stop.aborted) cancel();
    else stop.addEventListener('abort', cancel, { once: true });
  });
  try { return await Promise.race([request, interrupted]); }
  catch { return refused(); }
  finally { stop.removeEventListener('abort', cancel!); }
}

/** A mounted panel can see only its dashboard bindings and cannot choose an arbitrary HA service or URL. */
export function dashboardSource(config: DashboardConfig, get: () => Hass | undefined, signal: AbortSignal,
  notify: (message: string) => void, rooms: readonly string[] = [], onConnection?: (run: () => void) => void): Source {
  const ids = new Set(dashboardIds(config));
  const meters = new Set(config.power ? power.ids(config.power) : []);
  const live = () => {
    const hass = get();
    return !signal.aborted && hass?.connected !== false ? hass : undefined;
  };
  let stations: Station[] = [];
  const timeZone = get()?.config?.time_zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const state: Source['state'] = id => {
    const hass = live();
    const entity = hass && ids.has(id) ? entityOf(hass, id) : undefined;
    if (!entity) return;
    const { access_token, entity_picture, ...attributes } = entity.attributes;
    // Artwork changes invalidate the image cache without exposing signed URLs to the UI.
    return { state: entity.state, attributes: typeof entity_picture === 'string'
      ? { ...attributes, entity_picture: entity_picture.split('?')[0] } : attributes };
  };
  const source: Source = {
    online: () => !!live(),
    timeZone,
    state,
    notify(message) { if (!signal.aborted) notify(message); },
    async call(id, service, data = {}) {
      const hass = live();
      const effective = config.music && stations.length && service === 'play_media'
        ? { ...config, music: { ...config.music, stations: [...(config.music.stations ?? []), ...stations] } } : config;
      if (!hass || !allowed(effective, source, id, service, data)) return refused();
      await bounded(hass.callService(id.split('.')[0], service, { ...data, entity_id: id }, undefined, false), signal);
    },
    async radio() {
      const hass = live(), country = config.music?.radioCountry;
      if (!hass?.callWS || !country) return refused();
      if (!stations.length) stations = radioStations(await bounded(hass.callWS({
        type: 'media_source/browse_media', media_content_id: 'media-source://radio_browser/country/' + country,
      }), signal));
      return structuredClone(stations);
    },
    async statistics(requested, start, end) {
      const hass = live();
      const duration = end.getTime() - start.getTime();
      if (!hass?.callWS || !requested.length || requested.length > meters.size ||
        !requested.every(id => meters.has(id)) || !(duration > 0 && duration <= 26 * 3600000)) return refused();
      return bounded(hass.callWS({ type: 'recorder/statistics_during_period', statistic_ids: requested,
        start_time: start.toISOString(), end_time: end.toISOString(), period: '5minute', types: ['mean'] }), signal);
    },
    async image(id, cancel) {
      const hass = live();
      if (!hass?.fetchWithAuth || !ids.has(id) || cancel.aborted) return refused();
      const entity = entityOf(hass, id);
      if (!isReachable(entity)) return refused();
      const proxy: Record<string, string> = { camera: 'camera_proxy', image: 'image_proxy', media_player: 'media_player_proxy' };
      const kind = id.split('.')[0];
      if (!Object.hasOwn(proxy, kind)) return refused();
      const path = '/api/' + proxy[kind] + '/' + id;
      const picture = entity.attributes.entity_picture;
      if (kind === 'media_player' && (typeof picture !== 'string' || picture.split('?')[0] !== path)) return refused();
      const stop = AbortSignal.any([signal, cancel, AbortSignal.timeout(12000)]);
      const response = await hass.fetchWithAuth(path, { signal: stop, cache: 'no-store', redirect: 'error' });
      const limit = 12 * 1024 * 1024;
      if (!response.ok || !/^image\/(jpe?g|png|webp|gif|avif)$/i.test(response.headers.get('content-type')?.split(';')[0] ?? '') ||
          Number(response.headers.get('content-length')) > limit) return refused();
      const image = await response.blob();
      if (!image.size || image.size > limit || stop.aborted) return refused();
      return image;
    },
  };
  // The frame can change `source`, so the buttons get a reader of their own.
  source.buttons = buttonDesk(config, rooms, live, { state, timeZone }, signal, onConnection);
  return source;
}
