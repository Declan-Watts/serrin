import type { ClimateMode, Command, State } from './types';

const percent = (v: number) => Math.max(0, Math.min(100, Math.round(v)));

/** The sample home stays at this temperature, in °C. */
const INSIDE = 19;

export function sample(): State {
  return meter({
    rooms: [
      { id: 'living', mesh: 'living', name: 'Living room', light: true, brightness: 80 },
      { id: 'kitchen', mesh: 'kitchen', name: 'Kitchen', light: false, brightness: 95 },
      { id: 'bedroom', mesh: 'bedroom', name: 'Bedroom', light: true, brightness: 48 },
      { id: 'studio', mesh: 'studio', name: 'Studio', light: true, brightness: 74 },
      { id: 'bath', mesh: 'bath', name: 'Bathroom', light: false, brightness: 86 },
    ],
    night: false, climate: true, target: 21, inside: INSIDE, mode: 'heat', action: 'heating',
    modes: ['heat', 'cool', 'fan_only', 'dry', 'auto', 'off'], fan: 'auto', fans: ['auto', 'low', 'medium', 'high'],
    minTarget: 16, maxTarget: 30, targetStep: 0.5, canPower: true,
    playing: false, volume: 38,
    blinds: true, vacuum: false, locked: true, tv: false, solar: 1.84, usage: 0,
  });
}

// Watts for what the heat pump is doing, not for the mode it is set to.
function airLoad(s: State): number {
  switch (s.action) {
    case 'heating': case 'cooling': return 450 + 85 * Math.abs(INSIDE - s.target);
    case 'drying': return 320;
    case 'fan': return 40;
    default: return 15;
  }
}

function actionFor(mode: ClimateMode, target: number): string {
  switch (mode) {
    case 'off': return 'off';
    case 'fan_only': return 'fan';
    case 'dry': return 'drying';
    case 'heat': return target > INSIDE ? 'heating' : 'idle';
    case 'cool': return target < INSIDE ? 'cooling' : 'idle';
    default: return target > INSIDE ? 'heating' : target < INSIDE ? 'cooling' : 'idle';
  }
}

const withClimate = (s: State, mode: ClimateMode, target: number): State =>
  meter({ ...s, climate: mode !== 'off', mode, target, action: actionFor(mode, target) });

/** Picking heat or cool moves a target that would leave the heat pump idle to 2° past the room. */
function targetFor(mode: ClimateMode, target: number): number {
  if (mode === 'heat' && target <= INSIDE) return INSIDE + 2;
  if (mode === 'cool' && target >= INSIDE) return INSIDE - 2;
  return target;
}

// A repeatable load estimate in kW. There is no clock, storage or network input.
function meter(s: State): State {
  const lights = s.rooms.reduce((w, r) => w + (r.light ? 0.84 * r.brightness : 0), 0);
  const air = s.climate ? airLoad(s) : 0;
  const media = (s.playing ? 18 + 0.85 * s.volume : 0) + (s.tv ? 115 : 0);
  return { ...s, usage: Math.round(380 + lights + air + media + (s.vacuum ? 45 : 0)) / 1000 };
}

export function simulate(s: State, cmd: Command): State {
  switch (cmd.type) {
    case 'light':
      return meter({ ...s, rooms: s.rooms.map(r => r.id === cmd.id
        ? { ...r, light: cmd.on, brightness: percent(cmd.brightness) || r.brightness } : r) });
    case 'climate': {
      const target = Math.max(16, Math.min(30, cmd.target));
      // No earlier mode is kept, so power on picks the one that works towards the target.
      const resumed = s.climate && s.mode ? s.mode : target < INSIDE ? 'cool' : 'heat';
      return withClimate(s, cmd.on ? resumed : 'off', target);
    }
    case 'mode':
      if (cmd.mode === s.mode || !s.modes?.includes(cmd.mode)) return s;
      return withClimate(s, cmd.mode, targetFor(cmd.mode, s.target));
    case 'fan':
      return s.fans?.includes(cmd.fan) ? { ...s, fan: cmd.fan } : s;
    case 'media':
      return meter({ ...s, playing: cmd.playing, volume: percent(cmd.volume) });
    case 'tv': case 'vacuum': case 'locked': case 'blinds':
      return meter({ ...s, [cmd.type]: cmd.on });
  }
}
