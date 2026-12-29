/** One of several lights in a room. */
export interface Circuit {
  /** Position in the room's list, not a Home Assistant id. */
  id: string;
  name: string;
  light: boolean;
  brightness: number;
  dimmable: boolean;
}
export interface Room {
  id: string;
  name: string;
  mesh: string;
  /** With several circuits: whether any is on, and the average level of the room. */
  light: boolean;
  brightness: number;
  dimmable?: boolean;
  /**
   * Unset for a room with one ordinary light, and empty for a room with none. `unavailable` lists a
   * circuit as `light:<room>:<circuit>`, and the room itself when any circuit is missing.
   */
  circuits?: Circuit[];
}
export type ClimateMode = 'heat' | 'cool' | 'fan_only' | 'dry' | 'auto' | 'heat_cool' | 'off';
export type Period = 'morning' | 'day' | 'evening' | 'night';
export type Sky = 'clear' | 'rain' | 'snow' | 'cloud' | 'partly' | 'fog';
export interface State {
  period?: Period;
  sky?: Sky;
  equipment?: Array<{
    room: string; name: string; on: boolean; unavailable: boolean;
    kind: 'fan' | 'heater' | 'heatpump' | 'dishwasher' | 'dryer' | 'washer' | 'printer' | 'appliance';
    /** What it is doing, when on or off does not say it. */
    status?: string;
  }>;
  unavailable?: string[];
  rooms: Room[];
  night: boolean;
  climate: boolean;
  target: number;
  /** Unset while unknown, for example just after power on and before the thermostat reports. */
  mode?: ClimateMode;
  /** The modes and fan speeds the thermostat offers. Unset when it offers none. */
  modes?: ClimateMode[];
  fan?: string;
  fans?: string[];
  /** What the thermostat says it is doing, as in Home Assistant's `hvac_action`. Unset when not reported. */
  action?: string;
  /** Temperatures are in °C, and `targetStep` is a difference in °C. */
  inside?: number;
  minTarget?: number;
  maxTarget?: number;
  targetStep?: number;
  /** Whether the power switch works from the reported state. */
  canPower?: boolean;
  playing: boolean;
  volume: number;
  blinds: boolean;
  vacuum: boolean;
  locked: boolean;
  tv: boolean;
  solar: number;
  usage: number;
}
export interface Stage {
  update(state: State): void;
  rotate(degrees: number): void;
  zoom(factor: number): void;
  fit(): void;
  plan(enabled: boolean): void;
  power?(enabled: boolean): void;
  /** Something else fills the screen, so nothing is drawn until it is gone. */
  cover(covered: boolean): void;
  dispose(): void;
}
export type RoomTap = (id: string, hold: boolean) => void;
/** `light` without a circuit is for the whole room. A brightness of 0 leaves the level to each light. */
export type Command = { type:'light'; id:string; circuit?:string; on:boolean; brightness:number } |
 { type:'climate'; on:boolean; target:number } |
 { type:'mode'; mode:ClimateMode } |
 { type:'fan'; fan:string } |
 { type:'media'; playing:boolean; volume:number } |
 { type:'blinds'|'locked'|'vacuum'|'tv'; on:boolean };
