import { appliances } from './appliances';
import { cameras, climateExtras, vacuum } from './equipment';
import { music, tvs } from './music';
import { power } from './power';
import { home } from './home';
import { fields, invalid, type Section } from './shared';

const sections = { home, tvs, music, power, climate: climateExtras, appliances, cameras, vacuum };
type Sections = typeof sections;
export type DashboardConfig = {
  [K in keyof Sections]?: ReturnType<Sections[K]['parse']>;
} & { modelReadings?: readonly string[]; equipmentPins?: import('./environment').PinBinding[]; shortcuts?: Record<string, string[]>; links?: Partial<Record<'media' | 'appliances' | 'climate', string>>; assistEngine?: string; assist?: boolean; scenes?: boolean; touchPan?: boolean; customButtons?: boolean };

export function parseDashboard(value: unknown): DashboardConfig | undefined {
  if (value === undefined) return;
  const flags = ['assist', 'scenes', 'touchPan', 'customButtons'] as const;
  const row = fields(value, [...Object.keys(sections), ...flags, 'shortcuts', 'assistEngine', 'links']);
  const result: DashboardConfig = {};
  if (row.shortcuts !== undefined) {
    const raw = row.shortcuts;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length > 64) invalid();
    const routes = ['rooms', 'media', 'energy', 'climate', 'appliances', 'cameras', 'vacuum', 'family', 'devices'];
    result.shortcuts = Object.create(null) as Record<string, string[]>;
    for (const [id, keys] of Object.entries(raw)) {
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id) || !Array.isArray(keys) || keys.length > routes.length ||
        !keys.every(key => typeof key === 'string' && routes.includes(key))) invalid();
      result.shortcuts[id] = [...new Set(keys)];
    }
  }
  if (row.links !== undefined) {
    const links = fields(row.links, ['media', 'appliances', 'climate']);
    result.links = {};
    for (const [key, path] of Object.entries(links)) {
      if (typeof path !== 'string' || !/^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(path)) invalid();
      Object.assign(result.links, { [key]: path });
    }
  }
  if (row.assistEngine !== undefined) {
    if (row.assist !== true || typeof row.assistEngine !== 'string' || !/^conversation\.[a-z0-9_]+$/.test(row.assistEngine)) invalid();
    result.assistEngine = row.assistEngine;
  }
  for (const key of flags) {
    const setting = row[key];
    if (setting === undefined) continue;
    if (typeof setting !== 'boolean') invalid();
    result[key] = setting;
  }
  for (const [key, section] of Object.entries(sections)) {
    if (row[key] !== undefined) Object.assign(result, { [key]: section.parse(row[key]) });
  }
  return result;
}

export function dashboardIds(config?: DashboardConfig): string[] {
  if (!config) return [];
  const collect = <T>(section: Pick<Section<T>, 'ids'>, value?: T) => value ? section.ids(value) : [];
  return [
    ...(config.modelReadings ?? []),
    ...collect(home, config.home), ...collect(tvs, config.tvs), ...collect(music, config.music),
    ...collect(power, config.power), ...collect(climateExtras, config.climate),
    ...collect(appliances, config.appliances), ...collect(cameras, config.cameras), ...collect(vacuum, config.vacuum),
  ];
}
