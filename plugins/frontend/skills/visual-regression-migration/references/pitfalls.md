# Capture and review pitfalls

## Browser and matcher

- Check whether the installed Storybook Vitest addon calls `setViewport` just before the composed story runs, and whether its fallback (for example 1200×900) overwrites a resize in Vitest's `beforeEach`. Restore the requested dimensions (for example 575x900) at entry to the capture hook, before fonts or layout measurements, and keep that width through height expansion. For stories that branch on width during mount or play, also select the matching viewport preset in the composed story globals and check for story-level overrides, because resizing after play cannot replay those branches. Check the widths in the PNG headers.
- For the native `toMatchScreenshot` matcher, follow the project's visual-regression instructions and check its configuration under `test.browser.expect.toMatchScreenshot`. Keep the exact RGBA union score alongside it, because its tolerances and image-size handling affect verdicts.
- Preserve the reference PNG and report path explicitly, because the default `__screenshots__` directory may be gitignored. A first run can write a reference and fail, so inspect which file was read before treating a rerun as evidence.
- Svelte installs pointer listeners from `svelte/events` in a microtask, so a synchronously dispatched pointer event can arrive before the listener. Use the real pointer action and wait for its visible outcome before scoring the state.

## Reproduce the same frame

1. Pin browser build, OS fonts, device scale, zoom, viewport height, locale, time zone, clock, theme and motion preference. Restore focus, hover, scroll and selection. Check loaded font faces and decoded images before measuring. Compare CSS bounds and PNG dimensions separately.
2. Wait for the intended visible state after mount and play. Let finite transitions finish before pinning scroll sizes. Recheck bounds and a repeat image on the same build. A blanket 1ms duration can change event order or skip a state.
3. For loops, choose a shared phase. CSS controls miss SVG SMIL (pause and seek with `pauseAnimations()` and `setCurrentTime()`), scripted players such as Lottie and animated GIFs. Seek the player or use a verified frame from the same asset. Record substitutions. If motion itself changed, compare the affected phases with motion enabled.
4. Save the original viewport before expanding scroll regions. Check sticky headers, menus, backdrops, portals and the last row in separate views. Compare each view. A mask over the changed feature leaves it unchecked.

## Verify the data

1. Install mocks before navigation. Match method, route, query, relevant body and identity. Exercise empty, loaded and failed states separately when affected. Check the visible record after the final response. Two matching loaders or login pages prove nothing about the requested content.
2. Check request counts and order, including debounce, retries, cancellation and repeated keys. Preserve meaningful response delays. A missing recording must fail the case without falling through to live data. Investigate unexpected traffic and compare response bodies before allowing exceptions.
3. Compare fixture hashes and decoded payloads. A shared translation response can invalidate many stories at once. Isolate that dependency and refresh both sides together when authorized. Preserve the earlier evidence.

## Operating the run

- Check browser launch permissions in the pilot. If macOS registration aborts in a sandbox, retain the launch error and use an authorized test environment. Report which captures remain missing.
- Cap worker counts and use low priority (`nice`) when supported. Measure machine-wide load during a pilot, including the user's applications, before choosing concurrency.
- App replay verifies HTTP fixtures only. WebSockets stay live. Isolate or mock socket traffic before opening the app. Use the project’s production start command and check the upgrade proxy on both trees. Matching 502s can hide missing live-data panels.
- Test non-ASCII names in the pilot when present. If the driver rejects a key, isolate it and retain the original ID and error in the schedule.
- A page that sends requests on timers is answered at once by replay, so replay idle detection must wait for the recorded request counts; a fixed quiet window ends before the timer fires.
- Storybook can load the stylesheets in a different order than the app, for example a vendor reset sheet loaded after the global stylesheet. Read the computed style and the winning rule on both builds before calling a heading difference a regression, and fix the cause at the layer that owns the stylesheet order, never by copying global rules into components.
- A hot reload can mix two implementations in one evidence set. Check the [frozen inputs](scripts.md#freeze-the-inputs-and-arm-both-watches) before choosing captures for [supplemental scoring](scripts.md#review-and-repair).
