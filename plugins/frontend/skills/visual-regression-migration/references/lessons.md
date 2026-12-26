# Decide whether a pair proves the scheduled state

These rules describe the bundled scorer. For another runner, state its thresholds and coverage definition explicitly.

## Capture both sides

When a selector, request, permission, story assertion or geometry check fails, preserve the PNG, DOM dump, bounds, scopes and notes under the scheduled key. If navigation destroys the context, screenshot the surviving page. If no pixels can be obtained, retain the row with the exact error and missing side.

Measure the target's painted content box on both sides at CSS scale. A whole PNG or measured target with one RGBA colour in at least 99.9% of its area is blank, and identical blank images prove no visible state. An empty or unmeasured box is unproven. Check visible text and element edges against all four image edges, including fractional negative left/top, because a wider bitmap cannot recover negative overflow. A full-page image clips content inside an independently scrolling panel, so expand scroll containers on both trees and check the header and the last expected row.

Compare the terminal state, fixture-backed row, route, account, loading/error indicators and completed requests before comparing pixels. The same 403 on both trees fails a protected-page case. A spinner, unbooted map, differing open menu, missing data replay, destroyed execution context or unknown bounds leaves the case unproven. A crop or a failed font or image request may pass only on a nonblank pair with zero differing pixels and no other problem.

## Stories and account variants

Wait for successful story completion, including play. The initial render can precede the asserted state. A blank final stays failed. Without `captureAt`, the scorer can use the driver’s or an imported initial pair for render-only scoring only if the scorer classifies the final pair as blank, both captures succeed, their pixels match exactly and the other capture checks pass. Matching blank final viewports are allowed. A blank overlay blocks fallback. Both initials must pass content, state and evidence checks. Match fixture hashes across trees within each phase. Recompute each `inputsHash` from its setup and fixture hashes. Require one `setupHash` throughout and match each tree’s full revision, viewport width and harness hash across phases. On each tree, bind the initial `finalInputsHash` to the final `inputsHash`. Keep the blank final and its note and label the render-only result.

For role-dependent views, read how the backend maps roles and tenant flags to grants (its configuration or role definitions) before choosing an account, because the tenant controls which roles can supply a grant (use the documented test identities when available). In the session-introspection response, check the tenant id, the user id, the plan or tenant-feature claim and every grant the row consumes before recording or replay, because a matching permission error can look like a successful comparison. Keep the default account on unaffected rows, and scope fixture keys and sessions to the selected identity. If no account satisfies the row, retain its diagnostic capture and missing grant. A separate permitted story can witness the component while the route remains failed.

Record only verified read-only GET endpoints, after authentication and explicit selection. Deny writes, including mutating GETs, and replay other methods only from existing safe fixtures. Strip authorization and cookie headers and redact live tokens in session responses and nested payloads before serialization or base64 encoding. Check recorded bodies after decoding.

## Score and report

A proven pair has two identified PNGs of the scheduled state, matched inputs, completed capture evidence, nonblank content on each side and pixel accuracy at or above the pinned threshold (100% by default), measured as identical RGBA pixels divided by the union of pixel positions. In Vitest, expose each failure with its reason and all available images.

Accuracy is proven pairs divided by all scheduled pairs. Coverage is the number of in-scope components with at least one checked, nonblank pair captured on both trees and no attributed blank or unchecked pairs, divided by the full component inventory. A pair counts when the schedule attributes it to the component or a current assessment lists the component as a visible witness. Count each component once. A pair is blank if either side's PNG or target reaches the blank threshold, even if it also failed another check. If any pair lacks a blank check, show the confirmed and the unchecked count in the same cell. One blank or unchecked pair makes every component attributed to it uncovered, even when another pair qualifies.

An empty candidate scope list alone cannot establish that a style block is absent.

The stats block shows both the signed numerator change and signed percentage-point change for rates and signed counts for the other rows, so lost proof shows during reruns. Vitest registers one test per scheduled pair and one failing test per uncovered component. For UI counts use the [review results](scripts.md#read-the-classified-report) after applying decisions, with filters cleared.

| Proof | Now | Change |
| --- | --- | --- |
| Accuracy (proven pairs) | P/S (%) | ±count, ±pp |
| Coverage | C/T (%) | ±count, ±pp |
| Blank pairs | B | ±count |
| Vitest UI FAIL | Failed review pairs + uncovered components | ±count |

## Attributing differences

- Name the candidate by its full tree identity, not by HEAD and a dirty-file count, or the record cannot cover CSS pushed afterwards.
- To explain a failed pair, rerun that key on both trees in a fresh run directory outside the directories the final scoring reads, with the same frozen harness copy, schedule entry and env, then compare the new sidecars and PNGs with the failed ones. Add logging to a copy of the harness when they do not show the cause. A hand-written browser probe misses the scheduled clip root, the phase gate and the settle steps, so its result is never reported as an explanation.
- Run a key several times on one tree before attributing a size difference to the tree. A height animation still running when the harness pins the scroll container can produce two heights on one tree.
