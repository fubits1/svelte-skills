---
name: visual-regression-migration
description: Proves that a CSS cleanup, component refactor, framework migration or dependency change preserves how a web frontend looks. Use to plan, capture, score or report visual regression comparisons of Storybook stories and app routes and states.
---

# Prove a visual migration

For a new comparison, follow the steps in order. For an audit of an existing run, start with its frozen schedule, inventory and classified report, then apply the Score and Report steps to those files.

## Run the scripts from a copy

The scripts import `playwright` and `storybook` (and `vitest` plus `@vitest/browser-playwright` for Vitest runs) as bare packages, and resolve `sharp`, `svelte` and `postcss-scss` from the project named by `VRT_PROJECT`. An installed skill folder has no `node_modules`, so run the scripts from a copy:

1. Create a gitignored scratch folder inside the project under test and name it `harness-copy-<id>`, because the score report records that name. The commands below call it `$HARNESS`.
2. Copy the skill's whole `scripts/` folder (the scripts hash their sibling files) and `references/stylesheet-queries.mjs` into it:

   ```sh
   mkdir -p "$HARNESS/references"
   cp -R "${CLAUDE_SKILL_DIR}/scripts" "$HARNESS/scripts"
   cp "${CLAUDE_SKILL_DIR}/references/stylesheet-queries.mjs" "$HARNESS/references/"
   ```

3. Make the packages resolvable from the copy: either keep the copy below a `node_modules` that has them, or install `playwright` and `storybook` (and the Vitest packages for Vitest runs) next to it. The copy's tests also import `msw`, `msw-storybook-addon` and `stylelint`.
4. Set `VRT_PROJECT` to the candidate checkout, which must provide `sharp`, `svelte` and `postcss-scss` (or set `VRT_SHARP` and `VRT_SCSS_PARSER`), and run every script from the copy as `node scripts/NAME.mjs`.
5. Run the copy's test suite with `VRT_PROJECT` set, from its `scripts/` folder: `node --test`.

Use Node 25 or newer. The scripts use `import.meta.main`, which needs Node 24.2 or newer, and the `Uint8Array` base64 methods, which are expected to need Node 25.

## 1. Plan

Read the project's contributor or agent instructions (for example `AGENTS.md` or `CLAUDE.md`), if any. Inventory the changed components and trace shared styles to their consumers. Schedule the requested stories, routes and visible states at the widths and media the owner sets for this run, and pin each fixture, expected visible result and pixel threshold before seeing any image ([manifest](references/manifest.md)). Give add and edit of a list-style editor, and every permission or tenant-feature variant, a case of its own ([state and variant cases](references/manifest.md#plan-state-and-variant-cases)). Content inside an iframe is out of scope: leave iframe-only targets such as an embedded page off the schedule and keep the frame element and its surrounding page in scheduled captures.

## 2. Freeze

Keep run output and analysis scripts in a gitignored scratch directory the user names, never the OS temp directory, and durable documentation in the project's documentation folder. Freeze the schedule and the distinct component inventory as the denominators, record each tree's identity, and arm the failure monitor and the stats monitor before launch ([tree identity](references/scripts.md#prepare-the-trees-and-inventory), [freeze and monitor commands](references/scripts.md#freeze-the-inputs-and-arm-both-watches)). Run `df -h .` on the output volume before every capture run, and defer when the pilot's storage estimate will not fit. Serve each tree's app build the way production does (the project's start command) and record the command. When the Storybook global-style entry differs between the trees, [build the candidate with `build-binding.mjs`](references/scripts.md#build-the-candidate-for-a-changed-global-style-entry).

## 3. Pilot

Measure every element a source change touches on both trees in a browser you can script, and fix the source until the measurements match: a capture run cannot show whether a fix works, and a run on a wrong fix is expensive and void. Then capture the touched components at one scheduled width on both trees, open the PNGs, inspect the target and all four edges, and confirm that the same-tree control passes and a deliberately changed image fails before starting the full schedule ([pilot procedure](references/scripts.md#pilot-before-every-full-run)).

## 4. Capture

Read the [capture pitfalls](references/pitfalls.md) before the first full run. Serve each tree, then run `node scripts/capture.mjs PLAN NEW_RUN TREE EXPECTED_COMMIT FIXTURE_DIR record|replay` for the base and the candidate as shown in the [pilot procedure](references/scripts.md#pilot-before-every-full-run). The capture driver records fixtures on the scheduled source and replays them on both trees under the scheduled identity. If a precondition fails, attempt a diagnostic capture, note the reason on the pair and continue. The case stays in the schedule and gives no component coverage while unproven ([capture evidence](references/lessons.md#capture-both-sides)).

## 5. Score

Score every scheduled key, including missing captures. The [pair checks](references/lessons.md#capture-both-sides) decide whether a pair proves its state, and the [score rules](references/lessons.md#score-and-report) define accuracy, coverage and blank pairs.

## 6. Report

On each score update, print the monitor's [stats table](references/lessons.md#score-and-report). Report each measured number, never a sentence in its place. After every score, restart the Vitest UI, which reads the report only at start, then give the report path and its numeric fail count ([report lookup](references/scripts.md#read-the-classified-report)). Preserve failed evidence, repair affected keys in fresh supplemental directories and rescore the frozen schedule ([review and repair](references/scripts.md#review-and-repair)). The owner chooses baseline promotions. To explain a failed pair, follow [attributing differences](references/lessons.md#attributing-differences).
