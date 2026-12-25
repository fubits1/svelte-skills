const ENTER_FRAME = " >> internal:control=enter-frame";
const SELECTOR_FIELDS = ["content", "terminal", "readySelector"];

// Content inside an iframe is out of scope because no fixture records it. A selector
// that enters a frame through Playwright's internal enter-frame syntax is cut back to
// the frame element.
export function frameOwnerSelector(selector) {
  if (typeof selector !== "string") return selector;

  const index = selector.indexOf(ENTER_FRAME);
  return index === -1 ? selector : selector.slice(0, index);
}

export function scopeToFrameOwner(entry) {
  const fields = SELECTOR_FIELDS.filter(
    (name) => frameOwnerSelector(entry[name]) !== entry[name],
  );
  const marker = entry.protected?.marker;
  if (frameOwnerSelector(marker) !== marker) {
    throw new Error("Use a protected marker outside the stubbed frame");
  }
  if (!fields.length) return entry;

  const scoped = { ...entry, frameStub: true };
  for (const name of fields) scoped[name] = frameOwnerSelector(entry[name]);
  return scoped;
}

// Score compares these with the scheduled plan entry, so they come from the entry
// as scheduled, never from the frame-scoped copy capture works with.
export function scheduledIdentity(scheduled, digest) {
  return {
    caseHash: digest(JSON.stringify(scheduled)),
    visibleMarker: scheduled.protected?.marker,
  };
}

export function frameDocumentStub(request, options, story) {
  if (story || !options?.frameStub) return;
  if (request.resourceType() !== "document" || !request.frame().parentFrame()) return;

  return {
    status: 200,
    contentType: "text/html",
    body: '<!doctype html><meta charset="utf-8"><title></title>',
  };
}

// The parent frame is compared with its content; a mask over it hides that content.
export function masksParentFrame(entry) {
  return (entry.masks ?? []).some((selector) =>
    /(?:^|[\s>+~,(])i?frame\b/.test(selector),
  );
}
