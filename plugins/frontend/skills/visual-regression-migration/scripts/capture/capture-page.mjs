import { errorLine } from "../shared/redaction.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { assertNoInteriorOverlap } from "./fixed-overlap.mjs";

const capturePhaseTimeout = 120000;
const paintDiagnosticTimeout = 1000;

async function withDeadline(pending, operation, timeout) {
  let timer;
  try {
    return await Promise.race([
      pending,
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error(operation + " timed out after " + timeout + "ms")),
          timeout,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const googleMapExclusionStyle = `
.gm-style, .gm-style * { visibility: hidden !important; }`;

import { withGifPins } from "../score/gif-evidence.mjs";

export const mapExclusionStyle = `
.maplibregl-canvas-container canvas, .maplibregl-canvas, .maplibregl-map .maplibregl-marker,${googleMapExclusionStyle}`;

export function entryMapStyle(entry) {
  return entry?.mapCanvas === true
    ? googleMapExclusionStyle
    : mapExclusionStyle;
}

export async function installStoryPayload(context) {
  const payload = { base: "" };
  await context.addInitScript((value) => {
    globalThis.__SVELTEKIT_PAYLOAD__ = value;
  }, payload);
  return payload;
}

export async function installMapExclusion(context, entry) {
  return context.addInitScript((css) => {
    const style = document.createElement("style");
    style.textContent = css;
    document.__vrtApplyMapExclusion = () => {
      const install = () => {
        if (document.documentElement && !style.isConnected) {
          document.documentElement.append(style);
        }
      };
      const observer = new MutationObserver(install);
      observer.observe(document, {
        subtree: true,
        childList: true,
      });
      install();
      document.__vrtRemoveMapExclusion = () => {
        observer.disconnect();
        style.remove();
      };
    };
  }, entryMapStyle(entry));
}

export async function performStep(page, step) {
  const target = page.locator(step.selector);
  const actions = {
    click: () => target.click(),
    openModal: () => target.click(),
    hover: async () => {
      if (!step.opened) return target.hover();

      await target.scrollIntoViewIfNeeded();
      const box = await target.boundingBox();
      assert(box, "Missing hover trigger: " + step.selector);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.locator(step.opened).waitFor({ state: "visible" });
    },
    fill: () => target.fill(step.value),
    waitFor: () => target.waitFor({ state: "visible" }),
    scroll: () =>
      target.evaluate((element, offsets) => element.scrollTo(offsets), {
        top: step.top,
        left: step.left ?? 0,
      }),
  };
  try {
    await actions[step.action]();
  } catch (error) {
    error.message =
      "Step " + step.action + " " + step.selector + ": " + error.message;
    throw error;
  }
}

export function expandDocument(input) {
  const containers = input.containers;
  const expanded = containers ? new Set() : input;
  function expand(root) {
    const view = root.defaultView;
    const elements = [...root.querySelectorAll("*")].filter(
      (element) => element instanceof view.HTMLElement,
    );
    for (const element of elements.reverse()) {
      if (element === root.scrollingElement) continue;

      const style = view.getComputedStyle(element);
      const scrollable = ["auto", "scroll"];
      const set = (property, value) =>
        document.__vrtRewrites.set(element, property, value);
      const borders = (first, second) =>
        style.boxSizing === "border-box"
          ? parseFloat(style[first]) + parseFloat(style[second])
          : 0;
      if (
        element.localName === "iframe" &&
        element.contentDocument?.defaultView &&
        element.clientHeight
      ) {
        const previousSize = expanded.size;
        const height = expand(element.contentDocument);
        if (
          (!containers || expanded.size > previousSize) &&
          height > element.clientHeight
        ) {
          set("min-height", height + "px");
        }
      }
      if (containers && !containers.has(element)) continue;
      if (
        scrollable.includes(style.overflowX) &&
        element.scrollWidth > element.clientWidth + 1
      ) {
        expanded.add(element);
        set(
          "min-width",
          element.scrollWidth +
            borders("borderLeftWidth", "borderRightWidth") +
            "px",
        );
        set("max-width", "none");
        set("overflow-x", "visible");
      }
      if (
        !scrollable.includes(style.overflowY) ||
        element.scrollHeight <= element.clientHeight + 1
      ) {
        continue;
      }

      expanded.add(element);
      set("max-height", "none");
      set(
        "min-height",
        element.scrollHeight +
          borders("borderTopWidth", "borderBottomWidth") +
          "px",
      );
      set("height", "auto");
      set("overflow-y", "visible");
    }
    let height = root.documentElement.scrollHeight;
    for (const element of elements) {
      const rect = element.getBoundingClientRect();
      height = Math.max(
        height,
        Math.ceil(rect.bottom + view.scrollY),
        Math.ceil(rect.height),
      );
    }
    return height;
  }
  return expand(document);
}

async function resizeCaptureViewport(page, size, evidence) {
  (evidence.viewportResizes ??= []).push({
    from: page.viewportSize(),
    to: size,
  });
  await page.setViewportSize(size);
}

async function expandViewport(page, width, expanded, evidence) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const viewport = page.viewportSize();
    const height = await page.evaluate(expandDocument, expanded);
    if (height <= viewport.height) return;

    assert(height <= 32767, "Full content exceeds the Chromium capture limit");
    const lengths = await page.evaluateHandle(() =>
      [...document.querySelectorAll("*")].flatMap((element) => {
        if (!(element instanceof HTMLElement)) return [];

        return ["height", "min-height", "max-height"].flatMap((property) => {
          const value = element.computedStyleMap().get(property);
          if (
            !(value instanceof CSSUnitValue) ||
            value.unit !== "px" ||
            value.value <= 0
          ) {
            return [];
          }

          return [{ element, property, value: value.value }];
        });
      }),
    );
    await resizeCaptureViewport(page, { width, height }, evidence);
    await lengths.evaluate((items) => {
      if (document.documentElement.scrollHeight <= innerHeight) return;

      const grown = items.filter(({ element, property, value }) => {
        const current = element.computedStyleMap().get(property);
        return (
          current instanceof CSSUnitValue &&
          current.unit === "px" &&
          current.value > value
        );
      });
      for (const { element, property, value } of grown) {
        document.__vrtRewrites.set(element, property, value + "px");
      }
    });
    await lengths.dispose();
  }
  throw new Error("Full content height did not stabilize");
}

export function expectedStoryUrl(url) {
  return new URL(url).href;
}

export function checkStoryPreview(
  entry,
  side,
  harness,
  binding,
  revision,
  stylesheet,
  served,
) {
  if (side !== "candidate" || !entry.requireServedBuild) return;

  assert(
    binding &&
      binding.revision === revision &&
      /^[a-f0-9]{40,64}$/.test(revision),
    "Missing approved build for candidate revision",
  );
  assert.equal(
    binding.preview,
    harness?.["preview.ts"],
    "Preview differs from approved build",
  );
  assert.equal(
    stylesheet.sha256,
    binding.stylesheet,
    "Story stylesheet differs from approved build",
  );
  assert.deepEqual(stylesheet.imports, binding.imports);
  assert(
    served?.some((item) => item.type === "script") &&
      served.some((item) => item.type === "stylesheet") &&
      served.some((item) => item.type === "document"),
    "Missing served build assets",
  );
  for (const { path, hash } of served) {
    assert.match(hash, /^[a-f0-9]{64}$/);
    assert.equal(
      binding.assets[path],
      hash,
      "Served asset differs from approved build: " + path,
    );
  }
}

export function ownerPairProblem(
  entry,
  base,
  candidate,
  differing,
  phase = "final",
  comparable = (value) => value,
) {
  const atCapture = (captured) => {
    const evidence = Object.hasOwn(captured ?? {}, "activityAttempts")
      ? Object.fromEntries(
          Object.entries(captured).filter(
            ([key]) => key !== "activityAttempts",
          ),
        )
      : captured;
    if (
      !evidence?.loaderWaits ||
      !Array.isArray(evidence.loadersBefore) ||
      !Array.isArray(evidence.loadersAfter) ||
      [...evidence.loadersBefore, ...evidence.loadersAfter].some(
        (loader) => loader.overlaps,
      )
    ) {
      return evidence;
    }
    const { loaderWaits, ...witnesses } = evidence;
    return witnesses;
  };
  if (!isDeepStrictEqual(comparable(atCapture(base)), comparable(atCapture(candidate)))) {
    return "Owner witnesses differ";
  }
}

export function pageErrorNote(error) {
  const frame = error.stack
    ?.split("\n")
    .slice(1)
    .map((line) =>
      line.match(
        /https?:\/\/[^/\s]+\/(?:[^?#\s()]*\/)?([\w.-]+\.m?js)(?:[?#][^\s()]*)?:(\d+):(\d+)\)?$/,
      ),
    )
    .find(Boolean);
  const message = errorLine(error.message);
  return frame ? message + " at " + frame.slice(1).join(":") : message;
}

export function pendingStoryRequests() {
  const worker = globalThis.__vrtStoryWorker;
  return {
    worker: Boolean(worker),
    pending: [...(worker?.pending.values() ?? [])].map((r) => r.label),
  };
}

export function storyWitness({ selector, id, within }) {
  const matches = [...document.querySelectorAll(selector)].filter((element) => {
    if (within && !within.contains(element)) return false;

    const { width, height } = element.getBoundingClientRect();
    return (
      width > 0 &&
      height > 0 &&
      element.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      })
    );
  });
  if (selector === "dialog[open]") {
    return (
      matches.reverse().find((element) => {
        const box = element.getBoundingClientRect();
        const left = Math.max(0, box.left),
          right = Math.min(innerWidth, box.right);
        const top = Math.max(0, box.top),
          bottom = Math.min(innerHeight, box.bottom);
        const samples = [0.1, 0.5, 0.9];
        return (
          left < right &&
          top < bottom &&
          samples.some((fx) =>
            samples.some((fy) =>
              element.contains(
                document.elementFromPoint(
                  left + (right - left) * fx,
                  top + (bottom - top) * fy,
                ),
              ),
            ),
          )
        );
      }) ?? null
    );
  }
  return (
    matches.find((element) =>
      element.closest('dialog[open], [role="dialog"]'),
    ) ??
    matches[0] ??
    null
  );
}

export function storyText(element, id) {
  return element.namespaceURI === "http://www.w3.org/2000/svg"
    ? element.textContent
    : element.innerText;
}

// Runs in the page. Bounds skip elements that checkVisibility rejects, while boundingBox() does not.
export function hiddenChain(
  element,
  styleOf = (node) => getComputedStyle(node),
) {
  const chain = [];
  for (let node = element; node; node = node.parentElement) {
    const { opacity, visibility, display, contentVisibility } = styleOf(node);
    if (
      Number(opacity) < 1 ||
      visibility !== "visible" ||
      display === "none" ||
      contentVisibility === "hidden"
    ) {
      chain.push({
        node: node.localName + (node.id ? "#" + node.id : ""),
        opacity,
        visibility,
        display,
      });
    }
  }
  return chain;
}

export function assertGeometryUnchanged(after, before, hidden) {
  if (isDeepStrictEqual(after, before)) return;

  // The sidecar keeps only the first line of the message, so the boxes ride on it as one line.
  const brief = ({ targetBox, cropped, documents }) =>
    JSON.stringify({
      targetBox,
      cropped,
      documents: documents?.map(
        ({ bounds, limit, overflow, farthest, extent }) => ({
          bounds,
          limit,
          overflow,
          farthest,
          extent,
        }),
      ),
    });
  throw new assert.AssertionError({
    message:
      `Content geometry changed during screenshot before=${brief(before)} after=${brief(after)}` +
      (hidden ? ` hidden=${JSON.stringify(hidden)}` : ""),
    actual: after,
    expected: before,
    operator: "deepStrictEqual",
  });
}

export async function stableStoryShot(capture, wait = delay) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const shot = await capture();
    if (isDeepStrictEqual(shot.before, shot.after)) return shot;
    if (attempt === 4) {
      assert.deepEqual(
        shot.after,
        shot.before,
        "Content geometry changed during screenshot",
      );
    }
    await wait(100 * 2 ** (attempt - 1));
  }
}

export function measureStory({
  clip,
  witness,
  targetBox,
  fullContent,
  containers,
  viewportOnly,
  paintedOnly,
}) {
  let cropped = false;
  const documents = [];
  function visit(root, limit) {
    const owner = root.ownerDocument;
    const view = owner.defaultView;
    const bounds = [Infinity, Infinity, -Infinity, -Infinity];
    const overflow = {};
    const farthest = {};
    const owners = {};
    const include = (element, rect) => {
      if (!rect.width || !rect.height) return;
      if (paintedOnly) {
        let { left, right, top, bottom } = rect;
        for (let node = element; node.parentElement;) {
          const position = view.getComputedStyle(node).position;
          if (position === "fixed") break;
          // An absolute descendant can escape clips below its containing block.
          const parent = position === "absolute" ? node.offsetParent : node.parentElement;
          if (!parent || parent === owner.documentElement || parent === owner.body) break;
          node = parent;
          const style = view.getComputedStyle(parent);
          const clips = (value) =>
            ["auto", "scroll", "hidden", "clip"].includes(value);
          if (!clips(style.overflowX) && !clips(style.overflowY)) continue;

          const box = parent.getBoundingClientRect();
          const margin = style.overflowClipMargin?.match(
            /(?:^|\s)([\d.]+)px(?:$|\s)/,
          );
          const clipMargin = margin ? Number(margin[1]) : 0;
          if (clips(style.overflowX)) {
            const scale = parent.offsetWidth
              ? Math.max(1, box.width / parent.offsetWidth)
              : 1;
            const extra = style.overflowX === "clip" ? clipMargin * scale : 0;
            left = Math.max(left, box.left - extra);
            right = Math.min(right, box.right + extra);
          }
          if (clips(style.overflowY)) {
            const scale = parent.offsetHeight
              ? Math.max(1, box.height / parent.offsetHeight)
              : 1;
            const extra = style.overflowY === "clip" ? clipMargin * scale : 0;
            top = Math.max(top, box.top - extra);
            bottom = Math.min(bottom, box.bottom + extra);
          }
          if (right <= left || bottom <= top) return;
        }
        rect = {
          left,
          right,
          top,
          bottom,
          width: right - left,
          height: bottom - top,
        };
      }
      for (const edge of ["left", "top", "right", "bottom"]) {
        const delta = ["left", "top"].includes(edge)
          ? limit[edge] - rect[edge]
          : rect[edge] - limit[edge];
        if (delta >= 1 && !overflow[edge]) {
          cropped = true;
          overflow[edge] = {
            tag: element.localName,
            edge: rect[edge],
            limit: limit[edge],
          };
        }
        if (delta >= 1 && delta > (farthest[edge]?.excess ?? 0)) {
          const { left, top, right, bottom, width, height } = rect;
          farthest[edge] = {
            rect: { left, top, right, bottom, width, height },
            excess: delta,
          };
          owners[edge] = element;
        }
      }
      bounds[0] = Math.min(bounds[0], rect.left);
      bounds[1] = Math.min(bounds[1], rect.top);
      bounds[2] = Math.max(bounds[2], rect.right);
      bounds[3] = Math.max(bounds[3], rect.bottom);
    };
    let extent;
    if (
      root === owner.documentElement &&
      ((owner !== document && (view.scrollX || view.scrollY)) ||
        root.scrollWidth > limit.right - limit.left ||
        root.scrollHeight > limit.bottom - limit.top)
    ) {
      cropped = true;
      extent = {
        scrollWidth: root.scrollWidth,
        scrollHeight: root.scrollHeight,
        clientWidth: root.clientWidth,
        clientHeight: root.clientHeight,
        scrollX: view.scrollX,
        scrollY: view.scrollY,
      };
    }
    for (const element of [root, ...root.querySelectorAll("*")]) {
      if (
        !element.checkVisibility({
          visibilityProperty: true,
          opacityProperty: true,
        })
      ) {
        continue;
      }
      if (fullContent && element !== owner.scrollingElement) {
        const style = view.getComputedStyle(element);
        if (
          (["auto", "scroll"].includes(style.overflowX) &&
            element.scrollWidth > element.clientWidth + 1) ||
          (["auto", "scroll"].includes(style.overflowY) &&
            element.scrollHeight > element.clientHeight + 1)
        ) {
          if (containers) containers.add(element);
          else
            throw new Error(
              "Full content is clipped inside a scroll container: " +
                element.localName +
                (element.id ? "#" + element.id : "") +
                Array.from(element.classList, (name) => "." + name).join("") +
                " (scroll " +
                element.scrollWidth +
                "x" +
                element.scrollHeight +
                ", client " +
                element.clientWidth +
                "x" +
                element.clientHeight +
                ")",
            );
        }
      }
      include(element, element.getBoundingClientRect());
      for (const child of element.childNodes) {
        if (child.nodeType !== 3 || !child.textContent.trim()) continue;

        const range = owner.createRange();
        range.selectNodeContents(child);
        for (const rect of range.getClientRects()) include(element, rect);
      }
      if (
        element.localName === "iframe" &&
        element.clientWidth &&
        element.clientHeight
      ) {
        const doc = element.contentDocument;
        if (!doc) throw new Error("Cannot measure visible story frame");

        visit(doc.documentElement, {
          left: 0,
          top: 0,
          right: doc.defaultView.innerWidth,
          bottom: doc.defaultView.innerHeight,
        });
      }
    }
    if (!Number.isFinite(bounds[0])) throw new Error("Story has no visible content");

    for (const [edge, owner] of Object.entries(owners)) {
      const parts = [];
      for (let node = owner; node; node = node.parentElement) {
        const parent = node.parentElement;
        parts.unshift(
          parent
            ? node.localName +
                ":nth-child(" +
                (Array.prototype.indexOf.call(parent.children, node) + 1) +
                ")"
            : node.localName,
        );
      }
      farthest[edge].selector = parts.join(" > ");
    }
    documents.push({
      bounds,
      limit,
      overflow,
      ...(cropped && { farthest }),
      ...(extent && { extent }),
    });
  }
  const root =
    witness ?? (clip ? document.querySelector(clip) : document.documentElement);
  const owner = root.ownerDocument;
  const view = owner.defaultView;
  const extent = (axis) =>
    Math.max(
      ...[owner.documentElement, owner.body].flatMap((element) =>
        ["scroll", "offset", "client"].map(
          (prefix) => element?.[prefix + axis] ?? 0,
        ),
      ),
    );
  const width = Math.max(view.innerWidth, extent("Width"));
  const height = Math.max(view.innerHeight, extent("Height"));
  const limit = viewportOnly
    ? { left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight }
    : {
        left: 0 - view.scrollX,
        top: 0 - view.scrollY,
        right: width - view.scrollX,
        bottom: height - view.scrollY,
      };
  visit(root, limit);
  const unroundedDocumentOrigin = { x: 0, y: 0 };
  let x = 0;
  let y = 0;
  let right = width;
  let bottom = height;
  if (witness || clip) {
    const bounds = documents.at(-1).bounds;
    const start = (value) => Math.floor(value + 0.001);
    const end = (value) => Math.ceil(value - 0.001);
    if (root !== owner.documentElement && root !== owner.body) {
      unroundedDocumentOrigin.x = Math.max(
        0,
        Math.min(bounds[0], targetBox?.x ?? Infinity) + view.scrollX,
      );
      unroundedDocumentOrigin.y = Math.max(
        0,
        Math.min(bounds[1], targetBox?.y ?? Infinity) + view.scrollY,
      );
      x = start(unroundedDocumentOrigin.x);
      y = start(unroundedDocumentOrigin.y);
    }
    right = Math.min(
      width,
      end(
        Math.max(
          bounds[2],
          targetBox ? targetBox.x + targetBox.width : -Infinity,
        ) + view.scrollX,
      ),
    );
    bottom = Math.min(
      height,
      Math.ceil(
        Math.max(
          bounds[3],
          targetBox ? targetBox.y + targetBox.height : -Infinity,
        ) + view.scrollY,
      ),
    );
  }
  if (right <= x || bottom <= y) throw new Error("Target outside the document capture bounds");

  const documentClip = { x, y, width: right - x, height: bottom - y };
  if (documentClip.height > 32767) {
    throw new Error("Full content exceeds the Chromium capture limit");
  }
  const region = { ...documentClip, x: x - view.scrollX, y: y - view.scrollY };
  return {
    cropped,
    documents,
    region,
    documentClip,
    unroundedDocumentOrigin,
    image: [documentClip.width, documentClip.height],
  };
}

function collectScopes({ clip, masks, witness, region }) {
  const scopes = new Set();
  let seenWitness = false;
  const root =
    witness ?? (clip ? document.querySelector(clip) : document.documentElement);
  const bounds = region
    ? {
        left: region.x,
        right: region.x + region.width,
        top: region.y,
        bottom: region.y + region.height,
      }
    : root.getBoundingClientRect();
  const painted = (rect, element, layers) => {
    const left = Math.max(rect.left, bounds.left, 0);
    const right = Math.min(rect.right, bounds.right, innerWidth);
    const top = Math.max(rect.top, bounds.top, 0);
    const bottom = Math.min(rect.bottom, bounds.bottom, innerHeight);
    if (left >= right || top >= bottom) return false;

    const samples = [0.1, 0.5, 0.9];
    return samples.some((horizontal) =>
      samples.some((vertical) => {
        const x = left + (right - left) * horizontal;
        const y = top + (bottom - top) * vertical;
        return layers.every(
          ({ document: owner, offsetX, offsetY, frame, masked }) => {
            const localX = x - offsetX;
            const localY = y - offsetY;
            if (
              masked.some(
                (box) =>
                  localX >= box.left &&
                  localX < box.right &&
                  localY >= box.top &&
                  localY < box.bottom,
              )
            ) {
              return false;
            }

            const hit = owner.elementFromPoint(localX, localY);
            if (frame) return hit === frame;

            return element.contains(hit);
          },
        );
      }),
    );
  };

  function walk(subtree, offsetX, offsetY, parents) {
    const owner = subtree.ownerDocument;
    const masked = masks.flatMap((selector) =>
      Array.from(owner.querySelectorAll(selector), (element) =>
        element.getBoundingClientRect(),
      ),
    );
    const layer = { document: owner, offsetX, offsetY, masked };
    const layers = [...parents, layer];
    for (const element of [subtree, ...subtree.querySelectorAll("*")]) {
      if (masks.some((mask) => element.closest(mask))) continue;
      if (
        !element.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        })
      ) {
        continue;
      }

      const box = element.getBoundingClientRect();
      const rect = {
        left: box.left + offsetX,
        right: box.right + offsetX,
        top: box.top + offsetY,
        bottom: box.bottom + offsetY,
      };
      if (
        (element.classList.length || (witness && !seenWitness)) &&
        painted(rect, element, layers)
      ) {
        seenWitness = true;
        for (const token of element.classList) scopes.add(token);
      }
      const inner =
        element.localName === "iframe" &&
        element.contentDocument?.documentElement;
      if (inner) {
        walk(
          inner,
          rect.left + element.clientLeft,
          rect.top + element.clientTop,
          [...parents, { ...layer, frame: element }],
        );
      }
    }
  }
  walk(root, 0, 0, []);
  if (witness && !seenWitness) throw new Error("No painted story witness inside capture");

  return [...scopes].sort((first, second) => first.localeCompare(second));
}

export function loaderObservation(input) {
  if (input?.startWait) globalThis.__vrtLoaderBlockers = [];
  if (input?.lastBlocked && globalThis.__vrtLoaderBlockers?.length) {
    return globalThis.__vrtLoaderBlockers;
  }
  const { x, y, width, height } = (input && "region" in input
    ? input.region
    : input) ?? {
    x: 0,
    y: 0,
    width: innerWidth,
    height: innerHeight,
  };
  const areas = [];
  const seen = new Set();
  const nodes = [];
  const logoSelector = input?.story
    ? ':is(.loading-overlay, dialog[open]) img[alt="Loading"]'
    : 'img[alt="Loading"]';
  for (const logo of document.querySelectorAll(logoSelector))
    nodes.push(["logo", logo], ["overlay", logo.closest?.(".loading-overlay")]);
  if (input?.overlays) {
    for (const overlay of document.querySelectorAll(".loading-overlay"))
      nodes.push(["overlay", overlay]);
  }
  for (const [role, node] of nodes) {
    if (
      !node ||
      seen.has(node) ||
      !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    ) {
      continue;
    }
    seen.add(node);
    const { left, top, right, bottom } = node.getBoundingClientRect();
    const overlaps =
      Math.max(left, x) < Math.min(right, x + width) &&
      Math.max(top, y) < Math.min(bottom, y + height);
    const nodeName =
      node.localName && node.localName + (node.id ? "#" + node.id : "");
    areas.push({
      role,
      ...(nodeName && { node: nodeName }),
      left,
      top,
      right,
      bottom,
      overlaps,
    });
  }
  const blockers = areas.filter((area) => area.overlaps);
  if (input?.diagnostics) return input.lastBlocked ? blockers : areas;
  if (blockers.length) globalThis.__vrtLoaderBlockers = blockers;

  return blockers.length === 0;
}

export async function settledScreenshot(
  page,
  id,
  takeScreenshot,
  region,
  evidence,
  overlays = !id,
  entry,
) {
  const gate = { region, overlays, story: Boolean(id) };
  if (evidence) await page.evaluate(loaderObservation, { ...gate, startWait: true });

  try {
    await page.waitForFunction(loaderObservation, gate);
  } catch (error) {
    if (evidence) {
      evidence.failedGate = "screenshot loaders";
      evidence.targetRegion = region;
      evidence.loadersBlocked = await page.evaluate(loaderObservation, {
        ...gate,
        diagnostics: true,
        lastBlocked: true,
      });
    }
    throw error;
  }
  if (evidence) {
    const blockers = await page.evaluate(loaderObservation, {
      ...gate,
      diagnostics: true,
      lastBlocked: true,
    });
    if (blockers.length) {
      evidence.loaderWaits ??= [];
      evidence.loaderWaits.push({ region, blockers });
    }
  }
  const observe = () =>
    page.evaluate(loaderObservation, { ...gate, diagnostics: true });
  const before = await observe();
  if (evidence) evidence.loadersBefore = before;

  const blocking = (area) => area.overlaps;
  assert(!before.some(blocking), "Loading overlay covers screenshot");
  const png = await takeScreenshot();
  const after = await observe();
  if (evidence) evidence.loadersAfter = after;

  assert(!after.some(blocking), "Loading logo appeared during screenshot");
  return png;
}

export async function shotWitnesses(
  page,
  id,
  entry,
  region,
  evidence,
  takeScreenshot,
) {
  return takeScreenshot();
}

async function resetCaptureScroll() {
  window.scrollTo({ left: 0, top: 0, behavior: "instant" });
  await new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)),
  );
}

export function extendCaptureBounds([left, top, right, bottom]) {
  const root = document.documentElement;
  const extent = (document.__vrtCaptureExtent ??=
    document.createElement("div"));
  const previous = document.__vrtCaptureOffset ?? { x: 0, y: 0 };
  const shortfall = {
    x: Math.max(0, -Math.floor(left + scrollX)),
    y: Math.max(0, -Math.floor(top + scrollY)),
  };
  const asked = document.__vrtCaptureShortfall ?? { x: 0, y: 0 };
  document.__vrtCaptureShortfall = shortfall;
  // Top-layer content ignores the root translate; repeating it only grows the document.
  const grant = (axis) =>
    previous[axis] > 0 && asked[axis] > 0 && shortfall[axis] >= asked[axis]
      ? 0
      : shortfall[axis];
  const x = previous.x + grant("x");
  const y = previous.y + grant("y");
  if (x !== previous.x || y !== previous.y) {
    document.__vrtRewrites.set(root, "translate", x + "px " + y + "px", "");
  }
  document.__vrtCaptureOffset = { x, y };
  if (!extent.isConnected) root.append(extent);

  for (const [property, value] of Object.entries({
    position: "absolute",
    "pointer-events": "none",
    visibility: "hidden",
    width: "1px",
    height: "1px",
    left: Math.ceil(right + scrollX - previous.x) - 1 + "px",
    top: Math.ceil(bottom + scrollY - previous.y) - 1 + "px",
  }))
    document.__vrtRewrites.set(extent, property, value, "");
}

async function measureDocumentPaint(page, measure) {
  const measured = await measure();
  const root = measured.documents.at(-1);
  if (root?.bounds && Object.keys(root.overflow ?? {}).length) {
    await page.evaluate(extendCaptureBounds, root.bounds);
    return measure();
  }
  return measured;
}

export function storyPositionedLayout() {
  const positions = new WeakMap();
  for (const element of document.querySelectorAll("*")) {
    const position = getComputedStyle(element).position;
    if (
      !["sticky", "fixed"].includes(position) ||
      !element.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      })
    ) {
      continue;
    }
    const rect = element.getBoundingClientRect();
    if (
      !rect.width ||
      !rect.height ||
      rect.right <= 0 ||
      rect.bottom <= 0 ||
      rect.left >= innerWidth ||
      rect.top >= innerHeight
    ) {
      continue;
    }
    positions.set(element, {
      storyPosition: position,
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    });
  }
  return positions;
}

export function nativeStickyLayout(original) {
  const snapshotOnly = original === false;
  const states = original || new WeakMap();
  if (original) states.captureOffset = document.__vrtCaptureOffset;

  for (const element of document.querySelectorAll("*")) {
    if (original && !states.has(element)) continue;

    const style = getComputedStyle(element);
    if (
      style.position === "fixed" ||
      (snapshotOnly && style.position === "sticky")
    ) {
      const rect = element.getBoundingClientRect();
      if (!original) {
        if (
          element.checkVisibility({
            visibilityProperty: true,
            opacityProperty: true,
          }) &&
          rect.width &&
          rect.height &&
          rect.right > 0 &&
          rect.left < innerWidth &&
          rect.bottom > 0 &&
          rect.top < innerHeight
        ) {
          const native = {
            [style.position]: true,
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
          };
          if (
            snapshotOnly &&
            style.position === "fixed" &&
            element.computedStyleMap?.().get("top")?.value === "auto" &&
            rect.bottom === innerHeight - parseFloat(style.bottom)
          ) {
            native.viewportBottomInset = parseFloat(style.bottom);
          }
          states.set(element, native);
        }
      } else {
        const native = states.get(element);
        const delta =
          native.y +
          (element.matches?.(":modal, :popover-open")
            ? 0
            : (states.captureOffset?.y ?? 0)) -
          rect.top;
        if (typeof native === "object" && delta) {
          const insets = element.computedStyleMap?.();
          const top = parseFloat(style.top);
          const bottom = parseFloat(style.bottom);
          if (Number.isFinite(top) && insets?.get("top")?.value !== "auto") {
            document.__vrtRewrites.set(element, "top", top + delta + "px");
          }
          if (
            Number.isFinite(bottom) &&
            insets?.get("bottom")?.value !== "auto"
          ) {
            document.__vrtRewrites.set(
              element,
              "bottom",
              bottom - delta + "px",
            );
          }
        }
      }
      continue;
    }
    if (
      style.position !== "sticky" ||
      (original && !states.get(element)?.sticky)
    ) {
      continue;
    }
    const inlineStyle = element.style;
    const hadStyleAttribute = element.getAttribute("style") !== null;
    const css = inlineStyle.cssText;
    const saved = ["inset", "top", "right", "bottom", "left"].map((name) => [
      name,
      inlineStyle.getPropertyValue(name),
      inlineStyle.getPropertyPriority(name),
    ]);
    const before = element.getBoundingClientRect();
    let flow;
    try {
      inlineStyle.setProperty("inset", "auto", "important");
      flow = element.getBoundingClientRect();
    } finally {
      inlineStyle.cssText = css;
      if (!hadStyleAttribute && !inlineStyle.length) {
        element.removeAttribute("style");
      }
    }
    const leaked = saved.filter(
      ([name, value, priority]) =>
        inlineStyle.getPropertyValue(name) !== value ||
        inlineStyle.getPropertyPriority(name) !== priority,
    );
    if (leaked.length || inlineStyle.cssText !== css) {
      throw new Error(
        "Sticky flow probe left an inline rewrite: " +
          element.localName +
          (element.classList
            ? [...element.classList].map((name) => "." + name).join("")
            : "") +
          " " +
          (leaked.map(([name]) => name).join(",") || "declaration order"),
      );
    }
    const pinned = before.x !== flow.x || before.y !== flow.y;
    if (!original) {
      states.set(element, {
        sticky: true,
        pinned,
        x: before.x,
        y: before.y,
        width: before.width,
        height: before.height,
      });
    }
    if (original && pinned && !states.get(element).pinned) {
      document.__vrtRewrites.set(element, "inset", "auto");
      states.get(element).moved = true;
    }
  }
  return states;
}

export function layoutHeights(nativeSticky) {
  return [...document.querySelectorAll("*")].flatMap((element) => {
    const computed = element.computedStyleMap();
    const resolved = getComputedStyle(element);
    const native = nativeSticky?.get(element);
    const nativeFixed =
      resolved.position === "fixed" &&
      (native?.fixed || native?.storyPosition === "fixed");
    const items = ["height", "min-height", "max-height"].flatMap((property) => {
      const value = computed.get(property);
      const pixels = resolved.getPropertyValue(property);
      return value instanceof CSSNumericValue && pixels.endsWith("px")
        ? [{ element, property, pixels, nativeFixed }]
        : [];
    });
    if (nativeFixed && native.viewportBottomInset !== undefined) {
      items.push({ element, nativeFixed, native });
    }
    if (
      nativeFixed &&
      computed.get("height")?.value === "auto" &&
      computed.get("top")?.value !== "auto" &&
      computed.get("bottom")?.value !== "auto" &&
      resolved.top.endsWith("px") &&
      resolved.bottom.endsWith("px")
    ) {
      items.push({
        element,
        nativeFixed,
        stretchedHeight: native.height,
      });
    }
    return items;
  });
}

export function retainLayoutHeights({ items, onlyNativeFixed }) {
  const eligible = onlyNativeFixed
    ? items.filter(({ nativeFixed }) => nativeFixed)
    : items;
  const grown = eligible.filter(
    ({ element, property, pixels }) =>
      property &&
      parseFloat(getComputedStyle(element).getPropertyValue(property)) >
        parseFloat(pixels),
  );
  for (const { element, property, pixels } of grown)
    document.__vrtRewrites.set(element, property, pixels);
  for (const { element, stretchedHeight } of eligible) {
    if (stretchedHeight === undefined) continue;

    const growth = element.getBoundingClientRect().height - stretchedHeight;
    const bottom = parseFloat(getComputedStyle(element).bottom);
    if (growth > 0 && Number.isFinite(bottom)) {
      document.__vrtRewrites.set(element, "bottom", bottom + growth + "px");
    }
  }
  for (const { element, native } of eligible) {
    if (!native) continue;

    const style = getComputedStyle(element);
    const bottom = parseFloat(style.bottom);
    const rect = element.getBoundingClientRect();
    const shift = element.matches?.(":modal, :popover-open")
      ? 0
      : (document.__vrtCaptureOffset?.y ?? 0);
    if (
      style.position !== "fixed" ||
      element.computedStyleMap().get("top")?.value !== "auto" ||
      bottom !== native.viewportBottomInset ||
      rect.height !== native.height ||
      (rect.bottom !== innerHeight - bottom &&
        rect.bottom !== innerHeight - bottom + shift)
    ) {
      continue;
    }
    const delta = rect.top - (native.y + shift);
    if (delta) {
      document.__vrtRewrites.set(element, "bottom", bottom + delta + "px");
      native.viewportBottomInset = bottom + delta;
    }
  }
}

export async function fitTallCapture(
  page,
  before,
  measure,
  originalHeight,
  evidence,
  allowDocumentWidth = false,
  nativeSticky,
  settle,
) {
  if (
    before.documentClip.x === 0 &&
    before.documentClip.y === 0 &&
    (before.region.x !== 0 || before.region.y !== 0)
  ) {
    await page.evaluate(resetCaptureScroll);
    before = await measure();
    assert(
      before.region.x === before.documentClip.x &&
        before.region.y === before.documentClip.y,
      "Document remained scrolled after returning to the page origin",
    );
  }
  if (
    before.documentClip.y + before.documentClip.height <= originalHeight &&
    page.viewportSize().height <= originalHeight
  ) {
    return before;
  }

  for (let attempt = 0; attempt < 12; attempt++) {
    const viewport = page.viewportSize();
    const { x, y, width, height } = before.region;
    const scrollY = before.documentClip.y - y;
    const bottom = Math.ceil(before.documents.at(-1).limit.bottom + scrollY);
    const right = allowDocumentWidth
      ? (before.documents.at(-1).limit.right ?? viewport.width)
      : viewport.width;
    if (
      bottom <= viewport.height &&
      x >= 0 &&
      y >= 0 &&
      x + width <= right &&
      y + height <= viewport.height
    ) {
      return before;
    }

    assert(bottom <= 32767, "Full content exceeds the Chromium capture limit");
    if (!allowDocumentWidth) {
      assert(
        before.documentClip.x + width <= viewport.width,
        "Tall capture exceeds the planned viewport width",
      );
    }
    const growth = bottom - viewport.height;
    const heights =
      growth > 0
        ? await page.evaluateHandle(layoutHeights, nativeSticky)
        : undefined;
    try {
      if (growth > 0) {
        await resizeCaptureViewport(
          page,
          { width: viewport.width, height: bottom },
          evidence,
        );
        await settle?.();
      }
      await page.evaluate(resetCaptureScroll);
      before = await measure();
      const repeatingGrowth =
        Math.ceil(
          before.documents.at(-1).limit.bottom +
            before.documentClip.y -
            before.region.y,
        ) >=
        bottom + growth;
      if (heights && (repeatingGrowth || nativeSticky)) {
        await page.evaluate(retainLayoutHeights, {
          items: heights,
          onlyNativeFixed: !repeatingGrowth,
        });
        before = await measure();
      }
    } finally {
      await heights?.dispose();
    }
  }
  throw new Error("Tall capture did not fit the layout viewport after reflow");
}

function shotGeometry(element) {
  const owner = element.ownerDocument;
  const {
    scrollX,
    scrollY,
    innerWidth,
    innerHeight,
    devicePixelRatio,
    visualViewport,
  } = owner.defaultView;
  const { x, y, width, height } = element.getBoundingClientRect();
  const scroller = owner.scrollingElement;
  return {
    window: { scrollX, scrollY },
    innerWidth,
    innerHeight,
    devicePixelRatio,
    scrollingElement: scroller && {
      scrollLeft: scroller.scrollLeft,
      scrollTop: scroller.scrollTop,
    },
    visualViewport:
      visualViewport &&
      Object.fromEntries(
        [
          "width",
          "height",
          "offsetLeft",
          "offsetTop",
          "pageLeft",
          "pageTop",
          "scale",
        ].map((key) => [key, visualViewport[key]]),
      ),
    targetDocumentRect: { x: x + scrollX, y: y + scrollY, width, height },
  };
}

export function settleFloatingPlacement(element) {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  const selector =
    '[data-tippy-root], [data-popper-placement], [data-floating-ui-placement], [role="tooltip"], :popover-open';
  const discover = () => {
    const targets = new Map();
    for (const box of doc.querySelectorAll(selector)) {
      const tip = box._tippy;
      if (tip) {
        if (tip.state.isShown) {
          targets.set(box, {
            box: box.querySelector(".tippy-box") ?? box,
            tip,
            anchor: tip.reference,
          });
        }
      } else if (box.checkVisibility({ visibilityProperty: true })) {
        targets.set(box, { box });
      }
    }
    for (const anchor of doc.querySelectorAll(
      "[popovertarget], [aria-describedby], [aria-haspopup][aria-controls]",
    )) {
      const ids = (
        anchor.getAttribute("aria-controls") ??
        anchor.getAttribute("aria-describedby") ??
        ""
      ).split(/\s+/);
      for (const box of [
        anchor.popoverTargetElement,
        ...ids.filter(Boolean).map((id) => doc.getElementById(id)),
      ]) {
        if (targets.has(box)) targets.get(box).anchor ??= anchor;
        else if (
          box &&
          anchor.hasAttribute("aria-haspopup") &&
          box.checkVisibility({ visibilityProperty: true })
        ) {
          targets.set(box, { box, anchor });
        }
      }
    }
    return targets;
  };
  const initial = discover();
  if (!initial.size) return true;

  const bounds = (node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return [x, y, width, height];
  };
  return new Promise((resolve, reject) => {
    let frame;
    let finished = false;
    let previous = new Map();
    const required = new Set(initial.keys());
    const updated = new Map();
    const finish = (error) => {
      finished = true;
      view.cancelAnimationFrame(frame);
      view.clearTimeout(timer);
      if (error) reject(error);
      else resolve(true);
    };
    const timer = view.setTimeout(
      () =>
        finish(
          new Error(
            "Floating tooltip or popover placement did not settle within 3000 ms",
          ),
        ),
      3000,
    );
    const next = () => {
      if (!finished) frame = view.requestAnimationFrame(sample);
    };
    async function refresh(targets) {
      await Promise.all(
        [...targets.values()].map(async ({ tip }) => {
          if (tip?.popperInstance && updated.get(tip) !== tip.popperInstance) {
            updated.set(tip, tip.popperInstance);
            await tip.popperInstance.update();
          }
        }),
      );
    }
    function sample() {
      try {
        const targets = discover();
        const current = new Map();
        for (const [root, { box, anchor, tip }] of targets) {
          required.add(root);
          if (
            tip &&
            (!tip.popperInstance || updated.get(tip) !== tip.popperInstance)
          ) {
            previous.clear();
            refresh(targets).then(next, finish);
            return;
          }
          current.set(root, {
            box,
            anchor,
            rect: [...bounds(box), ...(anchor ? bounds(anchor) : [])],
          });
        }
        if (
          current.size === required.size &&
          [...current].every(([root, value]) => {
            const last = previous.get(root);
            return (
              last?.box === value.box &&
              last.anchor === value.anchor &&
              value.rect.every((n, i) => n === last.rect[i])
            );
          })
        ) {
          return finish();
        }
        previous = current;
        next();
      } catch (error) {
        finish(error);
      }
    }
    Promise.resolve(doc.fonts?.ready)
      .then(() => {
        if (!finished) return refresh(discover());
      })
      .then(next, finish);
  });
}

export async function recordScreenshot(
  shooter,
  target,
  options,
  records,
  name,
  unroundedDocumentOrigin,
) {
  const clipSpace =
    shooter === target ? "element" : options.fullPage ? "document" : "viewport";
  if (clipSpace === "element") await target.scrollIntoViewIfNeeded();

  const geometry = await target.evaluate(shotGeometry);
  records[name] = {
    ...geometry,
    clip: options.clip ?? null,
    clipSpace,
    unroundedDocumentOrigin:
      unroundedDocumentOrigin ??
      (shooter === target
        ? { x: geometry.targetDocumentRect.x, y: geometry.targetDocumentRect.y }
        : undefined),
  };
  const region = () =>
    options.clip
      ? {
          ...options.clip,
          x: options.clip.x - (options.fullPage ? geometry.window.scrollX : 0),
          y: options.clip.y - (options.fullPage ? geometry.window.scrollY : 0),
        }
      : shooter === target
        ? {
            ...geometry.targetDocumentRect,
            x: geometry.targetDocumentRect.x - geometry.window.scrollX,
            y: geometry.targetDocumentRect.y - geometry.window.scrollY,
          }
        : options.fullPage
          ? undefined
          : {
              x: 0,
              y: 0,
              width: geometry.innerWidth,
              height: geometry.innerHeight,
            };
  return withGifPins(
    records,
    region,
    records[name],
    async () => {
      const measured = await target.evaluate(shotGeometry);
      Object.assign(records[name], measured);
      await target.evaluate(settleFloatingPlacement);
      return shooter.screenshot(options);
    },
    name,
    options.mask,
  );
}

async function screenshotRegion(
  page,
  options,
  before,
  originalHeight,
  target,
  records,
  story = false,
  nativeSticky,
) {
  const shoot = (options) =>
    recordScreenshot(
      page,
      target,
      options,
      records,
      "main",
      before.unroundedDocumentOrigin,
    );
  const fitsNative =
    before.documentClip.y + before.documentClip.height <= originalHeight &&
    page.viewportSize().height <= originalHeight;
  const region = nativeSticky
    ? { ...before.region, nativeSticky }
    : before.region;
  const overlaps = await page.evaluate(assertNoInteriorOverlap, region);
  const beyondViewport =
    (story || nativeSticky) &&
    before.region.x + before.region.width > page.viewportSize().width;
  const fullPage = fitsNative || beyondViewport;
  const png = await shoot({
    ...options,
    fullPage,
    clip: fullPage ? before.documentClip : before.region,
  });
  assert.deepEqual(
    await page.evaluate(assertNoInteriorOverlap, region),
    overlaps,
    "Sticky overlap changed during capture",
  );
  if (overlaps?.length) {
    const style =
      options.style +
      "\n" +
      overlaps.map(({ selector }) => selector).join(",") +
      "{clip-path:inset(50%)!important;transition:none!important}";
    records.main.stickyUnderlays = [];
    for (const { selector, clip } of overlaps) {
      const witness = { selector, clip };
      const shotClip = fullPage
        ? {
            ...clip,
            x: clip.x + (before.documentClip.x - before.region.x),
            y: clip.y + (before.documentClip.y - before.region.y),
          }
        : clip;
      const underlay = await withGifPins(
        records,
        clip,
        witness,
        async () => {
          await target.evaluate(settleFloatingPlacement);
          return page.screenshot({
            ...options,
            path: undefined,
            style,
            fullPage,
            clip: shotClip,
          });
        },
        "underlay-" + records.main.stickyUnderlays.length,
        options.mask,
      );
      assert.deepEqual(
        [underlay.readUInt32BE(16), underlay.readUInt32BE(20)],
        [clip.width, clip.height],
        "Incomplete overlap underlay",
      );
      records.main.stickyUnderlays.push({
        ...witness,
        hash: createHash("sha256").update(underlay).digest("hex"),
      });
    }
  }
  return png;
}

async function captureStoryClip(
  page,
  entry,
  id,
  expectedUrl,
  options,
  viewportWidth,
  evidence,
  originalHeight,
  records,
  nativeSticky,
) {
  const select = async (selector, storyId, within) => {
    const handle = await page.evaluateHandle(storyWitness, {
      selector,
      id: storyId,
      within,
    });
    const element = handle.asElement();
    assert(element, "No visible story witness for " + selector);
    return element;
  };
  const witness = entry.captureAt
    ? (
        await page.evaluateHandle(() => globalThis.__vrtCapturePhase.witness())
      ).asElement()
    : await select(entry.clip, id);
  assert(witness, "Missing held story witness");
  const selector = entry.content ?? entry.terminal ?? entry.clip;
  const target =
    selector === entry.clip
      ? witness
      : await select(selector, undefined, witness);
  if (
    !(await witness.evaluate((element) =>
      Boolean(element.closest("dialog[open]")),
    ))
  ) {
    await witness.scrollIntoViewIfNeeded();
  }
  const { region } = await page.evaluate(measureStory, { witness });
  await page.waitForFunction(loaderObservation, {
    region,
    story: true,
    overlays: entry.waitForOverlayExit,
  });
  const state = await target.evaluate(storyText, id);
  const measure = async () => {
    if (entry.captureAt) {
      assert(
        await witness.evaluate(
          (element) => globalThis.__vrtCapturePhase.witness() === element,
        ),
        "Asserted story state changed during screenshot",
      );
    }
    const geometry = await page.evaluate(measureStory, {
      witness,
      paintedOnly: !entry.fullContent,
    });
    const contentBox = await target.evaluate((element, region) => {
      if (
        !element.isConnected ||
        !element.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        })
      ) {
        throw new Error("Story target is no longer visible");
      }
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const inset = (side) =>
        parseFloat(style["border" + side + "Width"]) +
        parseFloat(style["padding" + side]);
      const left = rect.left + inset("Left");
      const top = rect.top + inset("Top");
      return {
        left: left - region.x,
        top: top - region.y,
        width: rect.right - inset("Right") - left,
        height: rect.bottom - inset("Bottom") - top,
      };
    }, geometry.region);
    return { ...geometry, contentBox };
  };
  const shot = await stableStoryShot(async () => {
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    const measurePaint = () => measureDocumentPaint(page, measure);
    const before = await fitTallCapture(
      page,
      await measurePaint(),
      measurePaint,
      originalHeight,
      evidence,
      true,
      nativeSticky,
    );
    let scopes;
    const png = await settledScreenshot(
      page,
      id,
      async () => {
        const scopeArgs = {
          masks: entry.masks,
          region: before.region,
        };
        if (target !== witness) {
          await page.evaluate(collectScopes, { ...scopeArgs, witness: target });
        }
        scopes = await page.evaluate(collectScopes, { ...scopeArgs, witness });
        return shotWitnesses(page, id, entry, before.region, evidence, () =>
          screenshotRegion(
            page,
            options,
            before,
            originalHeight,
            target,
            records,
            true,
            nativeSticky,
          ),
        );
      },
      before.region,
      evidence,
      entry.waitForOverlayExit,
    );
    assert.equal(
      page.url(),
      expectedUrl,
      "Navigation changed during screenshot",
    );
    assert.equal(
      await target.evaluate(storyText, id),
      state,
      "Target state changed during screenshot",
    );
    return { before, after: await measure(), png, scopes };
  });
  const { before, png, scopes } = shot;
  assert.deepEqual(
    [png.readUInt32BE(16), png.readUInt32BE(20)],
    before.image,
    "PNG dimensions differ",
  );
  return {
    png,
    scopes,
    viewportWidth,
    shotGeometry: records,
    state,
    contentBox: before.contentBox,
    clip: { width: before.region.width, height: before.region.height },
    notes: before.cropped
      ? [
          {
            kind: "story-bounds",
            detail: "Content exceeds capture bounds",
            documents: before.documents,
          },
        ]
      : [],
  };
}

// The built stories import userEvent from this global before their play function runs.
export function installPhaseGate(phase) {
  let held;
  let resume;
  let used = false;
  let occurrence = 0;
  const visible = (element) =>
    element?.isConnected &&
    element.checkVisibility({
      opacityProperty: true,
      visibilityProperty: true,
    }) &&
    element.getBoundingClientRect().width > 0 &&
    element.getBoundingClientRect().height > 0;
  const witness = (element, beforeAction = false) => {
    if (
      !visible(element) ||
      !element.matches(phase.target) ||
      (phase.label && element.innerText.trim() !== phase.label)
    ) {
      return null;
    }
    const content = element.closest(phase.dialog);
    const dialog = content;
    if (!visible(dialog) || !visible(content)) return null;

    const markers = phase.marker
      ? Array.from(content.querySelectorAll(phase.marker))
      : [];
    // A hit-tested tooltip may still be fading in when play requests unhover.
    if (phase.marker && phase.action === "unhover") {
      const tooltip = markers.find((marker) =>
        phase.text.every((text) => marker.textContent?.includes(text)),
      );
      if (!tooltip) return null;
      if (beforeAction) return dialog;
      if (!visible(tooltip) || getComputedStyle(tooltip).opacity !== "1") return null;
    }
    if (!phase.text.every((text) => content.innerText.includes(text))) return null;
    if (phase.marker && !markers.some(visible)) return null;

    return dialog;
  };
  globalThis.__vrtCapturePhase = {
    witness: () => witness(held),
    release: () => resume(),
  };
  let module;
  Object.defineProperty(globalThis, "__STORYBOOK_MODULE_TEST__", {
    configurable: true,
    get: () => module,
    set(value) {
      const events = value.userEvent;
      const original = events[phase.action];
      async function captureBeforeAction(element, ...args) {
        if (!used && witness(element, true)) {
          occurrence++;
          if (occurrence !== (phase.occurrence ?? 1)) {
            return original.call(events, element, ...args);
          }
          used = true;
          held = element;
          await new Promise((resolve) => {
            resume = resolve;
          });
          held = undefined;
        }
        return original.call(events, element, ...args);
      }
      module = {
        ...value,
        userEvent: { ...events, [phase.action]: captureBeforeAction },
      };
    },
  });
}

async function waitForStory(page, id, asserted) {
  const finished = await page.waitForFunction(
    ({ id, asserted }) => {
      const channel = globalThis.__STORYBOOK_ADDONS_CHANNEL__;
      if (!channel) return false;

      const error =
        channel.last("playFunctionThrewException")?.[0] ??
        channel.last("storyThrewException")?.[0];
      if (error) return error.message || String(error);
      if (asserted && globalThis.__vrtCapturePhase?.witness()) return "held";

      const event = channel.last("storyFinished")?.[0];
      if (event?.storyId !== id || !event.status) return false;
      if (event.status !== "success") return "Story render or play failed";

      return channel.last("storyRendered")?.[0] === id && "success";
    },
    { id, asserted },
  );
  const status = errorLine(await finished.jsonValue());
  assert.equal(
    status,
    asserted ? "held" : "success",
    "Expected story phase: " + status,
  );
}

async function stablePaint(
  take,
  wait,
  failure,
  compare = (a, b) => a.equals(b),
  exhausted,
  accept,
) {
  let previous;
  let repeats = 0;
  let lastInventoryError;
  for (let attempt = 0; attempt < 30; attempt++) {
    let png;
    try {
      png = await take();
    } catch (error) {
      if (!error.retryableGifInventory) throw error;

      lastInventoryError = error;
      previous = undefined;
      repeats = 0;
      await wait();
      continue;
    }
    repeats =
      previous && (await compare(previous, png, attempt)) ? repeats + 1 : 0;
    if (repeats === 2) {
      if (!accept || (await accept(png))) return png;

      previous = undefined;
      repeats = 0;
      await wait();
      continue;
    }
    previous = png;
    await wait();
  }
  await exhausted?.(30);
  throw lastInventoryError ?? new Error(failure);
}

function paintDifference(a, b, attempts, sample) {
  let left = b.info.width;
  let top = b.info.height;
  let right = -1;
  let bottom = -1;
  let differing = 0;
  for (let i = 0; i < b.data.length; i += 4) {
    if (a.data.readUInt32BE(i) === b.data.readUInt32BE(i)) continue;

    const x = (i / 4) % b.info.width;
    const y = Math.floor(i / 4 / b.info.width);
    if (sample && differing === 0) Object.assign(sample, { x, y });

    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    differing++;
  }
  return {
    attempts,
    differing,
    rect: {
      x: left,
      y: top,
      width: right - left + 1,
      height: bottom - top + 1,
    },
  };
}

export async function stableMapPaint(
  take,
  wait,
  evidence,
  hitTest,
  accept,
  history,
) {
  if (!history) {
    return stableDecodedPaint(
      take,
      wait,
      evidence,
      "mapPaint",
      "Map",
      hitTest,
      accept,
    );
  }
  const images = new Map();
  const samples = [];
  const sample = async () => {
    const png = await take();
    const hash = createHash("sha256").update(png).digest("hex");
    if (!images.has(hash)) images.set(hash, png);

    samples.push(hash);
    return png;
  };
  const retainHistory = async () => {
    const frames = [];
    const ids = new Map();
    for (const [hash, png] of images) {
      const pixels = await mapPixelDigest(png);
      let id = frames.indexOf(pixels);
      if (id === -1) {
        id = frames.length;
        await history.save(history.surface, id, png);
        frames.push(pixels);
      }
      ids.set(hash, id);
    }
    evidence.mapPaintHistory = {
      surface: history.surface,
      expected: history.expected,
      frames,
      samples: samples.map((hash) => ids.get(hash)),
    };
  };
  return stableDecodedPaint(
    sample,
    wait,
    evidence,
    "mapPaint",
    "Map",
    hitTest,
    accept,
    retainHistory,
  );
}

async function stableDecodedPaint(
  take,
  wait,
  evidence,
  field,
  label,
  hitTest,
  accept,
  retainHistory,
) {
  let lastPaint;
  let changed;
  return stablePaint(
    take,
    wait,
    label +
      (accept
        ? " paint did not settle at its recorded pixels"
        : " paint did not settle"),
    async (previous, png) => {
      if (previous.equals(png)) return true;

      const { decodeRgba } = await import("../score/pixels.mjs");
      const a =
        lastPaint?.bytes === previous
          ? lastPaint.image
          : await decodeRgba(previous);
      const b = await decodeRgba(png);
      lastPaint = { bytes: png, image: b };
      assert.deepEqual(
        [a.info.width, a.info.height],
        [b.info.width, b.info.height],
        label + " paint dimensions changed",
      );
      if (a.data.equals(b.data)) return true;
      if (evidence) changed = [a, b];

      return false;
    },
    async (attempts) => {
      await retainHistory?.();
      if (!evidence || !changed) return;

      const sample = hitTest ? {} : undefined;
      const difference = paintDifference(...changed, attempts, sample);
      evidence[field] = difference;
      if (sample) {
        difference.sample = { ...sample, hitTarget: null };
        try {
          difference.sample.hitTarget = await withDeadline(
            hitTest(sample),
            label + " paint hit test",
            paintDiagnosticTimeout,
          );
        } catch {
          /* The page may have closed or stopped responding. */
        }
      }
    },
    accept,
  );
}
export const stableOverlayPaint = (take, wait) =>
  stablePaint(take, wait, "Notice overlay paint did not settle");

export function noticeInViewport(node) {
  const rect = node.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.left >= 0 &&
    rect.top >= 0 &&
    rect.right <= innerWidth &&
    rect.bottom <= innerHeight
  );
}

function mapHitTest(page, region, surface) {
  return (point) =>
    page.evaluate(
      ({ x, y, surface }) => {
        let element = document.elementFromPoint(x, y);
        const path = [];
        while (element) {
          const parent = element.parentElement;
          const tag =
            /^(html|body|div|section|main|button|input|canvas|img|span|svg|path|iframe)$/.test(
              element.localName,
            )
              ? element.localName
              : "*";
          path.unshift(
            parent
              ? tag +
                  ":nth-child(" +
                  (Array.prototype.indexOf.call(parent.children, element) + 1) +
                  ")"
              : tag,
          );
          element = parent;
        }
        return { surface, x, y, selector: path.join(" > ") || null };
      },
      { x: region.x + point.x, y: region.y + point.y, surface },
    );
}

export async function checkCaptureActivity(waitForIdle, start) {
  const end = await waitForIdle?.({ recordedCounts: true });
  assert.equal(end, start, "API activity changed during screenshot");
}

export function routePaint(
  entry,
  take,
  evidence,
  nativeViewport = false,
  hitTest,
  saveMapPaintFrame,
  page,
) {
  const wait = () => new Promise((resolve) => setTimeout(resolve, 150));
  if (nativeViewport) {
    return stableDecodedPaint(
      take,
      wait,
      evidence,
      "viewportPaint",
      "Viewport",
      hitTest,
    );
  }
  return take();
}

async function mapPixelDigest(png) {
  const { decodeRgba } = await import("../score/pixels.mjs");
  const { data, info } = await decodeRgba(png);
  return createHash("sha256")
    .update(info.width + "x" + info.height + ":")
    .update(data)
    .digest("hex");
}

export function screenshotMasks(page, selectors = []) {
  return page
    .frames()
    .flatMap((frame) => selectors.map((selector) => frame.locator(selector)));
}

// Animations are frozen in the viewport shot so repeated shots of one state match.
export function viewportShotOptions(screenshotPath) {
  return {
    path: screenshotPath?.replace(/\.png$/, ".viewport.png"),
    animations: "disabled",
    scale: "css",
    caret: "hide",
  };
}

export function finiteAnimationsRunning() {
  return document
    .getAnimations()
    .filter(
      (animation) =>
        (animation.playState === "running" ||
          animation.playState === "pending") &&
        Number.isFinite(animation.effect?.getComputedTiming().endTime),
    ).length;
}

export async function settleFiniteAnimations(page, limit = 5000, poll = 50) {
  const deadline = Date.now() + limit;
  for (const frame of page.frames()) {
    while (
      (await frame.evaluate(finiteAnimationsRunning)) &&
      Date.now() < deadline
    )
      await delay(poll);
  }
}

// Motion layout slides run from JS, so getAnimations() cannot see them; sample the bounds instead.
export async function waitForStableLayout(
  sample,
  { stable = 3, limit = 3000, poll = 50, now = Date.now, sleep = delay } = {},
) {
  const deadline = now() + limit;
  let last = await sample();
  let run = 0;
  while (run < stable) {
    if (now() >= deadline) return { settled: false, last };

    await sleep(poll);
    const current = await sample();
    run = JSON.stringify(current) === JSON.stringify(last) ? run + 1 : 0;
    last = current;
  }
  return { settled: true, last };
}

async function retainScheduledViewport(
  page,
  entry,
  storyId,
  screenshotPath,
  records,
  evidence,
  scheduled,
  saveMapPaintFrame,
) {
  assert.deepEqual(
    page.viewportSize(),
    scheduled,
    "Native viewport missed its scheduled size",
  );
  const region = {
    x: 0,
    y: 0,
    width: scheduled.width,
    height: scheduled.height,
  };
  const root = page.locator("html");
  const take = () =>
    routePaint(
      entry,
      () =>
        recordScreenshot(
          page,
          root,
          {
            ...viewportShotOptions(screenshotPath),
            mask: screenshotMasks(page, entry.masks),
          },
          records,
          "viewport",
        ),
      evidence,
      true,
      mapHitTest(page, region, "viewport"),
      saveMapPaintFrame,
      page,
    );
  await settleFiniteAnimations(page);
  const png = await settledScreenshot(
    page,
    storyId,
    take,
    region,
    evidence,
    entry.waitForOverlayExit,
    entry,
  );
  const after = await root.evaluate(shotGeometry);
  assert.deepEqual(
    after.window,
    records.viewport.window,
    "Window scrolled during native viewport screenshot",
  );
  assert.deepEqual(
    [png.readUInt32BE(16), png.readUInt32BE(20)],
    [scheduled.width, scheduled.height],
    "Native PNG dimensions differ",
  );
  evidence.viewportHash = createHash("sha256").update(png).digest("hex");
  evidence.viewport = {
    ...evidence.viewport,
    width: scheduled.width,
    height: scheduled.height,
  };
  await page.evaluate(installRewriteJournal);
  const nativeSticky =
    entry.kind === "story"
      ? entry.storyPanel
        ? undefined
        : await page.evaluateHandle(storyPositionedLayout)
      : await page.evaluateHandle(
          nativeStickyLayout,
          entry.fullContent ? undefined : false,
        );
  for (const frame of page.frames())
    await frame.evaluate(() => document.__vrtApplyMapExclusion?.());
  return nativeSticky;
}

async function captureStoryPanel(
  page,
  entry,
  url,
  screenshotPath,
  records,
  evidence,
  scheduled,
) {
  const id = url.searchParams.get("id");
  const manager = new URL("/", url);
  manager.searchParams.set("path", "/story/" + id);
  assert(
    (await page.goto(manager.href))?.ok(),
    "Storybook manager navigation failed",
  );
  const preview = page.locator("#storybook-preview-iframe");
  await preview.waitFor({ state: "visible" });
  const frame = await (await preview.elementHandle()).contentFrame();
  await frame.waitForURL(
    (value) =>
      value.pathname === "/iframe.html" && value.searchParams.get("id") === id,
  );
  await waitForStory(frame, id, false);
  const tab = page.getByRole("tab", {
    name: new RegExp("^" + entry.storyPanel.name),
  });
  await tab.click();
  const panel = page.locator(entry.clip);
  await panel
    .getByText(entry.storyPanel.witness, { exact: false })
    .first()
    .waitFor({ state: "visible" });
  await page.bringToFront();
  const read = async () => {
    await waitForStory(frame, id, false);
    assert.equal(new URL(frame.url()).searchParams.get("id"), id);
    assert.equal(new URL(page.url()).searchParams.get("path"), "/story/" + id);
    assert.equal(await tab.getAttribute("aria-selected"), "true");
    return { box: await panel.boundingBox(), text: await panel.innerText() };
  };
  await retainScheduledViewport(
    page,
    entry,
    id,
    screenshotPath,
    records,
    evidence,
    scheduled,
  );
  const { before, png } = await stableStoryShot(async () => {
    const before = await read();
    const png = await recordScreenshot(
      panel,
      panel,
      {
        path: screenshotPath,
        animations: "disabled",
        scale: "css",
        mask: screenshotMasks(page, entry.masks),
      },
      records,
      "main",
    );
    return { before, png, after: await read() };
  });
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  assert(
    before.box &&
      Math.abs(before.box.width - width) <= 1 &&
      Math.abs(before.box.height - height) <= 1,
  );
  const viewportWidth = await page.evaluate(() => innerWidth);
  assert.equal(viewportWidth, entry.width);
  return {
    scopes: [],
    png,
    viewportWidth,
    shotGeometry: records,
    clip: { width, height },
    contentBox: { left: 0, top: 0, width, height },
    state: before.text,
    notes: [],
  };
}

export function appReadySelector(entry, authReady, appReady) {
  if (entry.kind === "story") return;
  if (entry.readySelector) return entry.readySelector;
  if (
    entry.auth === "authenticated" &&
    entry.kind === "route" &&
    !entry.steps?.length &&
    entry.protected?.marker
  ) {
    return entry.protected.marker;
  }
  return entry.auth === "authenticated"
    ? authReady
    : entry.kind === "route"
      ? (entry.content ?? appReady)
      : appReady;
}

export async function waitForAppLoading(page, evidence) {
  const overlays = page.locator(
    '.loading-overlay:has(img[alt="Loading"]):visible',
  );
  try {
    await overlays.first().waitFor({ state: "hidden" });
  } catch (error) {
    if (evidence) {
      evidence.failedGate = "scheduled loading overlay";
      evidence.loadersBlocked = await overlays.evaluateAll((nodes) =>
        nodes.map((node) => {
          const { left, right, top, bottom } = node.getBoundingClientRect();
          return {
            role: "overlay",
            node: node.localName + (node.id ? "#" + node.id : ""),
            left,
            right,
            top,
            bottom,
          };
        }),
      );
    }
    throw error;
  }
}

export function capturePage(...args) {
  return withDeadline(
    capturePageWithinDeadline(...args),
    "Capture phase",
    capturePhaseTimeout,
  );
}

async function capturePageWithinDeadline(
  page,
  entry,
  origin,
  screenshotPath,
  readySelector,
  waitForIdle,
  clock,
  evidence = {},
  records = {},
  saveMapPaintFrame,
) {
  await page.addInitScript(() => {
    let state = 42;
    Math.random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  });
  if (clock !== undefined) {
    await page.addInitScript((fixed) => {
      const RealDate = Date;
      const now = () => fixed;
      globalThis.Date = new Proxy(RealDate, {
        apply: () => new RealDate(fixed).toString(),
        construct: (target, args, newTarget) =>
          Reflect.construct(target, args.length ? args : [fixed], newTarget),
        get: (target, key, receiver) =>
          key === "now" ? now : Reflect.get(target, key, receiver),
      });
    }, Date.parse(clock));
  }
  const initialViewport = page.viewportSize();
  const url = new URL(entry.path, origin);
  assert.equal(url.origin, origin);
  await page.emulateMedia({
    media: entry.print ? "print" : "screen",
    reducedMotion: "reduce",
  });
  if (entry.captureAt) {
    const phase = entry.captureAt;
    assert(
      entry.kind === "story" &&
        entry.clip &&
        ["click", "unhover"].includes(phase.action) &&
        [phase.name, phase.target, phase.dialog, ...phase.text].every(
          (value) => typeof value === "string" && value.trim(),
        ) &&
        phase.text.length,
      "Invalid asserted capture phase",
    );
    await page.addInitScript(installPhaseGate, phase);
  }
  if (entry.storyPanel) {
    return captureStoryPanel(
      page,
      entry,
      url,
      screenshotPath,
      records,
      evidence,
      initialViewport,
    );
  }
  const response = await page.goto(url.href);
  assert(response?.ok(), "Navigation failed for " + entry.key);
  if (entry.kind === "story") {
    await waitForStory(
      page,
      url.searchParams.get("id"),
      Boolean(entry.captureAt),
    );
  }
  if (readySelector) {
    const ready = page.locator(readySelector);
    await ready.waitFor({ state: "visible" });
  }

  const waitForApp = async () => {
    await waitForIdle?.();
    if (entry.waitForLoading) await waitForAppLoading(page, evidence);
  };

  if (entry.kind !== "story") await waitForApp();

  for (const step of entry.steps) await performStep(page, step);
  if (entry.kind !== "story") await waitForApp();
  if (entry.waitMs) await new Promise((resolve) => setTimeout(resolve, entry.waitMs));

  const expectedUrl = entry.kind === "story" ? expectedStoryUrl(url) : url.href;
  if (expectedUrl !== url.href) {
    const rendered = await page.evaluate(
      () => globalThis.__STORYBOOK_ADDONS_CHANNEL__?.last("storyRendered")?.[0],
    );
    assert.equal(
      rendered,
      url.searchParams.get("id"),
      "Expected the same rendered story after its URL change",
    );
  }
  assert.equal(
    page.url(),
    expectedUrl,
    "Navigation changed, verify authentication and state preconditions",
  );
  await page.bringToFront();
  if (entry.kind === "story") await page.setViewportSize(initialViewport);

  for (const frame of page.frames()) {
    await frame.evaluate(() => document.fonts.ready.then(() => true));
  }
  const storyId =
    entry.kind === "story" ? url.searchParams.get("id") : undefined;
  if (storyId && entry.waitForLoading) await waitForAppLoading(page, evidence);

  return retryCapture(
    () =>
      capturePair({
        page,
        entry,
        storyId,
        expectedUrl,
        screenshotPath,
        initialViewport,
        waitForIdle,
        evidence,
        records,
        saveMapPaintFrame,
      }),
    /API activity changed during screenshot/,
    async () => {
      for (const frame of page.frames()) {
        await frame.evaluate(() => document.__vrtRemoveMapExclusion?.());
      }
      if (!isDeepStrictEqual(page.viewportSize(), initialViewport)) {
        await resizeCaptureViewport(page, initialViewport, evidence);
      }
      await page.evaluate(restoreNativeLayout);
      await page.evaluate(({ scrollX, scrollY }) => {
        window.scrollTo({ left: scrollX, top: scrollY, behavior: "instant" });
      }, records.viewport.window);
    },
  );
}

async function retryCapture(capture, retryable, reset) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await capture();
    } catch (error) {
      if (attempt >= 3 || !retryable.test(error.message)) throw error;
      await reset();
      await delay(100 * 2 ** attempt);
    }
  }
}

function restoreNativeLayout() {
  document.__vrtCaptureExtent?.remove();
  delete document.__vrtCaptureOffset;
  delete document.__vrtCaptureShortfall;
  document.__vrtRewrites.restore();
}

async function capturePair({
  page,
  entry,
  storyId,
  expectedUrl,
  screenshotPath,
  initialViewport,
  waitForIdle,
  evidence,
  records,
  saveMapPaintFrame,
}) {
  const expanded = await page.evaluateHandle(() => new Set());
  if (storyId && entry.clip === "dialog[open]" && !entry.captureAt) {
    await page
      .locator(entry.clip + ":visible")
      .last()
      .waitFor({ state: "visible" });
  }
  if (entry.kind !== "story") {
    try {
      await page.waitForFunction((all) => {
        const running = document
          .getAnimations()
          .filter(
            (animation) =>
              animation.playState === "running" &&
              animation.effect?.getComputedTiming().endTime !== Infinity &&
              (all ||
                (animation.effect?.target instanceof Element &&
                  getComputedStyle(animation.effect.target).position ===
                    "fixed")),
          );
        globalThis.__vrtAnimationBlockers = running.map(({ effect }) => {
          const target = effect?.target;
          const bounds = target?.getBoundingClientRect?.();
          return {
            node: target
              ? target.localName + (target.id ? "#" + target.id : "")
              : null,
            rect: bounds
              ? {
                  x: bounds.x,
                  y: bounds.y,
                  width: bounds.width,
                  height: bounds.height,
                }
              : null,
          };
        });
        return running.length === 0;
      }, Boolean(entry.fullContent));
    } catch (error) {
      evidence.failedGate = "finite animation";
      evidence.animationsBlocked = await page.evaluate(
        () => globalThis.__vrtAnimationBlockers,
      );
      throw error;
    }
  }
  const requestsAtStart = await waitForIdle?.();
  if (entry.retainViewport) {
    const measured = await page.evaluate(measureStory, { viewportOnly: true });
    evidence.viewport = {
      documents: measured.documents,
      cropped: measured.cropped,
    };
  }
  const nativeSticky = await retainScheduledViewport(
    page,
    entry,
    storyId,
    screenshotPath,
    records,
    evidence,
    initialViewport,
    saveMapPaintFrame,
  );
  for (const { selector, width } of entry.containers ?? []) {
    await page.locator(selector).evaluate((element, size) => {
      document.__vrtRewrites.set(element, "box-sizing", "content-box");
      for (const property of ["width", "min-width", "max-width"])
        document.__vrtRewrites.set(element, property, size + "px");
    }, width);
  }

  if (entry.fullContent && entry.kind !== "story") {
    await page.evaluate(() =>
      window.scrollTo({ left: 0, top: 0, behavior: "instant" }),
    );
    await page.evaluate(expandDocument, expanded);
  } else if (
    entry.fullContent ||
    !(entry.clip || entry.content || entry.terminal)
  ) {
    await expandViewport(page, entry.width, expanded, evidence);
  }
  for (const { selector, width } of entry.containers ?? []) {
    const measured = await page.locator(selector).evaluate(
      (element) =>
        new Promise((resolve) => {
          const observer = new ResizeObserver(([box]) => {
            observer.disconnect();
            resolve(box.contentRect.width);
          });
          observer.observe(element);
        }),
    );
    assert.equal(
      measured,
      width,
      "Query container missed its planned width: " + selector,
    );
  }
  const viewportWidth = await page.evaluate(() => innerWidth);
  assert.equal(viewportWidth, entry.width, "Viewport missed its planned width");
  const storyClip = entry.kind === "story" && entry.clip;
  if (entry.clip && !storyClip) {
    const clip = page.locator(entry.clip);
    await clip.evaluate(function rememberClipScroll(element) {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        document.__vrtRewrites.rememberScroll(parent);
      }
    });
    await clip.scrollIntoViewIfNeeded();
  }

  const checkTerminal = async () => {
    if (entry.protected?.marker) {
      assert(
        await page.locator(entry.protected.marker).isVisible(),
        "Missing success-only marker: " + entry.protected.marker,
      );
    }
    if (entry.kind === "state") {
      assert(
        entry.terminal && (await page.locator(entry.terminal).isVisible()),
        "Terminal state missing: " + entry.terminal,
      );
    }
  };
  // A mask may name an embedded frame whose content is out of scope.
  const options = {
    path: screenshotPath,
    style: entryMapStyle(entry),
    animations: "disabled",
    caret: "hide",
    mask: screenshotMasks(page, entry.masks),
    scale: "css",
  };
  await page.bringToFront();
  const fullPage = entry.kind !== "story";
  if (entry.fullContent && fullPage && !entry.clip) {
    const settleTarget = entry.content && page.locator(entry.content);
    evidence.layoutSettled = (
      await waitForStableLayout(async () => ({
        bounds: (
          await page.evaluate(measureStory, { fullPage: true })
        ).documents.map((document) => document.bounds),
        targetBox: settleTarget ? await settleTarget.boundingBox() : null,
      }))
    ).settled;
    const measured = await page.evaluate(measureStory, { fullPage: true });
    await page.evaluate(extendCaptureBounds, measured.documents.at(-1).bounds);
  }
  const notes = [];
  if (fullPage && !entry.clip) {
    const leftOverflow = await expanded.evaluate((elements) => {
      for (const element of elements) {
        for (const child of [element, ...element.querySelectorAll("*")]) {
          if (
            !child.checkVisibility({
              visibilityProperty: true,
              opacityProperty: true,
            })
          ) {
            continue;
          }

          const bounds = child.getBoundingClientRect();
          if (
            bounds.width &&
            bounds.height &&
            bounds.left + child.ownerDocument.defaultView.scrollX < 0
          ) {
            return true;
          }
        }
      }
    });
    if (leftOverflow) {
      notes.push({
        kind: "app-bounds",
        detail: "Expanded content extends left of the capture origin",
      });
    }
  }
  await expanded.dispose();
  await checkTerminal();
  if (storyClip) {
    const result = await captureStoryClip(
      page,
      entry,
      storyId,
      expectedUrl,
      options,
      viewportWidth,
      evidence,
      initialViewport.height,
      records,
      nativeSticky,
    ).finally(() => nativeSticky?.dispose());
    await checkTerminal();
    if (entry.captureAt) {
      await page.evaluate(() => globalThis.__vrtCapturePhase.release());
      await waitForStory(page, storyId, false);
      assert.equal(
        page.url(),
        expectedUrl,
        "Navigation changed after asserted phase",
      );
      result.capturedPhase = entry.captureAt;
    }
    return result;
  }
  const captureApp = async () => {
    await waitForIdle?.();
    const selector = entry.content ?? entry.terminal ?? entry.clip;
    assert(selector, "Missing selector for the intended visible content");
    const target = page.locator(selector);
    const geometry = async (containers) => {
      const targetBox = await target.boundingBox();
      assert(targetBox, "Missing visible content box");
      const measured = await page.evaluate(measureStory, {
        clip: entry.clip,
        targetBox,
        fullContent: entry.fullContent,
        containers,
        paintedOnly: fullPage && !entry.clip && !entry.fullContent,
      });
      return { ...measured, targetBox };
    };
    const fullApp = Boolean(entry.fullContent && fullPage);
    const measure = async () => {
      if (!fullApp) return geometry();

      const containers = await page.evaluateHandle(() => new Set());
      try {
        for (let attempt = 0; attempt < 12; attempt++) {
          await page.evaluate(nativeStickyLayout, nativeSticky);
          const measured = await geometry(containers);
          if (!(await containers.evaluate((elements) => elements.size))) return measured;

          await page.evaluate(expandDocument, { containers });
          await containers.evaluate((elements) => elements.clear());
        }
        return await geometry();
      } finally {
        await containers.dispose();
      }
    };
    const documentShot = fullPage && !entry.clip;
    const measureBounds = documentShot
      ? () => measureDocumentPaint(page, measure)
      : measure;
    const before = await fitTallCapture(
      page,
      await measureBounds(),
      measureBounds,
      initialViewport.height,
      evidence,
      Boolean(storyId) || documentShot,
      nativeSticky,
    );
    const scopes = await page.evaluate(collectScopes, {
      clip: entry.clip,
      masks: entry.masks,
    });
    if (before.cropped) {
      notes.push({
        kind: entry.kind === "story" ? "story-bounds" : "app-bounds",
        detail: "Content exceeds capture bounds",
        documents: before.documents,
      });
    }
    const box = before.targetBox;
    const inset = await target.evaluate((element) => {
      const style = getComputedStyle(element);
      return Object.fromEntries(
        ["Left", "Right", "Top", "Bottom"].map((side) => [
          side.toLowerCase(),
          parseFloat(style["border" + side + "Width"]) +
            parseFloat(style["padding" + side]),
        ]),
      );
    });
    const contentBox = {
      left: box.x - before.region.x + inset.left,
      top: box.y - before.region.y + inset.top,
      width: box.width - inset.left - inset.right,
      height: box.height - inset.top - inset.bottom,
    };
    const state = await target.innerText();
    const shot = () =>
      routePaint(
        entry,
        () =>
          screenshotRegion(
            page,
            options,
            before,
            initialViewport.height,
            target,
            records,
            Boolean(storyId),
            nativeSticky,
          ),
        evidence,
        false,
        mapHitTest(page, before.region, "main"),
        saveMapPaintFrame,
        page,
      );
    const witnessedShot = () =>
      shotWitnesses(page, storyId, entry, before.region, evidence, shot);
    const png = await settledScreenshot(
      page,
      storyId,
      witnessedShot,
      before.region,
      evidence,
      entry.waitForOverlayExit,
      entry,
    );
    await checkCaptureActivity(waitForIdle, requestsAtStart);
    await checkTerminal();
    const after = await geometry();
    assertGeometryUnchanged(
      after,
      before,
      isDeepStrictEqual(after, before)
        ? undefined
        : await target.evaluate(hiddenChain),
    );
    assert.deepEqual(
      [png.readUInt32BE(16), png.readUInt32BE(20)],
      before.image,
      "PNG dimensions differ",
    );
    assert.equal(
      page.url(),
      expectedUrl,
      "Navigation changed during screenshot",
    );
    assert.equal(
      await target.innerText(),
      state,
      "Target state changed during screenshot",
    );
    const clip = entry.clip
      ? { width: before.image[0], height: before.image[1] }
      : undefined;
    return {
      scopes,
      png,
      viewportWidth,
      shotGeometry: records,
      clip,
      contentWidth: entry.clip ? undefined : before.image[0],
      contentBox,
      state,
      notes,
    };
  };
  const priorNotes = notes.length;
  return retryCapture(
    captureApp,
    /Content geometry changed during screenshot|Target state changed during screenshot/,
    () => {
      notes.length = priorNotes;
    },
  ).finally(() => nativeSticky?.dispose());
}

// Evaluated in the page. Only the harness calls these writers.
export function installRewriteJournal() {
  const entries = [];
  const undo = [];
  const offsets = new Map();
  function path(element) {
    const parts = [];
    for (
      let node = element;
      node;
      node = node.parentElement ?? node.ownerDocument.defaultView.frameElement
    ) {
      let index = 1;
      for (
        let sibling = node.previousElementSibling;
        sibling;
        sibling = sibling.previousElementSibling
      )
        index++;
      parts.unshift(node.localName + ":nth-child(" + index + ")");
    }
    return parts.join(" > ");
  }
  function rememberScroll(element) {
    if (!offsets.has(element)) {
      offsets.set(element, { left: element.scrollLeft, top: element.scrollTop });
    }
  }
  function record(element, property, change) {
    const style = element.style;
    const addedStyle = element.getAttribute?.("style") === null;
    rememberScroll(element);
    const properties =
      property === "inset"
        ? ["inset", "top", "right", "bottom", "left"]
        : [property];
    const before = properties.map((name) => [
      style.getPropertyValue(name),
      style.getPropertyPriority(name),
    ]);
    change();
    undo.push(() => {
      for (const [index, name] of properties.entries()) {
        style.setProperty(name, ...before[index]);
      }
      if (addedStyle && element.getAttribute("style") === "") {
        element.removeAttribute("style");
      }
    });
    const elementPath = path(element);
    for (const [index, name] of properties.entries()) {
      const [oldValue, oldPriority] = before[index];
      const newValue = style.getPropertyValue(name);
      const newPriority = style.getPropertyPriority(name);
      if (
        name === property ||
        oldValue !== newValue ||
        oldPriority !== newPriority
      ) {
        entries.push({
          path: elementPath,
          property: name,
          oldValue,
          oldPriority,
          newValue,
          newPriority,
        });
      }
    }
  }
  document.__vrtRewrites = {
    entries,
    record,
    rememberScroll,
    restore() {
      while (undo.length) undo.pop()();
      entries.length = 0;
      for (const [element, { left, top }] of offsets) {
        if (element.scrollLeft !== left || element.scrollTop !== top) {
          element.scrollTo({ left, top, behavior: "instant" });
        }
      }
      offsets.clear();
    },
    set(element, property, value, priority = "important") {
      record(element, property, () =>
        element.style.setProperty(property, value, priority),
      );
    },
  };
}
