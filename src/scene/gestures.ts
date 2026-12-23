/** What the pointer code needs from the stage. Positions are relative to the host. */
export interface Controls {
  roomAt(x: number, y: number): string | null;
  press(id: string, hold: boolean): void;
  held(id: string | null): void;
  hover(id: string | null): void;
  orbit(dx: number, dy: number): void;
  slide(dx: number, dy: number): void;
  zoom(factor: number, x: number, y: number): void;
  turn(radians: number): void;
  dragging(on: boolean): void;
}
interface Touch { x: number; y: number }
const HOLD = 480;

/** Tap, hold, drag, pinch and wheel. A press that moves is a drag and never a tap. */
export function attachGestures(root: HTMLElement, c: Controls): () => void {
  const active = new Map<number, Touch>(), stop = new AbortController(), opt = { signal: stop.signal };
  let start: Touch = { x: 0, y: 0 }, room: string | null = null, timer = 0, check = 0, downAt = 0, moved = false, done = false, hoverFrame = 0, last: Touch = { x: 0, y: 0 };
  const at = (e: MouseEvent): Touch => { const r = root.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const cancelHold = (): void => { clearTimeout(timer); cancelAnimationFrame(check); timer = 0; c.held(null); };
  const pageScrolls = (): boolean => { const d = document.scrollingElement; return !!d && d.scrollHeight > d.clientHeight + 2 && getComputedStyle(d).overflowY !== 'hidden'; };
  const touchMode = (): void => { root.style.touchAction = pageScrolls() ? 'pan-y' : 'none'; };
  const find = (e: Event, p: Touch): string | null => { const pin = e.target instanceof Element ? e.target.closest<HTMLElement>('.room-pin') : null; return pin?.dataset.room ?? c.roomAt(p.x, p.y); };
  touchMode();

  root.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button > 2) return;
    const p = at(e); active.set(e.pointerId, p); touchMode();
    if (active.size > 1) { moved = true; cancelHold(); return; }
    start = p; moved = false; done = false; room = null;
    if (e.button !== 0) return;
    room = find(e, p); if (!room) return;
    const id = room; c.held(id); downAt = e.timeStamp;
    // Wait one more frame before opening. After a slow frame, queued moves arrive first and turn this into a drag.
    timer = window.setTimeout(() => { check = requestAnimationFrame(() => { timer = 0; if (moved || done) return; done = true; c.held(null); c.press(id, true); }); }, HOLD);
  }, opt);

  root.addEventListener('pointermove', (e) => {
    const p = at(e), was = active.get(e.pointerId);
    if (!was) {
      if (e.pointerType !== 'mouse' || e.buttons) return;
      last = p; const target = e; if (!hoverFrame) hoverFrame = requestAnimationFrame(() => { hoverFrame = 0; if (!active.size) c.hover(find(target, last)); });
      return;
    }
    if (active.size === 1) {
      if (!moved) {
        if (Math.hypot(p.x - start.x, p.y - start.y) < (e.pointerType === 'mouse' ? 5 : 10)) return;
        moved = true; cancelHold(); c.dragging(true); c.hover(null); root.setPointerCapture(e.pointerId);
      }
      if (!done) { if (e.shiftKey || e.buttons & 6) c.slide(p.x - was.x, p.y - was.y); else c.orbit(p.x - was.x, p.y - was.y); }
    } else if (active.size === 2) {
      const other = [...active].find(([id]) => id !== e.pointerId)![1], a = Math.hypot(was.x - other.x, was.y - other.y), b = Math.hypot(p.x - other.x, p.y - other.y);
      if (a > 8 && b > 8) c.zoom(b / a, (p.x + other.x) / 2, (p.y + other.y) / 2);
      let turn = Math.atan2(p.y - other.y, p.x - other.x) - Math.atan2(was.y - other.y, was.x - other.x); turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      if (Math.abs(turn) < 0.5) c.turn(turn); c.slide((p.x - was.x) / 2, (p.y - was.y) / 2);
    }
    active.set(e.pointerId, p);
  }, opt);

  const finish = (e: PointerEvent, ok: boolean): void => {
    if (!active.delete(e.pointerId)) return;
    const waiting = timer !== 0; cancelHold();
    if (active.size) { moved = true; return; }
    c.dragging(false);
    if (ok && waiting && !moved && !done && room) { done = true; c.press(room, e.timeStamp - downAt >= HOLD); }
  };
  root.addEventListener('pointerup', (e) => finish(e, true), opt);
  root.addEventListener('pointercancel', (e) => finish(e, false), opt);
  // Taking capture from the touched canvas or pin also bubbles its loss up to us.
  root.addEventListener('lostpointercapture', (e) => { if (e.target === root) finish(e, false); }, opt);
  window.addEventListener('pointerup', (e) => finish(e, false), opt);
  window.addEventListener('blur', () => { active.clear(); moved = true; cancelHold(); c.dragging(false); }, opt);
  root.addEventListener('pointerleave', () => c.hover(null), opt);
  root.addEventListener('contextmenu', (e) => e.preventDefault(), opt);
  root.addEventListener('wheel', (e) => {
    // On a page that scrolls, the wheel belongs to the page unless ctrl or cmd is held, or it is a pinch.
    if (!e.ctrlKey && !e.metaKey && pageScrolls()) return;
    e.preventDefault(); const p = at(e), step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY; c.zoom(Math.exp(-Math.max(-120, Math.min(120, step)) * (e.ctrlKey ? 0.009 : 0.0016)), p.x, p.y);
  }, { ...opt, passive: false });
  return () => { stop.abort(); clearTimeout(timer); cancelAnimationFrame(check); cancelAnimationFrame(hoverFrame); };
}
