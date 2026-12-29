import { Eye, X } from 'lucide';
import type { State } from '../types';
import { button, h, icon } from '../ui/dom';

export interface Viewpoints {
  choices: { id: string; name: string }[];
  show(host: HTMLElement, id: string, state: State): { update(state: State): void; dispose(): void };
}

export function roomViews(views: Viewpoints, current: () => State) {
  const title = h('h2', { id: 'view-title' }, 'Room views');
  const host = h('div', { class: 'view-image' });
  const choices = h('div', { class: 'view-choices' });
  const dialog = h('dialog', { class: 'view-dialog', 'aria-labelledby': title.id },
    h('header', { class: 'panel-head' }, title,
      button({ class: 'icon-button', 'aria-label': 'Close' }, () => dialog.close(), icon(X))), host, choices);
  let active: ReturnType<Viewpoints['show']> | undefined;
  let selected = views.choices[0].id;
  function dispose() {
    active?.dispose();
    active = undefined;
    host.replaceChildren();
  }
  function select(id: string) {
    dispose();
    selected = id;
    for (const child of choices.children) child.setAttribute('aria-pressed', String(child.getAttribute('data-view') === id));
    active = views.show(host, id, current());
  }
  for (const item of views.choices) choices.append(button({ class: 'button', 'data-view': item.id }, () => select(item.id), item.name));
  dialog.addEventListener('close', dispose);
  const trigger = button({ class: 'icon-button', 'aria-label': 'Room views', title: 'Room views', 'data-act': 'room-views' },
    () => { dialog.showModal(); select(selected); }, icon(Eye));
  return { trigger, dialog, dispose, update(state: State) { active?.update(state); } };
}
