# Capture manifest

For the optional bundled runner, plan stories, routes and ordered states from the [inventory](scripts.md#prepare-the-trees-and-inventory) and save the versioned JSON with the migration. The planner rejects extra fields, so record in the run notes anything the schema cannot hold, such as the target paths and reasons for entries you add beyond the source diff.

## Choose screen widths

The owner sets the widths and media per run, recorded once in the top-level `widths` (CSS pixels) and `print` (which entries also get a print-media capture). Use requested widths or the project's agreed matrix. Include both sides of affected breakpoints where applicable. Ask only if a material coverage choice remains unresolved. An entry or pilot may select a subset.

Exclude logic-only exports before freezing the schedule and record why each has no visual case. The planner recognizes the `logic-only` tag. For untagged stories, select only visual exports.

The planner checks touched media conditions on both trees against each entry's widths and media. `uncovered` in `plan.json.manifest.json` names the entry, file, tree and condition each selection missed. A changed file applies to every entry unless import, route, story or prior capture evidence narrows its entry list. The optional top-level `breakpoints` object accepts:

```json
{
	"entriesByFile": { "src/Card.svelte": ["card", "catalog"] },
	"fontSize": 16,
	"conditions": { "(min-width: $tablet)": "(min-width: 768px)" },
	"containers": { "card": { "card-grid": { "selector": ".card-grid", "fontSize": 16 } } }
}
```

Resolve Sass variables, arithmetic and custom media against their source definitions before planning, with `base.conditions` and `candidate.conditions` for tree-specific resolutions. Media queries use the initial font size and container queries the container's computed font size. Map each container name (`*` for unnamed) to its selector, and check the target's final content box in the pilot. Unsupported conditions such as orientation must be resolved before planning.

## Plan state and variant cases

For a list editor, schedule add and edit as two entries, because both can open the same dialog shell. Add starts from a successful empty-list fixture and verifies the empty state after loading, before it uses the add control. Edit starts from a populated fixture, selects a row by its stable name and verifies that name or its saved value in the opened form. Run both on both trees.

Inspect the component's grant checks, tenant feature flags and story setup for branches that change the visible state. Give each permission or tenant-feature state its own stable entry ID, expected marker and identity or story fixture, including the expected controls for restricted users. List each key against its component in the coverage inventory with its pair or a specific missing-witness reason.

For protected cases, use the app's authorized test session in isolation. Some apps select a tenant and then a user before session introspection. Verify the actual contract and [account checks](lessons.md#stories-and-account-variants). A GET can change identity. Do not infer permission from its method. Check [live replay requirements](scripts.md#run-the-scripts-from-a-copy) first.

## Fields

- `id`. A unique lowercase alphanumeric name with internal hyphens, stable across runs.
- `kind`. `story`, `route` or `state`.
- `file`. The repository-relative story file, spelled as in Storybook's index.
- `exports` or `tag`. Nonempty CSF export names or one tag within that file. Check a renamed display title by Storybook's generated story ID.
- `path`. For routes and states, a same-origin path starting with a slash, with the query parameters that select a fixture-backed record.
- `widths`. A selection from the run's top-level `widths`.
- `print`. `true` adds a print-media capture when the run's `print` setting allows it.
- `auth`. `anonymous` or `authenticated`, with the same test identity, permissions and stored preferences on both trees.
- `protected`. For a grant-gated route or state, the scheduled grant and a selector unique to successful page content, for example `{"grant":"viewReports","marker":"[data-ready]"}`. The scorer requires `access.authenticated` to be true and checks `access.effectiveGrants` and `access.visibleMarker` on both sides. The bundled capture driver accepts these rows only with an `account` (`user` and `tenant` ids) and `AUTH_STATE` set, and it probes the account before capturing, so keep all rows in the scoring plan. The bundled driver requires proof even for authenticated pages without a route grant. Use a verified session grant and a success-only marker.
- `steps`. For states, one or more actions in execution order, each selector with a single intended target. Follow `openModal` on the opener with `waitFor` on the dialog content. `fill` takes a string value, `scroll` a numeric `top` and optional `left`. Assert a visible state after a scroll that triggers loading, since full-height capture expands scroll containers afterwards.
- `terminal`. For states, a selector visible only in the intended final state, such as a menu item inside the open dropdown.
- `content`. The visible target whose pixels and terminal text prove the state. Bundled capture needs it or an equivalent `terminal` or `clip`. A route shell, decorative border or whole empty canvas is insufficient.
- `clip`. Limits the image and its coverage evidence to one visible element spanning the planned viewport width. Omit it for a full-page capture, including cases with horizontal document overflow.
- `masks`. Selectors for dynamic regions. Check that the changed component remains measurable.
- `waitMs`. A nonnegative integer delay after state setup. Prefer waiting for a visible completion marker.

Freeze both Storybook `index.json` files before planning. The planner expands the union of both trees, so a story absent from one tree stays in the denominator. Check the generated list against the named exports, including changed story IDs. If unrelated story metadata moved, equalize the fixture or use a verified alternate reference for that case.
