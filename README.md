[![Serrin. Your home is the remote. Open source for Home Assistant.](docs/images/social.png)](https://declan-watts.github.io/serrin/)

# Serrin

Tap the kitchen to turn on the lights. Hold to dim them. Serrin turns a 3D model of your home into a control panel for [Home Assistant](https://www.home-assistant.io/).

**[Try the live demo](https://declan-watts.github.io/serrin/demo/) · [Watch the film](https://declan-watts.github.io/serrin/film/serrin.mp4) · [Setup guide](https://declan-watts.github.io/serrin/guide.html) · [Download the card](https://github.com/Declan-Watts/serrin/releases/latest/download/serrin-card.js) · [Brand kit](https://declan-watts.github.io/serrin/brand/)**

## Try it in a minute

Open the [live demo](https://declan-watts.github.io/serrin/demo/) to try Serrin without installing anything. To run it offline, download and extract the [latest release](https://github.com/Declan-Watts/serrin/releases/latest), then open [docs/index.html](docs/index.html) in a browser. Choose **Try the demo** or open [docs/demo/index.html](docs/demo/index.html) directly. Everything needed to try it is included.

1. Tap a room or its label. Hold it to adjust brightness. With a keyboard, open **Rooms** and use the sliders.
2. Choose **Night**, then **Movie night**. Watch the blinds close, the TV switch on and the living room dim.
3. Open **Climate** and switch from **Heat** to **Cool**. Drag the dial or use the arrow keys to set a temperature. Cycle through the fan speeds and check **Energy** to see how much power the home is using.
4. Open **Family** from the calendar icon. Find the picnic, check off the blanket in **To-do**, add strawberries to **Shopping** and see who feeds the cat in **Chores**.
5. Drag to orbit, pinch or scroll to zoom, or choose **Floor plan** for a view from above. **Reset demo** restores the starting state.

The demo uses a fictional five-room home, simulated devices and an illustrative power calculation. It does not request credentials, discover devices, contact Home Assistant or store your changes. Media playback is simulated in the demo.

![Serrin dashboard with room labels, dimmers and scene shortcuts](docs/images/dashboard.webp)

## Install in Home Assistant

Use a current browser with WebGL 2 for the 3D view. A simpler floor plan is available when 3D is unavailable.

1. Copy [serrin-card.js](https://github.com/Declan-Watts/serrin/releases/latest/download/serrin-card.js) to the `www` folder in your Home Assistant configuration directory. If you created that folder, restart Home Assistant.
2. Enable Advanced mode in your profile. Under **Settings → Dashboards**, open the three-dot menu, choose **Resources** and add `/local/serrin-card.js?v=0.1.0` as a **JavaScript module**. Reload the dashboard.
3. Add a **Manual** card. Replace the example light below with one of your own entity IDs.

```yaml
type: custom:serrin-card
rooms:
  - id: living
    name: Living room
    light: light.example_living
```

The built-in room IDs are `living`, `kitchen`, `bedroom`, `studio` and `bath`. You can start with any subset. A light group lets you control a whole room. The [complete example](docs/example.yaml) includes optional bindings for a thermostat, speakers, TV, blinds, vacuum, front door lock, solar and home power sensors.

The card uses the signed-in dashboard session and operates real devices. Keep only the bindings you want. A scene sends separate commands to the available devices, so it can partially complete. No scene operates the lock. See [security and privacy](SECURITY.md) before using a shared tablet.

## Family calendar and lists

Add any of the [optional family bindings](https://declan-watts.github.io/serrin/guide.html#family) to show a shared calendar or separate to-do, shopping and chore lists. The card only requests the sources you name. Choose ones everyone using the dashboard can see. Changes go to Home Assistant when the source supports them. For a chore, put a name at the end of its title, like `Feed the cat @Sam`, to show who’s responsible.

## Use your own model

Give each floor a unique object name, such as `living_floor`. Export a self-contained GLB 2.0 with embedded textures and uncompressed geometry.

Open [the setup tool](https://declan-watts.github.io/serrin/guide.html#model) locally. Select your GLB, pick each floor, enter a room name and light entity ID, and save the resulting YAML. Paste it into the Manual card. To practise, use [this two-room model](docs/two-rooms.glb).

The tool accepts models up to 2 MiB and embeds the file in the dashboard as `modelData`. The file stays on your machine until you install the card. Anyone with access to the configuration or its backups can recover the model. **Never put a private floor plan in the public repository or Home Assistant’s `www` directory.** Files served under `/local/` are readable without signing in.

## Develop

Use Bun 1.3 or later. Run these commands from the project root.

```sh
bun install --frozen-lockfile
bun run check
bun run build
```

The build writes a standalone demo, the setup tool, a two-room sample and a single JavaScript module for Home Assistant. The site uses relative URLs so the entire `docs/` directory can be served at a subpath, including on GitHub Pages. The source download omits its own ZIP and checksum list. Run `python3 tools/package.py` after building to regenerate the downloads before hosting.

| Directory | Contents |
| --- | --- |
| [src/scene](src/scene) | Procedural home, room picking, GLB loader and floor plan |
| [src/ui](src/ui) | Lighting, scenes, devices, climate, energy, media and Family controls |
| [src/bridge](src/bridge) | Configuration, state mapping, command validation and model checks |
| [src/simulator.ts](src/simulator.ts) | In-memory sample data and power estimates |
| [assets](assets) | Precomputed lighting for the fictional model. Changing the geometry switches back to the runtime light baker. |
| [docs](docs) | Static site, demo, guide, brand assets and captioned films |

See [Contributing](CONTRIBUTING.md) for the development workflow. Serrin is an independent community project.

## Launch films

The [48-second film](https://declan-watts.github.io/serrin/film/serrin.mp4) and [21-second vertical cut](https://declan-watts.github.io/serrin/film/serrin-vertical.mp4) show the fictional model and recordings of the demo. The narration and instrumental music were generated for Serrin with OpenAI Sound. Both films include English captions. The [editable film project](https://github.com/Declan-Watts/serrin/releases/download/v0.1.0/Serrin-film-project.zip) includes the camera views, demo captures, audio and rendering instructions.

## Licence

Serrin is licensed under [Apache 2.0](LICENSE). The bundled font, icons and libraries retain their original [licences](THIRD_PARTY.md).
