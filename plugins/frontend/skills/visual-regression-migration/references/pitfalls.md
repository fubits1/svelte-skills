# Capture and review pitfalls

## Browser and matcher

- The Storybook Vitest addon calls `setViewport` just before the composed story runs, and its 1200×900 fallback overwrites a resize in Vitest's `beforeEach`. Restore the requested dimensions (for example 575x900) at entry to the capture hook, before fonts or layout measurements, and keep that width through height expansion. For stories that branch on width during mount or play, also select the matching viewport preset in the composed story globals and check for story-level overrides, because resizing after play cannot replay those branches. Check the widths in the PNG headers.
- For the native `toMatchScreenshot` matcher, follow the project's visual-regression instructions and check its configuration under `test.browser.expect.toMatchScreenshot`. Keep the exact RGBA union score alongside it, because its tolerances and image-size handling affect verdicts.
- Preserve the reference PNG and report path explicitly, because the default `__screenshots__` directory is gitignored. A first run can write a reference and fail, so inspect which file was read before treating a rerun as evidence.
- Svelte installs pointer listeners from `svelte/events` in a microtask, so a synchronously dispatched pointer event can arrive before the listener. Use the real pointer action and wait for its visible outcome before scoring the state.

## Operating the run

- Run Chromium from a context that can open windows. Chromium started from a sandboxed agent can abort at macOS application registration and open a crash dialog, so such agents only prepare commands and read outputs.
- Cap worker counts and run captures at low priority (`nice`). Measure machine-wide load during a pilot, including the user's applications, before choosing concurrency.
- A build entry that lacks the app's WebSocket upgrade proxy answers 502 on both trees, live-data panels never open, and the pair can still match. Serve each app with the project's production start command.
- Put keys with non-ASCII characters, such as an umlaut in a story name, in a capture run of their own, because one such key can break the whole run.
- A page that sends requests on timers is answered at once by replay, so replay idle detection must wait for the recorded request counts; a fixed quiet window ends before the timer fires.
- Storybook can load the stylesheets in a different order than the app, for example a vendor reset sheet loaded after the global stylesheet. Read the computed style and the winning rule on both builds before calling a heading difference a regression, and fix the cause at the layer that owns the stylesheet order, never by copying global rules into components.
- A hot reload can mix two implementations in one evidence set. Check the [frozen inputs](scripts.md#freeze-the-inputs-and-arm-both-watches) before choosing captures for [supplemental scoring](scripts.md#review-and-repair).
