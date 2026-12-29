import { h } from '../ui/dom';
import { Bot, CalendarDays, Video, WashingMachine } from 'lucide';
import type { Family } from '../family';
import { familyPanel } from '../ui/family';
import { panels, type Panel, type View } from '../ui/panels';
import type { DashboardConfig } from './config';
import { appliances } from './appliances';
import type { ButtonRow, Rows } from './button-row';
import { cameras, climateExtras, vacuum } from './equipment';
import { music, tvs } from './music';
import { power } from './power';
import type { Source } from './shared';

export interface Dashboard {
  config: DashboardConfig;
  source: Source;
  assist(): void;
}

function together(first: View, second: View): View {
  return {
    nodes: [...first.nodes, ...second.nodes],
    sync(state) { first.sync(state); second.sync(state); },
    dispose() { first.dispose?.(); second.dispose?.(); },
  };
}

/** A view with a row of buttons below it. */
export function withButtons(view: View, row: ButtonRow | undefined): View {
  return row ? together(view, { nodes: [row.el], sync: row.sync, dispose: row.dispose }) : view;
}

export function dashboardPanels({ config, source }: Dashboard, family?: Family, rows?: Rows): Panel[] {
  const { tvs: screens, music: outputs, power: meters, climate, appliances: machines, cameras: feeds, vacuum: cleaner } = config;
  const always = () => true;
  // Climate shows the buttons of its devices. They are made and edited where each device has its own popup.
  const shown: Rows | undefined = rows && (key => rows(key, false));
  const pump = config.equipmentPins?.find(pin => pin.kind === 'heatpump')?.item.id;
  const list: Panel[] = [];
  for (const panel of panels) {
    if (panel.id === 'scenes' && config.scenes === false) continue;
    if (panel.id === 'rooms' && screens) {
      list.push({ ...panel, label: 'Lights & TVs', build: (ctx, state) => together(panel.build(ctx, state), tvs.build(screens, source)) });
    } else if (panel.id === 'media' && outputs) {
      list.push({ ...panel, label: 'Music', available: always, build: () => music.build(outputs, source) });
    } else if (panel.id === 'energy' && meters) {
      list.push({ ...panel, label: 'Power', available: always, build: () => power.build(meters, source) });
    } else if (panel.id === 'climate' && (climate || pump)) {
      list.push({ ...panel, ...(climate && { available: always }), build: (ctx, state) => {
        const extra = climate && climateExtras.build(climate, source, shown);
        if (!panel.available(ctx)) return extra ?? panel.build(ctx, state);
        const main = withButtons(panel.build(ctx, state), pump === undefined ? undefined : shown?.(pump));
        return extra ? together(main, extra) : main;
      } });
    } else list.push(panel);
  }
  if (machines) list.push({ id: 'appliances', label: 'Appliances', icon: WashingMachine, available: always, build: () => appliances.build(machines, source, rows) });
  if (feeds) list.push({ id: 'cameras', label: 'Cameras', icon: Video, available: always, build: () => cameras.build(feeds, source) });
  if (cleaner) list.push({ id: 'vacuum', label: 'Vacuum', icon: Bot, available: always, build: () => vacuum.build(cleaner, source, rows) });
  if (family) list.push({ id: 'family', label: family.tabs.includes('calendar') ? 'Calendar' : 'Family', icon: CalendarDays,
    available: always, build: () => familyPanel(family) });
  const labels = { appliances: 'Schedules and history', climate: 'Ventilation controls', media: 'Set up Spotify' };
  for (const key of ['climate', 'media', 'appliances'] as const) {
    const path = config.links?.[key], panel = list.find(item => item.id === key);
    if (!path || !panel) continue;
    const build = panel.build;
    const extended = { ...panel, build(ctx, state) {
      const view = build(ctx, state);
      const link = h('a', { class: 'button', href: path, target: '_top' }, labels[key]);
      return { ...view, nodes: [...view.nodes, link] };
    } } satisfies Panel;
    list[list.indexOf(panel)] = extended;
  }
  const order = ['rooms', 'media', 'energy', 'climate', 'appliances', 'cameras', 'vacuum', 'family', 'devices', 'scenes'];
  return list.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}
