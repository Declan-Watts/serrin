import type { Room, State } from '../types';

interface Pin { root: HTMLDivElement; main: HTMLButtonElement; name: HTMLSpanElement; state: HTMLSpanElement; w: number; h: number; x: number; y: number }

/** Room labels that float over the house. They are real buttons, so keyboards and screen readers work. */
export class Pins {
  readonly layer = document.createElement('div');
  private readonly pins = new Map<string, Pin>();
  private layerHeight = 0;

  constructor(parent: HTMLElement, private readonly press: (id: string, hold: boolean) => void) { this.layer.className = 'room-pins'; parent.append(this.layer); }

  update(state: State): void {
    const seen = new Set<string>();
    for (const room of state.rooms) {
      seen.add(room.id); const pin = this.pins.get(room.id) ?? this.create(room), level = room.brightness / 100;
      if (pin.name.textContent !== room.name) pin.name.textContent = room.name;
      const missing = state.unavailable?.includes('light:' + room.id) ?? false;
      pin.main.disabled = missing;
      const word = missing ? 'Unavailable' : room.light ? 'On' : 'Off'; if (pin.state.textContent !== word) pin.state.textContent = word;
      pin.root.classList.toggle('is-on', room.light); pin.root.style.setProperty('--level', room.light ? String(Math.min(1, Math.max(0, level))) : '0'); pin.main.setAttribute('aria-pressed', String(room.light));
    }
    for (const [id, pin] of this.pins) if (!seen.has(id)) { pin.root.remove(); this.pins.delete(id); }
    this.measure();
  }

  private create(room: Room): Pin {
    const root = document.createElement('div'), main = document.createElement('button'), dial = document.createElement('span'), text = document.createElement('span'), name = document.createElement('span'), state = document.createElement('span'), more = document.createElement('button');
    root.className = 'room-pin'; root.dataset.room = room.id; main.type = more.type = 'button'; main.className = 'pin-main'; dial.className = 'pin-dial'; dial.setAttribute('aria-hidden', 'true'); text.className = 'pin-text'; name.className = 'pin-name'; state.className = 'pin-state';
    more.className = 'pin-more'; more.title = 'Open controls'; more.setAttribute('aria-label', `Open controls, ${room.name}`);
    more.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M4 8h9M19 8h1M4 16h1M11 16h9"/><circle cx="16" cy="8" r="2.6"/><circle cx="8" cy="16" r="2.6"/></svg>';
    text.append(name, state); main.append(dial, text); root.append(main, more); this.layer.append(root);
    // Pointer presses go through the shared gesture code. These catch keyboards and assistive tech.
    main.addEventListener('click', (e) => { if (e.detail === 0) this.press(room.id, false); });
    more.addEventListener('pointerdown', (e) => e.stopPropagation());
    more.addEventListener('click', () => this.press(room.id, true));
    const pin: Pin = { root, main, name, state, w: 0, h: 0, x: 0, y: 0 }; this.pins.set(room.id, pin); return pin;
  }

  measure(): void {
    this.layerHeight = this.layer.clientHeight;
    for (const p of this.pins.values()) { p.w = p.main.offsetWidth; p.h = p.main.offsetHeight; }
  }

  /** Sits each label on its room, then nudges any that touch. Rooms with no place line up along the bottom. */
  layout(width: number, height: number, place: (id: string) => { x: number; y: number } | null): void {
    const live: Pin[] = [], loose: Pin[] = [], gap = 5;
    height = Math.min(height, this.layerHeight || height);
    for (const [id, p] of this.pins) {
      const at = place(id);
      // Off-screen rooms are still in the room list. Keep their labels out of the way until they return.
      const outside = at && (at.x < 0 || at.x > width || at.y < 0 || at.y > height);
      p.root.style.visibility = outside ? 'hidden' : '';
      if (outside) continue;
      if (at) { p.x = at.x; p.y = at.y; live.push(p); } else loose.push(p);
    }
    let x = 10, y = height - 10; for (const p of loose) { if (x + p.w > width - 10 && x > 10) { x = 10; y -= p.h + 8; } p.x = x + p.w / 2; p.y = y - p.h / 2; x += p.w + 8; }
    for (let n = 0; n < 10; n++) {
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

  hover(id: string | null): void { for (const [k, p] of this.pins) p.root.classList.toggle('is-over', k === id); }
  held(id: string | null): void { for (const [k, p] of this.pins) p.root.classList.toggle('is-held', k === id); }
}
