import type { State } from '../types';

export type DeviceKey = 'climate' | 'media' | 'blinds' | 'lock' | 'vacuum' | 'tv';
export type Reading = 'solar' | 'usage';
/** One value of a device that otherwise works. Listed only while the device itself is available. */
export type Detail = 'target' | 'volume';

export const deviceKeys: DeviceKey[] = ['climate', 'media', 'blinds', 'lock', 'vacuum', 'tv'];

/** False when a binding has no real value. Its field in `State` is then only a placeholder. */
export const available = (state: State, key: DeviceKey | Reading | Detail | `light:${string}`): boolean =>
  !state.unavailable?.includes(key);

export const reading = (state: State, key: Reading): number | null =>
  available(state, key) && Number.isFinite(state[key]) ? state[key] : null;
