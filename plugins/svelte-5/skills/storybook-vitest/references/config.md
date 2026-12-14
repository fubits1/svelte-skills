# Config, setup, CLI and plugin options

## Contents

- Vitest config file
- Setup (`@storybook/addon-vitest`)
- CLI & scripts
- FAQ links
- Plugin options (quick)

## Vitest config file

- Use a **dedicated `vitest.config.{ts,mts,js,mjs}`** at the package root (per monorepo package). Put **`storybookTest`** and **`test.projects`** here
- Storybook docs recommend a **separate [test project](https://vitest.dev/guide/projects)** for Storybook vs other tests ([manual setup](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#manual-setup-advanced))
- Do not define `test` in `vite.config` if that config is extended/merged for Vitest: the FAQ's merge problem is **Vite's `test` field**, not `mergeConfig` itself
- Every inline project **inherits the merged root config by default** (the [official example](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#example-configuration-files) writes `extends: true` anyway). With a `mergeConfig(vite.config, …)` root, sibling node/browser projects get the root's Vite plugins and root `setupFiles` too; a plain node project that must not get them needs **`extends: false`**. Alternative: root `defineConfig({ test: { projects: [{ extends: './vite.config.ts', … }] } })` with **no** `test` in Vite: same isolation goal
- Do not add the root's plugins (e.g. `svelte()`, `sveltekit()`) to the storybook project. They are inherited; a duplicate compiles components twice and fails with a `vite-plugin-svelte:compile` error such as `'new.target' can only be used in functions and class static block`. Leave `extends` unset: an explicit `extends: true` hides Vitest's "applies the same plugin multiple times" warning
- Gate: if there is **no** `vitest.config.*` and the only Vitest config is a **`test:` block in `vite.config`** (or there is no Vitest file), **ask** before adding the addon whether to introduce `vitest.config.ts` and move `test` out of Vite
- Isolation: if **`vite.config` defines `test`**, it **merges** into configs that extend that Vite file and can break Storybook tests: **move `test` to `vitest.config`** ([FAQ](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#how-do-i-isolate-storybook-tests-from-others)). **`mergeConfig(viteConfig, defineConfig({ test: … }))` in `vitest.config.ts` is the pattern Storybook documents** as long as **Vite does not own `test`**

## Setup (`@storybook/addon-vitest`)

1. Apply the Gate and Isolation rules above. If a project in `vite.config.ts` extends that same file (e.g. `sv add vitest`), stop. This layout is unsupported. Outside the fresh Kit case below, stop if creating a separate Vitest config or moving an existing `test` block is necessary. Confirm authorization before installing packages, downloading Chromium or editing scripts. Otherwise give the commands.
2. Follow [SETUP.md](https://github.com/fubits1/svelte-skills/blob/main/SETUP.md#manual-storybook-setup) for framework setup, Svelte story discovery. For a fresh SvelteKit project without Vitest config, the alternative `pnpm dlx sv@latest add storybook` is interactive. Check the generated addon and `storybookTest()` project. If either is missing, continue at step 3. Otherwise check peers in step 4 before moving anything. If agreed, move the generated `test` block to `vitest.config.ts` with its imports and helpers (`storybookTest`, `playwright`, `path`, `fileURLToPath`, `dirname`). Keep helpers Vite still uses. Remove the obsolete `/// <reference types="vitest/config" />` there.
3. Check `pnpm ls @storybook/addon-vitest storybook vitest`. If the addon is missing, get agreement before letting [automatic installation](https://storybook.js.org/docs/addons/install-addons#automatic-installation) edit config with `pnpm exec storybook add @storybook/addon-vitest`. Recheck both the dependency and project. For manual installation first require the layout in step 5 and check the target version’s peers in step 4. Then run `pnpm add -D @storybook/addon-vitest@<version>` at the installed Storybook version.
4. Run `pnpm view @storybook/addon-vitest@<version> peerDependencies`. Before manual installation use the target Storybook version. For an installed addon use its actual version. Stop and ask if installation left the addon absent, Vitest 5 is missing or the peers exclude your Storybook, Vitest or browser packages.
5. For manual wiring require `test.projects` in `vitest.config.*` and no `test` in Vite. Register the addon once in `.storybook/main.ts`. If the project is missing, add the Storybook entry, imports and directory helper from “Vitest 5 shape” below. Check root Svelte plugin inheritance if import analysis fails with `Failed to parse source for import analysis`. Remove redundant `extends: true`.
6. Run `pnpm ls vitest @vitest/browser-playwright playwright`. For a missing or mismatched provider use `pnpm add -D @vitest/browser-playwright@<the installed vitest version>`. Install missing Playwright with `pnpm add -D playwright`. Run `pnpm exec playwright install chromium` ([Linux CI](https://playwright.dev/docs/browsers#install-browsers) uses `pnpm exec playwright install --with-deps chromium`).
7. Add the missing `test:storybook` script from “CLI & scripts”. Configure network mocks first if needed (`svelte-5:msw`). Run `pnpm test:storybook` with the `svelte-5:vitest` flake checks.

**Manual** wiring follows [example configuration files](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#example-configuration-files). The example uses **`mergeConfig(viteConfig, defineConfig({ test: { projects: […] } }))`** and a Storybook project with **`extends: true`**. That is the default, and writing it out hides the duplicate-plugin warning, so the config below leaves it out.

- Storybook 11 injects `@storybook/addon-vitest/internal/setup-file` and `setup-file-with-project-annotations`.
- Move custom annotations such as `parameters.layout` into `.storybook/preview.ts`. Keep other parameters. Remove `setProjectAnnotations` from the addon project’s `setupFiles`. If a plain Vitest project uses portable stories directly, keep the call in a setup file registered only with that project. Keep unrelated imports such as timezone setup in `setupFiles` for every project that needs them. Drop only empty files and their registrations.
- Match `storybookScript` to the `package.json` script, e.g. `pnpm storybook --ci`. Prefix it with mock data or environment setup when watch mode needs the same steps as development.
- `storybookUrl`: default **`http://localhost:6006`**: must be **reachable** for failure links ([debugging](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#debugging)). Set it when your Storybook runs on another URL. Which `storybookUrl` to set for a `storybook` script without `-p` or `--port` is not covered here. For **CI**, set the **full URL** of the **published** Storybook (including **path prefix** if hosted under a subpath) so output links work ([CI](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#in-ci), [Testing in CI](https://storybook.js.org/docs/writing-tests/in-ci#21-debug-test-failures))
- `storybookScript` behavior: in **watch** mode, the plugin starts Storybook via this script **only if** nothing is already available at **`storybookUrl`** ([API](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#storybookscript))

**Vitest 5 shape (aligned with Storybook doc; add sibling `projects` for node/browser/etc.):**

```typescript
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import type { ConfigEnv, UserConfig, UserConfigExport } from "vite";
import { playwright } from "@vitest/browser-playwright";
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import vite from "./vite.config";

const dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * widened to UserConfigExport: with the object type defineConfig() returns,
 * the function branch narrows to never and the call fails with TS2349
 */
const viteExport: UserConfigExport = vite;
async function resolveViteConfig(env: ConfigEnv): Promise<UserConfig> {
  return typeof viteExport === "function" ? viteExport(env) : viteExport;
}

const testConfig: UserConfig = {
  test: {
    projects: [
      // … other projects (node, browser) …
      {
        plugins: [
          storybookTest({
            configDir: path.join(dirname, ".storybook"),
            storybookScript: "pnpm storybook --ci",
          }),
        ],
        /**
         * pre-bundle the deps that trigger an optimizeDeps reload mid-test
         * ("Vitest failed to find the current suite")
         *
         * copy each specifier verbatim from your own imports. On Vite 8, an
         * unexported subpath of an installed package aborts the run before any
         * test executes, a package that is not installed only warns, and an
         * entry that resolves but is not the one you import passes while
         * pre-bundling the wrong module
         *
         * If MSW triggers a reload, include the subpath you import.
         * Use msw-storybook-addon/csf3 for mswLoader or msw-storybook-addon/preview
         * for createPreviewAnnotations (svelte-5:msw, references/storybook.md).
         */
        optimizeDeps: {
          include: [
            "@storybook/addon-docs",
          ],
        },
        test: {
          name: "storybook",
          // no setupFiles: the plugin auto-applies preview annotations (see setupFiles note above)
          browser: {
            enabled: true,
            headless: true,
            provider: playwright({}),
            instances: [{ browser: "chromium" }],
          },
        },
      },
    ],
  },
};

// a function export also covers a vite.config that exports defineConfig(({ mode }) => …)
export default defineConfig(async (configEnv) =>
  mergeConfig(await resolveViteConfig(configEnv), testConfig),
);
```

## CLI & scripts

[`vitest` CLI](https://vitest.dev/guide/cli.html), default **watch**; use **`vitest run`** in CI.

Docs example: **`vitest --project=storybook`** ([CLI](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#cli)). [`SETUP.md`](https://github.com/fubits1/svelte-skills/blob/main/SETUP.md) runs **`--project storybook`** from a **dedicated script** and keeps **`test:unit`** on **node + browser**, with `validate` running both; the addon does not require that split. The script names below match `SETUP.md` and the `frontend` skills:

```json
{
  "scripts": {
    "test:unit": "vitest run --project node --project browser",
    "test:storybook": "vitest run --project storybook --silent",
    "test:story": "node --experimental-strip-types scripts/bin/test-story.ts"
  }
}
```

**`--silent`:** run storybook tests with `--silent` (`test:storybook` above and `pnpm test:story` pass it). Without it, the errors are buried in console output from the stories and msw's warnings, plus msw's request logs when a setup leaves out `quiet: true` in `worker.start`. Vitest's `default` reporter prints that output for every story. When an AI agent runs Vitest and neither the config nor the CLI sets a reporter, Vitest uses its `minimal` reporter (`silent: 'passed-only'`), which prints it for failing stories only. `--silent` hides all of it, msw's unhandled-request warnings included, for failing stories too. To find a missing fixture, rerun with `pnpm exec vitest run --project storybook --silent=false`, with a story file `<file>` appended once you know which one makes the request (`svelte-5:msw`).

**Debugging failures, `props_invalid_value`, and a decorator that works in the Storybook UI but not in the Vitest run:** [storybook-decorator.md](storybook-decorator.md).

[Vitest IDE](https://vitest.dev/guide/ide.html) can run/debug these tests from the editor.

## FAQ links

- CLI / Vitest vs Storybook Interactions panel can disagree: different environments ([docs](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#what-happens-when-there-are-different-test-results-in-multiple-environments))
- Vitest internal errors: read the error in the Storybook UI's testing widget and in the console; [Vitest common errors](https://vitest.dev/guide/common-errors.html)
- Non-default `public` dir: set [`publicDir`](https://vitejs.dev/config/shared-options.html#publicdir) ([FAQ](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#how-do-i-ensure-my-tests-can-find-assets-in-the-public-directory))
- CI: dynamic import / iframe: `test.isolate: false` and/or `--shard=i/n`. Without isolation, several files share one page, so state on `globalThis`, such as a started msw worker, carries over between them (`svelte-5:msw`); sharding splits by file, so it does not help failures concentrated in one file ([FAQ](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#why-do-my-tests-fail-in-ci-with-failed-to-fetch-dynamically-imported-module-or-cannot-connect-to-the-iframe), [sharding](https://vitest.dev/guide/improving-performance.html#sharding))
- Playwright (WebGL / maps / Canvas): optional `browser.provider: playwright({ launchOptions: { args: … } })` per [Vitest browser](https://vitest.dev/config/#browser-playwright): not in Storybook's doc, but common for headless Chromium

## Plugin options (quick)

| Option | Notes |
| --- | --- |
| `configDir` | Storybook config directory (default **`.storybook`**) ([API](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#configdir)) |
| `tags` | `{ include, exclude, skip }`, defaults **`include: ['test']`**, `exclude: []`, `skip: []`; exclude wins for the same tag in both ([API](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#tags)) |
| `storybookScript` | Command to start Storybook; used in watch when `storybookUrl` is not already up ([API](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#storybookscript)) |
| `storybookUrl` | Used for checks + **failure links** in output ([API](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#storybookurl)) |
| `disableAddonDocs` | Default **`true`**, MDX mocked unless you need real MDX parsing in tests ([API](https://storybook.js.org/docs/writing-tests/integrations/vitest-addon#disableaddondocs)) |
