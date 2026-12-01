# Run the migration harness

Run every command below from the root of the harness copy that [SKILL.md](../SKILL.md#run-the-scripts-from-a-copy) describes (`$HARNESS`), so that `node scripts/NAME.mjs` and `node references/stylesheet-queries.mjs` resolve. Run `build-binding.mjs` from the candidate checkout instead, as its section says.

## Contents

- [Prepare the trees and inventory](#prepare-the-trees-and-inventory)
- [Inspect installed stylesheets](#inspect-installed-stylesheets)
- [Build the candidate for a changed global style entry](#build-the-candidate-for-a-changed-global-style-entry)
- [Plan and run controls](#plan-and-run-controls)
- [Freeze the inputs and arm both watches](#freeze-the-inputs-and-arm-both-watches)
- [Pilot before every full run](#pilot-before-every-full-run)
- [Diagnose candidate reloads](#diagnose-candidate-reloads)
- [Bundled offline scoring](#bundled-offline-scoring)
- [Read the classified report](#read-the-classified-report)
- [Review and repair](#review-and-repair)

## Prepare the trees and inventory

Use the project's Node version to build each checkout, and install its dependencies with the project's package manager and lockfile (for example `pnpm install --frozen-lockfile`). Run the copied scripts with Node 25 or newer. Capture needs `lsof` on PATH, so it runs on macOS and Linux. For a transitive Sharp or postcss-scss install, set `VRT_SHARP` or `VRT_SCSS_PARSER` to the absolute package directory.

Resolve both revisions before creating a checkout. The candidate defaults to the starting HEAD. For the parent of a named file change, match the change in `git log --follow -p -- <path>` and take its first parent. An explicitly isolated change uses the matching commit as candidate. Record the matched patch, both full SHAs and the reasoning in the run notes. Set `PROJECT`, `BASE` and `RUN` to fresh paths in an ignored workspace directory outside `VRT_INPUTS`, then run from the repository root (the example `VRT_INPUTS` fits a SvelteKit project):

```sh
REPO=$PWD
mkdir "$RUN"
git -C "$REPO" worktree add --detach "$BASE" "$BASE_REV"
git -C "$REPO" worktree add --detach "$PROJECT" "$CANDIDATE_REV"
git -C "$BASE" rev-parse HEAD
git -C "$PROJECT" rev-parse HEAD
git -C "$REPO" diff --name-status --find-renames "$BASE_REV" "$CANDIDATE_REV"
export VRT_PROJECT="$PROJECT"
export VRT_BASE="$BASE"
export VRT_INPUTS='["src","static","public",".storybook","package.json","pnpm-lock.yaml","vite.config.ts","svelte.config.mjs"]'
df -h "$RUN"
```

`VRT_PROJECT` always points to the candidate, including during base controls. `VRT_INPUTS` lists every served source directory, asset directory and build config, without analysis-only scripts.

For an archive or plain copy, skip the worktree commands, save its full source SHA as `BASE_REV` (`git get-tar-commit-id` for a Git tar archive) and set `VRT_BASE` to the copy. Inventory and capture refuse a base whose inputs differ from `BASE_REV`.

Build each tree's app or `storybook-static` before capturing it.

For each Storybook build, the operator passes `--config-dir .storybook` from that checkout. When running `capture.mjs` for stories, the operator sets `VRT_STORY_HARNESS` to the same checkout's `.storybook` directory. The build's provenance is unverified until the operator confirms which configuration produced it.

Build each scope map with that tree's compiler config. The map lists unique visible class tokens per component path. Check the tokens in the pilot, and use a stable visible marker when a token is absent or shared.

```sh
node scripts/inventory.mjs --scopes "$BASE" "$RUN/base-scopes.json" svelte.config.mjs
node scripts/inventory.mjs --scopes "$PROJECT" "$RUN/candidate-scopes.json" svelte.config.mjs
node scripts/inventory.mjs "$BASE_REV" "$PROJECT" "$RUN/base-scopes.json" "$RUN/candidate-scopes.json" "$RUN/targets.json" "$RUN/impact.json"
```

`impact.json` maps each changed shared input to its traced consumers, for example `{"src/theme.css":["src/Card.svelte","src/Menu.svelte"]}`. Every changed Svelte component enters the inventory, including markup-only edits. To exclude targets, pass a further JSON file mapping exact target paths to nonempty reasons after the impact file (`{}` for a component-only diff). The score report lists them under `exclusions`. When the migration's history holds an intermediate change that the endpoint diff lacks, add its targets with verified scope arrays to a new inventory file and use it for controls and scoring.

Each capture directory's `tree.json` records `revision` (full commit SHA), `index` (digest of staged entries), `workingDiff` (hash of the unstaged binary diff) and `untrackedHash`. Recompute the identity after capture, because a commit alone cannot identify working-tree changes. A mismatch invalidates the affected evidence even when HEAD still matches.

## Inspect installed stylesheets

The planner skips dependency directories. Trace an imported dependency stylesheet to the file each pinned build resolves and read it in each locked install, once with `$BASE` and once with `$PROJECT`:

```sh
node references/stylesheet-queries.mjs "$BASE" node_modules/some-lib/dist/some-lib.css
```

Follow nested imports, compare both installs for each affected consumer, including unchanged components, and map conditions to entries. A condition that no scheduled width matches, such as `width <= 768px`, is recorded as uncovered. For an unavailable install or sheet, record its version, path and error and keep the inventory open. For a map-library bump, check whether a canvas mask hides the only evidence for clustering.

## Build the candidate for a changed global style entry

When the Storybook global-style entry differs between the trees, run `node "$HARNESS/scripts/build-binding.mjs" CANDIDATE_REVISION NEW_OUTPUT NEW_MANIFEST` from the root of the pinned candidate checkout. Use the same source inputs as capture. The command builds into a fresh directory and records the candidate identity, preview, stylesheet import order and output file hashes. Use that build as the candidate's served Storybook. `plan.mjs` does not emit the case field `requireServedBuild`, so add `"requireServedBuild": true` by hand to the story case rows of `plan.json` that must run against this build, and place the approved manifest as `approved-storybook-build.json` in the directory above the candidate's capture run directory. `capture.mjs` reads both. Capture checks the actual document, script and stylesheet response bytes.

## Plan and run controls

The planner reads CSS, SCSS, PostCSS and Svelte style blocks under `VRT_INPUTS` on both trees. For other source formats or queries generated by mixins, imports or changed tokens, add both trees' compiled stylesheets and trace their consumers. Omit the two Storybook index arguments for an app-only plan. Choose a case key from the plan as `PILOT`.

```sh
node scripts/plan.mjs "$RUN/manifest.json" "$RUN/plan.json" "$RUN/base-index.json" "$RUN/candidate-index.json"
```

## Freeze the inputs and arm both watches

Send all chain output, screenshots, notes and monitor logs to an ignored run-output directory outside both input inventories, and keep every command's exit status, including through pipes. Freeze all inventoried files, route definitions, both harness directories and each runner on both trees from the first capture to the last, and checksum both harnesses before and after. After a runner edit, rerun base and candidate, because the runner's hash is part of the pairing evidence. Do not edit harness files while captures run. A writer edits only in an idle window that the person running the captures releases after all queued and running captures finish. A quiet log cannot grant that window.

Create the chain log and arm both watches in monitored terminals before starting either capture run:

```sh
tail -n 0 -F "$CHAIN_LOG" | rg --line-buffered -i '×|FAIL|(?:exit(?:ed)?(?: (?:code|status))?|status)[ =:]+[1-9]|missing PNG|ENOENT.*\.png|(?:identity|inventory|inputs|worktree|harness).*(?:abort|differ|chang|mismatch)|(?:abort|mismatch).*(?:identity|inventory)|Execution context was destroyed'
node scripts/proof-watch.mjs "$RUN/current-report.json" "$RUN/last-stats.json"
```

Verify that both watches reach the operator, so a stopped chain cannot look like a smaller successful run. The stats watch keeps a checkpoint for deltas across restarts and prints the [stats table](lessons.md#score-and-report) on each fresh score, so the score chain must publish each finished report atomically at the watched path. On an alert or a stall in scored pairs, inspect the first failed row, preserve its evidence and continue healthy rows.

An error route counts only when that error state is scheduled.

## Pilot before every full run

Run about ten representative stories and two routes at one scheduled width. Include a transient play state and overflowing content. Use a fresh browser context per case and side. Give each capture run a plan containing only its cases and a free port that is not the backend's port.

Put every pilot or diagnostic run outside the directories whose reports the final scoring reads. A final merge that takes the newest report per key lets a failing pilot replace a passing result. Create only the parent directory, because `capture.mjs` refuses an existing run directory, even if empty.

Keep the run inputs (`targets.json`, and for app plans the seed folder named by `VRT_SEED_DIR`) with `$RUN`, and keep the pinned `BASE_REV`. Serve the tree being captured at the local `STORY_URL` or `APP_URL`; capture checks that the listener's working directory is that tree. Stories also need `VRT_STORY_HARNESS` and `API_PATHS`. Capture a story plan in `record` mode on the tree its fixtures come from, then in `replay` mode on both trees. Run the pilots from `$HARNESS`:

```sh
mkdir -p "$RUN/pilots"
node scripts/capture.mjs "$RUN/story-pilot.json" "$RUN/pilots/story-record" "$BASE" "$BASE_REV" "$RUN/pilots/story-fixtures" record
node scripts/capture.mjs "$RUN/story-pilot.json" "$RUN/pilots/story-base" "$BASE" "$BASE_REV" "$RUN/pilots/story-fixtures" replay
node scripts/capture.mjs "$RUN/story-pilot.json" "$RUN/pilots/story-candidate" "$PROJECT" "$CANDIDATE_REV" "$RUN/pilots/story-fixtures" replay
```

For a protected app plan, supply the account's login storage state in `AUTH_STATE`, a file you supply and never commit, and set `AUTH_READY` to a marker that is visible only in the authenticated app. App plans also need `LIVE_READS_MODULE`, a local module that exports `mayForward(method, url)`. In `record` mode, plans that specify `fixtureSource: "candidate"` record on the candidate and the others on the base. Both trees are then replayed and the replay captures are scored.

Set the optional story case field `replyDelayMs` by hand on the case row in `plan.json` (`plan.mjs` does not emit it; `capture.mjs` forwards it to the fixtures) to delay each guarded MSW `MOCK_RESPONSE` by that many milliseconds when serving live story mocks, so debounced requests fire in a repeatable order.

Flag an MSW seed answer `optional: true` when only one tree sends the request or the backend cannot serve it.
A key accepts any count from its unflagged answer count through its total, so all-optional keys allow zero and unflagged keys require an exact count.
Count-aware replay waits only for unflagged answers.
Wherever you report the pair, state the real request difference the optional seed hides.

Capture both same-tree control inputs at the same origin (the same port). Run `node scripts/controls.mjs PLAN TARGETS NOISE_A NOISE_B NEW_OUT KEY` with the first capture as `NOISE_A`. On an origin mismatch, recapture at the reported origin. Confirm that a blank pair appears under Fail and supplies no coverage before scaling.

## Diagnose candidate reloads

A navigation-destroyed or incomplete row remains failed. Keep Vite stdout and stderr, and correlate the reload timestamp with the failing script pathname, the network error and the dependency cache metadata. If Vite logs a new dependency optimization at the failure, pre-optimize the candidate and repeat the pilot. Change `optimizeDeps.include` only for a demonstrated missing dependency.

## Bundled offline scoring

Score the full plan, including unsupported rows, with comma-separated capture directories per side. Captures without state, note or content-box sidecar evidence stay unproven. A threshold below 100 needs `--allow-threshold`.

```sh
export VRT_BASE_IDENTITY="$RUN/base/tree.json"
export VRT_CANDIDATE_IDENTITY="$RUN/candidate/tree.json"
node scripts/score.mjs "$RUN/plan.json" "$RUN/targets.json" "$RUN/base" "$RUN/candidate" "$RUN/compare" 99.9 --allow-threshold
```

## Read the classified report

The report is the scoring destination (`report.json`). For local review with `scripts/vitest.compare.config.mjs`, set `VRT_REPORT` to this file and confirm its pair keys and witness inventory match the frozen run. If the report is missing, name the path checked and mark the count unmeasured. For `proofVersion: 3`, read the failure total:

```sh
jq -e 'select(.proofVersion == 3) | ([.pairs[] | select(.passed != true)] | length) + (.uncovered | length)' "$VRT_REPORT"
```

## Review and repair

Inspect both PNGs, dump, notes and visible witnesses for each failed row, and classify each difference as capture, fixture/state or CSS from evidence. Repeat the pilot after a repair. Reconcile generations by case, phase, side, width, input hashes and pinned tree identity, show rejected generations with reasons, and count each scheduled case once.
