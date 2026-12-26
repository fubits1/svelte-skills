---
name: visual-regression-migration
description: Compares before/after screenshots and scores visual regressions. Use for UI changes, migrations, Storybook and app comparisons or report reviews.
---

# Compare visible changes

One screenshot needs one capture. For live views use `frontend:browser` when available, otherwise a permitted browser that preserves the requested state. For an existing run, start at [review](#review).

## Compare a pair

1. Reuse supplied originals. For new captures, match action, data, viewport, scale and crop at each width. Use an authorized reference build if needed. Report missing evidence without reverting changes.
2. Open both images. Check the target, four edges, scroll regions and completed requests. Matching blanks, loaders or login redirects cannot prove the intended state. Check [motion and data](references/pitfalls.md) if unstable.
3. Report dimensions and compare decoded RGBA at matching coordinates. Count missing positions as differences. Link originals and diff. Give the changed count and location when measurable.
4. Separate observation from cause. For example, an 18px shift alone cannot identify the CSS rule. Compare bounds and computed styles with `frontend:pixel-perfect` when available. Only fix when requested, then remeasure.

## Run a suite

1. Follow project guidance. Trace changed components and shared styles to consumers. Pin [stories, routes, variants](references/manifest.md), widths, media, fixtures, expected outcomes and thresholds.
2. Freeze both trees, builds, runner, data, schedule and component inventory. Keep outputs outside measured inputs. Prefer the project runner. Check [bundled runner requirements](references/scripts.md) before using it.
3. Pilot each affected capture path at one scheduled width. Measure affected elements on both builds and inspect each pair. Require a passing same-build control and a failing deliberate change. Resolve shared failures before scaling.
4. Record on the designated source and replay on both sides. Retain the first error, key and diagnostic image for failed cases. Continue independent cases.

## Review

1. Score every scheduled key, including missing images. Report [accuracy, coverage, blanks and unchecked cases](references/lessons.md), report path and numeric failures. Separate measured results from owner decisions.
2. Inspect every differing view, including scroll and overlays. See [Vitest review](references/scripts.md#read-the-classified-report).
3. [Investigate failures](references/lessons.md#attributing-differences). Preserve attempts, [rerun affected cases](references/scripts.md#review-and-repair) in fresh output and rescore the frozen schedule. Only the owner promotes baselines.
