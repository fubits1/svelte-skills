# Visual checks

These terms distinguish requests to show a page from requests to check what changed.

## Language

**Single screenshot** means one image of a requested view at a particular moment.

**Responsive check** means inspecting the same interface at several viewport sizes.

**Visual regression comparison** means comparing a before view with its corresponding after view to identify visible changes.

## Relationships

A **responsive check** can show several sizes in a **single screenshot**. A **visual regression comparison** pairs each before view with the after view at the same size.

## Example dialogue

> **Developer** “Can I see the header on mobile, tablet and desktop together?”
>
> **Reviewer** “Yes. That’s a responsive check. To see what the CSS change did, compare each size before and after.”
