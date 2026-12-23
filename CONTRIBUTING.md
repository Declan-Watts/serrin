# Contributing to Serrin

Use Bun 1.3 or later. Install dependencies with `bun install --frozen-lockfile`, run `bun run check`, then regenerate the demo and card with `bun run build`. Open `docs/index.html` in a browser. Check both a narrow touch layout and a wide desktop layout.

Keep the simulator independent of Home Assistant. Use synthetic entities and original artwork for tests, screenshots and issue reports. Do not include a real floor plan, dashboard export, device history, access token, local address or private screenshot in a contribution.

For a new device, start with the command and state types. Add a simulated response, a validated binding and service mapping, then the controls. Cover unavailable devices, unsupported capabilities and command rejection in tests. Make sure there is a way to use the control with a keyboard.

Include the problem, the change, the checks you ran and any device behaviour you could not verify. Keep generated bundles in sync with the source.

If you publish a fork, update the project links and social preview URLs in the README, homepage and demo to point to your own site.
