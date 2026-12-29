import type { Dashboard } from '../dashboard/panels';
import type { Family } from '../family';
import type { Command, State } from '../types';

export interface Mounted {
  update(state: State): void;
  destroy(): void;
}
export type MountInFrame = (
  initial: State, send: (command: Command) => void, reset: () => void, model?: ArrayBuffer, family?: Family,
  dashboard?: Dashboard, data?: unknown,
) => Mounted;

const READY = 'serrin-ready';
const shell = '<!doctype html><html lang="en" data-serrin-frame><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"></head>'
  + '<body style="margin:0;background:#f6f5ef"><div id="app">'
  + '<div role="status" style="display:grid;place-items:center;height:100dvh;color:#393e40;font:15px system-ui">Opening Serrin…</div>'
  + '</div></body></html>';

/** True for the copy of this module that runs inside the card's own iframe. */
export const inFrame = (): boolean => document.documentElement.hasAttribute('data-serrin-frame');

/** Called inside the iframe to hand its mount function to the card outside. */
export function announce(mount: MountInFrame): void {
  window.dispatchEvent(new CustomEvent<MountInFrame>(READY, { detail: mount }));
}

/**
 * Loads this module again inside a same-origin iframe. The UI then has its own document,
 * window, viewport units and media queries, and none of its CSS reaches the dashboard.
 */
export function openFrame(parent: Node, moduleUrl: string): Promise<MountInFrame> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.title = 'Serrin';
    frame.srcdoc = shell;
    frame.addEventListener('load', () => {
      const { contentDocument: page, contentWindow: view } = frame;
      if (!page || !view) return reject(new Error('Frame unavailable'));
      view.addEventListener(READY, (event) => resolve((event as CustomEvent<MountInFrame>).detail), { once: true });
      const script = page.createElement('script');
      script.type = 'module';
      script.src = moduleUrl;
      script.addEventListener('error', () => reject(new Error('Module unavailable')));
      page.head.append(script);
    }, { once: true });
    parent.appendChild(frame);
  });
}
