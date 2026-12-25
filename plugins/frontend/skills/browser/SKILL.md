---
name: browser
description: Verifies browser workflows and screenshots, including Playwright MCP sessions. Use for interactive UI checks, repeated actions or diagnosing a rendering problem.
---

# Verify a browser workflow

Read [Choose a browser](references/browser.md) for session, engine and viewport selection. For a single screenshot, capture the requested view once and inspect the result.

## Check the rendered result

1. Open the affected page or reuse its live state. Automate repeated checks and multi-step interactions with the chosen tool. Check console errors after each navigation and interaction, including clicks, selections and submissions. Investigate errors before declaring success.
2. For layout work, write down the visible criteria before capturing, such as offset rows or a uniform gap. Capture and inspect the rendered state. A DOM snapshot cannot show whether a canvas, WebGL scene or SVG painted correctly.
3. Report pass or fail per criterion. If a criterion fails, investigate before reporting success. Check other relevant widths when the result is unclear. If the image is unusable, such as a blank headless WebGL canvas, report the limitation.
4. For CSS or HTML element changes, use `frontend:pixel-perfect` when available. Before editing, capture a baseline and measure the affected elements. Repeat in the same state after the edit. Report exact values and deltas side by side. Use `frontend:visual-regression-migration` when available for before/after screenshots.

For a layout bug, compare `getBoundingClientRect()`, `getComputedStyle()`, `scrollHeight` and `clientWidth` with expected values. Identify the cause before changing formulas or constants. Visual inspection alone cannot establish exact parity.

## When using Playwright MCP

- Use `playwright:browser_evaluate` for measurements and `playwright:browser_console_messages` or the navigation log for errors.
- Set `filename` on `playwright:browser_take_screenshot` to an allowed output path, for example `tabs-before.png` under the project’s chosen capture directory. Check how the server resolves relative paths. Automated tests keep their configured location, such as `tests/**/screenshots/`.
- In a restricted `run_code` sandbox, wait for the intended page state. If a timed wait is itself required, use `page.waitForTimeout(ms)` where supported instead of assuming a global `setTimeout`.
- Protect Chrome profile directories such as `mcp-chrome-*`. They may contain authentication cookies. Follow [Keep the session intact](references/browser.md#keep-the-session-intact) if launch fails.
