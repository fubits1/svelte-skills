---
name: storybook
description: Writes and reviews Svelte .stories.svelte files for Storybook 11. Use for MCP discovery, browser checks, Svelte 4 store wrappers, empty previews or missing CSS in preview.ts.
---

# Storybook

## Before writing a story

1. Use Storybook 11’s installed `component-docs` and `write-stories`. Without the skills, run `pnpm exec storybook skills <name>` for each in the package. Add `--mcp` only with connected Storybook tools. Follow the generated instructions in full.
2. If the workflow is unavailable, run `pnpm exec storybook tools docs list` once and `pnpm exec storybook tools docs show --id <id>` once per reused component. For grouped results add `--storybookId <source>`. If docs are disabled or incomplete, read source and stories.
3. Keep existing titles and stories. Omit new titles. Import `defineMeta` from the framework in `main.ts` (`@storybook/sveltekit` or `@storybook/svelte-vite`). Factory previews use `preview.meta({ component: Button })`.

See `svelte-5:msw` for fixtures, `beforeEach({ msw })`, setup and migration.

## Browser checks

1. Run project tests or Storybook’s `test-stories`. Use the listed MCP preview tool (`stories-preview` or `preview-stories`) after writing. For visible changes confirm Storybook’s `ui-review` is installed before recommending it. Otherwise give a checked URL or a sidebar path such as `Button → Disabled`. CLI output alone does not establish skill availability.
2. Reuse the server. For manual checks read `-p` or `--port` from the Storybook script (e.g. `storybook dev -p 6006`). Check `http://127.0.0.1:<port>` in the browser selected with `frontend:browser`. Ask for the URL if missing. Without a script, ask the user to start it.
3. For a temporary check with no server, start `pnpm storybook --ci` in the background. Wait for `Local:` and stop only your temporary process. Leave review servers running.
4. Verify every story’s rendered content in the selected browser. Compilation can hide empty output. If CSS is missing, trace imports in `App.svelte`, `src/routes/+layout.svelte` and `.storybook/preview.ts`. Import styles removed from shared SCSS once in the preview or its stylesheet.

## Svelte 4 writable stores need wrapper components in stories

`$store` and rune-backed template reads update. An initial `get(store)` or `const v = state.v` captures a snapshot.

1. In a wrapper, call `setContext` before mounting the child.
2. Seed every required writable and `.svelte.ts` property. Restore prior values on teardown. When inline Docs stories write to the same store, one wrapper’s teardown can overwrite another’s state. In that case, set `parameters.docs.story.inline` to `false` in the affected file’s `defineMeta` to isolate the stories in iframes. [Docs controls](https://storybook.js.org/docs/api/doc-blocks/doc-block-story#inline) won’t update those frames.
3. Render children in a width-limited container inside `<Story asChild>`. Pass complex props directly.

Decorators can return `() => ({ Component: MyComponentWrapper })`. A component function also works. For missing context, empty or duplicate output and render errors see `svelte-5:storybook-vitest`, `references/storybook-decorator.md`.

```svelte
<!-- stories/MyComponentWrapper.svelte -->
<script lang="ts">
  import { onDestroy, setContext, type Snippet } from 'svelte'
  import { get } from 'svelte/store'
  import { myWritableStore } from '../stores' // a writable() store from svelte/store
  type Props = { children: Snippet }
  let { children }: Props = $props()
  const previous = get(myWritableStore)
  onDestroy(() => myWritableStore.set(previous))
  setContext('myContext', true)
  myWritableStore.set({ /* mock data */ })
</script>
<div style="max-width: 600px; padding: 1rem;">
  {@render children()}
</div>
```

```svelte
<!-- stories/MyComponent.stories.svelte -->
<script module>
  import { defineMeta } from '@storybook/sveltekit'
  import MyComponent from '../MyComponent.svelte'
  import MyComponentWrapper from './MyComponentWrapper.svelte'

  const { Story } = defineMeta({ component: MyComponent })
</script>

<Story name="Default" asChild>
  <MyComponentWrapper>
    <MyComponent />
  </MyComponentWrapper>
</Story>
```

## Callback payloads

1. Spy on critical callbacks (`onChange`, `onSubmit`, `onSelect`). A no-op hides wrong types.
2. In `play`, trigger the action and assert exact arguments and call count. See `svelte-5:storybook-vitest`, “`.stories.svelte` + `play`”.

## A story excluded from tests still needs a browser check

For `!test` or a custom opt-out, immediately open the story with `frontend:browser`. Select it in the sidebar, wait for the intended content, take a screenshot and check for zero console errors. Vitest skips this coverage.
