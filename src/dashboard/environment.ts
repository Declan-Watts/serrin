import { isReachable } from '../bridge/hass';
import type { Period, Sky, State } from '../types';
import { statusOf, type ApplianceConfig } from './appliances';
import { copy } from './copy';
import { activity } from './equipment';
import type { Dashboard } from './panels';
import { fields, invalid, label, type Entity } from './shared';

export const periods = ['auto', 'morning', 'day', 'evening', 'night'] as const;
export type TimeChoice = typeof periods[number];
export type WeatherChoice = 'live' | 'clear' | 'rain' | 'snow' | 'cloud';

export function solarPeriod(sun: readonly number[] | undefined, night: boolean, now = Date.now()): Period {
  const [dawn, rise, set, dusk] = sun ?? [];
  if (!(dawn < rise && rise < set && set < dusk) || Math.abs(now - (rise + set) / 2) > 16 * 3600000)
    return night ? 'night' : 'day';
  if (now < dawn || now >= dusk) return 'night';
  if (now < rise + 7200000) return 'morning';
  return now < set - 3600000 ? 'day' : 'evening';
}

export function resolveSky(choice: WeatherChoice, live?: string): Sky {
  if (choice !== 'live') return choice;
  switch (live) {
    case 'snowy': case 'snowy-rainy': case 'hail': return 'snow';
    case 'rainy': case 'pouring': case 'lightning-rainy': return 'rain';
    case 'lightning': case 'cloudy': case 'exceptional': return 'cloud';
    case 'partlycloudy': return 'partly';
    case 'fog': return 'fog';
    default: return 'clear';
  }
}

export const applianceKinds = ['dishwasher', 'dryer', 'washer', 'printer', 'appliance'] as const;
export type ApplianceKind = typeof applianceKinds[number];
export type PinBinding = { room: string; kind: 'heatpump' | 'fan' | 'heater'; item: Entity } |
  { room: string; kind: ApplianceKind; item: ApplianceConfig };
/** An appliance pin opens the whole card. */
export const isAppliancePin = (pin: PinBinding): pin is Extract<PinBinding, { kind: ApplianceKind }> =>
  applianceKinds.some(kind => kind === pin.kind);

/** Pins only reference controls already bound to Climate and Appliances. No new command targets. */
export function parsePins(value: unknown, rooms: readonly string[], primary?: string, climate?: Entity[],
  appliances?: ApplianceConfig[]): PinBinding[] {
  if (!Array.isArray(value) || value.length > 32) invalid();
  const used = new Set<string>();
  return value.map(raw => {
    const { room, kind, id } = fields(raw, ['room', 'kind', 'id']);
    if (typeof room !== 'string' || !rooms.includes(room)) invalid();
    if (kind === 'heatpump') {
      if (id !== undefined || !primary || used.has(primary)) invalid();
      used.add(primary);
      return { room, kind, item: { id: primary } };
    }
    const appliance = applianceKinds.find(name => name === kind);
    if (appliance) {
      const item = appliances?.find(row => row.id === id);
      if (!item || used.has(item.id)) invalid();
      used.add(item.id);
      return { room, kind: appliance, item };
    }
    const item = climate?.find(row => row.id === id);
    if ((kind !== 'heater' && kind !== 'fan') || !item || item.id.startsWith('sensor.') || used.has(item.id)) invalid();
    used.add(item.id);
    return { room, kind, item };
  });
}

export function equipment(dashboard: Dashboard, state: State): State['equipment'] {
  const { config, source } = dashboard;
  return config.equipmentPins?.map(pin => {
    const { room, kind } = pin;
    if (pin.kind === 'heatpump') {
      const name = state.rooms.find(r => r.id === room)?.name;
      return { room, kind, name: name ? name + ' heat pump' : 'Heat pump', on: state.climate,
        unavailable: !source.online() || !!state.unavailable?.includes('climate') };
    }
    const entity = source.online() ? source.state(pin.item.id) : undefined;
    if (isAppliancePin(pin)) {
      const name = label(pin.item, source);
      const on = isReachable(entity) && activity(entity, pin.item.id + ' ' + name) !== null;
      return { room, kind, name, on, unavailable: !isReachable(entity), status: statusOf(pin.item, source) ?? copy.unavailable };
    }
    return { room, kind, name: label(pin.item, source), on: isReachable(entity) && entity.state !== 'off',
      unavailable: !isReachable(entity) };
  });
}
