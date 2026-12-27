---
name: pixel-perfect
description: Measures layout drift during CSS, HTML or DOM changes. Use for pixel parity, layout measurements, UI screenshots and before/after comparisons.
---

# Check pixel parity

For live views, use `frontend:browser` when installed. Otherwise use the permitted browser that preserves the requested state.

- **Single screenshot.** Capture the requested view once, check the target and edges, and return the image.
- **Before/after screenshots.** Use `frontend:visual-regression-migration` when available. Compare originals at matching state, scale and crop. Report changed pixels, location and diff where measurable. Images alone cannot establish CSS causes.
- **CSS or element changes.** Measure each affected element before and after the edit, including swaps such as `<dl>` to `<ul>` or `<div>` to `<section>`.

## Measure the change

1. Record the original page, state and viewport. Save a screenshot and the measurements below before editing. If the change already exists, use a matching saved baseline or an authorized reference build. Never revert someone’s work to obtain a baseline. Without before values, state what remains unproven.
2. Apply the requested change. Confirm the page loaded the new styles. After a restore, checkout or stash pop, stale hot reloads can leave old CSS in place. If needed, trigger the project’s rebuild and hard-reload a reproducible view.
3. Capture the same page and state at the same width and scale. Measure the same elements again. Compare the images and report exact values side by side.
4. Investigate every unexpected difference, even 1px. Check margins, line heights, display, gaps and winning styles. For an authorized parity fix, restore a 0px delta and measure again. Preserve intentional changes and report them separately.

## Measurements

Use the browser’s page evaluation tool. Global rules, resets and browser defaults can override scoped styles. A `<dl>` declared as `display: flex; gap: 8px` can render as `display: grid; gap: 16px`.

```js
// Capture dimensions
el.getBoundingClientRect() // width, height, x, y

// Capture computed styles — the ACTUAL rendered values, not what CSS says
getComputedStyle(el).display     // may differ from your CSS (global overrides!)
getComputedStyle(el).gap
getComputedStyle(el).margin
getComputedStyle(el).padding
getComputedStyle(el).lineHeight
getComputedStyle(el).fontSize
```

Report exact values without rounding away differences. Visual inspection alone cannot establish parity. A comparison can look like this.

| Metric | Before | After | Diff |
| --- | --- | --- | --- |
| Footer height | 396px | 396px | 0px |
| Section height | 98px | 98px | 0px |

## Common traps when replacing HTML elements

| Check | Example | Investigation |
| --- | --- | --- |
| Browser margins | `<ul>` has `margin: 0 0 16px`, `<dl>` has `margin: 1em 0` | Check whether the original requires `margin: 0`. |
| Browser padding | `<ul>` has `padding-left: 40px` | Check whether the original requires `padding: 0`. |
| Line height | A list item inherits `line-height: 1.5` | Match the original value, such as `1`. |
| Global overrides | A global `dl { display: grid }` wins over scoped `display: flex` | Compare computed display on both sides. |
| Selector scope | Changing `& dl` to `& ul` misses generated Astro attributes | Check the emitted selector and refresh stale styles. |
