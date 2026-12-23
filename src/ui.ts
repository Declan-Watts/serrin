import { Box, CalendarDays, House, Map as MapIcon, Maximize, Moon, RotateCcw, RotateCw, Sun, Undo2, X, ZoomIn, ZoomOut } from 'lucide';
import type { Family } from './family';
import { familyPanel } from './ui/family';
import { createStage } from './scene';
import type { Command, Stage, State } from './types';
import { available, deviceKeys, reading, type DeviceKey } from './ui/availability';
import { button, h, holdable, icon, kilowatts, segmented, text, type Icon } from './ui/dom';
import { panels, sceneButton, type Panel, type PanelId, type View } from './ui/panels';
import { findRoom, level, reachable, roomDialog, roomIcon, switchRoom, type Context, type Sync } from './ui/room';
import { scenes } from './ui/scenes';

export interface MountOptions {
  demo: boolean;
  family?: Family;
  reset: () => void;
  model?: ArrayBuffer;
}

export interface Mounted {
  update: (state: State) => void;
  destroy: () => void;
}

const ROTATE_STEP = 45;
const ZOOM_STEP = 1.25;

export function mount(
  host: HTMLElement,
  initial: State,
  send: (cmd: Command) => void,
  options: MountOptions,
): Mounted {
  const { demo } = options;
  const seen = new Set<DeviceKey>();
  let metered = false;
  let reported = initial;
  let night = initial.night;
  let state = present();
  let destroyed = false;
  let stage: Stage | null = null;
  let openPanel: PanelId | null = null;
  let panelView: View | null = null;
  let builtFor = '';
  let chips: { sync: Sync }[] = [];

  const ctx: Context = {
    demo,
    state: () => state,
    seen: (key) => seen.has(key),
    metered: () => metered,
    act: send,
    openRoom: (id) => dialog.open(id),
  };
  const dialog = roomDialog(ctx);

  // Top bar
  const brandParts = [h('span', { class: 'mark', 'aria-hidden': 'true' }), h('span', { class: 'brand-name' }, 'Serrin')];
  const brand = demo
    ? h('a', { class: 'brand', href: '../index.html' }, ...brandParts)
    : h('div', { class: 'brand' }, ...brandParts);
  const lights = fact('lights', 'Lights on', 'rooms');
  const power = fact('power', 'Power now', 'energy');
  const front = fact('door', 'Front door', 'devices');
  const time = segmented(
    'time',
    'Day, Night',
    [
      { value: 'day', label: 'Day', icon: Sun },
      { value: 'night', label: 'Night', icon: Moon },
    ],
    (value) => {
      night = value === 'night';
      render();
    },
  );
  const family = options.family;
  const familyButton = family && button(
    { class: 'button quiet', title: 'Family', 'aria-label': 'Family', 'aria-expanded': 'false',
      'aria-controls': 'panel', 'data-panel': 'family' },
    () => show(openPanel === 'family' ? null : 'family'), icon(CalendarDays, 19), h('span', { class: 'word' }, 'Family'),
  );
  const bar = h(
    'header',
    { class: 'bar' },
    brand,
    demo && h('span', { class: 'demo-tag' }, 'Interactive demo'),
    h(
      'div',
      { class: 'bar-end' },
      familyButton,
      demo &&
        button(
          { class: 'button quiet', 'data-act': 'reset', title: 'Reset demo' },
          reset,
          icon(Undo2, 18),
          h('span', { class: 'word' }, 'Reset demo'),
        ),
      time.el,
    ),
  );

  const summary = h('div', { class: 'summary' }, lights.el, power.el, front.el);

  // Stage
  const stageHost = h('div', { class: options.model ? 'stage stage-custom' : 'stage' });
  const hint = h('p', { class: 'hint' }, 'Tap a room to switch its lights. Hold for brightness.');
  const view = segmented(
    'view',
    '3D, Floor plan',
    [
      { value: '3d', label: '3D', icon: Box },
      { value: 'plan', label: 'Floor plan', icon: MapIcon },
    ],
    (value) => {
      view.set(value);
      stage?.plan(value === 'plan');
    },
  );
  view.set('3d');
  stageHost.addEventListener('floorplan', () => {
    view.set('plan');
    view.el.hidden = true;
  });
  const camera = (id: string, label: string, glyph: Icon, run: (stage: Stage) => void): HTMLButtonElement =>
    button({ class: 'icon-button', 'aria-label': label, title: label, 'data-view-act': id }, () => stage && run(stage), icon(glyph));
  const viewBar = h(
    'div',
    { class: 'view-bar' },
    h(
      'div',
      { class: 'camera' },
      camera('rotate-left', 'Rotate left', RotateCcw, (s) => s.rotate(-ROTATE_STEP)),
      camera('rotate-right', 'Rotate right', RotateCw, (s) => s.rotate(ROTATE_STEP)),
      camera('zoom-out', 'Zoom out', ZoomOut, (s) => s.zoom(1 / ZOOM_STEP)),
      camera('zoom-in', 'Zoom in', ZoomIn, (s) => s.zoom(ZOOM_STEP)),
      camera('fit', 'Fit view', Maximize, (s) => s.fit()),
    ),
    view.el,
  );
  const main = h('main', { class: 'stage-area', 'aria-label': 'Home' }, stageHost, viewBar, hint);
  // Once the camera moves, the home can fill the space behind the hint.
  const dismissHint = () => { hint.hidden = true; };
  main.addEventListener('pointerdown', dismissHint, { once: true });
  main.addEventListener('wheel', dismissHint, { once: true, passive: true });
  viewBar.addEventListener('click', dismissHint, { once: true });

  // Room and scene shortcuts
  const roomList = h('div', { class: 'quick-rooms', role: 'group', 'aria-labelledby': 'quick-lighting' });
  const quickScenes = scenes.map((scene) => sceneButton(ctx, scene, false));
  const quick = h(
    'aside',
    { class: 'quick' },
    h('div', { class: 'quick-card quick-lights' }, h('h2', { class: 'quick-title', id: 'quick-lighting' }, 'Lighting'), roomList),
    h(
      'div',
      { class: 'quick-card' },
      h('h2', { class: 'quick-title', id: 'quick-scenes' }, 'Scenes'),
      h('div', { class: 'quick-scenes', role: 'group', 'aria-labelledby': 'quick-scenes' }, ...quickScenes.map((item) => item.el)),
    ),
  );

  // Panel and dock
  const panelTitle = h('h2', { id: 'panel-title', tabindex: -1 });
  const panelBody = h('div', { class: 'panel-body' });
  const panelEl = h(
    'section',
    { class: 'panel', id: 'panel', 'aria-labelledby': 'panel-title', hidden: true },
    h(
      'header',
      { class: 'panel-head' },
      panelTitle,
      button({ class: 'icon-button', 'aria-label': 'Close', title: 'Close', 'data-act': 'close-panel' }, () => show(null, true), icon(X)),
    ),
    panelBody,
  );
  const dockButton = (id: string, label: string, glyph: Icon, run: () => void): HTMLButtonElement =>
    button({ class: 'dock-button', title: label, 'aria-label': label, 'data-panel': id }, run, icon(glyph, 22), h('span', {}, label));
  const homeButton = dockButton('home', 'Home', House, () => show(null));
  const dockButtons = panels.map((panel) => ({
    panel,
    el: dockButton(panel.id, panel.label, panel.icon, () => show(openPanel === panel.id ? null : panel.id)),
  }));
  for (const { el } of dockButtons) el.setAttribute('aria-controls', 'panel');
  const dock = h('nav', { class: 'dock', 'aria-label': 'Serrin' }, homeButton, ...dockButtons.map((item) => item.el));

  const app = h('div', { class: 'app' }, bar, summary, main, quick, panelEl, dock);
  const root = h('div', { class: 'serrin' }, app, dialog.el);
  host.replaceChildren(root);

  /** What the page shows: the reported state plus the Day and Night choice made here. */
  function present(): State {
    // The sample home has no real sky, so its panels stop producing at night.
    return { ...reported, night, solar: demo && night ? 0 : reported.solar };
  }

  function fact(id: string, label: string, panel: PanelId): { el: HTMLButtonElement; value: HTMLElement } {
    const value = h('span', { class: 'fact-value' });
    const el = button({ class: 'fact', 'data-fact': id }, () => show(panel), h('span', { class: 'fact-label' }, label), value);
    return { el, value };
  }

  function currentPanel(): Panel | undefined {
    if (openPanel === 'family' && family) {
      return { id: 'family', label: 'Family', icon: CalendarDays, available: () => true, build: () => familyPanel(family) };
    }
    return panels.find((panel) => panel.id === openPanel);
  }

  function buildPanel(): void {
    const panel = currentPanel();
    panelView?.dispose?.();
    panelView = panel ? panel.build(ctx, state) : null;
    panelBody.replaceChildren(...(panelView?.nodes ?? []));
    panelBody.scrollTop = 0;
    text(panelTitle, panel?.label ?? '');
    if (panel) panelEl.dataset.panel = panel.id;
  }

  function show(id: PanelId | null, returnFocus = false): void {
    const previous = openPanel;
    openPanel = id;
    panelEl.hidden = id === null;
    app.toggleAttribute('data-panel-open', id !== null);
    homeButton.setAttribute('aria-pressed', String(id === null));
    familyButton?.setAttribute('aria-expanded', String(id === 'family'));
    app.toggleAttribute('data-family-open', id === 'family');
    for (const { panel, el } of dockButtons) el.setAttribute('aria-expanded', String(panel.id === id));
    if (id === previous) return;
    buildPanel();
    panelView?.sync(state);
    if (id) panelTitle.focus({ preventScroll: true });
    else if (returnFocus && previous === 'family') familyButton?.focus();
    else if (returnFocus) dockButtons.find(({ panel }) => panel.id === previous)?.el.focus();
  }

  function buildRooms(): void {
    chips = state.rooms.map((room) => {
      const value = h('span', { class: 'chip-level' });
      const el = button(
        { class: 'chip', 'data-room': room.id, 'aria-pressed': 'false' },
        () => switchRoom(ctx, room.id),
        h('span', { class: 'chip-icon' }, icon(roomIcon(room))),
        h('span', { class: 'chip-name' }, room.name),
        value,
      );
      holdable(el, () => ctx.openRoom(room.id));
      roomList.append(el);
      return {
        sync(next: State) {
          const current = findRoom(next, room.id);
          if (!current) return;
          el.setAttribute('aria-pressed', String(current.light && reachable(next, current)));
          el.disabled = !reachable(next, current);
          text(value, level(next, current));
        },
      };
    });
  }

  /** Changes only when rooms or devices come and go, so a slider being dragged is never rebuilt. */
  function shape(): string {
    return JSON.stringify([state.rooms.map((room) => [room.id, room.name]), [...seen], metered]);
  }

  function render(): void {
    state = present();
    for (const key of deviceKeys) if (available(state, key)) seen.add(key);
    metered ||= available(state, 'usage') || available(state, 'solar');
    const key = shape();
    if (key !== builtFor) {
      builtFor = key;
      roomList.replaceChildren();
      buildRooms();
      for (const { panel, el } of dockButtons) el.hidden = !panel.available(ctx);
      if (openPanel && !currentPanel()?.available(ctx)) show(null);
      // A device reporting for the first time should not interrupt a family draft.
      else if (openPanel !== 'family') buildPanel();
    }
    // The root carries it too, because the room dialog sits outside the app.
    root.dataset.time = app.dataset.time = night ? 'night' : 'day';
    time.set(night ? 'night' : 'day');
    text(lights.value, String(state.rooms.filter((room) => room.light && reachable(state, room)).length));
    lights.el.hidden = state.rooms.length === 0;
    text(power.value, kilowatts(reading(state, 'usage')));
    // Like the door, this stays away until there has been something to show.
    power.el.hidden = !metered;
    const door = available(state, 'lock');
    text(front.value, !door ? 'Unavailable' : state.locked ? 'Locked' : 'Unlocked');
    front.el.hidden = !seen.has('lock');
    front.el.toggleAttribute('data-alert', door && !state.locked);
    for (const item of [...chips, ...quickScenes]) item.sync(state);
    panelView?.sync(state);
    dialog.sync(state);
    stage?.update(state);
  }

  function reset(): void {
    options.reset();
    // The page may answer a reset by mounting again.
    if (destroyed) return;
    night = initial.night;
    dialog.close();
    show(null);
    view.set('3d');
    render();
    stage?.plan(false);
    stage?.fit();
  }

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && !event.defaultPrevented && openPanel && !dialog.el.open) show(null, true);
  };
  document.addEventListener('keydown', onKey);

  show(null);
  render();
  try {
    stage = createStage(
      stageHost,
      state,
      (id, hold) => {
        dismissHint();
        if (hold) ctx.openRoom(id);
        else switchRoom(ctx, id);
      },
      options.model,
    );
  } catch (error) {
    // Every control still works without WebGL, so the panel stays usable.
    console.error(error);
    stageHost.replaceChildren();
    viewBar.hidden = true;
    hint.hidden = true;
    app.toggleAttribute('data-no-stage', true);
  }

  return {
    update(next) {
      // Follows a real sunset, and otherwise leaves the choice made here alone.
      if (next.night !== reported.night) night = next.night;
      reported = next;
      render();
    },
    destroy() {
      destroyed = true;
      document.removeEventListener('keydown', onKey);
      dialog.close();
      panelView?.dispose?.();
      stage?.dispose();
      root.remove();
    },
  };
}
