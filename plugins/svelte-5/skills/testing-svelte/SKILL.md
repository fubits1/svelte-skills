---
name: testing-svelte
# prettier-ignore
description: Writes and debugs Svelte 5 unit, component, SSR and E2E tests with vitest-browser-svelte and Playwright. Use for broken or flaky tests, 'Cannot connect to the iframe', strict mode violations or leaked state.
---

# Svelte Testing

## Quick Start

```typescript
// browser component test
import { render } from "vitest-browser-svelte";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
// button.svelte: <button onclick={() => count++}>Clicked: {count}</button>
import Button from "./button.svelte";

test("button click increments counter", async () => {
  await render(Button);
  const button = page.getByRole("button");
  // or from the result: const screen = await render(Button); screen.getByRole(...)

  await button.click();
  await expect.element(button).toHaveTextContent("Clicked: 1"); // exact full text
});
```

## Interaction Tests Are Mandatory

Every test of an interactive component (input, autocomplete, button or form) **MUST interact and assert the result**. Rendering alone proves only that it mounts.

1. Assert the starting state. Never hide a missing option behind `if (items.length > 0)`.
2. Click, type, select or submit.
3. Check the selected text or DOM change. For callbacks, always assert the exact payload. A call alone misses objects passed instead of strings. Compare the entire call list for one submission. A fixture can render the payload in a named output. Explain any test ID.

## Core Principles

- Prefer locators: `page.getBy*()` methods first. A raw `querySelector` or `data-testid` needs a one-line comment saying why no accessible locator works (`svelte-5:vitest` query rule)
- Multiple elements: use `.first()`, `.nth()`, `.last()` to avoid strict mode violations
- Real API objects: test with `FormData` and `Request`, with minimal mocking
- Use `vi.mock` for modules. For HTTP, keep the component and `fetch` real and use `svelte-5:msw`.
- `vi.mock` / `vi.hoisted` / `vi.unmock` at the top level only: inside `describe`, `test`, or a function they throw in Vitest 5 (`was defined outside of the module's top level scope`). `vi.doMock` may go anywhere. Factories, SvelteKit `$app/*` stubs, component swaps: `svelte-5:vitest` mocking reference

## Reference Files

- [core-principles](references/core-principles.md): read when choosing locators, handling strict mode, reading runes state, or deciding what to mock
- [foundation-first](references/foundation-first.md): read when planning a test file before writing it
- [client-examples](references/client-examples.md): read for complete browser component, runes and API-route test files
- [server-ssr-examples](references/server-ssr-examples.md): read when testing server code or SSR output
- [critical-patterns](references/critical-patterns.md): read for forms, semantic queries, animations, `{@attach}` wrappers, seeded module state and the clipboard
- [client-server-alignment](references/client-server-alignment.md): read when client and server share validation or request shapes
- [troubleshooting](references/troubleshooting.md): read when a test fails with a known error, including Astro + Svelte type errors

## Running Tests

- Keep Storybook flows in `play`. Test pure logic in Node, isolated states in browser mode and real redirects or cookies in Playwright.
- Standalone tests skip preview hooks. Seed shared stores before render and register cleanup immediately with `onTestFinished`. Check both orders. Vitest 5 removed `describe.sequential`. Use the serial default or `describe(name, { concurrent: false }, fn)`.
- For `@storybook/addon-vitest`, `vitest.config.ts` projects, `pnpm test:storybook` (`--silent`) and `storybookUrl` CI links, see `svelte-5:storybook-vitest`.
- In the [SETUP.md scripts](https://github.com/fubits1/svelte-skills/blob/main/SETUP.md#2-wire-packagejson-scripts), `pnpm test:unit` runs Node and browser without a dev server. The `sv add vitest` default runs every project and watches in a terminal. Select the browser with `pnpm exec vitest run --project browser` (`client` after scaffolding). A bare `vitest run` includes Storybook without `--silent`. Prefer separate scripts.
- These skills target Vitest 5; if `package.json` lists Vitest 4, upgrade first (`svelte-5:vitest`, `references/vitest-5-upgrade.md`)
- Check `package.json` before using `pnpm test`. `sv add vitest` chains `test:unit -- --run`. `sv add playwright` adds `test:e2e` with a build and preview. Check Playwright’s `webServer` for other setups.
- `pnpm validate`: runs `test:unit` and the lint summary (knip, svelte-check, oxlint, eslint, stylelint) concurrently, then `test:storybook` (CI pipeline, no e2e; the template in `SETUP.md`). Read its lint table: the template's `lint-summary.ts` exits 0 even when a lint task fails (`frontend:validate`)

## After Writing/Editing Test Files

- **`pnpm lint:tests` must exit 0.** Oxlint and ESLint use `TEST_GLOBS` (default `src/**/*.test.ts`, `tests/**/*.test.ts`). Knip and svelte-check (default `--tsgo`) use `knip.tests.jsonc` and `tsconfig.tests.json`. Run `pnpm lint:file` for `*.e2e.ts`, `*.spec.ts` and other unmatched files. See `frontend:validate` and `SETUP.md` for setup and false passes.

## Notes

- Never click submit on a form that posts natively: the iframe navigates and the whole file fails (`Cannot connect to the iframe…`). Forms whose submit handler calls `preventDefault()` are safe to submit; assert the outcome with `await expect.element()` (troubleshooting Error 4)
- Test file names: the `.svelte` infix (`foo.svelte.test.ts`) lets the test file itself use runes (`$state`, `$effect.root`) in a browser project that loads the Svelte plugin; node projects are not covered here. Whether a file runs in the browser or in node is decided by the projects' `include` globs; `.ssr.test.ts` (SSR) and `server.test.ts` (API) are naming conventions for node projects
- Import `page` from `vitest/browser`, not `@vitest/browser/context`
- `vitest-browser-svelte` v3: `render` is **async-only**, always `await render(...)`; the returned `unmount()` is async too. The result is `RenderResult` (the locator selectors plus `container`, `baseElement`, `component`, `wrapper`, `debug`, `rerender`, `unmount` and `locator`, no `page` field), so get `page` from `vitest/browser`
- Vitest 5 locators match text exactly: `getByText('Save')` misses `Save draft`, and so does `getByRole('button', { name: 'Save' })`. Use the full text, a `RegExp`, or `{ exact: false }`. `toHaveTextContent` is exact too; `toMatchTextContent` takes partial strings and `RegExp`
- Label lookup is `page.getByLabelText(...)`; `page.getByLabel` does not exist
- Locators have no `.focus()` method: use `.click()` to focus elements, or `locator.element().focus()` when a click would trigger the action under test
- Clicking a navigation link (`<a href="/page">`) navigates the iframe away and fails the file. Hash links and links whose handler calls `preventDefault()` are safe; for real navigation links assert the `href` instead (troubleshooting Error 7)
- Never `click({ force: true })`: it skips the actionability checks and passes on elements a user cannot click, while their handler never runs (critical-patterns)
- Async waits: `await expect.element()` for locators; `vi.waitFor()` or `expect.poll()` for spies and non-DOM state (both work in browser mode). A fixed `setTimeout` sleep is only a settle window before a negative assertion, never a wait for a positive one
