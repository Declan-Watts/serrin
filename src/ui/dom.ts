import { createElement } from 'lucide';
import { HOLD_MS, movedBeyondTap } from '../scene/gestures';

export type Icon = Parameters<typeof createElement>[0];
type Attr = string | number | boolean | null | undefined;
type Child = Node | string | null | undefined | false;

/** Creates an element. `true` sets an empty attribute; `false`, `null` and `undefined` skip it. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, Attr> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    el.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children) if (child) el.append(child);
  return el;
}

export function icon(node: Icon, size = 20): SVGElement {
  return createElement(node, {
    width: size,
    height: size,
    'stroke-width': 1.75,
    'aria-hidden': 'true',
    focusable: 'false',
  });
}

export function button(
  attrs: Record<string, Attr>,
  onClick: () => void,
  ...children: Child[]
): HTMLButtonElement {
  const el = h('button', { type: 'button', ...attrs }, ...children);
  el.addEventListener('click', onClick);
  return el;
}

/** Writes text only when it changed, so syncing never disturbs a selection or a live region. */
export function text(el: Element, value: string): void {
  if (el.textContent !== value) el.textContent = value;
}

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));
export const percent = (value: number): string => `${Math.round(value)}%`;
/** Formats kilowatts. `null` is a reading that is missing, not zero. */
export const kilowatts = (value: number | null): string => {
  if (value === null) return '—';
  return Math.round(Math.abs(value) * 1000) >= 1000 ? `${value.toFixed(2)} kW` : `${Math.round(value * 1000)} W`;
};

export interface Toggle {
  el: HTMLButtonElement;
  /** `null` means unavailable, and disables the control. */
  set(on: boolean | null): void;
}

export function toggle(label: string, tone: Tone, onChange: (on: boolean) => void): Toggle {
  const word = h('span', { class: 'switch-word' });
  const el = button(
    { class: 'switch', role: 'switch', 'aria-label': label, 'aria-checked': 'false', 'data-tone': tone },
    () => onChange(el.getAttribute('aria-checked') !== 'true'),
    word,
    h('span', { class: 'switch-track' }),
  );
  return {
    el,
    set(on) {
      el.disabled = on === null;
      el.setAttribute('aria-checked', String(on === true));
      text(word, on === null ? '' : on ? 'On' : 'Off');
    },
  };
}

export type Tone = 'sun' | 'coral' | 'sky';

export interface Slider {
  el: HTMLElement;
  /** `null` means unavailable, and disables the control. */
  set(value: number | null, on: boolean): void;
}

export interface SliderOptions {
  label: string;
  tone: Tone;
  min: number;
  max: number;
  step: number;
  ruler?: boolean;
  /** Send while dragging. Otherwise the value is sent once, on release. */
  live: boolean;
  format(value: number): string;
  /** Runs whenever the displayed value moves, before anything is sent. */
  preview?(value: number): void;
  commit(value: number): void;
}

export function slider(options: SliderOptions): Slider {
  const { min, max, step, label, tone } = options;
  const input = h('input', { type: 'range', min, max, step, 'aria-label': label });
  const el = h(
    'div',
    { class: options.ruler ? 'slider ruler' : 'slider', 'data-tone': tone },
    h('span', { class: 'slider-fill' }),
    input,
  );
  el.style.setProperty('--ticks', String(max - min));
  let dragging = false;
  let last: number | null = null;

  const show = (value: number): void => {
    el.style.setProperty('--p', String((clamp(value, min, max) - min) / (max - min)));
    input.setAttribute('aria-valuetext', options.format(value));
    options.preview?.(value);
  };
  const paint = (): void => {
    if (last === null) return;
    input.value = String(last);
    show(last);
  };

  input.addEventListener('input', () => {
    dragging = true;
    show(input.valueAsNumber);
    if (options.live) options.commit(input.valueAsNumber);
  });
  input.addEventListener('change', () => {
    dragging = false;
    if (!options.live) options.commit(input.valueAsNumber);
  });
  // A drag that returns to its starting value never fires `change`.
  const release = (): void => {
    dragging = false;
  };
  input.addEventListener('pointerup', release);
  input.addEventListener('blur', release);
  input.addEventListener('pointercancel', () => {
    release();
    paint();
  });

  return {
    el,
    set(value, on) {
      el.toggleAttribute('data-off', !on || value === null);
      input.disabled = value === null;
      if (value === null) {
        dragging = false;
        last = null;
        el.style.setProperty('--p', '0');
        input.setAttribute('aria-valuetext', 'Unavailable');
        return;
      }
      last = value;
      if (!dragging) paint();
    },
  };
}

export interface Choice<T extends string> {
  value: T;
  label: string;
  icon?: Icon;
}

export interface Segmented<T extends string> {
  el: HTMLElement;
  /** `null` means unavailable, and disables the control. */
  set(value: T | null): void;
}

export function segmented<T extends string>(
  name: string,
  label: string,
  choices: Choice<T>[],
  onPick: (value: T) => void,
): Segmented<T> {
  const buttons = choices.map((choice) =>
    button(
      { 'aria-pressed': 'false', title: choice.label, [`data-${name}`]: choice.value },
      () => onPick(choice.value),
      choice.icon && icon(choice.icon, 18),
      h('span', { class: 'word' }, choice.label),
    ),
  );
  return {
    el: h('div', { class: 'segmented', role: 'group', 'aria-label': label }, ...buttons),
    set(value) {
      buttons.forEach((el, i) => {
        el.disabled = value === null;
        el.setAttribute('aria-pressed', String(choices[i]?.value === value));
      });
    },
  };
}

/** Only a short, steady press may produce a pointer click. Keyboard clicks always pass. */
export function holdable(el: HTMLElement, onHold: () => void): void {
  let timer = 0;
  let down: PointerEvent | undefined;
  let tap = false;
  const cancel = (): void => {
    window.clearTimeout(timer);
    down = undefined;
  };
  const hold = (): void => {
    cancel();
    onHold();
  };
  const moved = (event: PointerEvent): boolean => !!down &&
    movedBeyondTap(event.clientX - down.clientX, event.clientY - down.clientY, event.pointerType);
  el.addEventListener('pointerdown', (event) => {
    cancel();
    tap = false;
    if (!event.isPrimary || event.button !== 0) return;
    down = event;
    timer = window.setTimeout(hold, HOLD_MS);
  });
  el.addEventListener('pointermove', (event) => {
    if (moved(event)) cancel();
  });
  el.addEventListener('pointerup', (event) => {
    if (!down || down.pointerId !== event.pointerId || moved(event)) return cancel();
    if (event.timeStamp - down.timeStamp >= HOLD_MS) return hold();
    tap = true;
    cancel();
  });
  for (const type of ['pointercancel', 'pointerleave'] as const) el.addEventListener(type, cancel);
  el.addEventListener('contextmenu', (event) => event.preventDefault());
  el.addEventListener(
    'click',
    (event) => {
      if (tap || event.detail === 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
}

/**
 * Closes a dialog when its backdrop is pressed, and keeps the press that opened it out of it. The home answers as a
 * finger lifts, so the browser's click for that same press arrives afterwards, on whatever the dialog put under the
 * finger. Only a press that starts inside counts. Clicks from the keyboard have no `detail` and always do.
 * Returns the way to open it. Each opening starts afresh there, because the `close` event of the last one arrives late.
 * `leave` runs for a press on the backdrop, for a dialog that must not lose what was typed.
 */
export function dismissable(el: HTMLDialogElement, leave: () => void = () => el.close()): () => void {
  let own = false;
  let pressed = false;
  el.addEventListener('pointerdown', (event) => {
    own = true;
    pressed = event.target === el;
  }, true);
  el.addEventListener('click', (event) => {
    if (event.detail && !own) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (pressed && event.target === el) leave();
    pressed = false;
  }, true);
  return () => {
    own = pressed = false;
    el.showModal();
  };
}

/** Modal focus follows the top dialog. If focus was lost, confirmations follow editors in the DOM. */
export function goBack(root: HTMLElement, home?: () => void): boolean {
  const dialog = root.querySelector<HTMLDialogElement>('dialog[open]:focus-within')
    ?? [...root.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1);
  if (dialog) {
    dialog.close();
    return true;
  }
  // Family editors handle Escape themselves, even if tapping outside a field blurred it.
  const editor = root.querySelector('.family-pane:not([hidden]) :is(.family-editor, .family-dinner):not([hidden]), [data-family-input]:focus');
  if (editor && !editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))) return true;
  if (!home) return false;
  home();
  return true;
}
