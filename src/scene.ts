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

const NO_3D = '3D view unavailable. Showing the floor plan.', BAD_MODEL = 'This model could not be opened.';

/**
 * Puts the interactive home inside `host`.
 *
 * With no `model` it shows Serrin's built-in house. With one, it shows that GLB and matches meshes
 * to rooms by `room.mesh`. Without usable 3D it shows a floor plan with the same controls.
 *
 * `host.dataset.scene` reports progress: loading, ready, plan or error.
 * Use `data-software="deny"` to prefer a 2D plan on devices without accelerated WebGL.
 * `data-quality` can be draft, light or full. Left out, phones get light and the rest full.
 */
export function createStage(host: HTMLElement, initial: State, onTap: RoomTap, model?: ArrayBuffer): Stage {
  let state = structuredClone(initial), view: View | null = null, rig: Rig | null = null, plan: FloorPlan | null = null, renderer: WebGLRenderer | null = null;
  let gone = false, frame = 0, last = 0, width = 0, height = 0, wantPlan = false, retries = 0, announced = false;
  let ratio = 1, slow = 0, moving = false, software = false;
  let calm = 1, drifting = false, shown = true, pause = 0;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)'), sheet = new TextureSheet();

  const doc = host.ownerDocument;
  if (!doc.getElementById('serrin-stage-css')) { const s = doc.createElement('style'); s.id = 'serrin-stage-css'; s.textContent = css; doc.head.append(s); }
  const positioned = getComputedStyle(host).position === 'static'; if (positioned) host.style.position = 'relative';
  const root = document.createElement('div'); root.className = 'stage-root'; host.append(root);
  const pins = new Pins(root, (id, hold) => onTap(id, hold)); pins.update(state);
  const status = (value: string): void => { host.dataset.scene = value; };
  const note = (text: string, kind: 'info' | 'error'): void => {
    root.querySelector('.stage-note')?.remove(); const n = document.createElement('div'); n.className = 'stage-note'; n.dataset.kind = kind; n.setAttribute('role', kind === 'error' ? 'alert' : 'status'); n.textContent = text; root.append(n);
  };
  status('loading');
  const waiting = document.createElement('div');
  waiting.className = 'stage-loading';
  waiting.setAttribute('role', 'status');
  waiting.textContent = 'Lighting the rooms…';
  root.append(waiting);

  const wake = (): void => { clearTimeout(pause); pause = 0; if (!frame && !gone) frame = requestAnimationFrame(loop); };
  const layout = (): void => {
    if (!width || !height) return;
    if (plan) { const p = plan; pins.layout(width, height, (id) => p.anchor(id)); return; }
    if (view && rig) { const v = view, r = rig; pins.layout(width, height, (id) => { const a = v.anchor(id); return a ? r.project(a) : null; }); }
  };

  /**
   * Runs only while something is changing, then stops completely. Moving air on its own gets about
   * thirty frames a second, and none while the home is off screen or the page is hidden.
   */
  function loop(now: number): void {
    frame = 0; if (gone || !view || !rig || !renderer) return;
    const gap = last ? (now - last) / 1000 : 0.016, dt = Math.min(0.08, gap); last = now;
    const a = rig.tick(dt, reduce.matches || software), b = view.tick(software ? 1 : dt, rig.camera, rig.top), busy = a || b;
    const drift = !busy && shown && view instanceof HouseView && view.flowing;
    // Trade sharpness for smoothness while moving, then draw one sharp frame at rest.
    const best = bestRatio(), floor = best > 1 ? 1 : 0.8;
    if (busy && moving && announced) { slow = gap > 0.026 ? slow + 1 : gap < 0.018 ? 0 : slow; if (slow > 5 && ratio > floor) { ratio = Math.max(floor, ratio * 0.82); slow = 0; } }
    else if (drift && drifting && announced) { slow = gap > 0.05 ? slow + 1 : 0; if (slow > 8 && best * calm > floor) { calm = Math.max(floor / best, calm * 0.82); slow = 0; } }
    else slow = 0;
    const want = busy && announced ? ratio : drift && announced ? best * calm : best; if (Math.abs(renderer.getPixelRatio() - want) > 0.001) size(want);
    const steady = drift && drifting; moving = busy; drifting = drift; if (view.ready) view.draw(rig.camera); if (!steady) layout();
    if (view.ready && !root.classList.contains('is-ready')) { root.classList.add('is-ready'); layout(); }
    if (!announced && view.settled) { announced = true; retries = 0; status('ready'); }
    if (busy) wake(); else if (drift) pause = window.setTimeout(wake, 22); else last = 0;
  }
  /** Draws at up to twice the size for clean edges, within about six million pixels. */
  const bestRatio = (): number => software ? Math.min(1, Math.sqrt(800000 / Math.max(1, width * height)))
    : Math.min(Math.max(1, window.devicePixelRatio), 2, Math.sqrt(5e6 / Math.max(1, width * height)));
  const size = (r: number): void => { renderer?.setPixelRatio(r); renderer?.setSize(width, height, false); };

  function resize(): void {
    const w = host.clientWidth, h = host.clientHeight; if (!w || !h || gone) return;
    const same = w === width && h === height; width = w; height = h; root.classList.toggle('is-narrow', w < 560); pins.measure();
    if (plan) { plan.resize(w, h); layout(); return; }
    if (!renderer || !rig || !view) return;
    if (!same || renderer.getPixelRatio() !== bestRatio()) { ratio = bestRatio(); size(ratio); }
    rig.resize(w, h); layout(); if (root.classList.contains('is-ready')) { rig.tick(0, false); view.draw(rig.camera); } wake();
  }

  function dropView(): void { cancelAnimationFrame(frame); clearTimeout(pause); frame = pause = 0; last = 0; drifting = false; view?.dispose(); view = null; rig = null; if (renderer) { renderer.domElement.removeEventListener('webglcontextlost', lost); renderer.dispose(); renderer.domElement.remove(); renderer = null; } root.classList.remove('is-ready'); }

  function showPlan(rooms: PlanRoom[] | null, why: string | null): void {
    dropView(); if (gone) return;
    if (!rooms) while (!sheet.step());
    plan?.canvas.remove(); plan = new FloorPlan(rooms, state, rooms ? null : sheet); plan.canvas.setAttribute('aria-hidden', 'true'); root.prepend(plan.canvas); root.classList.add('is-plan', 'is-ready'); if (why) note(why, 'info'); if (host.dataset.scene !== 'error') status('plan');
    host.dispatchEvent(new CustomEvent('floorplan'));
    resize();
  }

  /** Rooms as simple tiles, for when the owner's model cannot tell us where they are. */
  const tiles = (): PlanRoom[] => { const n = state.rooms.length, across = Math.max(1, Math.ceil(Math.sqrt(n))); return state.rooms.map((r, i) => { const x = i % across, z = Math.floor(i / across); return { id: r.id, x0: x * 4, z0: z * 3, x1: x * 4 + 3.8, z1: z * 3 + 2.8 }; }); };

  function lost(e: Event): void {
    e.preventDefault(); if (gone) return; dropView();
    // Phones drop the graphics context in the background. Rebuild when we are visible again.
    if (retries++ < 3) { const again = (): void => { if (gone) return; if (doc.hidden) doc.addEventListener('visibilitychange', again, { once: true }); else setTimeout(() => { void start(); }, 400); }; again(); } else showPlan(model ? tiles() : null, NO_3D);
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
    if (!renderer) { const rooms = group ? planRooms(group, state) : null; showPlan(group ? (rooms?.length ? rooms : tiles()) : null, NO_3D); return; }
    try {
      if (group) view = new ModelView(renderer, group, state);
      else { while (!sheet.step()) { await breathe(); if (gone) return; } if (!renderer) return; view = new HouseView(renderer, sheet, quality()); }
      view.apply(state, true); rig = new Rig(view); plan?.canvas.remove(); plan = null; root.classList.remove('is-plan'); root.querySelector('.stage-note')?.remove(); root.prepend(renderer.domElement); width = 0; announced = false; resize(); if (wantPlan) rig.plan(true); wake();
    } catch (error) { console.error(NO_3D, error); showPlan(group ? tiles() : null, NO_3D); }
  }

  const detach = attachGestures(root, {
    roomAt: (x, y) => plan ? plan.roomAt(x, y) : view && rig ? view.pick(rig.ray(x, y)) : null,
    press: (id, hold) => onTap(id, hold),
    held: (id) => pins.held(id),
    hover: (id) => { root.classList.toggle('is-over', id !== null); pins.hover(id); if (plan) plan.hover(id); else if (!software) { view?.hover(id); wake(); } },
    orbit: (dx, dy) => { if (plan) { plan.slide(dx, dy); layout(); } else { rig?.orbit(dx, dy); wake(); } },
    slide: (dx, dy) => { if (plan) { plan.slide(dx, dy); layout(); } else { rig?.slide(dx, dy); wake(); } },
    zoom: (k, x, y) => { if (plan) { plan.zoom(k, x, y); layout(); } else { rig?.zoom(k, x, y); wake(); } },
    turn: (r) => { if (plan) { plan.rotate(r); layout(); } else { rig?.rotate(-r); wake(); } },
    dragging: (on) => { root.classList.toggle('is-dragging', on); },
  });
  const watch = new ResizeObserver(resize); watch.observe(host);
  const sight = new IntersectionObserver((seen) => { const now = seen[seen.length - 1]!.isIntersecting; if (now === shown) return; shown = now; if (now) wake(); }); sight.observe(host);
  // Label widths change when a web font arrives.
  void doc.fonts?.ready.then(() => { if (!gone) { pins.measure(); layout(); } });
  void start();

  return {
    update(next) { if (gone) return; state = structuredClone(next); pins.update(state); if (plan) { plan.apply(state); layout(); } else { view?.apply(state, reduce.matches || software); layout(); wake(); } },
    rotate(degrees) { const r = degrees * Math.PI / 180; if (plan) { plan.rotate(r); layout(); } else { rig?.rotate(r); wake(); } },
    zoom(factor) { if (!(factor > 0)) return; if (plan) { plan.zoom(factor); layout(); } else { rig?.zoom(factor); wake(); } },
    fit() { if (plan) { plan.fit(); layout(); } else { rig?.fit(); wake(); } },
    plan(enabled) { wantPlan = enabled; rig?.plan(enabled); wake(); },
    dispose() { if (gone) return; gone = true; watch.disconnect(); sight.disconnect(); detach(); dropView(); plan = null; root.remove(); if (positioned) host.style.position = ''; delete host.dataset.scene; },
  };
}
