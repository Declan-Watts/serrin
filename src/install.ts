import type { Viewpoints } from './dashboard/views';
import type { Dashboard } from './dashboard/panels';
import { isFields } from './bridge/config';
import { css, font, mark } from 'serrin-assets';
import { Bridge, messages, openModel, parseConfig, type CardConfig, type Hass } from './bridge';
import { openFamily } from './bridge/family';
import { announce, inFrame, listenForBack, openFrame, type Mounted, type MountInFrame } from './bridge/frame';
import { listenForReconnect } from './bridge/reconnect';
import type { Command } from './types';
import { dashboardSource } from './dashboard/source';
import type { ViewFactory } from './scene';
import { mount } from './ui';

declare global {
  interface Window {
    customCards?: { type: string; name: string; description: string }[];
  }
}

const NOTICE_MS = 6000;
const OPEN_MS = 30_000;
const cardStyle = `
  :host { display: block; }
  .card {
    position: relative; display: flex; flex-direction: column; overflow: hidden;
    height: var(--serrin-height, clamp(420px, calc(100dvh - var(--header-height, 56px) - 16px), 820px));
    border-radius: var(--ha-card-border-radius, 12px);
    background: var(--ha-card-background, var(--card-background-color, #fff));
  }
  :host([panel]) .card { height: var(--serrin-height, calc(100dvh - var(--header-height, 56px))); border-radius: 0; }
  /* HA keeps a fixed toolbar and its padding even in kiosk mode. */
  :host([panel][kiosk]) { position: fixed; inset: 0; z-index: 5; }
  :host([panel][kiosk]) .card { height: 100%; }
  /* Keep the frame at a stable size while it recovers from a lost connection. */
  .notice {
    position: absolute; z-index: 1; top: 12px; left: 50%; transform: translateX(-50%);
    width: max-content; max-width: calc(100% - 24px); box-sizing: border-box;
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 10px 16px; font: 500 14px/1.4 var(--ha-font-family-body, sans-serif);
    background: var(--ha-card-background, var(--card-background-color, #fff));
    color: var(--primary-text-color, #212121); border-radius: 18px;
    box-shadow: 0 3px 16px rgb(17 22 20 / .15); pointer-events: none;
  }
  .notice:has(button:not([hidden])) { top: 50%; transform: translate(-50%, -50%); pointer-events: auto; }
  .notice[hidden] { display: none; }
  .notice button {
    flex: none; min-height: 44px; padding: 0 14px; border-radius: 22px;
    border: 1px solid currentColor; background: transparent; color: inherit; font: inherit; cursor: pointer;
  }
  .view { flex: 1; min-height: 0; }
  .view[inert] { opacity: .55; }
  iframe { display: block; width: 100%; height: 100%; border: 0; }
`;

/** Replaces the demo's relative brand files with the copies inlined in this bundle. */
function inlineAssets(text: string): string {
  return text.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/g, (match, _quote: string, path: string) => {
    if (path.endsWith('brand/dm-sans.woff2')) return `url("${font}")`;
    if (path.endsWith('brand/mark.svg')) return `url("${mark}")`;
    return match;
  });
}

export interface ModelAdapter {
  /** Additional sensors for rendering. These grant no service permissions. */
  readings?(raw: unknown): readonly string[];
  load(hass: Hass, signal: AbortSignal, raw: unknown, config: CardConfig): Promise<unknown>;
  sun?(data: unknown): readonly number[];
  viewpoints?(data: unknown, dashboard: Dashboard): Viewpoints;
  open(data: unknown, dashboard?: Dashboard): ViewFactory;
}

export function installCard(tag: string, adapter?: ModelAdapter): void {
  /** Runs inside the iframe, so `document` and `ArrayBuffer` here are the iframe's own. */
  const mountInFrame: MountInFrame = (initial, send, reset, model, family, dashboard, data) => {
    const host = document.querySelector<HTMLElement>('#app');
    if (!host) throw new Error('Frame host missing');
    const style = document.createElement('style');
    style.textContent = inlineAssets(css);
    document.head.append(style);
    // three.js checks `instanceof ArrayBuffer`, which fails for a buffer made outside the iframe.
    let local: ArrayBuffer | undefined;
    if (model) {
      local = new ArrayBuffer(model.byteLength);
      new Uint8Array(local).set(new Uint8Array(model));
    }
    return mount(host, initial, send, { demo: false, reset, model: local, family, dashboard, factory: adapter?.open(data, dashboard), sun: adapter?.sun?.(data),
      viewpoints: dashboard && adapter?.viewpoints?.(data, dashboard) });
  };

  function defineCard(): void {
    class SerrinCard extends HTMLElement {
      readonly #card = document.createElement('div');
      readonly #notice = document.createElement('div');
      readonly #status = document.createElement('span');
      readonly #retry = document.createElement('button');
      readonly #view = document.createElement('div');
      #config?: CardConfig;
      #raw?: unknown;
      #hass?: Hass;
      #bridge?: Bridge;
      #ui?: Mounted;
      /** Set while running. Aborting it makes every pending step of that run a no-op. */
      #session?: AbortController;
      /** Tells the buttons that the connection dropped or returned, also while none are on screen. */
      #connection?: () => void;
      #failure = '';
      #message = '';
      #timer = 0;
      #recovery = 0;
      #delay = 1500;

      static getStubConfig(): { rooms: never[] } {
        return { rooms: [] };
      }

      constructor() {
        super();
        const style = document.createElement('style');
        style.textContent = cardStyle;
        this.#card.className = 'card';
        this.#view.className = 'view';
        this.#notice.className = 'notice';
        this.#status.setAttribute('role', 'status');
        this.#retry.type = 'button';
        this.#retry.textContent = 'Try again';
        this.#retry.addEventListener('click', () => {
          this.#stop();
          this.#start();
          this.#paint();
        });
        this.#notice.append(this.#status, this.#retry);
        this.#card.append(this.#notice, this.#view);
        this.attachShadow({ mode: 'open' }).append(style, this.#card);
      }

      /** Home Assistant shows whatever this throws on its own error card. */
      setConfig(value: unknown): void {
        const config = parseConfig(value, !!adapter);
        if (adapter?.readings && config.dashboard) config.dashboard.modelReadings = adapter.readings(value);
        this.#stop();
        this.#delay = 1500;
        this.#config = config;
        if (adapter) this.#raw = value;
        if (config.height === undefined) this.#card.style.removeProperty('--serrin-height');
        else this.#card.style.setProperty('--serrin-height', `${config.height}px`);
        this.#start();
        this.#paint();
      }

      set hass(hass: Hass & { kioskMode?: boolean }) {
        this.toggleAttribute('kiosk', hass.kioskMode === true);
        const back = this.#hass?.connected === false && hass.connected !== false;
        const turned = (this.#hass?.connected === false) !== (hass.connected === false);
        this.#hass = hass;
        if (turned) this.#connection?.();
        if (adapter && back && this.#failure) this.#stop();
        if (this.#bridge?.setHass(hass)) this.#ui?.update(this.#bridge.state);
        this.#start();
        this.#paint();
      }

      set layout(layout: string | undefined) {
        this.toggleAttribute('panel', layout === 'panel');
      }

      getCardSize(): number {
        return Math.ceil((this.#config?.height ?? 700) / 50);
      }

      getGridOptions(): { columns: 'full'; min_columns: number } {
        return { columns: 'full', min_columns: 6 };
      }

      connectedCallback(): void {
        this.#start();
        this.#paint();
      }

      /** Also runs when Home Assistant moves the card, which reloads any iframe. */
      disconnectedCallback(): void {
        this.#stop();
      }

      #start(): void {
        if (adapter && this.#hass?.connected === false) return;
        if (this.#failure || this.#session || !this.#config || !this.#hass || !this.isConnected) return;
        const session = new AbortController();
        const bridge: Bridge = new Bridge(this.#config, this.#hass, () => this.#ui?.update(bridge.state));
        this.#session = session;
        this.#bridge = bridge;
        void this.#open(this.#config, bridge, session.signal);
      }

      async #open(config: CardConfig, bridge: Bridge, signal: AbortSignal): Promise<void> {
        const timeout = window.setTimeout(() => this.#fail(messages.timeout), OPEN_MS);
        const clear = () => window.clearTimeout(timeout);
        signal.addEventListener('abort', clear, { once: true });
        try {
          const [mountUi, model, data] = await Promise.all([
            openFrame(this.#view, import.meta.url),
            adapter ? undefined : openModel(config, window.location.origin, signal),
            adapter?.load(this.#hass!, signal, this.#raw, config),
          ]);
          if (signal.aborted) return;
          const dashboard = config.dashboard && {
            config: config.dashboard,
            source: dashboardSource(config.dashboard, () => this.#hass, signal, message => this.#notify(message),
              config.rooms.map(room => room.id), run => { this.#connection = run; }),
            assist: async () => {
              if (signal.aborted || !config.dashboard?.assist || !bridge.connected) return;
              const engine = config.dashboard.assistEngine;
              try {
                const action: Record<string, unknown> = { action: 'assist' };
                if (engine) {
                  const list = await this.#hass?.callWS?.({ type: 'assist_pipeline/pipeline/list' });
                  const found = isFields(list) && Array.isArray(list.pipelines) &&
                    list.pipelines.find((item: unknown) => isFields(item) && item.conversation_engine === engine);
                  if (!isFields(found) || typeof found.id !== 'string') throw new Error();
                  action.pipeline_id = found.id;
                  action.start_listening = true;
                }
                if (!signal.aborted && bridge.connected)
                  this.dispatchEvent(new CustomEvent('hass-action', { bubbles: true, composed: true,
                    detail: { action: 'tap', config: { tap_action: action } } }));
              } catch { if (!signal.aborted) this.#notify('Assist is unavailable.'); }
            },
          };
          this.#ui = mountUi(
            bridge.state,
            (command) => void this.#send(bridge, command, signal),
            () => this.#ui?.update(bridge.state),
            model,
            openFamily(config.family, () => this.#hass, signal, () => this.#notify('Couldn’t save a change in Family.')),
            dashboard, data,
          );
          if (this.hasAttribute('panel')) listenForReconnect(this, signal);
          listenForBack(this.#view, signal, () => this.#ui?.back() ?? false);
          this.#delay = 1500;
        } catch (error) {
          if (signal.aborted) return;
          this.#fail(error instanceof Error ? error.message : '');
        } finally {
          clear();
          signal.removeEventListener('abort', clear);
        }
      }

      #fail(reason: string): void {
        this.#stop();
        this.#failure = reason === messages.model || reason === messages.config || reason === messages.timeout
          ? reason : messages.open;
        // An always-on panel can start before its model provider is ready after a reboot.
        if (adapter && this.isConnected) {
          this.#recovery = window.setTimeout(() => {
            this.#stop();
            this.#start();
            this.#paint();
          }, this.#delay);
          this.#delay = Math.min(15000, this.#delay * 2);
        }
        this.#paint();
      }

      async #send(bridge: Bridge, command: Command, signal: AbortSignal): Promise<void> {
        if (signal.aborted) return;
        const outcome = await bridge.send(command);
        if (signal.aborted || outcome === 'sent') return;
        // Put back a control that moved for a command that was never sent.
        this.#ui?.update(bridge.state);
        if (outcome !== 'waiting' || bridge.connected) this.#notify(messages[outcome]);
      }

      #notify(message: string): void {
        this.#message = message;
        window.clearTimeout(this.#timer);
        this.#timer = window.setTimeout(() => {
          this.#message = '';
          this.#paint();
        }, NOTICE_MS);
        this.#paint();
      }

      #stop(): void {
        window.clearTimeout(this.#recovery);
        this.#session?.abort();
        this.#bridge?.dispose();
        window.clearTimeout(this.#timer);
        try {
          this.#ui?.destroy();
        } finally {
          this.#session = undefined;
          this.#connection = undefined;
          this.#bridge = undefined;
          this.#ui = undefined;
          this.#failure = '';
          this.#message = '';
          this.#view.replaceChildren();
        }
      }

      #paint(): void {
        const waiting = !this.#hass || this.#hass.connected === false ? messages.waiting : '';
        this.#view.inert = Boolean(waiting);
        const text = waiting || this.#failure || this.#message;
        this.#notice.hidden = !text;
        this.#retry.hidden = !this.#failure || Boolean(waiting);
        if (this.#status.textContent !== text) this.#status.textContent = text;
      }
    }

    customElements.define(tag, SerrinCard);
    window.customCards = [
      ...(window.customCards ?? []),
      { type: tag, name: 'Serrin', description: 'An interactive 3D control panel for Home Assistant.' },
    ];
  }

  if (inFrame()) announce(mountInFrame);
  else if (!customElements.get(tag)) defineCard();
}
