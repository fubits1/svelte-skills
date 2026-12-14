---
name: vitest
description: Configures Vitest 5 test.projects and browser mode with playwright(). Use for vitest.config and vite.config separation, @vitest/* upgrades, Node isolation, flaky Storybook runs or optimizeDeps reloads.
compatibility: Written for Vitest 5 (Node 22.12+, 24 or 26+; Vite ^6.4.0 || ^7.0.0 || ^8.0.0; factory browser provider, test.projects)
---

# Vitest

## Config

- **Docs:** if unsure about an API, fetch `https://vitest.dev/llms.txt`. Do not guess
- Use `vitest.config.{ts,mts,js,mjs}` for `test` and `test.projects`. Vite-only test configuration merges poorly with multiple projects and Storybook. If no Vitest config exists, **ask before adding projects or Storybook** whether to create one and move any `test` block out of Vite.
- Inline projects inherit root `plugins`, `resolve`, `optimizeDeps` and `setupFiles` unless `extends: false`. **NEVER repeat inherited plugins.** Duplicate `svelte()` compiles components twice. See [inheritance, sharedViteServer and tags](references/config-projects.md).
- Upgrade: bump all **`@vitest/*`** together. Vitest 4 to 5 breaking changes, post-upgrade cleanup, and 5.0 to 5.1 changes: [references/vitest-5-upgrade.md](references/vitest-5-upgrade.md)
- **`browser.provider`:** `import { playwright } from '@vitest/browser-playwright'` to `provider: playwright()` (factory, not a string). Use `import { page } from 'vitest/browser'`: not `@vitest/browser/context`
- **`rune_outside_svelte`** in browser mode can appear as `ReferenceError: $state is not defined` before a component, `vitest-browser-svelte` or `svelte` import such as `tick` loads the client runtime. Use `.svelte` or the `.svelte.` infix (`foo.svelte.ts`, `foo.svelte.test.ts`). Update imports and check project include/exclude globs. On Vite 8, report dependency files with runes missing the required `.svelte.js` or `.svelte.ts` suffix. The filename controls compilation. `optimizeDeps.exclude` cannot fix it, regardless of prebundling (Rolldown on Vite 8, previously esbuild). See `svelte-5:testing-svelte` troubleshooting.
- **`optimizeDeps.include`:** deps that trigger mid-test optimization (e.g. `minisearch`) to reduce flakes; once you list one msw entry point, list every one you import, or narrow frames with `frame.protocol` (`svelte-5:msw`). Symptoms, fixes and `optimizeDeps.entries`: [references/flake-hygiene.md](references/flake-hygiene.md)
- For Storybook 11, scope `storybookTest()` and browser `playwright()` to the story project in `vitest.config.ts`. Preview annotations load automatically. Include only real extra setup files. See `svelte-5:storybook-vitest` and [manual setup](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#manual-setup-advanced).
- **Reports and coverage:** file-reporter paths go in `test.outputFile` (reporter options beat the CLI; the HTML reporter takes `outputDir`); coverage thresholds take flat metric keys, a Jest-style `global` key enforces nothing: [references/config-projects.md](references/config-projects.md)

## Writing tests

- **Assertions: value, not presence.** Presence-only assertions (`toBeInTheDocument` on a role-only or loose locator, `not.toBe('')`, `toHaveBeenCalled`) ship regressions; `toBeInTheDocument` on an exact-text locator checks a value. Every interaction test must compute an expected value from the action and assert equality. See [references/assertions.md](references/assertions.md) for the pattern, callback-payload rules, and how to tell a harness failure from a behavior failure
- **`toHaveTextContent` is exact (Vitest 5):** full-string equality, no `RegExp`. `toHaveTextContent('Error')` fails on `Error!`. Partial or regex matches use **`toMatchTextContent`**, a weaker check: prefer the exact computed string when you can build it. In a Storybook `play` function, `expect` from `storybook/test` has jest-dom's `toHaveTextContent`, which matches substrings and `RegExp`: `svelte-5:storybook-vitest`
- **Locators match text exactly (Vitest 5):** `page.getByText('Hello')` does not find `Hello, World`. Use the full text, a `RegExp`, or `{ exact: false }`: [references/browser-mode.md](references/browser-mode.md)
- **Queries: accessible first, every escape hatch commented.** Use `page.getByRole(...)`, `getByLabelText`, `getByText`, `getByPlaceholder`, `getByTitle`, `getByAltText` first. They mirror how screen readers find elements and fail when a11y regresses. `data-testid` is an a11y smell ([tkdodo, 2025](https://tkdodo.eu/blog/test-ids-are-an-a11y-smell)): a testid means the element has no accessible name, role, or text for users of AT either. Fix the a11y hole, not the test. Reach for `data-testid`, a raw `querySelector`, or a test-id output div in a fixture only as a last resort: charting canvases, decorative content, third-party widgets without roles, an overlay that intercepts clicks on the real control, legacy markup you cannot change. Each use gets a one-line comment explaining why no accessible selector worked
- **`vitest-browser-svelte` v3:** `render` is async-only (`await render(...)`); usage in `svelte-5:testing-svelte`. The main entry cleans up in `beforeEach`; `/pure` never cleans up. Don't use `it.concurrent` for browser component tests: `expect.element` breaks there: [references/browser-mode.md](references/browser-mode.md)
- **Viewport:** the default is 414x896; call `page.viewport(width, height)` from `vitest/browser` for desktop layouts
- **Mocking:** `vi.mock` / `vi.hoisted` at the top level only; reference module-level fakes in a factory via `vi.hoisted` or a top-level `await import()`; mock SvelteKit's `$app/*` in browser tests; import-map mocking errors and fake timers: [references/mocking.md](references/mocking.md)
- **Waiting:** `await expect.element(locator)` for locators, `expect.poll(() => value)` or `vi.waitFor` for spies and other state ([references/browser-mode.md](references/browser-mode.md)). Negative assertions need a positive precondition and a settle window ([references/flake-hygiene.md](references/flake-hygiene.md))
- **Visual regression:** `toMatchScreenshot()`; baselines are platform-specific, so decide where they are generated before committing any: [references/visual-regression.md](references/visual-regression.md)

## Before any green claim

1. Stop only stale servers from this suite. Clear `node_modules/.vite` and `node_modules/.cache/storybook` once.
2. Run the full browser or Storybook suite three times. Exclude `--last-failed` and `--since-last-run` runs.
3. Require identical counts (±0 tests), setup time within ±30%, no unhandled errors and no mid-run reloads. Investigate [divergence](references/flake-hygiene.md) before claiming a fix.
