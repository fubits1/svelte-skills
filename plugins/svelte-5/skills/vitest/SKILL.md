---
name: vitest
description: Configures Vitest 5 test.projects and browser mode with playwright(). Use for Node/browser isolation, separate vite.config and vitest.config, flaky browser or Storybook tests, optimizeDeps reloads and @vitest/* upgrades.
compatibility: Written for Vitest 5 (Node 22.12+, 24 or 26+; Vite ^6.4.0 || ^7.0.0 || ^8.0.0; factory browser provider, test.projects)
---

# Vitest

## Config

- **Docs:** if unsure about an API, fetch `https://vitest.dev/llms.txt`. Do not guess
- Put `test` and `test.projects` in `vitest.config.{ts,mts,js,mjs}`. Vite’s `test` block can break merged projects and Storybook. Without `vitest.config.*`, even when Vite defines `test`, **ask before adding projects or Storybook** whether to create one and move `test` there.
- Inline projects inherit root `plugins`, `resolve`, `optimizeDeps` and `setupFiles` by default. `extends: false` opts out. A path inherits that file instead. **NEVER repeat inherited plugins.** Duplicate `svelte()` compiles components twice. See [inheritance, sharedViteServer and tags](references/config-projects.md).
- Upgrade: bump all **`@vitest/*`** together. Vitest 4 to 5 breaking changes, post-upgrade cleanup, and 5.0 to 5.1 changes: [references/vitest-5-upgrade.md](references/vitest-5-upgrade.md)
- **`browser.provider`:** `import { playwright } from '@vitest/browser-playwright'` to `provider: playwright()` (factory, not a string). Use `import { page } from 'vitest/browser'`: not `@vitest/browser/context`
- For `rune_outside_svelte` or `ReferenceError: $state is not defined`, check the filename and client runtime imports (component, `vitest-browser-svelte` or Svelte’s `tick`). Runes need `.svelte` or the `.svelte.` infix (`foo.svelte.ts`, `foo.svelte.test.ts`). Update imports and globs. Report dependencies missing `.svelte.js` or `.svelte.ts`. On Vite 8, `optimizeDeps.exclude` cannot fix an incorrectly named rune file. See `svelte-5:testing-svelte` troubleshooting.
- For mid-test reloads add the logged import (e.g. `minisearch`) to that project’s `optimizeDeps.include`. Include all imported MSW entry points together or narrow by `frame.protocol` (`svelte-5:msw`). See [scan entries and verification](references/flake-hygiene.md).
- Add `storybookTest()` only to the Storybook browser project. Use `playwright()` for each Chromium project. Storybook 11 loads preview annotations automatically. Preserve extra setup. See `svelte-5:storybook-vitest` and [manual setup](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#manual-setup-advanced).

- **Reports and coverage:** file-reporter paths go in `test.outputFile` (reporter options beat the CLI; the HTML reporter takes `outputDir`); coverage thresholds take flat metric keys, a Jest-style `global` key enforces nothing: [references/config-projects.md](references/config-projects.md)

## Writing tests

- Every interaction test must derive the expected value from the action and assert equality. `toBeInTheDocument` checks a value on an exact-text locator. On a role-only or loose match it proves only presence, like `not.toBe('')` or `toHaveBeenCalled`. See [assertions](references/assertions.md) for payloads and distinguishing harness failures from behavior failures.
- Vitest 5 `toHaveTextContent` requires the full string. `toHaveTextContent('Error')` fails on `Error!`. Prefer exact computed text. Use `toMatchTextContent` for partial strings or `RegExp`. In `play`, `storybook/test` uses jest-dom’s `toHaveTextContent`, which accepts both (`svelte-5:storybook-vitest`).
- **Locators match text exactly (Vitest 5):** `page.getByText('Hello')` does not find `Hello, World`. Use the full text, a `RegExp`, or `{ exact: false }`: [references/browser-mode.md](references/browser-mode.md)
- **Queries: accessible first, every escape hatch commented.** Use `page.getByRole(...)`, `getByLabelText`, `getByText`, `getByPlaceholder`, `getByTitle`, `getByAltText` first. They mirror how screen readers find elements and fail when a11y regresses. `data-testid` is an a11y smell ([tkdodo, 2025](https://tkdodo.eu/blog/test-ids-are-an-a11y-smell)): a testid means the element has no accessible name, role, or text for users of AT either. Fix the a11y hole, not the test. Reach for `data-testid`, a raw `querySelector`, or a test-id output div in a fixture only as a last resort: charting canvases, decorative content, third-party widgets without roles, an overlay that intercepts clicks on the real control, legacy markup you cannot change. Each use gets a one-line comment explaining why no accessible selector worked
- **`vitest-browser-svelte` v3:** `render` is async-only (`await render(...)`); usage in `svelte-5:testing-svelte`. The main entry cleans up in `beforeEach`; `/pure` never cleans up. Don't use `it.concurrent` for browser component tests: `expect.element` breaks there: [references/browser-mode.md](references/browser-mode.md)
- **Viewport:** the default is 414x896; call `page.viewport(width, height)` from `vitest/browser` for desktop layouts
- **Mocking:** `vi.mock` / `vi.hoisted` at the top level only; reference module-level fakes in a factory via `vi.hoisted` or a top-level `await import()`; mock SvelteKit's `$app/*` in browser tests; import-map mocking errors and fake timers: [references/mocking.md](references/mocking.md)
- **Waiting:** `await expect.element(locator)` for locators, `expect.poll(() => value)` or `vi.waitFor` for spies and other state ([references/browser-mode.md](references/browser-mode.md)). Negative assertions need a positive precondition and a settle window ([references/flake-hygiene.md](references/flake-hygiene.md)). For tests that pass locally and fail in CI, see its slow-runner section
- **Visual regression:** `toMatchScreenshot()`; baselines are platform-specific, so decide where they are generated before committing any: [references/visual-regression.md](references/visual-regression.md)

## Before any green claim

1. Stop only stale servers from this suite. Clear `node_modules/.vite` and `node_modules/.cache/storybook` once.
2. Run the full browser or Storybook suite three times without `--last-failed` or `--since-last-run`.
3. Require identical counts (±0 tests), setup time within ±30%, no unhandled errors and no mid-run reloads. Investigate [divergence](references/flake-hygiene.md) before reporting success.
