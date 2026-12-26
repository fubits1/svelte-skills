import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { acceptablePairNotes } from "../score/capture-notes.mjs";
import { digest } from "../shared/evidence.mjs";
import { additionalImages, reviewPassed } from "./review-result.mjs";

const box = ["x", "y", "width", "height"];

// A witness is the same element when its text and every non-geometry observation match. Its box and the
// capture region around it move with a reviewed heading change, and the bound pixels already show that move.
function movedBox(before, after) {
  return [before, after].every((item) =>
    box.every((name) => Number.isFinite(item?.[name])),
  );
}

function onlyReviewedWitnessesDiffer(pair) {
  const { base, candidate } = pair.ownerEvidence ?? {};
  if (
    !Array.isArray(base?.witnesses) ||
    !Array.isArray(candidate?.witnesses) ||
    base.witnesses.length !== candidate.witnesses.length
  ) {
    return false;
  }
  const {
    witnesses,
    servedBuild,
    overlayNotice,
    overlayHash,
    viewportHash,
    witnessRegion,
    ...other
  } = base;
  const {
    witnesses: compared,
    servedBuild: candidateBuild,
    overlayNotice: notice,
    overlayHash: overlay,
    viewportHash: viewport,
    witnessRegion: region,
    ...rest
  } = candidate;
  if (!isDeepStrictEqual(other, rest) || overlayNotice !== notice) return false;
  if (
    !isDeepStrictEqual(witnessRegion, region) &&
    !movedBox(witnessRegion, region)
  ) {
    return false;
  }
  for (const [shot, before, after] of [
    ["overlay", overlayHash, overlay],
    ["viewport", viewportHash, viewport],
  ]) {
    if (before === after) continue;

    const files = pair.companions?.[shot]?.attachments;
    if (
      !before ||
      !after ||
      files?.find((file) => file.name === "reference")?.hash !== before ||
      files?.find((file) => file.name === "actual")?.hash !== after
    ) {
      return false;
    }
  }
  let changed = false;
  for (const [index, witness] of witnesses.entries()) {
    const match = compared[index];
    if (typeof witness?.text !== "string" || typeof match?.text !== "string") return false;
    if (isDeepStrictEqual(witness, match)) continue;

    const { text, pixels, ...geometry } = witness;
    const { text: next, pixels: nextPixels, ...nextGeometry } = match;
    if (text === next) {
      const [before, after] = [witness, match].map((item) =>
        box.map((name) => item[name]),
      );
      for (const name of box) {
        delete geometry[name];
        delete nextGeometry[name];
      }
      if (
        !movedBox(witness, match) ||
        isDeepStrictEqual(before, after) ||
        !isDeepStrictEqual(geometry, nextGeometry)
      ) {
        return false;
      }
    } else return false;
    if (
      pixels !== nextPixels &&
      ![pixels, nextPixels].every((hash) => /^[a-f0-9]{64}$/.test(hash))
    ) {
      return false;
    }
    changed = true;
  }
  return changed;
}

function readCaptureRecord(pair, name, tree) {
  const image = pair.attachments?.find((item) => item.name === name);
  if (!image?.path?.endsWith(".png") || !tree || !pair.key || !pair.phase) {
    return;
  }

  let record;
  try {
    record = JSON.parse(
      readFileSync(image.path.slice(0, -4) + ".json", "utf8"),
    );
  } catch (error) {
    if (
      error instanceof SyntaxError ||
      ["ENOENT", "ENOTDIR", "EACCES", "EISDIR"].includes(error.code)
    ) {
      return;
    }
    throw error;
  }
  if (
    record?.ok !== true ||
    record.key !== pair.key ||
    record.phase !== pair.phase ||
    record.treeHash !== tree ||
    record.pngHash !== image.hash
  ) {
    return;
  }
  return record;
}

function measuredStoryOffset(pair, name, tree) {
  const record = readCaptureRecord(pair, name, tree);
  if (!record) return;

  const { targetDocumentRect: rect, unroundedDocumentOrigin: origin } =
    record.shotGeometry?.main ?? {};
  if (
    ![rect?.width, rect?.height].every(
      (size) => Number.isFinite(size) && size > 0,
    ) ||
    ![rect.x, rect.y, origin?.x, origin?.y].every(Number.isFinite)
  ) {
    return;
  }
  const offset = { x: rect.x - origin.x, y: rect.y - origin.y };
  if (Number.isFinite(offset.x) && Number.isFinite(offset.y)) return offset;
}

function imageBinding(pair, allowBlank = false) {
  if (
    !pair ||
    (pair.blank !== false &&
      !(allowBlank && pair.blank === true && pair.differing === 0)) ||
    pair.cropped ||
    pair.diagnostics ||
    (pair.captureStatus && pair.captureStatus !== "captured") ||
    !Number.isSafeInteger(pair.differing) ||
    pair.differing < 0
  ) {
    return;
  }
  // The scorer may retain diagnostic images after a capture failure.
  if (pair.reason === "Owner witnesses differ") {
    if (!onlyReviewedWitnessesDiffer(pair)) return;
  } else if (
    pair.reason === "Missing or different target position inside the story crop"
  ) {
    const base = measuredStoryOffset(pair, "reference", pair.baseTree);
    const candidate = measuredStoryOffset(pair, "actual", pair.candidateTree);
    if (
      !base ||
      !candidate ||
      Math.max(
        Math.abs(base.x - candidate.x),
        Math.abs(base.y - candidate.y),
      ) <= 0.5
    ) {
      return;
    }
  } else if (
    pair.reason &&
    ![
      "Original capture pixels differ",
      "Companion capture pixels differ",
    ].includes(pair.reason)
  ) {
    return;
  }
  if (pair.notes) {
    const { base, candidate } = pair.notes;
    let evidence;
    if (pair.differing === 0 && (base?.length || candidate?.length)) {
      const reference = readCaptureRecord(pair, "reference", pair.baseTree);
      const actual = readCaptureRecord(pair, "actual", pair.candidateTree);
      if (!reference || !actual) return;
      if (!isDeepStrictEqual(reference.notes, base)) return;
      if (!isDeepStrictEqual(actual.notes, candidate)) return;

      evidence = { records: [reference, actual], companions: pair.companions };
    }

    if (!acceptablePairNotes(base, candidate, pair.differing, pair.masks, pair.blank, evidence)) {
      return;
    }
  }

  const binding = { differing: pair.differing };
  for (const name of ["reference", "actual"]) {
    const matches = pair.attachments?.filter((item) => item.name === name);
    if (matches?.length !== 1) return;

    const [{ path, hash }] = matches;
    if (!path || !/^[a-f0-9]{64}$/.test(hash)) return;

    try {
      const current = digest(readFileSync(path));
      if (current !== hash) return;

      binding[name + "Sha256"] = current;
    } catch (error) {
      if (["ENOENT", "ENOTDIR", "EACCES", "EISDIR"].includes(error.code)) return;

      throw error;
    }
  }
  return binding;
}

function phaseBinding(pair, allowBlank = false) {
  if (!pair?.companions?.viewport) return;

  const main = imageBinding(pair, allowBlank);
  if (!main) return;

  const companions = [];
  for (const [name, image] of Object.entries(pair.companions)) {
    const binding = imageBinding(image, allowBlank && pair.blank && name === "viewport");
    if (!binding) return;

    companions.push([name, binding]);
  }
  return { ...main, companions: Object.fromEntries(companions) };
}

export function bindingFor(pair) {
  const binding = phaseBinding(pair);
  if (!binding || !pair.final) return binding;
  if (
    pair.final.blank &&
    (pair.phase !== "initial" ||
      pair.final.reason ||
      additionalImages(pair.final).some((image) => image?.differing !== 0))
  ) {
    return;
  }
  const final = phaseBinding(pair.final, pair.phase === "initial");
  if (final) return { ...binding, final };
}

export function sameBinding(current, accepted) {
  if (
    !current ||
    !accepted ||
    current.referenceSha256 !== accepted.referenceSha256 ||
    current.actualSha256 !== accepted.actualSha256 ||
    current.differing !== accepted.differing
  ) {
    return false;
  }
  if (
    !Object.hasOwn(accepted, "companions") &&
    !Object.hasOwn(accepted, "final")
  ) {
    return additionalImages(current).every((image) => image.differing === 0);
  }
  return (
    isDeepStrictEqual(current.companions, accepted.companions) &&
    isDeepStrictEqual(current.final, accepted.final)
  );
}

export function reviewCategories(pairs, decisions) {
  const categories = Object.create(null);
  for (const pair of pairs) {
    const accepted = decisions[pair.key];
    const binding = accepted && bindingFor(pair);
    if (accepted && sameBinding(binding, accepted)) categories[pair.key] = "accepted by owner";
    else if (accepted && !(binding && reviewPassed(pair))) {
      categories[pair.key] = "acceptance stale";
    }
    else if (!pair.reason && pair.group !== "Below accuracy threshold") {
      const differing = additionalImages(pair).reduce(
        (sum, image) => sum + image?.differing,
        pair.differing,
      );
      if (differing > 0) categories[pair.key] = `within threshold, ${differing} px`;
    }
  }
  return categories;
}
