---
name: storybook-vitest
description: Runs Svelte CSF stories as Vitest browser tests with @storybook/addon-vitest. Use for Storybook 11 migration, CI, play, tags, decorators, asChild, props_invalid_value or 'Vitest failed to find the current suite'. Excludes React and Vue.
compatibility: Vitest 5, Storybook 11 for Svelte on Vite, @storybook/addon-vitest with compatible peers, MSW 3 with msw-storybook-addon 3 (svelte-5:msw).
user-invocable: false
---

# Storybook Vitest + Svelte CSF

## How it works

1. Follow Storybook 11’s `write-stories` and `test-stories` for authoring and selection. Without installed skills use `pnpm exec storybook skills <name>` or the [Vitest addon guide](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon). Keep Svelte CSF even in projects following JSX examples.
2. For [setup and CI](references/config.md) and [addon options](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#options) keep `@storybook/addon-vitest`. When migrating to 11, remove the standalone Svelte CSF addon from dependencies, addons and explicit prebundling. For the addon project, move custom `setProjectAnnotations` entries to the preview and keep unrelated setup imports. If a plain Vitest project shares the setup file for portable stories, keep the call only in that project’s `setupFiles`.
3. `storybookTest` runs each selected story as a [portable story](https://storybook.js.org/docs/api/portable-stories/portable-stories-vitest) without a server. It mounts the component and runs [play](https://storybook.js.org/docs/writing-tests/interaction-testing) with [assertions](https://storybook.js.org/docs/writing-tests/interaction-testing#asserting-with-expect) when present.

- Inspect Vitest’s **Unhandled Errors** even when a story passes. A child render error can leave the story green and fail the run. Check the last test and the `❯` source frames when the stack shows `in <unknown>`. Assert the rendered outcome in `play`. A console error alone need not fail the test.
- `--silent` hides the console output of every story. Separately, an AI agent's run with no reporter set in the config or the CLI uses Vitest's `minimal` reporter, which hides the output of passing stories even without `--silent`. `--silent=false` shows it (`references/config.md`)
- To make logged errors fail a story, install the spy before the story renders (a spy created inside `play` misses errors logged during render):
  1. Declare `let errorSpy;` in `<script module>` (`let errorSpy: ReturnType<typeof spyOn>;` in `lang="ts"`)
  2. In `defineMeta`: `beforeEach: () => { errorSpy = spyOn(console, 'error'); return () => errorSpy.mockRestore() }` (`spyOn` from `storybook/test`)
  3. In `play`: `await expect(errorSpy).not.toHaveBeenCalled()`, which fails on an error logged at mount
- [Test coverage](https://storybook.js.org/docs/writing-tests/test-coverage): see Storybook's coverage doc; **`vitest --coverage --project …`** only covers projects you pass ([`SETUP.md`](https://github.com/fubits1/svelte-skills/blob/main/SETUP.md)'s `test:unit` omits `storybook`; `test:storybook` runs it)
- With the addon, **snapshot tests** are **not** supported (unlike the [test runner](https://storybook.js.org/docs/writing-tests/integrations/test-runner); [comparison](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#comparison-to-the-test-runner))

## `.stories.svelte` + `play`

For a plain preview import `defineMeta` from the framework (`@storybook/sveltekit` or `@storybook/svelte-vite`). Factories use `preview.meta`. Use `canvas` directly, `within(canvasElement)` only for legacy DOM queries. Import `expect`, `fn` and `waitFor` from `storybook/test`.

**Every interactive story MUST have a `play` function that exercises the control and verifies the outcome.** A smoke render can pass with an empty or throwing child.

1. Wire callback args with `fn()` from `storybook/test`. Assert the starting state and check for stale calls.
2. Click, type, select or submit. Open dropdowns, assert the expected options and select one. Never skip selection with `if (items.length > 1)`.
3. Check the changed text, selected value or visual state. Then assert the callback count and exact arguments. An object in place of a string must fail.

[Tags](https://storybook.js.org/docs/writing-stories/tags) on `defineMeta` or `<Story>` control selection. Even `autodocs` inherits `test`. The default `include: ['test']` omits `!test` unless another included tag matches. [Exclusions](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#tags) win. Excluded and unmatched stories never run or count. Use `skip` for a counted skip (`1 passed | 1 skipped`).

```svelte
<script module>
  import { defineMeta } from "@storybook/sveltekit";
  import { expect } from "storybook/test";
  import MyComponent from "./MyComponent.svelte";

  const { Story } = defineMeta({ component: MyComponent });
</script>

<Story
  name="Default"
  play={async ({ canvas, userEvent }) => {
    const button = canvas.getByRole("button");
    await userEvent.click(button);
    // getByText matches the full text by default: this checks the text the click produced
    await expect(canvas.getByText("Clicked")).toBeVisible();
  }}
/>
```

One included story beside `!test` reports `Tests 1 passed (1)`. An entirely filtered file becomes [a placeholder describe.skip](https://github.com/storybookjs/storybook/blob/next/code/core/src/csf-tools/vitest-plugin/transformer.ts) with `Test Files 1 skipped (1)` and `Tests no tests`. Search for `!test` and every excluded or skipped tag. Check omitted stories in the browser.

`expect` from `storybook/test` (used in `play`) is Chai + jest-dom: its `toHaveTextContent('Cli')` passes on `Click` and accepts a `RegExp`. Vitest 5's browser `expect.element(...).toHaveTextContent` is an exact full-string match. Do not copy assertions between story `play` functions and Vitest browser tests without checking which `expect` they use. `toMatchScreenshot` exists only on Vitest's `expect`: in `play`, import `expect` from `vitest` and `page` from `vitest/browser`, then wrap the canvas with `page.elementLocator(canvasElement)` (`svelte-5:vitest` visual-regression reference).

For the test name in output use **`name`** on `<Story>` ([custom name FAQ](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#how-do-i-customize-a-test-name)).

## Gotchas (FAQ)

- `Vitest failed to find the current suite`: an `optimizeDeps` reload mid-test, shown by:
  - `dependency optimized:` or `dependencies optimized:`, then `optimized dependencies changed. reloading`
  - in earlier Vite releases: `✨ new dependencies optimized:`, then `✨ optimized dependencies changed. reloading`
  - Vitest's `Vite unexpectedly reloaded a test`

  Fix:
  1. `Failed to run dependency scan. Skipping dependency pre-bundling.` means Vite may discover imports outside `optimizeDeps.include` mid-run. Fix the accompanying error. Report dependency bugs upstream (`svelte-5:vitest` flake-hygiene reference).
  2. Add the late import verbatim (e.g. `@storybook/addon-docs`) to the Storybook project's [`optimizeDeps.include`](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#how-do-i-fix-the-error-vitest-failed-to-find-the-current-suite-error). For `msw-storybook-addon/csf3` or `msw-storybook-addon/preview` (`createPreviewAnnotations`), see `svelte-5:msw`, `references/storybook.md`, “Preview annotations”. For scan entries see `optimizeDeps.entries` in the `svelte-5:vitest` flake-hygiene reference.
  3. Check the run for a wrong entry. On Vite 8, an unexported subpath of an installed package aborts the run before any test executes (`... is not exported under the conditions [...]`, `Test Files no tests`); a package that is not installed only warns (`Failed to resolve dependency`) and the run passes; an entry that resolves but is not what you import passes silently and pre-bundles the wrong module. Only the first is loud
  4. Any fix for this error is **UNVERIFIED** until the flake-hygiene protocol passes
- Counts can vary between identical runs. Never claim success after one pass. If a reported failure passes locally, say so and request the failing log or conditions. Follow `frontend:validate` and `svelte-5:vitest` flake checks before recommending a fix. Never add a fix to this skill until it passes that protocol on a reproduced failure.
- Always run the suite with `--silent` to keep story and MSW logs out of failures. The [SETUP.md](https://github.com/fubits1/svelte-skills/blob/main/SETUP.md) scripts `test:storybook` and `test:story` set it. To see logs use `pnpm exec vitest run --project storybook --silent=false <file>` with your project name.

- More FAQ items (Interactions panel vs CLI, Vitest internal errors, `publicDir`, CI isolation and sharding, WebGL launch args, isolating `test` from `vite.config`): `references/config.md`

## `asChild`, decorators, and context

1. [Return a component function or `() => ({ Component: Wrapper })`](references/storybook-decorator.md#decorator-return-form). Use the object form for wrapper props.
2. The CSF renderer sits inside the decorator in both Canvas and Vitest, so the wrapper can provide context with `setContext`.
3. Use `asChild` for inline props and wrappers (`svelte-5:storybook` covers store setup and teardown). Decorators still apply. The children snippet gets no args, so pass spies directly to the child. Check it renders once with those props.

## Related

- Vitest/browser projects: `svelte-5:vitest` skill
- Svelte tests outside Storybook: `svelte-5:testing-svelte` skill
- `msw` in `.storybook/preview`, handlers, story-scoped mocks, and the `msw` and `msw-storybook-addon` 2 to 3 migration: `svelte-5:msw` skill
- `references/storybook-decorator.md` covers `asChild`, `props_invalid_value`, empty output, missing decorator markup, context or stores in Vitest and a `defineMeta` component throwing only in Vitest as if it lacked props.
- `references/config.md`: read when setting up `@storybook/addon-vitest`, or creating or changing `vitest.config`, the storybook project, test scripts, `--silent` or plugin options
