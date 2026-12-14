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

  await expect.element(button).toHaveTextContent("Clicked: 0");
  await button.click();
  await expect.element(button).toHaveTextContent("Clicked: 1"); // exact full text
});
```

## Interaction Tests Are Mandatory

Tests of interactive components (inputs, autocompletes, buttons, forms) **MUST interact and assert the result**. Rendering alone checks mounting.

1. Assert the starting state. Never hide a missing option behind `if (items.length > 0)`.
2. Click, type, select or submit.
3. Check the selection or DOM change. Assert exact callback payloads, including string vs object. Compare all calls for one submission. A named fixture output can show the payload. Explain any test ID.

## Core Principles

- Prefer locators: `page.getBy*()` methods first. A raw `querySelector` or `data-testid` needs a one-line comment saying why no accessible locator works (`svelte-5:vitest` query rule)
- Multiple elements: use `.first()`, `.nth()`, `.last()` to avoid strict mode violations
- Real API objects: test with `FormData` and `Request`, with minimal mocking
- Use `vi.mock` for modules. For HTTP, keep the component and `fetch` real and use `svelte-5:msw`.
- `vi.mock` / `vi.hoisted` / `vi.unmock` at the top level only: inside `describe`, `test`, or a function they throw in Vitest 5 (`was defined outside of the module's top level scope`). `vi.doMock` may go anywhere. Factories, SvelteKit `$app/*` stubs, component swaps: `svelte-5:vitest` mocking reference

## Reference Files

- [core-principles](references/core-principles.md) for locators, strict mode, rune state and mocking
- [foundation-first](references/foundation-first.md) for planning a test file
- [client-examples](references/client-examples.md) for complete browser component, runes and API-route tests
- [server-ssr-examples](references/server-ssr-examples.md) for server code and SSR
- [critical-patterns](references/critical-patterns.md) for forms, semantic queries, animations, `{@attach}` wrappers, seeded module state and clipboard access
- [client-server-alignment](references/client-server-alignment.md) for shared validation and request shapes
- [troubleshooting](references/troubleshooting.md) for known failures including Astro + Svelte type errors

## Running Tests

- Keep Storybook flows in `play`. Test pure logic in Node, isolated states in browser mode and real redirects or cookies in Playwright.
- Standalone tests skip preview hooks. Seed shared stores before render and register cleanup immediately with `onTestFinished`. Check both orders. Vitest 5 removed `describe.sequential`. Use the serial default or `describe(name, { concurrent: false }, fn)`.
- Use `svelte-5:storybook-vitest` for `@storybook/addon-vitest`, projects, `--silent` and `storybookUrl` CI links. For Vitest 4 follow `svelte-5:vitest`, `references/vitest-5-upgrade.md` first.
- Check [SETUP.md scripts](https://github.com/fubits1/svelte-skills/blob/main/SETUP.md#2-wire-packagejson-scripts). The template runs `pnpm test:unit` for Node and browser without a server, `pnpm test:storybook` separately. `pnpm exec vitest run` includes stories without `--silent`. For browser only use `pnpm exec vitest run --project browser` (`client` after scaffolding).
- Check `pnpm test`. With `sv add vitest`, interactive `test:unit` watches all projects. The scaffold’s `test` invokes `test:unit -- --run`. `sv add playwright` adds `test:e2e` with build and preview. Check Playwright’s `webServer` elsewhere.
- The template’s `pnpm validate` runs unit tests and lint (Knip, svelte-check, Oxlint, ESLint and Stylelint) concurrently, then stories. E2E runs separately. Read the lint table even on exit 0 (`lint-summary.ts`, `frontend:validate`).

## After Writing/Editing Test Files

- **`pnpm lint:tests` must exit 0.** Oxlint and ESLint use `TEST_GLOBS` (default `src/**/*.test.ts`, `tests/**/*.test.ts`). Knip and svelte-check (`--tsgo` by default) use `knip.tests.jsonc` and `tsconfig.tests.json`. For `*.e2e.ts` from `sv add playwright`, `*.spec.ts` and other unmatched files run `pnpm lint:file`. See `frontend:validate` and `SETUP.md` for setup and false passes.

## Notes

- Never click submit on a form that posts natively: the iframe navigates and the whole file fails (`Cannot connect to the iframe…`). Forms whose submit handler calls `preventDefault()` are safe to submit; assert the outcome with `await expect.element()` (troubleshooting Error 4)
- Project `include` globs decide browser vs Node. In browser projects with the Svelte plugin use `foo.svelte.test.ts` for runes such as `$state` or `$effect.root`. Node conventions include `.ssr.test.ts` for SSR and `server.test.ts` for APIs.
- In `vitest-browser-svelte` 3 await both `render()` and `unmount()`. The result includes locators, `container`, `baseElement`, `component`, `wrapper`, `debug` and `rerender`. Import `page` from `vitest/browser`. It is absent from `RenderResult` and `@vitest/browser/context` is obsolete.

- Vitest 5 locators match text exactly: `getByText('Save')` misses `Save draft`, and so does `getByRole('button', { name: 'Save' })`. Use the full text, a `RegExp`, or `{ exact: false }`. `toHaveTextContent` is exact too; `toMatchTextContent` takes partial strings and `RegExp`
- Label lookup is `page.getByLabelText(...)`; `page.getByLabel` does not exist
- Locators have no `.focus()` method: use `.click()` to focus elements, or `locator.element().focus()` when a click would trigger the action under test
- Clicking a navigation link (`<a href="/page">`) navigates the iframe away and fails the file. Hash links and links whose handler calls `preventDefault()` are safe; for real navigation links assert the `href` instead (troubleshooting Error 7)
- Never `click({ force: true })`: it skips the actionability checks and passes on elements a user cannot click, while their handler never runs (critical-patterns)
- Async waits: `await expect.element()` for locators; `vi.waitFor()` or `expect.poll()` for spies and non-DOM state (both work in browser mode). A fixed `setTimeout` sleep is only a settle window before a negative assertion, never a wait for a positive one
