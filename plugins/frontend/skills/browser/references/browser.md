# Choose a browser

Respect project restrictions and explicit browser requests. Inspect supplied images directly. Keep an authorized IDE or harness tab when switching would lose state or repeat an action such as checkout. Keep automated tests on the configured engine.

For Safari-specific bugs use native [Safari MCP](https://webkit.org/blog/18136/introducing-the-safari-mcp-server-for-web-developers/). Label WebKit-only evidence.

## Interactive checks

1. Prefer [Polypane](https://polypane.app/docs/automation/). Call `get_state` first. Reuse matching panes or open a separate tab for reproducible views. Choose widths from the request and affected breakpoints.
2. Check state and geometry across phone, tablet and desktop in one `evaluate` with `pane: "all"`. Report per pane. Use an overview for inspection, one target for a single capture and original images per width for pixel comparisons.
3. If unavailable, try [CUAWright](https://github.com/microsoft/CUAWright) (formerly Webwright, `cuawright-web` skill), then [Playwright](https://playwright.dev/) or a capable built-in browser. Layout diagnosis needs bounds and computed styles. Report missing evidence.

## Keep the session intact

Save debug captures in an allowed local output directory. Keep automated test paths. For a busy profile, reuse an authorized session or isolate a new one. Never kill the user’s browser or delete its data.
