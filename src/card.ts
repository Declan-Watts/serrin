import { css, font, mark } from 'serrin-assets';
import { Bridge, messages, openModel, parseConfig, type CardConfig, type Hass } from './bridge';
import { openFamily } from './bridge/family';
import { announce, inFrame, openFrame, type Mounted, type MountInFrame } from './bridge/frame';
import type { Command } from './types';
import { mount } from './ui';

declare global {
  interface Window {
    customCards?: { type: string; name: string; description: string }[];
  }
}

const NOTICE_MS = 6000;
const cardStyle = `
  :host { display: block; }
  .card {
    display: flex; flex-direction: column; overflow: hidden;
    height: var(--serrin-height, clamp(420px, calc(100dvh - var(--header-height, 56px) - 16px), 820px));
    border-radius: var(--ha-card-border-radius, 12px);
    background: var(--ha-card-background, var(--card-background-color, #fff));
  }
  :host([panel]) .card { height: var(--serrin-height, calc(100dvh - var(--header-height, 56px))); border-radius: 0; }
  .notice {
    flex: none; padding: 10px 16px; font: 500 14px/1.4 var(--ha-font-family-body, sans-serif);
    color: var(--primary-text-color, #212121); border-bottom: 1px solid var(--divider-color, #ddd);
  }
  .notice:empty { display: none; }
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

/** Runs inside the iframe, so `document` and `ArrayBuffer` here are the iframe's own. */
const mountInFrame: MountInFrame = (initial, send, reset, model, family) => {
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
  return mount(host, initial, send, { demo: false, reset, model: local, family });
};

function defineCard(): void {
  class SerrinCard extends HTMLElement {
    readonly #card = document.createElement('div');
    readonly #notice = document.createElement('div');
    readonly #view = document.createElement('div');
    #config?: CardConfig;
    #hass?: Hass;
    #bridge?: Bridge;
    #ui?: Mounted;
    /** Set while running. Aborting it makes every pending step of that run a no-op. */
    #session?: AbortController;
    #failure = '';
    #message = '';
    #timer = 0;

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
      this.#notice.setAttribute('role', 'status');
      this.#card.append(this.#notice, this.#view);
      this.attachShadow({ mode: 'open' }).append(style, this.#card);
    }

    /** Home Assistant shows whatever this throws on its own error card. */
    setConfig(value: unknown): void {
      const config = parseConfig(value);
      this.#stop();
      this.#config = config;
      if (config.height === undefined) this.#card.style.removeProperty('--serrin-height');
      else this.#card.style.setProperty('--serrin-height', `${config.height}px`);
      this.#start();
    }

    set hass(hass: Hass) {
      this.#hass = hass;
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
      if (this.#session || !this.#config || !this.#hass || !this.isConnected) return;
      const session = new AbortController();
      const bridge: Bridge = new Bridge(this.#config, this.#hass, () => this.#ui?.update(bridge.state));
      this.#session = session;
      this.#bridge = bridge;
      void this.#open(this.#config, bridge, session.signal);
    }

    async #open(config: CardConfig, bridge: Bridge, signal: AbortSignal): Promise<void> {
      try {
        const [mountUi, model] = await Promise.all([
          openFrame(this.#view, import.meta.url),
          openModel(config, window.location.origin, signal),
        ]);
        if (signal.aborted) return;
        this.#ui = mountUi(
          bridge.state,
          (command) => void this.#send(bridge, command, signal),
          () => this.#ui?.update(bridge.state),
          model,
          openFamily(config.family, () => this.#hass, signal, () => this.#notify('Couldn’t save a change in Family.')),
        );
      } catch (error) {
        if (signal.aborted) return;
        this.#view.replaceChildren();
        this.#failure = error instanceof Error && error.message === messages.model ? messages.model : messages.config;
        this.#paint();
      }
    }

    async #send(bridge: Bridge, command: Command, signal: AbortSignal): Promise<void> {
      if (signal.aborted) return;
      const outcome = await bridge.send(command);
      if (signal.aborted || outcome === 'sent') return;
      // Put back a control that moved for a command that was never sent.
      this.#ui?.update(bridge.state);
      this.#notify(messages[outcome]);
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
      this.#session?.abort();
      this.#bridge?.dispose();
      window.clearTimeout(this.#timer);
      try {
        this.#ui?.destroy();
      } finally {
        this.#session = undefined;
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
      const text = this.#failure || waiting || this.#message;
      if (this.#notice.textContent !== text) this.#notice.textContent = text;
    }
  }

  customElements.define('serrin-card', SerrinCard);
  window.customCards = [
    ...(window.customCards ?? []),
    { type: 'serrin-card', name: 'Serrin', description: 'An interactive 3D control panel for Home Assistant.' },
  ];
}

if (inFrame()) announce(mountInFrame);
else if (!customElements.get('serrin-card')) defineCard();
