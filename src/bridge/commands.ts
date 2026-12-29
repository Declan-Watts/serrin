import type { Command, State } from '../types';
import type { CardConfig } from './config';
import {
  climateBit, coverBit, entityOf, fansOf, hasTarget, hasVolume, isDimmable, isLockSettled, isReachable, mediaBit, modesOf,
  numberAttr, supports, toCelsius, usesFahrenheit, vacuumBit, type Hass, type HassEntity,
} from './hass';
import { lightsOf, readField, type Field, type Value } from './state';

export interface ServiceCall {
  readonly domain: string;
  readonly service: string;
  readonly data: Record<string, unknown>;
}

/** One service call and what the UI may show until Home Assistant reports the result. */
export interface Step {
  readonly entity: string;
  readonly call: ServiceCall;
  /** Sent at once, even while an earlier call to the same device is still running. */
  readonly urgent: boolean;
  readonly wants: readonly (readonly [Field, Value])[];
  /** Neither waits for the other steps of its command nor fails with them. */
  readonly independent?: boolean;
}

/** Covers that open part of the building are not blinds, whatever the config says. */
const blindClasses: readonly unknown[] = [undefined, null, 'awning', 'blind', 'curtain', 'shade', 'shutter'];

const isPercent = (value: unknown): value is number =>
  typeof value === 'number' && value >= 0 && value <= 100;

function step(
  entity: string, service: string, wants: Step['wants'], data: Record<string, unknown> = {}, urgent = true,
): Step {
  const domain = entity.slice(0, entity.indexOf('.'));
  return { entity, call: { domain, service, data: { entity_id: entity, ...data } }, urgent, wants };
}

/**
 * °C from the UI to the thermostat's own unit and step, or undefined when out of range. A small
 * change always moves at least one step, so half a degree still works on a whole-degree thermostat.
 */
function toSetpoint(target: number, shown: number, entity: HassEntity, hass: Hass): number | undefined {
  const fahrenheit = usesFahrenheit(hass);
  const own = (celsius: number): number => (fahrenheit ? celsius * 1.8 + 32 : celsius);
  const reported = numberAttr(entity, 'target_temp_step');
  const size = reported !== undefined && reported > 0 ? reported : fahrenheit ? 1 : 0.1;
  const direction = Math.sign(target - shown);
  let steps = Math.round(own(target) / size);
  if ((steps * size - own(shown)) * direction < size / 10) steps += direction;
  const setpoint = Number((steps * size).toFixed(2));
  const low = numberAttr(entity, 'min_temp') ?? -Infinity;
  const high = numberAttr(entity, 'max_temp') ?? Infinity;
  return setpoint >= low && setpoint <= high ? setpoint : undefined;
}

/**
 * One circuit, or the whole room when none is named. A room is all or nothing: with a circuit
 * missing it is refused, and only circuits that differ from `shown` get a call.
 */
function planLight(
  config: CardConfig, hass: Hass, shown: State, command: Extract<Command, { type: 'light' }>,
): Step[] | null {
  const room = config.rooms.find(({ id }) => id === command.id);
  if (!room || !isPercent(command.brightness)) return null;
  const all = lightsOf(room);
  const lights = command.circuit === undefined
    ? all : all.filter(({ key }) => key === `${room.id}:${command.circuit}`);
  if (!lights.length) return null;
  const whole = lights.length > 1;
  // brightness_pct 0 would turn the light off, so "on" without a level uses the light's own.
  const level = command.on ? Math.round(command.brightness) : 0;
  const steps: Step[] = [];
  for (const { entity: id, key } of lights) {
    const entity = entityOf(hass, id);
    if (!isReachable(entity)) return null;
    const lit = readField(shown, `light:${key}`) === true;
    const dim = level > 0 && isDimmable(entity);
    if (whole && lit === command.on && !(dim && readField(shown, `level:${key}`) !== level)) continue;
    // A light may be in several rooms. All of them follow, so an older command never contradicts this one.
    const keys = config.rooms.flatMap(lightsOf).filter((light) => light.entity === id).map((light) => light.key);
    const wants = keys.flatMap((name): [Field, Value][] => [
      [`light:${name}`, command.on], ...(dim ? [[`level:${name}`, level] as [Field, Value]] : []),
    ]);
    steps.push({
      ...step(id, command.on ? 'turn_on' : 'turn_off', wants, dim ? { brightness_pct: level } : {}, !command.on || !lit),
      independent: whole,
    });
  }
  return steps;
}

/**
 * Turns one UI command into steps to run in order, or null to refuse it. `shown` is what the owner
 * was looking at, so a combined command only sends the part that changed.
 */
export function planCommand(config: CardConfig, hass: Hass, shown: State, command: Command): Step[] | null {
  const { devices } = config;
  const reachable = (id: string | undefined): [string, HassEntity] | null => {
    const entity = entityOf(hass, id);
    return id !== undefined && isReachable(entity) ? [id, entity] : null;
  };
  /** First supported service wins; none supported means refuse. */
  const firstOf = (
    [id, entity]: [string, HassEntity], wants: Step['wants'], options: [number, string][],
  ): Step | null => {
    const match = options.find(([bit]) => supports(entity, bit));
    return match ? step(id, match[1], wants) : null;
  };

  switch (command.type) {
    case 'mode': case 'fan': case 'media': break;
    // A missing `on` must never read as off or unlock.
    default: if (typeof command.on !== 'boolean') return null;
  }

  switch (command.type) {
    case 'light': return planLight(config, hass, shown, command);
    case 'climate': {
      const found = reachable(devices.climate);
      if (!found || !Number.isFinite(command.target)) return null;
      const [id, entity] = found;
      const steps: Step[] = [];
      if (command.on !== shown.climate) {
        const power = firstOf(found, [['climate', command.on || 'off']], [
          command.on ? [climateBit.on, 'turn_on'] : [climateBit.off, 'turn_off'],
        ]);
        if (!power) return null;
        steps.push(power);
        if (!command.on) return steps;
      }
      if (command.target !== shown.target) {
        // A placeholder target never stops the power switch from working.
        if (!hasTarget(entity)) return steps.length ? steps : null;
        const temperature = toSetpoint(command.target, shown.target, entity, hass);
        if (temperature === undefined) return null;
        steps.push(step(id, 'set_temperature', [['target', toCelsius(temperature, hass)]], { temperature }, false));
      }
      return steps;
    }
    case 'mode': {
      const found = reachable(devices.climate);
      if (!found || !modesOf(found[1]).includes(command.mode)) return null;
      if (command.mode === shown.mode) return [];
      // Off goes out at once. Other modes wait their turn, so tapping through them sends only the last.
      return [step(
        found[0], 'set_hvac_mode', [['climate', command.mode]], { hvac_mode: command.mode }, command.mode === 'off',
      )];
    }
    case 'fan': {
      const found = reachable(devices.climate);
      if (!found || !fansOf(found[1]).includes(command.fan)) return null;
      if (command.fan === shown.fan) return [];
      return [step(found[0], 'set_fan_mode', [['fan', command.fan]], { fan_mode: command.fan }, false)];
    }
    case 'media': {
      const found = reachable(devices.media);
      if (!found || typeof command.playing !== 'boolean' || !isPercent(command.volume)) return null;
      const [id, entity] = found;
      const steps: Step[] = [];
      if (command.playing !== shown.playing) {
        const transport = firstOf(found, [['playing', command.playing]], command.playing
          ? [[mediaBit.play, 'media_play']]
          : [[mediaBit.pause, 'media_pause'], [mediaBit.stop, 'media_stop']]);
        if (!transport) return null;
        steps.push(transport);
      }
      if (command.volume !== shown.volume) {
        // A placeholder volume never stops play and pause from working.
        if (!hasVolume(entity)) return steps.length ? steps : null;
        const level = Math.round(command.volume);
        const volume = step(id, 'volume_set', [['volume', level]], { volume_level: level / 100 }, false);
        // Playback starts at the new volume, but pausing never waits for it.
        if (command.playing) steps.unshift(volume);
        else steps.push(volume);
      }
      return steps;
    }
    case 'blinds': {
      const found = reachable(devices.blinds);
      if (!found || !blindClasses.includes(found[1].attributes.device_class)) return null;
      const cover = firstOf(found, [['blinds', command.on]], [
        command.on ? [coverBit.open, 'open_cover'] : [coverBit.close, 'close_cover'],
      ]);
      return cover && [cover];
    }
    case 'locked': {
      const found = reachable(devices.lock);
      // Nothing to show early: only Home Assistant says whether a door is locked.
      return found && isLockSettled(found[1]) ? [step(found[0], command.on ? 'lock' : 'unlock', [])] : null;
    }
    case 'vacuum': {
      const found = reachable(devices.vacuum);
      const vacuum = found && firstOf(found, [['vacuum', command.on]], command.on
        ? [[vacuumBit.start, 'start']]
        : [[vacuumBit.home, 'return_to_base'], [vacuumBit.stop, 'stop']]);
      return vacuum && [vacuum];
    }
    case 'tv': {
      const found = reachable(devices.tv);
      const tv = found && firstOf(found, [['tv', command.on]], [
        command.on ? [mediaBit.on, 'turn_on'] : [mediaBit.off, 'turn_off'],
      ]);
      return tv && [tv];
    }
    default:
      return null;
  }
}
