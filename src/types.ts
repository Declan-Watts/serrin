export interface Room {
  id: string;
  name: string;
  mesh: string;
  light: boolean;
  brightness: number;
}
export type ClimateMode = 'heat' | 'cool' | 'fan_only' | 'dry' | 'auto' | 'heat_cool' | 'off';
export interface State {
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
  dispose(): void;
}
export type RoomTap = (id: string, hold: boolean) => void;
export type Command = { type:'light'; id:string; on:boolean; brightness:number } |
 { type:'climate'; on:boolean; target:number } |
 { type:'mode'; mode:ClimateMode } |
 { type:'fan'; fan:string } |
 { type:'media'; playing:boolean; volume:number } |
 { type:'blinds'|'locked'|'vacuum'|'tv'; on:boolean };
