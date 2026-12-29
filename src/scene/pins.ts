import { AirVent, createElement, Fan, Heater, Plug, Printer, Shirt, Utensils, WashingMachine } from 'lucide';
import { groupMarkers } from './groups';
import type { Room, State } from '../types';

interface Pin { root: HTMLDivElement; main: HTMLButtonElement; name: HTMLSpanElement; state: HTMLSpanElement; w: number; h: number; x: number; y: number }
type Equipment = NonNullable<State['equipment']>[number];
/** `exact` places an icon on its own device. Without it, a room's icons share the spot in a row. */
type Place = (id: string, item?: number) => { x: number; y: number; exact?: boolean } | null;
interface Rect { x: number; y: number; width: number; height: number }
interface Obstacle { left: number; top: number; right: number; bottom: number }
interface EquipmentPin {
  root: HTMLDivElement; main: HTMLButtonElement; face: HTMLSpanElement; kind?: Equipment['kind']; room: string;
  at: ReturnType<Place>; x: number; y: number; drawnX: number; drawnY: number; hidden: boolean; travel: number;
}

const GLYPHS: Record<Equipment['kind'], typeof Fan> = {
  fan: Fan, heater: Heater, heatpump: AirVent, dishwasher: Utensils, dryer: Shirt, washer: WashingMachine, printer: Printer, appliance: Plug,
};
/** Tap target of an equipment icon, matching `.equipment-main`, and the space between two centres. */
const HIT = 44, STEP = HIT + 2, EDGE = HIT / 2 + 4;
const bound = (n: number, size: number) => Math.max(EDGE, Math.min(size - EDGE, n));
const inside = (x: number, y: number, r: Obstacle) => x > r.left && x < r.right && y > r.top && y < r.bottom;

/** Slide along the nearest edge. Where two edges compete, ease both routes into their common corner. */
function clear(p: EquipmentPin, rects: readonly Obstacle[], width: number, height: number): boolean {
  const x = p.x, y = p.y;
  let moved = false;
  for (const r of rects) {
    if (!inside(p.x, p.y, r)) continue;
    moved = true;
    const left = r.left < EDGE ? Infinity : p.x - r.left, right = r.right > width - EDGE ? Infinity : r.right - p.x;
    const top = r.top < EDGE ? Infinity : p.y - r.top, bottom = r.bottom > height - EDGE ? Infinity : r.bottom - p.y;
    const dx = Math.min(left, right), dy = Math.min(top, bottom), depth = Math.min(dx, dy);
    if (!Number.isFinite(depth)) return false;
    if (dx <= dy) p.x = left < right ? r.left : r.right;
    else p.x += (left < right ? -1 : 1) * Math.max(0, 2 * depth - dx);
    if (dy <= dx) p.y = top < bottom ? r.top : r.bottom;
    else p.y += (top < bottom ? -1 : 1) * Math.max(0, 2 * depth - dy);
  }
  if (!moved) return true;
  if (Math.hypot(p.x - x, p.y - y) > HIT / 2 + 0.1) return false;
  for (const r of rects) if (inside(p.x, p.y, r)) return false;
  return true;
}

/**
 * Pushes round targets apart along the line between them, each by half, until all are `gap` apart.
 * Small camera moves then make small moves here, where picking a free side would make icons jump.
 * Returns false if there was no room.
 */
export function part<T extends { x: number; y: number }>(points: T[], gap: number, keep: (point: T) => void): boolean {
  const squared = gap * gap;
  for (let n = 0; n < 60; n++) {
    let clash = false;
    for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) {
      const a = points[i]!, b = points[j]!, dx = b.x - a.x, dy = b.y - a.y, d = dx * dx + dy * dy;
      if (d >= squared) continue;
      const far = Math.sqrt(d);
      // Crowded icons only ever get close to settling, so half a pixel is near enough.
      if (far < gap - 0.5) clash = true;
      const k = (gap - far) / 2, ux = far ? dx / far : 1, uy = far ? dy / far : 0;
      a.x -= ux * k; a.y -= uy * k; b.x += ux * k; b.y += uy * k;
    }
    if (!clash) return true;
    points.forEach(keep);
  }
  return false;
}

/** Room labels that float over the house. They are real buttons, so keyboards and screen readers work. */
export class Pins {
  readonly layer = document.createElement('div');
  private readonly pins = new Map<string, Pin>();
  /** Set while the state lists equipment, even an empty list. These icons then replace the room labels. */
  private equipment: EquipmentPin[] | null = null;
  private layerHeight = 0;
  private readonly live: EquipmentPin[] = [];
  private obstacles: Obstacle[] = [];

  avoid(rects: readonly Rect[]): void {
    // Inflate by the tap radius and round outwards to the precision of the CSS transform.
    this.obstacles = rects.map((r) => ({
      left: Math.floor(r.x * 10) / 10 - HIT / 2, right: Math.ceil((r.x + r.width) * 10) / 10 + HIT / 2,
      top: Math.floor(r.y * 10) / 10 - HIT / 2, bottom: Math.ceil((r.y + r.height) * 10) / 10 + HIT / 2,
    }));
  }

  constructor(parent: HTMLElement, private readonly press: (id: string, hold: boolean) => void) { this.layer.className = 'room-pins'; parent.append(this.layer); }

  update(state: State): void {
    if (state.equipment) { this.updateEquipment(state.equipment); return; }
    for (const pin of this.equipment ?? []) pin.root.remove();
    this.equipment = null; this.live.length = 0;
    const seen = new Set<string>();
    this.layer.classList.toggle('is-dense', state.rooms.length > 9);
    for (const room of state.rooms) {
      if (room.circuits?.length === 0) continue;
      seen.add(room.id); const pin = this.pins.get(room.id) ?? this.create(room), level = room.brightness / 100;
      if (pin.name.textContent !== room.name) pin.name.textContent = room.name;
      const missing = state.unavailable?.includes('light:' + room.id) ?? false;
      const word = missing ? 'Unavailable' : room.light ? 'On' : 'Off'; if (pin.state.textContent !== word) pin.state.textContent = word;
      pin.root.classList.toggle('is-on', room.light); pin.root.style.setProperty('--level', room.light ? String(Math.min(1, Math.max(0, level))) : '0'); pin.main.setAttribute('aria-pressed', String(room.light));
    }
    for (const [id, pin] of this.pins) if (!seen.has(id)) { pin.root.remove(); this.pins.delete(id); }
    this.measure();
  }

  private updateEquipment(items: Equipment[]): void {
    for (const pin of this.pins.values()) pin.root.remove();
    this.pins.clear(); this.layer.classList.remove('is-dense');
    const pins = this.equipment ??= [];
    for (const pin of pins.splice(items.length)) pin.root.remove();
    items.forEach((item, i) => {
      const pin = pins[i] ??= this.createEquipment('!' + i);
      pin.room = item.room;
      if (pin.kind !== item.kind) { pin.kind = item.kind; pin.face.replaceChildren(createElement(GLYPHS[item.kind], { width: 19, height: 19, 'aria-hidden': 'true', focusable: 'false' })); }
      const label = `${item.name}, ${item.unavailable ? 'Unavailable' : item.status ?? (item.on ? 'On' : 'Off')}`;
      if (pin.main.title !== label) { pin.main.title = label; pin.main.setAttribute('aria-label', label); }
      pin.root.classList.toggle('is-on', item.on && !item.unavailable);
      pin.root.classList.toggle('is-unavailable', item.unavailable);
    });
  }

  private createEquipment(id: string): EquipmentPin {
    const root = document.createElement('div'), main = document.createElement('button'), face = document.createElement('span');
    // The shared gesture code finds a pin by this class and `data-room`.
    root.className = 'room-pin equipment-pin'; root.dataset.room = id; main.type = 'button'; main.className = 'equipment-main'; face.className = 'equipment-face';
    main.append(face); root.append(main); this.layer.append(root);
    main.addEventListener('click', (e) => { if (e.detail === 0) this.press(id, false); });
    return { root, main, face, room: '', at: null, x: 0, y: 0, drawnX: NaN, drawnY: NaN, hidden: false, travel: Infinity };
  }

  private create(room: Room): Pin {
    const root = document.createElement('div'), main = document.createElement('button'), dial = document.createElement('span'), text = document.createElement('span'), name = document.createElement('span'), state = document.createElement('span'), more = document.createElement('button');
    root.className = 'room-pin'; root.dataset.id = root.dataset.room = room.id; main.type = more.type = 'button'; main.className = 'pin-main'; dial.className = 'pin-dial'; dial.setAttribute('aria-hidden', 'true'); text.className = 'pin-text'; name.className = 'pin-name'; state.className = 'pin-state';
    more.className = 'pin-more'; more.title = 'Open controls'; more.setAttribute('aria-label', `Open controls, ${room.name}`);
    more.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M4 8h9M19 8h1M4 16h1M11 16h9"/><circle cx="16" cy="8" r="2.6"/><circle cx="8" cy="16" r="2.6"/></svg>';
    text.append(name, state); main.append(dial, text); root.append(main, more); this.layer.append(root);
    // Pointer presses go through the shared gesture code. These catch keyboards and assistive tech.
    main.addEventListener('click', (e) => { if (e.detail === 0) this.press(root.dataset.room!, false); });
    more.addEventListener('pointerdown', (e) => e.stopPropagation());
    more.addEventListener('click', () => this.press(root.dataset.room!, true));
    const pin: Pin = { root, main, name, state, w: 0, h: 0, x: 0, y: 0 }; this.pins.set(room.id, pin); return pin;
  }

  measure(): void {
    this.layerHeight = this.layer.clientHeight;
    for (const p of this.pins.values()) { p.w = p.main.offsetWidth; p.h = p.main.offsetHeight; }
  }

  /** Sits each label on its room, then nudges any that touch. Rooms with no place line up along the bottom. */
  layout(width: number, height: number, place: Place): void {
    height = Math.min(height, this.layerHeight || height);
    if (this.equipment) { this.layoutEquipment(this.equipment, width, height, place); return; }
    const live: Pin[] = [], loose: Pin[] = [], gap = 5;
    for (const [id, p] of this.pins) {
      const at = place(id);
      // Off-screen rooms are still in the room list. Keep their labels out of the way until they return.
      const outside = at && (at.x < 0 || at.x > width || at.y < 0 || at.y > height);
      p.root.style.visibility = outside ? 'hidden' : '';
      if (outside) continue;
      if (at) { p.x = at.x; p.y = at.y; live.push(p); } else loose.push(p);
    }
    let x = 10, y = height - 10; for (const p of loose) { if (x + p.w > width - 10 && x > 10) { x = 10; y -= p.h + 8; } p.x = x + p.w / 2; p.y = y - p.h / 2; x += p.w + 8; }
    if (this.layer.classList.contains('is-dense') && !loose.length) {
      const bound = (n: number, size: number) => Math.max(23, Math.min(size - 23, n));
      const groups = groupMarkers(live.map(p => ({
        id: p.root.dataset.id!, x: bound(p.x, width), y: bound(p.y, height),
      })));
      for (const { ids, x, y } of groups) {
        const pin = this.pins.get(ids[0])!;
        const group = ids.length > 1;
        const target = group ? '@' + ids.join(',') : ids[0];
        if (pin.root.dataset.room !== target) {
          pin.root.dataset.room = target;
          if (group) {
            pin.main.dataset.count = String(ids.length);
            pin.main.setAttribute('aria-label', 'Choose a room, ' + ids.map(id => this.pins.get(id)!.name.textContent).join(', '));
            pin.main.setAttribute('aria-haspopup', 'dialog');
          } else {
            delete pin.main.dataset.count;
            pin.main.removeAttribute('aria-label');
            pin.main.removeAttribute('aria-haspopup');
          }
        }
        if (group) {
          pin.main.removeAttribute('aria-pressed');
          for (const id of ids.slice(1)) this.pins.get(id)!.root.style.visibility = 'hidden';
        } else pin.main.setAttribute('aria-pressed', String(pin.root.classList.contains('is-on')));
        pin.x = x; pin.y = y;
      }
    } else for (let n = 0; n < 10; n++) {
      let clash = false;
      for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
        const a = live[i]!, b = live[j]!, dx = b.x - a.x, dy = b.y - a.y, ox = (a.w + b.w) / 2 + gap - Math.abs(dx), oy = (a.h + b.h) / 2 + gap - Math.abs(dy);
        if (ox <= 0 || oy <= 0) continue; clash = true;
        if (oy <= ox) { const k = (dy < 0 ? -1 : 1) * oy / 2; a.y -= k; b.y += k; } else { const k = (dx < 0 ? -1 : 1) * ox / 2; a.x -= k; b.x += k; }
      }
      for (const p of live) { p.x = Math.min(width - p.w / 2 - 6, Math.max(p.w / 2 + 6, p.x)); p.y = Math.min(height - p.h / 2 - 6, Math.max(p.h / 2 + 6, p.y)); }
      if (!clash) break;
    }
    for (const p of this.pins.values()) p.root.style.transform = `translate(${(p.x - p.w / 2).toFixed(1)}px,${(p.y - p.h / 2).toFixed(1)}px)`;
  }

  /** Puts each icon on its device, or in a row on its room, and parts any that touch. Unplaced ones go to the bottom. */
  private layoutEquipment(pins: EquipmentPin[], width: number, height: number, place: Place): void {
    const live = this.live, rects = this.obstacles;
    live.length = 0;
    for (let i = 0; i < pins.length; i++) {
      const p = pins[i]!, prev = p.at, at = p.at = place(p.room, i);
      p.travel = rects.length && !p.hidden && prev?.exact && at?.exact ? Math.hypot(at.x - prev.x, at.y - prev.y) + 3 : Infinity;
    }
    for (let i = 0; i < pins.length; i++) {
      const p = pins[i]!, at = p.at;
      if (at && (at.x < 0 || at.x > width || at.y < 0 || at.y > height)) { this.hide(p); continue; }
      let shift = 0;
      if (!at?.exact) for (let j = 0; j < pins.length; j++) {
        const q = pins[j]!;
        if (q.room === p.room && !q.at?.exact) shift += Math.sign(i - j) * STEP / 2;
      }
      p.x = bound((at?.x ?? width / 2) + shift, width); p.y = bound(at?.y ?? height, height);
      if (rects.length && !clear(p, rects, width, height)) { this.hide(p); continue; }
      live.push(p);
    }
    const keep = (p: EquipmentPin) => {
      // When a neighbour disappears or two devices cross, release their separation gradually.
      if (p.travel !== Infinity) {
        const dx = p.x - p.drawnX, dy = p.y - p.drawnY, d = dx * dx + dy * dy;
        if (d > p.travel * p.travel) {
          const k = p.travel / Math.sqrt(d);
          p.x = p.drawnX + dx * k; p.y = p.drawnY + dy * k;
        }
      }
      p.x = bound(p.x, width); p.y = bound(p.y, height);
      return !rects.length || clear(p, rects, width, height);
    };
    if (rects.length && live.length > 1) live.forEach(keep);
    // Two targets that can both be tapped matter more than a smooth path, so packed icons go straight to their places.
    const packed = live.length > 1 && !part(live, STEP, keep); if (packed) this.pack(live, width, height);
    for (const p of live) {
      if (packed ? !Number.isFinite(p.x) : !keep(p)) { this.hide(p); continue; }
      if (p.hidden) { p.hidden = false; p.root.style.visibility = ''; }
      const x = Math.round(p.x * 10) / 10, y = Math.round(p.y * 10) / 10;
      if (p.drawnX === x && p.drawnY === y) continue;
      p.drawnX = x; p.drawnY = y;
      p.root.style.transform = `translate(${(x - HIT / 2).toFixed(1)}px,${(y - HIT / 2).toFixed(1)}px)`;
    }
  }

  private hide(p: EquipmentPin): void {
    if (!p.hidden) { p.hidden = true; p.root.style.visibility = 'hidden'; }
  }

  /** For icons too crowded to part. Moves each to the nearest free spot, which can be on another line. */
  private pack(pins: EquipmentPin[], width: number, height: number): void {
    const placed: EquipmentPin[] = [];
    for (const p of pins) {
      const { x, y } = p;
      // The nearest free centre always lines up with the wanted spot or with the edge of a placed icon.
      const xs = [x, ...placed.flatMap((q) => [q.x - STEP, q.x + STEP])], ys = [y, ...placed.flatMap((q) => [q.y - STEP, q.y + STEP])];
      let best = Infinity;
      for (const cx of xs) for (const cy of ys) {
        const far = Math.hypot(cx - x, cy - y);
        // The small margin keeps equal choices from flickering while the camera moves.
        if (far > best - 0.01 || cx !== bound(cx, width) || cy !== bound(cy, height)) continue;
        if (this.obstacles.some((r) => inside(cx, cy, r))) continue;
        if (placed.some((q) => Math.abs(q.x - cx) < STEP - 0.01 && Math.abs(q.y - cy) < STEP - 0.01)) continue;
        best = far; p.x = cx; p.y = cy;
      }
      if (best < Infinity) placed.push(p); else p.x = NaN;
    }
  }

  hover(id: string | null): void { this.mark('is-over', id); }
  held(id: string | null): void { this.mark('is-held', id); }
  private mark(name: string, id: string | null): void {
    for (const [k, p] of this.pins) p.root.classList.toggle(name, k === id);
    for (const p of this.equipment ?? []) p.root.classList.toggle(name, p.root.dataset.room === id);
  }
}
