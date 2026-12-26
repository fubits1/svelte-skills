import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

export async function firstGifFrame(bytes) {
  if (!["GIF87a", "GIF89a"].includes(bytes.toString("latin1", 0, 6))) return null;

  const { sharp } = await import("./pixels.mjs");
  const image = sharp(bytes, { page: 0, pages: 1, failOn: "warning" });
  const { pages, format } = await image.metadata();
  assert.equal(format, "gif", "Invalid GIF source");
  if (!(pages > 1)) return null;

  const { data: png, info } = await image
    .png()
    .toBuffer({ resolveWithObject: true });
  return {
    png,
    width: info.width,
    height: info.height,
    sourceSha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

const sessions = new WeakMap();

export function gifSourceManifest(geometry) {
  const result = {};
  for (const [name, shot] of Object.entries(geometry)) {
    if (shot.gifPins?.length) result[name] = shot.gifPins.map((pin) => pin.sourceSha256);

    for (const [index, underlay] of (shot.stickyUnderlays ?? []).entries())
      if (underlay.gifPins?.length) {
        result["underlay-" + index] = underlay.gifPins.map(
          (pin) => pin.sourceSha256,
        );
      }
  }
  return result;
}

export function verifyGifSources(geometry, expected) {
  assert.deepEqual(
    gifSourceManifest(geometry),
    expected ?? {},
    "Animated GIF inventory differs from recording",
  );
}

export function trackImageResponses(page, records, expected) {
  const sources = new Map();
  page.on("response", (response) => {
    const request = response.request();
    if (request.resourceType() !== "image" || !response.ok()) return;

    // currentSrc keeps the original URL after an HTTP redirect.
    for (let hop = request; hop; hop = hop.redirectedFrom()) {
      const key = hop.url().split("#")[0];
      if (!sources.has(key)) sources.set(key, new Set());

      sources.get(key).add(response);
    }
  });
  sessions.set(records, { page, sources, expected, cache: new WeakMap() });
}

async function sourcePin(session, handle, source) {
  if (/^(blob|data):/.test(source)) {
    const bytes = await handle.evaluate(async (image, url) => {
      if (image.currentSrc !== url) throw Error("Image source changed");

      const response = await fetch(url);
      if (!response.ok) throw Error("Image bytes unavailable");

      return Array.from(new Uint8Array(await response.arrayBuffer()));
    }, source);
    return firstGifFrame(Buffer.from(bytes));
  }
  const responses = session.sources.get(source.split("#")[0]);
  assert(responses?.size, "Missing original image response");
  let chosen;
  for (const response of responses) {
    if (!session.cache.has(response)) {
      session.cache.set(response, response.body().then(firstGifFrame));
    }
    const pin = await session.cache.get(response);
    if (chosen !== undefined) {
      assert.equal(
        pin?.sourceSha256,
        chosen?.sourceSha256,
        "Ambiguous original GIF response",
      );
    }
    chosen = pin;
  }
  return chosen;
}

async function installStill(img, { png, width, height, source }) {
  if (
    img.currentSrc !== source ||
    getComputedStyle(img).content !== "normal" ||
    width !== img.naturalWidth ||
    height !== img.naturalHeight
  ) {
    throw Error("Ambiguous animated GIF paint");
  }
  const still = new Image();
  still.src = png;
  await still.decode();
  const content = 'url("' + png + '")';
  const hadStyle = img.hasAttribute("style");
  const old = img.style.getPropertyValue("content");
  const priority = img.style.getPropertyPriority("content");
  img.style.setProperty("content", content, "important");
  return {
    verify: () =>
      img.isConnected &&
      img.currentSrc === source &&
      getComputedStyle(img).content === content,
    restore() {
      img.style.setProperty("content", old, priority);
      if (!hadStyle && !img.style.length) img.removeAttribute("style");
    },
  };
}

// A sampled shot is retried by the paint-stability loop, a scheduled shot stays fatal.
function inventoryChange(after, before, name, sampled) {
  const fields = new Set();
  for (let i = 0; i < Math.max(after.length, before.length); i++)
    for (const field of new Set([
      ...Object.keys(after[i] ?? {}),
      ...Object.keys(before[i] ?? {}),
    ]))
      if (!isDeepStrictEqual(after[i]?.[field], before[i]?.[field])) fields.add(field);
  const error = new Error(
    "Painted GIF inventory changed during capture (" +
      name +
      ": " +
      ([...fields].join(",") || "count") +
      ")",
  );
  error.retryableGifInventory = sampled;
  return error;
}

export async function withGifPins(
  records,
  captureRegion,
  evidence,
  take,
  name,
  masks = [],
) {
  const session = sessions.get(records);
  if (!session) return take();

  const region =
    typeof captureRegion === "function" ? captureRegion() : captureRegion;
  // The recording manifest describes the retained viewport and overlay, after paint settles.
  const sampled = name === "viewport" || name === "overlay";
  const pins = [];
  const handles = [];
  const inventory = async (install) => {
    const observed = [];
    const masked = [];
    for (const locator of masks) {
      const matches = await locator.elementHandles();
      handles.push(...matches);
      for (const match of matches) {
        const box = await match.boundingBox();
        if (box) masked.push(box);
      }
    }
    for (const [frame, context] of session.page.frames().entries()) {
      const images = await context.locator("img:visible").elementHandles();
      handles.push(...images);
      for (const handle of images) {
        const box = await handle.boundingBox();
        if (
          !box ||
          masked.some(
            (mask) =>
              mask.x <= box.x &&
              mask.y <= box.y &&
              mask.x + mask.width >= box.x + box.width &&
              mask.y + mask.height >= box.y + box.height,
          ) ||
          (region &&
            (box.x >= region.x + region.width ||
              box.y >= region.y + region.height ||
              box.x + box.width <= region.x ||
              box.y + box.height <= region.y))
        ) {
          continue;
        }
        const source = await handle.evaluate(
          (img) =>
            img.naturalWidth &&
            img.checkVisibility({
              opacityProperty: true,
              visibilityProperty: true,
            }) &&
            img.currentSrc,
        );
        if (!source) continue;

        const pin = await sourcePin(session, handle, source);
        if (!pin) continue;

        const index = observed.length;
        observed.push({
          frame,
          image: images.indexOf(handle),
          bounds: box,
          width: pin.width,
          height: pin.height,
          frameIndex: 0,
          sourceSha256: pin.sourceSha256,
          reason: "visible animated GIF",
        });
        if (!sampled && session.expected === null) {
          throw Error("Missing recorded GIF inventory");
        }
        if (
          !sampled &&
          session.expected !== undefined &&
          session.expected[name]?.[index] !== pin.sourceSha256
        ) {
          throw Error("Animated GIF source differs from recording");
        }
        if (install) {
          pins.push(
            await handle.evaluateHandle(installStill, {
              width: pin.width,
              height: pin.height,
              source,
              png: "data:image/png;base64," + pin.png.toString("base64"),
            }),
          );
        }
      }
    }
    return observed;
  };
  const verifyPins = async () => {
    for (const pin of pins) {
      assert(await pin.evaluate((state) => state.verify()), "GIF frame zero changed during capture");
    }
  };
  try {
    evidence.gifPins = await inventory(true);
    await verifyPins();
    if (!sampled && session.expected !== undefined) {
      assert.equal(
        evidence.gifPins.length,
        session.expected?.[name]?.length ?? 0,
        "Animated GIF pin count differs from recording",
      );
    }
    const png = await take();
    const after = await inventory(false);
    if (!isDeepStrictEqual(after, evidence.gifPins)) {
      throw inventoryChange(after, evidence.gifPins, name, sampled);
    }
    await verifyPins();
    return png;
  } finally {
    try {
      for (const pin of pins.reverse())
        await pin.evaluate((state) => state.restore());
    } finally {
      await Promise.all(
        [...handles, ...pins].map((handle) => handle.dispose()),
      );
    }
  }
}

export async function decodedGif(bytes) {
  const { sharp } = await import("./pixels.mjs");
  const { digest } = await import("../shared/evidence.mjs");
  const image = sharp(bytes, { animated: true });
  const { format, width, pages, pageHeight, delay, loop } =
    await image.metadata();
  if (format !== "gif" || !pages || !pageHeight || delay?.length !== pages) {
    throw Error("Incomplete animated GIF");
  }
  const pixels = await image
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer();
  const size = width * pageHeight * 4;
  if (pixels.length !== size * pages) throw Error("Incomplete decoded GIF frames");

  return {
    width,
    height: pageHeight,
    delays: delay,
    loop: loop ?? null,
    frames: Array.from({ length: pages }, (_, index) =>
      digest(pixels.subarray(index * size, (index + 1) * size)),
    ),
  };
}
