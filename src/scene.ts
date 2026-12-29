import { WebGLRenderer } from 'three';
import { Rig } from './scene/camera';
import { attachGestures } from './scene/gestures';
import { HouseView, type Quality } from './scene/home';
import { ModelView, planRooms, readModel } from './scene/model';
import { Pins } from './scene/pins';
import { FloorPlan, type PlanRoom } from './scene/plan';
import { css } from './scene/styles';
import { TextureSheet } from './scene/textures';
import type { View } from './scene/view';
import type { RoomTap, Stage, State } from './types';

export interface ViewFactory {
  (renderer: WebGLRenderer, state: State, signal: AbortSignal): Promise<View>;
  /** What the floor plan needs when there is no 3D: the rooms, and where each item of equipment stands. */
  rooms?(state: State): PlanRoom[];
  spot?(item: number): { x: number; z: number } | null;
}

const NO_3D = '3D view unavailable. Showing the floor plan.', BAD_MODEL = 'This model could not be opened.';
/** How long the picture stays light after it stops moving, in milliseconds: with fingers still on it, and without. */
const PAUSE = 260, SETTLE = 90;
/** A frame that took longer than this, in seconds, was late. */
const LATE = 0.021;

/**
 * Puts the interactive home inside `host`.
 *
 * With no `model` it shows Serrin's built-in house. With one, it shows that GLB and matches meshes
 * to rooms by `room.mesh`. Without usable 3D it shows a floor plan with the same controls.
 *
 * The 3D picture fills `host`. `slot` is the part of it that nothing covers, where the home, its labels
 * and the floor plan are placed. Left out, that is all of `host`. `controls` float over the slot, and icons keep clear of them.
 *
 * `host.dataset.scene` reports progress: loading, ready, plan or error.
 * Use `data-software="deny"` to prefer a 2D plan on devices without accelerated WebGL.
 * `data-quality` can be draft, light or full. Left out, phones get light and the rest full.
 */
export function createStage(host: HTMLElement, initial: State, onTap: RoomTap, model?: ArrayBuffer,
  factory?: ViewFactory, touchPan = false, slot = host, controls: readonly HTMLElement[] = []): Stage {
  let opening: AbortController | undefined, power = false;
  let state = structuredClone(initial), view: View | null = null, rig: Rig | null = null, plan: FloorPlan | null = null, renderer: WebGLRenderer | null = null;
  let gone = false, frame = 0, last = 0, width = 0, height = 0, wantPlan = false, traced = false, retries = 0, announced = false;
  let box = { x: 0, y: 0, width: 0, height: 0 };
  let ratio = 1, slow = 0, moving = false, software = false;
  let calm = 1, drifting = false, shown = true, covered = false, pause = 0;
  /** Whether a finger is on the picture, whether the canvas shows the light version, when it last moved, and whether to draw regardless. */
  let touching = false, rough = false, movedAt = 0, stale = true;
  /** The sharpest that kept up while moving, and whether every frame of this gesture has been on time. */
  let limit = Infinity, clean = false;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)'), sheet = new TextureSheet();

  const doc = host.ownerDocument;
  if (!doc.getElementById('serrin-stage-css')) { const s = doc.createElement('style'); s.id = 'serrin-stage-css'; s.textContent = css; doc.head.append(s); }
  const positioned = getComputedStyle(host).position === 'static'; if (positioned) host.style.position = 'relative';
  const root = document.createElement('div'); root.className = 'stage-root'; host.append(root);
  const clear = document.createElement('div'); clear.className = 'stage-clear'; root.append(clear);
  const pins = new Pins(clear, (id, hold) => onTap(id, hold)); pins.update(state);
  const status = (value: string): void => { host.dataset.scene = value; };
  const note = (text: string, kind: 'info' | 'error'): void => {
    root.querySelector('.stage-note')?.remove(); const n = document.createElement('div'); n.className = 'stage-note'; n.dataset.kind = kind; n.setAttribute('role', kind === 'error' ? 'alert' : 'status'); n.textContent = text; clear.append(n);
  };
  status('loading');
  const waiting = document.createElement('div');
  waiting.className = 'stage-loading';
  waiting.setAttribute('role', 'status');
  waiting.textContent = 'Lighting the rooms…';
  clear.append(waiting);

  const wake = (): void => { clearTimeout(pause); pause = 0; if (!frame && !gone && !covered) frame = requestAnimationFrame(loop); };
  const layout = (): void => {
    if (!width || !height) return;
    if (plan) { const p = plan; pins.layout(box.width, box.height, (id, item) => { const spot = item === undefined || !traced ? null : factory?.spot?.(item); return spot ? { ...p.place(spot.x, spot.z), exact: true } : p.anchor(id); }); return; }
    if (view && rig) { const v = view, r = rig; pins.layout(box.width, box.height, (id, item) => { const own = item === undefined ? null : v.equipmentAnchor?.(item) ?? null, a = own ?? v.anchor(id); if (!a) return null; const at = r.project(a); return { x: at.x - box.x, y: at.y - box.y, exact: own !== null }; }); }
  };

  /**
   * Runs only while something is changing, then stops completely. Moving air on its own gets about
   * thirty frames a second, and none while the home is off screen or the page is hidden.
   */
  function loop(now: number): void {
    frame = 0; if (gone || !view || !rig || !renderer) return;
    const gap = last ? (now - last) / 1000 : 0.016, dt = Math.min(0.08, gap); last = now;
    const a = rig.tick(dt, reduce.matches || software), b = view.tick(software ? 1 : dt, rig.camera, rig.top), busy = a || b;
    const flexible = !!view.flexible && announced && !software;
    if (busy) movedAt = now;
    else if (rough) {
      // A hand often rests for a moment between moves. The sharp picture waits until it really has stopped.
      const left = movedAt + (touching ? PAUSE : SETTLE) - now;
      if (left > 1) { last = 0; moving = false; pause = window.setTimeout(wake, left); return; }
    }
    const drift = !busy && shown && !!view.flowing && !reduce.matches && !doc.hidden;
    // Trade sharpness for smoothness while moving, then draw one sharp frame at rest.
    const best = bestRatio(), floor = best > 1 ? 1 : 0.8;
    if (busy && moving && announced) { slow = gap > (flexible ? LATE : 0.026) ? slow + 1 : gap < 0.018 ? 0 : slow; if (slow > (flexible ? 2 : 5) && ratio > floor) { limit = ratio * 0.95; clean = false; ratio = gap > 2 * LATE ? floor : Math.max(floor, ratio * 0.82); slow = 0; } }
    else if (drift && drifting && announced && !flexible) { slow = gap > 0.05 ? slow + 1 : 0; if (slow > 8 && best * calm > floor) { calm = Math.max(floor / best, calm * 0.82); slow = 0; } }
    else slow = 0;
    const sharp = drift && announced && !flexible ? best * calm : best, want = busy && announced && !flexible ? ratio : sharp, resized = Math.abs(renderer.getPixelRatio() - want) > 0.001; if (resized) size(want);
    const steady = drift && drifting, draws = busy || drift || rough || resized || stale || view.dirty !== false; moving = busy; drifting = drift;
    if (view.ready && draws) { rough = flexible && busy; extent(rough ? Math.min(1, ratio / want) : 1); view.draw(rig.camera, rough); stale = false; }
    if (!steady) layout();
    if (view.ready && !root.classList.contains('is-ready')) { root.classList.add('is-ready'); layout(); }
    if (!announced && view.settled) { announced = true; retries = 0; status('ready'); }
    if (busy) wake(); else if (drift) pause = window.setTimeout(wake, 22); else last = 0;
  }
  /**
   * Draws into a corner of the canvas and stretches that corner over the stage. Giving the canvas itself
   * another size would throw its memory away and ask for more, twice in every gesture.
   */
  function extent(part: number): void {
    if (!renderer) return; const canvas = renderer.domElement, on = part < 0.995;
    if (!on && !canvas.style.transform) return;
    const w = on ? Math.round(canvas.width * part) : canvas.width, h = on ? Math.round(canvas.height * part) : canvas.height, own = renderer.getPixelRatio();
    renderer.setViewport(0, 0, w / own, h / own); renderer.setScissor(0, 0, w / own, h / own); renderer.setScissorTest(on);
    const next = on ? `scale(${canvas.width / w},${canvas.height / h})` : ''; if (canvas.style.transform !== next) canvas.style.transform = next;
  }
  /** Draws at up to twice the size for clean edges, within about six million pixels. */
  const bestRatio = (): number => software ? Math.min(1, Math.sqrt(800000 / Math.max(1, width * height)))
    : Math.min(Math.max(1, window.devicePixelRatio), 2, Math.sqrt(5e6 / Math.max(1, width * height)));
  /** Where movement starts out, before it is known what this device can do. A step below its best on a dense screen, so the first touch is not the slow one. */
  const guess = (): number => { clean = false; const best = bestRatio(); return best > 1.2 && view?.flexible ? Math.max(1, best * 0.82) : best; };
  const size = (r: number): void => { extent(1); renderer?.setPixelRatio(r); renderer?.setSize(width, height, false); };

  function resize(): void {
    const w = host.clientWidth, h = host.clientHeight, sw = slot.clientWidth, sh = slot.clientHeight; if (!w || !h || !sw || !sh || gone || covered) return;
    const from = host.getBoundingClientRect(), to = slot.getBoundingClientRect(), was = box; box = { x: Math.round(to.left - from.left), y: Math.round(to.top - from.top), width: sw, height: sh };
    Object.assign(clear.style, { inset: `${box.y}px auto auto ${box.x}px`, width: `${sw}px`, height: `${sh}px` });
    pins.avoid(controls.flatMap((control) => { const { left, top, width, height } = control.getBoundingClientRect(); return width && height ? [{ x: left - to.left, y: top - to.top, width, height }] : []; }));
    const same = w === width && h === height, placed = same && was.x === box.x && was.y === box.y && was.width === sw && was.height === sh; width = w; height = h; root.classList.toggle('is-narrow', sw < 560); pins.measure();
    if (plan) { plan.resize(sw, sh, factory && sw > 660 ? 68 : 0); layout(); return; }
    if (!renderer || !rig || !view) return;
    if (!same || renderer.getPixelRatio() !== bestRatio()) { const best = bestRatio(); ratio = guess(); limit = Infinity; size(best); }
    // Fitting the home again would undo a zoom, so it is only done when there is another space to fit it in.
    if (!placed) {
      if (factory) { const wide = sw > 660; rig.insets = { left: wide ? 68 : 0, right: wide ? 18 : 0, top: 0, bottom: wide ? 48 : 0 }; }
      rig.resize({ ...box, canvasWidth: w, canvasHeight: h });
    }
    // Labels go last, because the lens only takes its new place in `tick`.
    // A stale picture is left to the frame that follows, which brings everything up to date before it draws.
    rig.tick(0, false); if (root.classList.contains('is-ready') && !stale) { extent(1); rough = false; view.draw(rig.camera); } layout(); wake();
  }

  function dropView(): void { opening?.abort(); cancelAnimationFrame(frame); clearTimeout(pause); frame = pause = 0; last = 0; drifting = rough = touching = false; stale = true; view?.dispose(); view = null; rig = null; if (renderer) { renderer.domElement.removeEventListener('webglcontextlost', lost); renderer.dispose(); renderer.domElement.remove(); renderer = null; } root.classList.remove('is-ready'); }

  function showPlan(rooms: PlanRoom[] | null, why: string | null): void {
    dropView(); if (gone) return;
    pins.layer.hidden = false;
    if (!rooms) while (!sheet.step());
    plan?.canvas.remove(); plan = new FloorPlan(rooms, state, rooms ? null : sheet); plan.canvas.setAttribute('aria-hidden', 'true'); clear.prepend(plan.canvas); root.classList.add('is-plan', 'is-ready'); if (why) note(why, 'info'); if (host.dataset.scene !== 'error') status('plan');
    host.dispatchEvent(new CustomEvent('floorplan'));
    resize();
  }

  /** The rooms the adapter knows, or simple tiles when nothing can tell us where they are. */
  const tiles = (): PlanRoom[] => { const own = factory?.rooms?.(state); traced = !!own?.length; if (own?.length) return own; const n = state.rooms.length, across = Math.max(1, Math.ceil(Math.sqrt(n))); return state.rooms.map((r, i) => { const x = i % across, z = Math.floor(i / across); return { id: r.id, x0: x * 4, z0: z * 3, x1: x * 4 + 3.8, z1: z * 3 + 2.8 }; }); };

  function lost(e: Event): void {
    e.preventDefault(); if (gone) return; dropView();
    // Phones drop the graphics context in the background. Rebuild when we are visible again.
    if (retries++ < 3) { const again = (): void => { if (gone) return; if (doc.hidden) doc.addEventListener('visibilitychange', again, { once: true }); else setTimeout(() => { void start(); }, 400); }; again(); } else showPlan(model || factory ? tiles() : null, NO_3D);
  }

  function makeRenderer(): WebGLRenderer | null {
    const canvas = document.createElement('canvas'), soft = host.dataset.software !== 'deny';
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true, depth: true, stencil: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: !soft });
    if (!gl || !(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) return null;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    software = !!info && /swiftshader|llvmpipe|softpipe|basic render/i.test(String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)));
    if (!soft && software) { gl.getExtension('WEBGL_lose_context')?.loseContext(); return null; }
    canvas.dataset.software = String(software);
    try { const r = new WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true, premultipliedAlpha: true }); r.setClearColor(0x000000, 0); r.autoClear = false; canvas.addEventListener('webglcontextlost', lost); canvas.setAttribute('aria-hidden', 'true'); return r; } catch { return null; }
  }

  const quality = (): Quality => { const q = host.dataset.quality; return q === 'draft' || q === 'light' || q === 'full' ? q : Math.min(screen.width, screen.height) < 600 ? 'light' : 'full'; };
  const breathe = (): Promise<void> => new Promise((done) => { setTimeout(done, 0); });

  async function start(): Promise<void> {
    if (gone) return;
    if (host.dataset.scene !== 'error') status('loading');
    let group: Awaited<ReturnType<typeof readModel>> | null = null;
    if (model) {
      try { group = await readModel(model.slice(0)); } catch (error) { if (gone) return; console.error(BAD_MODEL, error); status('error'); note(BAD_MODEL, 'error'); showPlan(tiles(), null); return; }
      if (gone) return;
    }
    renderer = makeRenderer();
    if (!renderer) { const rooms = group ? planRooms(group, state) : null; showPlan(group ? (rooms?.length ? rooms : tiles()) : factory ? tiles() : null, NO_3D); return; }
    const session = opening = new AbortController();
    try {
      if (factory) {
        const loaded = await factory(renderer, state, session.signal);
        if (gone || session.signal.aborted) { loaded.dispose(); return; }
        view = loaded;
        view.power?.(power);
        pins.layer.hidden = !!view.power && power;
      } else if (group) view = new ModelView(renderer, group, state);
      else { while (!sheet.step()) { await breathe(); if (gone) return; } if (!renderer) return; view = new HouseView(renderer, sheet, quality()); }
      view.wake = () => { ratio = guess(); limit = Infinity; wake(); }; view.apply(state, true); rig = new Rig(view); plan?.canvas.remove(); plan = null; root.classList.remove('is-plan'); root.querySelector('.stage-note')?.remove(); root.prepend(renderer.domElement); width = 0; announced = false; resize(); if (wantPlan) rig.plan(true); wake();
    } catch {
      if (gone || session.signal.aborted) return;
      showPlan(group || factory ? tiles() : null, NO_3D);
    }
  }

  /** The floor plan measures from the clear area, and gestures from the whole stage. */
  const planRoom = (p: FloorPlan, x: number, y: number): string | null => x < 0 || y < 0 || x > box.width || y > box.height ? null : p.roomAt(x, y);
  const detach = attachGestures(root, {
    roomAt: (x, y) => plan ? planRoom(plan, x - box.x, y - box.y) : view && rig ? view.pick(rig.ray(x, y)) : null,
    press: (id, hold) => onTap(id, hold),
    held: (id) => pins.held(id),
    hover: (id) => { root.classList.toggle('is-over', id !== null); pins.hover(id); if (plan) plan.hover(id); else if (!software) { view?.hover(id); wake(); } },
    orbit: (dx, dy) => { if (plan) { plan.slide(dx, dy); layout(); } else { rig?.orbit(dx, dy); wake(); } },
    slide: (from, to) => { if (plan) { plan.slide(to.x - from.x, to.y - from.y); layout(); } else { rig?.slide(from, to); wake(); } },
    zoom: (k, x, y) => { if (plan) { plan.zoom(k, x - box.x, y - box.y); layout(); } else { rig?.zoom(k, x, y); wake(); } },
    pinch: (k, r, from, to) => { if (plan) { plan.pinch(k, r, { x: from.x - box.x, y: from.y - box.y }, { x: to.x - box.x, y: to.y - box.y }); layout(); } else { rig?.pinch(k, r, from, to); wake(); } },
    dragging: (on) => {
      // A gesture without a late frame earns the next one a sharper picture.
      if (on && !touching && view?.flexible) { if (clean) ratio = Math.min(bestRatio(), limit, ratio / 0.82); clean = true; }
      touching = on; root.classList.toggle('is-dragging', on); },
  }, touchPan);
  const watch = new ResizeObserver(resize); watch.observe(host); if (slot !== host) watch.observe(slot); for (const control of controls) watch.observe(control);
  // A tablet that wakes may have lost the picture, so it is drawn afresh.
  const back = (): void => { if (!doc.hidden) { stale = true; wake(); } }; doc.addEventListener('visibilitychange', back);
  const sight = new IntersectionObserver((seen) => { const now = seen[seen.length - 1]!.isIntersecting; if (now === shown) return; shown = now; if (now) wake(); }); sight.observe(host);
  // Label widths change when a web font arrives.
  void doc.fonts?.ready.then(() => { if (!gone) { pins.measure(); if (!covered) plan?.relabel(); layout(); } });
  void start();

  return {
    update(next) { if (gone) return; state = structuredClone(next); pins.update(state); if (covered) return; if (plan) { plan.apply(state); layout(); } else { view?.apply(state, reduce.matches || software); layout(); wake(); } },
    rotate(degrees) { const r = degrees * Math.PI / 180; if (plan) { plan.rotate(r); layout(); } else { rig?.rotate(r); wake(); } },
    zoom(factor) { if (!(factor > 0)) return; if (plan) { plan.zoom(factor); layout(); } else { rig?.zoom(factor); wake(); } },
    fit() { if (plan) { plan.fit(); layout(); } else { rig?.fit(); wake(); } },
    power(enabled) { if (enabled === power) return; power = enabled; if (view?.power) { view.power(enabled); pins.layer.hidden = enabled; pins.measure(); rig?.fit(); wake(); } },
    cover(on) {
      if (on === covered) return; covered = on; last = 0; drifting = moving = false;
      if (on) { cancelAnimationFrame(frame); clearTimeout(pause); frame = pause = 0; return; }
      // Whatever changed meanwhile has long happened, so it is there at once instead of fading in.
      stale = true; view?.apply(state, true); if (plan) { plan.apply(state); plan.relabel(); } resize();
    },
    plan(enabled) { wantPlan = enabled; rig?.plan(enabled); wake(); },
    dispose() { if (gone) return; gone = true; watch.disconnect(); sight.disconnect(); doc.removeEventListener('visibilitychange', back); detach(); dropView(); plan = null; root.remove(); if (positioned) host.style.position = ''; delete host.dataset.scene; },
  };
}
