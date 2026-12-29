import { X } from 'lucide';
import { climate } from '../ui/climate';
import { button, dismissable, h, icon, text } from '../ui/dom';
import type { View } from '../ui/panels';
import type { Context, Sync } from '../ui/room';
import { appliances } from './appliances';
import type { Rows } from './button-row';
import { isAppliancePin, type PinBinding } from './environment';
import { climateExtras } from './equipment';
import { withButtons } from './panels';
import { label, type Source } from './shared';

export interface PinDialog {
  el: HTMLDialogElement;
  open(pin: PinBinding): void;
  close(): void;
  sync: Sync;
}

/** The controls of one fan, heater, heat pump or appliance, over the home. The home behind it neither moves nor changes size. */
export function pinDialog(ctx: Context, source: Source, rows?: Rows): PinDialog {
  const title = h('h2', { id: 'pin-dialog-title' });
  const body = h('div', { class: 'pin-controls' });
  const el = h('dialog', { class: 'room-dialog pin-dialog', 'aria-labelledby': 'pin-dialog-title' },
    h('div', { class: 'room-dialog-body' },
      h('header', { class: 'panel-head' }, title,
        button({ class: 'icon-button', 'aria-label': 'Close', title: 'Close', 'data-act': 'close-pin' }, () => el.close(), icon(X))),
      body));
  let view: View | null = null;
  let shown: PinBinding | null = null;
  const reveal = dismissable(el);
  function clear(): void {
    view?.dispose?.();
    view = shown = null;
    body.replaceChildren();
  }
  // This event arrives late, by when another item may already be open.
  el.addEventListener('close', () => { if (!el.open) clear(); });

  function sync(state: Parameters<Sync>[0]): void {
    if (!shown) return;
    const { room, kind } = shown;
    const place = state.rooms.find((item) => item.id === room)?.name;
    text(title, shown.kind === 'heatpump' ? (place ? `${place} heat pump` : 'Heat pump') : label(shown.item, source));
    el.dataset.kind = kind;
    view?.sync(state);
  }
  return {
    el,
    open(pin) {
      if (el.open) return;
      clear();
      shown = pin;
      view = pin.kind === 'heatpump' ? withButtons(climate(ctx), rows?.(pin.item.id))
        : isAppliancePin(pin) ? appliances.build([pin.item], source, rows) : climateExtras.build([pin.item], source, rows);
      body.replaceChildren(...view.nodes);
      sync(ctx.state());
      reveal();
    },
    close() {
      if (el.open) el.close();
      clear();
    },
    sync,
  };
}
