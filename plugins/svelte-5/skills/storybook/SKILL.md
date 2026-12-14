---
name: storybook
description: Writes and reviews Svelte .stories.svelte files for Storybook 11. Use for MCP discovery, browser checks, Svelte 4 store wrappers, empty previews or missing CSS in preview.ts.
---

# Storybook

## Before writing a story

1. In the package with Storybook 11, run `pnpm exec storybook skills component-docs --mcp` if docs are enabled, then `pnpm exec storybook skills write-stories --mcp`. Run each separately and read its full output. Without MCP omit both `--mcp` flags.
2. If docs are disabled or omit the component, read the source. Otherwise follow `docs-list`, `docs-show` and `docs-show-story`. Without MCP run `pnpm exec storybook tools docs list`, then `pnpm exec storybook tools docs show --id <id>` with a returned ID.
3. On legacy servers always call `get-storybook-story-instructions` before writing if listed. The prefix follows the server name, e.g. `mcp__storybook__get-storybook-story-instructions`.
4. For a plain preview on 11 import `defineMeta` from `@storybook/sveltekit` or `@storybook/svelte-vite`. A factory uses `preview.meta({ component: Button })`. Keep existing stories and titles. Omit new titles so paths determine them. On 10 use the standalone Svelte CSF addon.

For handlers, fixtures, `beforeEach({ msw })`, addon setup or MSW 2 to 3 migration, see `svelte-5:msw`.

## Browser checks

1. Run project tests or the advertised `test-run`. After writing, always call the MCP preview tool if listed (`stories-preview` or `preview-stories`).
2. Check the `storybook` script in `package.json` for `-p` or `--port`, e.g. `storybook dev -p 6006`. In Playwright MCP check `http://127.0.0.1:<port>`. If the script or port is missing, ask for the running URL.
3. Reuse the server. If down, start `pnpm storybook --ci` in the background (no prompts or browser), wait for its `Local:` URL and stop only your process afterward. Without a script, ask the user to start it.
4. Check every story in Playwright MCP using the preview links or sidebar. Compilation can succeed with an empty preview. For missing styles, trace imports from `App.svelte` or `src/routes/+layout.svelte` and from `.storybook/preview.ts`. If CSS left the shared SCSS chain, import it once in the preview or its stylesheet.
5. For visible changes tell the user “Use the /ui-review skill to see the changed components in Storybook”.

## Svelte 4 writable stores need wrapper components in stories

A Svelte 4 `writable()` starts with its module default. A `$store` subscription updates later, but `get(store)` during initialization snapshots the current value once. Likewise a Svelte 5 template tracks module state in `.svelte.ts`, while a script copy such as `const v = state.v` stays fixed. Seed both before mounting the child. Restore shared values on teardown so reopening starts clean.

**Pattern:** Create a `<ComponentName>Wrapper.svelte` that:

1. Calls `setContext()` for any required Svelte contexts
2. Calls `store.set()` with mock data for every Svelte 4
   `writable()` store the component imports, and sets mock
   values on the properties of any runes module state
   (`.svelte.ts`) it reads
3. Wraps children in a layout div with a fixed `max-width`, as in the example below

Put the wrapper and inline props inside `<Story asChild>`. For decorators use `() => ({ Component: MyComponentWrapper })`. Storybook 11 also accepts a component function. On 10 a bare return can lose the wrapper in Vitest and render the meta component without props. For missing context, empty or duplicate content and render errors, see `svelte-5:storybook-vitest` (`references/storybook-decorator.md`).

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

A no-op hides wrong types. For critical callbacks such as onChange, onSubmit and onSelect, capture arguments with a spy. In `play`, trigger the action and assert the exact payload and call count. See `svelte-5:storybook-vitest`, “.stories.svelte + play”.

## A story excluded from tests still needs a browser check

For `!test` or a custom opt-out, immediately open the story in Playwright MCP. Select it in the sidebar, wait for the intended content, take a screenshot and check for zero console errors. Vitest skips this coverage.
