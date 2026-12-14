# Storybook wiring for Svelte CSF

Check MSW and `msw-storybook-addon` separately. The [addon migration guide](https://github.com/mswjs/msw-storybook-addon/blob/main/MIGRATION.md) covers addon APIs. [MSW’s start options](https://mswjs.io/docs/api/setup-worker/start) govern the worker.

## Contents

- Setup order
- The `preview.ts` loader
- Where the baseline lives
- Per-story overrides
- Preview annotations
- Svelte codemod limits

## Setup order

1. For a requested setup install `pnpm add -D msw msw-storybook-addon`. These examples use Storybook 11, addon 3 and MSW 3. Check `pnpm view @storybook/sveltekit@<version> peerDependencies.vite` and `pnpm view @storybook/addon-vitest@<version> peerDependencies.vitest`.
2. Keep the existing preview format. Use the loader below for plain CSF 3 or the [addon’s factory setup](https://github.com/mswjs/msw-storybook-addon#readme) with `addonMsw(setup)` for a factory preview. A network mock needs no story conversion. Include `".storybook/**/*.ts"` in the checking tsconfig. A bare `".storybook"` can miss the preview.
3. Check `/mockServiceWorker.js` on Storybook’s origin. See “The worker script” in `SKILL.md` for dev, browser tests and static builds.
4. Put defaults in `setupWorker` and overrides in each story’s `beforeEach`. A hook cannot intercept a request that already ran at preview import.
5. Run `pnpm exec vitest run --project storybook --silent=false` with the project name and optionally a story file. Resolve every unhandled application request before the three runs in “Verify”.

## The `preview.ts` loader

```ts
// .storybook/preview.ts
import { setupWorker } from "msw/browser";
import { mswLoader } from "msw-storybook-addon/csf3";
import { storybookHandlers } from "../src/mocks";

async function setup() {
  const worker = setupWorker(...storybookHandlers); // the baseline resetHandlers() restores to
  await worker.start({ onUnhandledFrame: "warn", quiet: true });
  return worker;
}

export default {
  loaders: [mswLoader(setup)],
};
```

The addon’s default setup uses `quiet: true` and an MSW 2 `onUnhandledRequest` filter. The addon keeps `isCommonStorybookRequest` private. MSW 3 reads `onUnhandledFrame` instead. Use [the MSW 3 reference](msw-3.md) for callback types and `msw/graphql` imports. The [MSW integration guide](https://mswjs.io/guides/integrations/storybook) shows older parameter overrides. Check imports in [Storybook’s network examples](https://storybook.js.org/docs/writing-stories/mocking-data-and-modules/mocking-network-requests) against both installed majors.

If unhandled Storybook or Svelte module requests obscure API warnings, filter only known infrastructure. This callback replaces the default asset filter.

```ts
import { isCommonAssetRequest } from "msw";

// the addon's Storybook-request pattern from its src/addon.ts, plus .svelte modules
const storybookRequest =
  /\.eot$|\.mdx$|sb-common-assets|__webpack_hmr|iframe.html|sb-vite|@vite|@react-refresh|\/virtual:|\.stories\.|\.svelte$/;

// inside the setup function passed to mswLoader(...)
await worker.start({
  quiet: true,
  onUnhandledFrame({ frame, defaults }) {
    if (frame.protocol !== "http") return defaults.warn();
    const { request } = frame.data as { request: Request };
    const path = new URL(request.url).pathname;
    if (path.startsWith("/api/")) return defaults.warn();
    // a custom callback replaces msw's built-in asset skip
    if (isCommonAssetRequest(request)) return;
    // the pathname, so ?svelte&type=style&lang.css and ?t= queries still match
    if (storybookRequest.test(path)) return;
    defaults.warn();
  },
});
```

Match the pathname so `Thing.svelte?svelte&type=style&lang.css` matches `\.svelte$`. The addon pattern alone misses component modules. `isCommonAssetRequest` can silence API paths such as `/api/items.json`. Check API prefixes before filtering assets when those paths matter. Keep warnings for unmocked WebSockets.

- For `storybook build`, commit the worker in Kit’s `static/` (`pnpm exec msw init static --save`) or Vite’s `publicDir` (`public/` by default). Storybook reads `publicDir` from the Vite config before `sveltekit()` sets it from `files.assets`. Add any other worker directory to `staticDirs` in `.storybook/main.ts`, e.g. `staticDirs: ['../assets']` for `files.assets: 'assets'`. Check the [Vitest publicDir](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#how-do-i-ensure-my-tests-can-find-assets-in-the-public-directory) separately.
- Importing `msw-storybook-addon/csf3` supplies types for `parameters.msw` and `context.msw`. If stories compile separately, include `"types": ["$app/types", "msw-storybook-addon/csf3"]` on Kit. For context alone use `msw-storybook-addon/types`.
- Node rendering requires custom `setupServer` wiring and a type cast for the worker return type. See the migration guide.
- If navigating a controlled `iframe.html` tab to the manager logs `GET /?path=...` and hangs on loading, open the manager in a new page.

## Where the baseline lives

1. `mswLoader` caches the worker. Before each story it calls [resetHandlers()](https://mswjs.io/docs/api/setup-worker/reset-handlers) to restore the `setupWorker(...storybookHandlers)` defaults.
2. It prepends legacy `parameters.msw` handlers using `worker.use`. Storybook’s `combineParameters` replaces arrays, including `{ handlers: [...] }`, so preview parameters can disappear. Named records such as `{ handlers: { auth: [...], feed: [...] } }` merge by key.
3. Preview, meta and story hooks run after loaders. A preview hook that prepends defaults can shadow the story’s legacy overrides. Keep defaults in the worker.

## Per-story overrides

On addon 3 use `beforeEach={({ msw }) => { msw.use(...) }}`. Create stateful handlers and counters inside that hook. Resetting handlers cannot rewind a module variable. Repeat the interaction with **Reload story** in the same tab, then check a sibling against its defaults.

## Preview annotations

Addon 3 still reads deprecated `parameters.msw` on the CSF 3 loader path. The loader warns for `csfFactory`, never for `parameters.msw` alone. Keep it until every legacy and generated override has a replacement. Annotations ignore those parameters and reset handlers on cleanup. Migrate every override, including [loader-generated handlers](handlers.md), before upgrading beyond addon 3. The migration guide schedules loader removal for the next major. Skip unrelated `storybook automigrate csf-factories` suggestions.

1. For a plain preview switching to annotations, replace `mswLoader()` with `createPreviewAnnotations(setup)` from `msw-storybook-addon/preview`. If the preview already has a hook, run the addon first. Spreading two `beforeEach` properties loses one. Flatten the optional hook or array:

   ```ts
   // @storybook/sveltekit on SvelteKit, @storybook/svelte-vite otherwise
   import type { Preview, StoryContext } from "@storybook/sveltekit";
   import { createPreviewAnnotations } from "msw-storybook-addon/preview";

   // setup: the function from the preview.ts loader snippet
   const msw = createPreviewAnnotations(setup);

   function yourBeforeEach(context: StoryContext) {
     // context.msw is set here
   }

   const preview: Preview = {
     beforeEach: [msw.beforeEach ?? [], yourBeforeEach].flat(),
   };

   export default preview;
   ```

2. Register each story’s overrides through `beforeEach({ msw })`.
3. If optimization triggers `Vitest failed to find the current suite`, check the exact late import (`msw-storybook-addon/preview` or `msw-storybook-addon/csf3`) and add only the confirmed entry to the Storybook project’s `optimizeDeps.include`. Repeat the cold run. See `svelte-5:storybook-vitest` and the [Vitest addon guide](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon).
4. Avoid competing registrations. Remove the default addon from `.storybook/main.ts` when supplying custom annotations. Both use a shared worker and skip setup when `context.msw` exists. With the loader, that field is already set before the hooks run.

## Svelte codemod limits

1. Inspect the installed bin. Use `pnpm exec msw-storybook-addon migrate --dry-run` when available. Avoid `npx msw-storybook-migrate`, which can fetch a different package.
2. Review preview and JS/TS changes. The default `**/*.{stories,story}.{js,jsx,ts,tsx,mjs,mjsx,mts,mtsx}` glob omits Svelte. A config change alongside `No story files matched glob` leaves Svelte stories untouched.
3. Inspect each `.stories.svelte` file yourself. Extending `--glob` does not add a Svelte parser. Check the diff even for files reported as `already up to date`. Follow the [migration checklist](migrate-2-to-3.md).
