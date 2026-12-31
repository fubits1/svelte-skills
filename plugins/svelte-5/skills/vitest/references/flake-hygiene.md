# Browser test flake hygiene

## Contents

- [Partial reruns](#partial-reruns)
- [Test-server port](#test-server-port)
- [Mid-run dependency optimization](#mid-run-dependency-optimization)
- [Startup dependency re-optimization](#startup-dependency-re-optimization)
- [Test-craft patterns that remove flakes](#test-craft-patterns-that-remove-flakes)
- [Passes locally, fails on a slow CI runner](#passes-locally-fails-on-a-slow-ci-runner)

## Before a green claim

Browser/`msw`/storybook suites are flaky on a single run. Before any "green" claim:

1. `lsof -ti :<test-server-port>`: kill a holder left over from an earlier run of this suite, never another project's live run ([which port](#test-server-port))
2. `rm -rf node_modules/.vite node_modules/.cache/storybook`
3. Run the test ONCE: capture setup time + counts
4. Run AGAIN: counts must match within ±0 tests, setup time within ±30%
5. Run a THIRD time: same

If any of (3)(4)(5) diverge: the suite is flaky. Investigate the flake itself (missing `optimizeDeps.entries`, race in async teardowns, `msw` handler order or a missing `worker.resetHandlers()` in `afterEach`: `svelte-5:msw`) BEFORE claiming any fix works.

A single passing run on this kind of suite tells you nothing about whether your fix worked. It tells you only that ONE possible execution order happened to pass.

## Partial reruns

- Fix loop: `vitest run --last-failed` reruns the failures, `vitest run --since-last-run` (experimental) the tests whose files changed; both need `cache`, and neither run is one of the three ([docs](https://vitest.dev/guide/recipes/affected-tests))
- `--since-last-run` never narrows a browser project and misses new `.env`/`__mocks__` files; `vitest --clearCache` resets both records

## Test-server port

- Ports come from the top-level `api` option, not `browser.api`: `23315` and up, no stable project-to-port mapping; a taken port shifts to the next, `api.strictPort` exits instead ([docs](https://vitest.dev/config/api))
- For `Failed to run the test <file path>.`, inspect the error’s `cause`.

## Mid-run dependency optimization

Symptoms: any of the lines below, usually followed by `Vitest failed to find the current suite`, failed dynamic imports, or Svelte errors such as `effect_orphan` in third-party components:

- `dependency optimized: …` or `dependencies optimized: …`, then `optimized dependencies changed. reloading`
- in earlier Vite releases: `✨ new dependencies optimized: …`, then `✨ optimized dependencies changed. reloading`
- Vitest's `Vite unexpectedly reloaded a test`

Vite discovered a dependency after the run started, re-optimized, and reloaded modules under running tests.

1. If the output shows `Failed to run dependency scan. Skipping dependency pre-bundling.`, Vite skipped the scan; dependencies outside `optimizeDeps.include` may then be found while tests run. Read the error printed with it and fix its cause; when it points into a dependency, report it to that package
2. Apply the `optimizeDeps` settings below

Settings:

- Add the late import to the affected project's `optimizeDeps.include`. Only if Vite misses entry points, add `.storybook/preview.ts` and project-relative globs to `optimizeDeps.entries`. Keep `../src/**/*.stories.svelte` in `.storybook/main.ts` and use `src/**/*.stories.svelte` in Vite.
- `optimizeDeps.include`: add each dependency named in the `dependency optimized:` or `dependencies optimized:` line (earlier Vite releases: the `✨ new dependencies optimized:` line), copied verbatim from your own imports
- msw entry points in `optimizeDeps.include`: once the list names one, name every one your code imports, or narrow frames with `frame.protocol` instead of `instanceof`: `msw/browser` without `msw/experimental` loads two copies of msw's classes (`svelte-5:msw`)

## Startup dependency re-optimization

`Re-optimizing dependencies because vite config has changed` at startup, on a run that keeps the deps cache (`node_modules/.vite`, or `node_modules/.cache/storybook` for the storybook project), with no config file edited since the run that wrote that cache, means a hashed config value changes between runs. Compare `optimizeDeps.include` and `exclude` between runs and, on Vite 7 and 8, the rest of the hashed config (Vite plugin names, `resolve`, `root`, `assetsInclude`, `NODE_ENV` or `mode`, and the pre-bundler options with their plugin names: `optimizeDeps.esbuildOptions` on Vite 7, `optimizeDeps.rolldownOptions` on Vite 8; `entries` is not hashed). A list built at config time, e.g. by scanning source files, can change; Vite sorts `include` before hashing it, so the order alone does not trigger the re-optimization. Which other fields Vite 6.4 hashes is not covered here. A command that shows which value changed, and making a changing field stable, are not covered here.

## Test-craft patterns that remove flakes

- **Negative assertions need a settle window and a positive precondition.** `expect(spy).not.toHaveBeenCalled()` right after an action passes because it looked too early. First prove the action happened (a request fired, a value rendered), then wait for the window in which the wrong behavior would show, then assert its absence
- **Non-vacuous precondition (canary).** Before asserting on text that comes from a loaded resource (translations, fixtures), assert the resource loaded: e.g. `expect(t('save'), 'translations not loaded').not.toBe('save')`. Otherwise an unloaded bundle turns every later assertion into a comparison of two raw keys
- **Wait for an observable result, not an internal step.** A request handler that records the body runs before the response arrives. Wait for what the user sees after the save completes (a success message, the updated value), not for "the handler saw the body"
- **Assert that the new view mounted, not that the old one left.** On a loaded CI runner out-transitions can run far longer than locally; `not.toBeInTheDocument()` on the old view times out while the new view is already there
- **Pin a known defect with `it.fails`.** The test documents the bug, stays green while the bug exists, and turns red when someone fixes it
- **"Fails in the full run, passes alone" means shared module state.** A module-level value seeded by an un-awaited async call at import time (an auth token, a config fetch) is won by whichever test or story renders first, so the failing test moves between runs. Run the single file, then the full suite, and look for module-level async initialization. If there is none, an open request, a timer or the pointer of the previous test may be the cause: see the table in [Passes locally, fails on a slow CI runner](#passes-locally-fails-on-a-slow-ci-runner)
- **Sharding is file-granular.** It spreads files across machines; it does not help when failures concentrate in one file

## Passes locally, fails on a slow CI runner

Three equal runs on a fast machine do not show these failures. Slow one thing down at a time and run the whole suite, because the next weak test is in a file nobody changed. Do this before raising `maxWorkers` or running browser files in parallel:

| Condition | How to imitate it |
| --- | --- |
| Slow click | `click({ delay: 250 })` holds the button between press and release. Slow every second click, then the others: a slow first click can hide the movement it starts |
| Slow typing | type key by key with a pause longer than the debounce, with a higher `testTimeout` for long texts |
| Late answer | hold the response in the msw handler, once before it records the request and once after |
| Slow hover | pause before each hover |
| Slow processor | `Emulation.setCPUThrottlingRate` through `cdp()` from `vitest/browser` |

| Cause | Fix |
| --- | --- |
| The click target moves between press and release, so the browser sends no click. The actionability check passed before the movement started | wait for the state that marks the end of the opening, then click. If a delayed scroll follows and the click is only setup, dispatch the event on the element |
| A fixed pause is too short, or wastes time | poll for the expected state; use fake timers for a known delay |
| Typing is slower than the debounce, so requests for parts of the text go out | expect the full text among the requests; prove the debounce itself with fake timers |
| A dropdown shows a placeholder row until its options arrive | poll for the option by its text, in the shared helper |
| A story or test takes a button when it is visible, but it is still disabled | wait for `toBeEnabled()` too |
| A pending debounce or an open request of one test reaches the next | after each test wait until no request is open, including requests that follow from an answer. That wait does not see a pending debounce, so cancel it |
| The cleanup changes a store while the page is still mounted, and the page sends a request | `cleanup()` first, then restore the store. Run the test alone: it has to pass without its neighbours |
| The pointer rests where the last test left it and opens a tooltip over the next target | move it out of the page before each test, in a `setupFiles` entry |
| Playwright scrolls the page sideways to a panel that has not slid in yet, and the page stays there | keep the page from scrolling sideways with a stylesheet in the shared setup, so the click waits for the panel |
| A test types into an autocomplete before the request it sends on mount is answered | wait for that answer, then type |
| A timer of one story changes the next | end the story only when its delayed work is done |
| msw reports the load of an iframe only after the test has ended, and the next test counts it | wait at the end of the test until the frame shows its address |
| An animation library advances a limited time per drawn frame, so the animation outlasts its duration | poll for the end state with a longer timeout |
| The page changes a value again after a debounce | assert the change with a spy, not the value at one moment |
| A test for a late event passes because the event came too late to matter | finish everything slow before the part under test |
| A test needs most of its `testTimeout` on a good runner | find such tests in the JUnit reports of passing runs: above half of `testTimeout`. Ask whether a node test can prove the same. Raise the limit last, with `vi.setConfig` in that file only |

Find the cause before changing the test:

1. Repeat the unchanged file on 2 cores until it fails, and record positions, scroll offsets and running animations during the failing step
2. Delay only the step you suspect. The test has to fail with the message from CI
3. Fix the cause in the shared setup when other tests can meet it too

Before removing a pause, read the component for requests and timers that start late: the pause may protect the next test.

On a Mac let the GPU render WebGL. Software rendering loads every core, whatever `--maxWorkers` says.

If a test fails only with late answers, check whether a user on a slow connection hits the same fault. If so, fix the component and keep the test strict.

Prove each fix:

1. The unchanged test fails under the condition with the message from CI
2. Run the changed test, then the full browser suite, with the same slowdown that reproduced the failure. For example, keep the same delay between keystrokes in both runs. Both must pass
3. Break the behavior in the component on purpose: the changed test fails. Restore the component
4. Check that the run counted tests; `0 passed, 0 failed` proves nothing
