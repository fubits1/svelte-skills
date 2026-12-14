---
name: storybook-vitest
description: Runs Svelte CSF stories as Vitest browser tests with @storybook/addon-vitest. Use for Storybook 11 migration, CI, play, tags, decorators, asChild, props_invalid_value or 'Vitest failed to find the current suite'. Excludes React and Vue.
compatibility: Vitest 5, Storybook 11 for Svelte on Vite, @storybook/addon-vitest with compatible peers, MSW 3 with msw-storybook-addon 3 (svelte-5:msw).
user-invocable: false
---

# Storybook Vitest + Svelte CSF

Use `.stories.svelte` and `<Story>`. In Storybook 11, import `defineMeta` from the framework in `main.ts` (`@storybook/sveltekit` or `@storybook/svelte-vite`) for a plain preview. Use `preview.meta` with a factory preview. The [Vitest addon guide](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon) covers the plugin, browser mode, tags, CLI, debugging and CI. Keep Svelte CSF when the examples use JSX or TypeScript stories.

See [setup and CI](references/config.md) and [addon options](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#options). On 11 keep `@storybook/addon-vitest`, remove the standalone Svelte CSF addon and move custom `setProjectAnnotations` entries to the preview. Keep unrelated setup imports.

## How it works

- Plugin **`storybookTest`** turns stories into Vitest tests via [portable stories (Vitest)](https://storybook.js.org/docs/api/portable-stories/portable-stories-vitest). **No Storybook server** required for the test run
- Each `<Story>`: smoke render; a **`play`** function runs as the interaction test ([interaction testing](https://storybook.js.org/docs/writing-tests/interaction-testing), [asserting with expect](https://storybook.js.org/docs/writing-tests/interaction-testing#asserting-with-expect))
- Inspect Vitest’s **Unhandled Errors** even when a story passes. A child render error can leave the story green and fail the run. Check the last test and the `❯` source frames when the stack shows `in <unknown>`. Assert the rendered outcome in `play`. A console error alone need not fail the test. See [decorator errors](references/storybook-decorator.md) for the Storybook 10 argless fallback.
- `--silent` hides the console output of every story. Separately, an AI agent's run with no reporter set in the config or the CLI uses Vitest's `minimal` reporter, which hides the output of passing stories even without `--silent`. `--silent=false` shows it (`references/config.md`)
- To make logged errors fail a story, install the spy before the story renders (a spy created inside `play` misses errors logged during render):
  1. Declare `let errorSpy;` in `<script module>` (`let errorSpy: ReturnType<typeof spyOn>;` in `lang="ts"`)
  2. In `defineMeta`: `beforeEach: () => { errorSpy = spyOn(console, 'error'); return () => errorSpy.mockRestore() }` (`spyOn` from `storybook/test`)
  3. In `play`: `await expect(errorSpy).not.toHaveBeenCalled()`, which fails on an error logged at mount
- [Test coverage](https://storybook.js.org/docs/writing-tests/test-coverage): see Storybook's coverage doc; **`vitest --coverage --project …`** only covers projects you pass ([`SETUP.md`](https://github.com/fubits1/svelte-skills/blob/main/SETUP.md)'s `test:unit` omits `storybook`; `test:storybook` runs it)
- With the addon, **snapshot tests** are **not** supported (unlike the [test runner](https://storybook.js.org/docs/writing-tests/integrations/test-runner); [comparison](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#comparison-to-the-test-runner))

## `.stories.svelte` + `play`

In Storybook 11 follow the installed write-stories skill. Query `canvas` directly and use `userEvent` from the play context. Import `expect`, `fn` and `waitFor` from `storybook/test` as needed. Legacy `within(canvasElement)` scopes raw DOM queries. Keep `canvasElement` for Vitest screenshots.

**Every interactive story MUST have a `play` function that exercises the control and verifies the outcome.** A smoke render can pass with an empty or throwing child.

1. Wire callback args with `fn()` from `storybook/test`. Assert the starting state and check for stale calls.
2. Click, type, select or submit. Open dropdowns, assert the expected options and select one. Never skip selection with `if (items.length > 1)`.
3. Check the changed text, selected value or visual state. Then assert the callback count and exact arguments. An object in place of a string must fail.

**Tags:** default `storybookTest({ tags: { include: ['test'], … } })` ([API](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#tags)), only stories carrying an included tag run; `test` is applied to every story by default, so a story stays out of the run only through `!test`, a tag in `exclude`, a tag in `skip`, or a custom `include` list. `!test`, `exclude`, and a non-matching `include` drop the story before Vitest sees it: it is neither run nor counted. A tag in `skip` keeps the story as a skipped test (`1 passed | 1 skipped` in the test count). Add other [tags](https://storybook.js.org/docs/writing-stories/tags) to **`include`** only to pick up stories that opted out with `!test` (a story tagged only `autodocs` already runs, because it also carries the default `test` tag). Set tags on **`defineMeta`** / stories or adjust `include` / `exclude` / `skip` (exclude wins if the same tag is both included and excluded).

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

A `!test` story next to a running story in the same file leaves `Tests 1 passed (1)`. A file in which no story survives the filter counts as one skipped test file (`Test Files 1 skipped (1)`, `Tests no tests`), not as skipped stories: the transformer replaces it with a placeholder `describe.skip` ([transformer source](https://github.com/storybookjs/storybook/blob/next/code/core/src/csf-tools/vitest-plugin/transformer.ts)). The skipped count therefore does not tell you which stories never ran: search for `!test` and for every tag listed in `exclude` or `skip`, not for stories without tags.

**Two `expect`s, two semantics.** `expect` from `storybook/test` (used in `play`) is Chai + jest-dom: its `toHaveTextContent('Cli')` passes on `Click` and accepts a `RegExp`. Vitest 5's browser `expect.element(...).toHaveTextContent` is an exact full-string match. Do not copy assertions between story `play` functions and Vitest browser tests without checking which `expect` they use. `toMatchScreenshot` exists only on Vitest's `expect`: in `play`, import `expect` from `vitest` and `page` from `vitest/browser`, then wrap the canvas with `page.elementLocator(canvasElement)` (`svelte-5:vitest` visual-regression reference).

**Test name in output:** use **`name`** on `<Story>` ([custom name FAQ](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#how-do-i-customize-a-test-name)).

## Gotchas (FAQ)

- `Vitest failed to find the current suite`: an `optimizeDeps` reload mid-test, shown by:
  - `dependency optimized:` or `dependencies optimized:`, then `optimized dependencies changed. reloading`
  - in earlier Vite releases: `✨ new dependencies optimized:`, then `✨ optimized dependencies changed. reloading`
  - Vitest's `Vite unexpectedly reloaded a test`

  Fix:
  1. If the output shows `Failed to run dependency scan. Skipping dependency pre-bundling.`, Vite skipped the scan; dependencies outside `optimizeDeps.include` may then be found while tests run. Read the error printed with it and fix its cause; when it points into a dependency, report it to that package (`svelte-5:vitest` flake-hygiene reference)
  2. Add the exact specifier from your imports to the Storybook project's [`optimizeDeps.include`](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#how-do-i-fix-the-error-vitest-failed-to-find-the-current-suite-error) when Vite logs `dependency optimized:`, `dependencies optimized:` or `✨ new dependencies optimized:` mid-run. Examples include `@storybook/addon-docs` and the MSW import (`msw-storybook-addon/csf3` or `msw-storybook-addon/preview` for `createPreviewAnnotations`). For a missed scan, see `optimizeDeps.entries` in `svelte-5:vitest` flake hygiene.
  3. Check the run for a wrong entry. On Vite 8, an unexported subpath of an installed package aborts the run before any test executes (`... is not exported under the conditions [...]`, `Test Files no tests`); a package that is not installed only warns (`Failed to resolve dependency`) and the run passes; an entry that resolves but is not what you import passes silently and pre-bundles the wrong module. Only the first is loud
  4. Any fix for this error is **UNVERIFIED** until the flake-hygiene protocol passes
- **Single-run bias:** this addon is PARTICULARLY prone to different test counts between runs on the same checkout. A "Test Files N passed (N)" line on one run does NOT prove the suite is healthy: NEVER claim "fixed" or "green" from a single run on this suite. If the user shows a failing screenshot and your run goes green, first acknowledge you cannot reproduce their failure and ask for their log or reproduction conditions, rather than re-running for another green. See `frontend:validate` flake rules and the `svelte-5:vitest` flake-hygiene reference
- **Do not enshrine unverified approaches as "better fixes" in this skill.** A new approach to a storybook/vitest problem goes through the full flake-hygiene protocol on a real failure before it is written down as a recommendation; unverified does not go in the skill
- **ALWAYS run the storybook project with `--silent`** (the [`SETUP.md`](https://github.com/fubits1/svelte-skills/blob/main/SETUP.md) scripts `test:storybook` and `test:story` pass it): otherwise story and `msw` console output buries the errors. To see the console output of one story file, run `pnpm exec vitest run --project storybook --silent=false <file>` (`storybook` being your storybook project's name), not `pnpm test:story`, which always passes `--silent`. Which reporter shows what: `references/config.md`
- More FAQ items (Interactions panel vs CLI, Vitest internal errors, `publicDir`, CI isolation and sharding, WebGL launch args, isolating `test` from `vite.config`): `references/config.md`

## `asChild`, decorators, and context

1. Use `() => ({ Component: Wrapper })` for portable decorators. Storybook 11 also accepts a component function. See [decorator return form](references/storybook-decorator.md) for the Storybook 10 fallback.
2. The CSF renderer sits inside the decorator in both Canvas and Vitest, so the wrapper can provide context with `setContext`.
3. Use `asChild` for inline props or explicit wrappers. It can coexist with a decorator. Pass callback spies to the inline child explicitly. The children snippet receives no args. Check for one render with those props.

## Related

- Vitest/browser projects: `svelte-5:vitest` skill
- Svelte tests outside Storybook: `svelte-5:testing-svelte` skill
- `msw` in `.storybook/preview`, handlers, story-scoped mocks, and the `msw` and `msw-storybook-addon` 2 to 3 migration: `svelte-5:msw` skill
- `references/storybook-decorator.md`: read when a story throws `props_invalid_value` or renders empty, when a decorator's markup, context or store values work in the Storybook UI but are missing in the Vitest run, when a story fails only in the Vitest run with its `defineMeta` component throwing as if it had no props, and for the `asChild` wrapper pattern
- `references/config.md`: read when setting up `@storybook/addon-vitest`, or creating or changing `vitest.config`, the storybook project, test scripts, `--silent` or plugin options
