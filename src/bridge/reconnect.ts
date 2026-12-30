import { isFields } from './config';
import { isVisible } from './frame';

interface Panel extends HTMLElement {
  lovelace?: { rawConfig: unknown; urlPath: string | null; mode: string; editMode: boolean; locale: unknown };
  hass?: { locale: unknown };
  urlPath: string | null;
  _loading: boolean;
  _setLovelaceConfig(config: unknown, raw: unknown, mode: string): void;
}

function dashboard(card: HTMLElement): Panel | undefined {
  for (let node: Node | null = card; node; node = node instanceof ShadowRoot ? node.host : node.parentNode) {
    if (node instanceof HTMLElement && node.localName === 'ha-panel-lovelace') return node as Panel;
  }
}

/**
 * HA refetches the entire dashboard on reconnect. Let the event and request run normally,
 * but skip applying an identical result, which would destroy the iframe and its drafts.
 * Only shadow the panel's method for this read. Unknown HA shapes keep their normal behavior.
 */
export function listenForReconnect(card: HTMLElement, signal: AbortSignal): void {
  const panel = dashboard(card);
  if (!panel) return;
  const active = () => card.hasAttribute('panel') && isVisible(card);
  let restore: (() => void) | undefined;
  signal.addEventListener('abort', () => restore?.(), { once: true });
  window.addEventListener('connection-status', event => {
    restore?.();
    if (!('detail' in event) || event.detail !== 'connected' || !active()) return;
    // Window listeners can run in either order. Wait for HA to start its asynchronous fetch.
    queueMicrotask(() => {
      const current = panel.lovelace;
      const apply = panel._setLovelaceConfig;
      if (signal.aborted || !panel._loading || !current || current.editMode || typeof apply !== 'function'
        || Object.hasOwn(panel, '_setLovelaceConfig') || !Object.isExtensible(panel)) return;

      const intercept: Panel['_setLovelaceConfig'] = (...args) => {
        reset();
        const [config, raw, mode] = args;
        try {
          if (args.length === 3 && config === raw && isFields(raw) && Array.isArray(raw.views)
            && panel.lovelace === current && panel.urlPath === current.urlPath && mode === current.mode
            && current.locale === panel.hass?.locale && active()
            && JSON.stringify(raw) === JSON.stringify(current.rawConfig)) return;
        } catch { /* Let HA handle unexpected data. */ }
        apply.call(panel, ...args);
      };
      const reset = () => {
        window.clearTimeout(timer);
        if (panel._setLovelaceConfig === intercept) Reflect.deleteProperty(panel, '_setLovelaceConfig');
        restore = undefined;
      };
      const timer = window.setTimeout(reset, 5000);
      restore = reset;
      panel._setLovelaceConfig = intercept;
    });
  }, { capture: true, signal });
}
