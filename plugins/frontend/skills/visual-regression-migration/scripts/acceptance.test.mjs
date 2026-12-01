import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { bindingFor } from "./acceptance.mjs";
import { counts } from "./coverage.mjs";

function attachment(name, file = name) {
  const path = join(import.meta.dirname, "acceptance-fixtures", file + ".png");
  return {
    name,
    path,
    hash: createHash("sha256").update(readFileSync(path)).digest("hex"),
  };
}

const reference = attachment("reference");
const actual = attachment("actual");
const accepted = {
  referenceSha256: reference.hash,
  actualSha256: actual.hash,
  differing: 1,
  at: "2000-01-01",
};
const pair = {
  key: "sample",
  blank: false,
  passed: false,
  attachments: [reference, actual],
  differing: 1,
};
const viewport = {
  ...pair,
  differing: 2,
  attachments: [reference, attachment("actual", "changed")],
};
const companionPair = {
  ...pair,
  companions: { viewport },
  reason: "Companion capture pixels differ",
};
const viewportBinding = {
  referenceSha256: reference.hash,
  actualSha256: viewport.attachments[1].hash,
  differing: 2,
};
const fullDecision = { ...accepted, companions: { viewport: viewportBinding } };

function check(row, decision, pass, category) {
  const report = {
    proofVersion: 3,
    pairs: [row],
    witnesses: { Component: ["sample"] },
  };
  const stats = counts(report, decision ? { sample: decision } : {});
  assert.deepEqual(
    [stats.passed, stats.scopeCovered, stats.covered, stats.uiFail],
    [pass, pass, pass, 2 - 2 * pass],
  );
  assert.equal(stats.categories.sample, category);
}

test("owner can bind a shifted story target only with measured targets on both sides", () => {
  const row = {
    ...companionPair,
    reason: "Missing or different target position inside the story crop",
    phase: "final",
    baseTree: "test-tree",
    candidateTree: "test-tree",
  };
  for (const name of ["reference", "actual"]) {
    const attachments = row.attachments.map((image) =>
      image.name === name ? attachment(name, "changed") : image,
    );
    assert.equal(bindingFor({ ...row, attachments }), undefined);
  }
  assert.ok(bindingFor(row));
});

test("a witness that keeps its text and moves with a reviewed heading change still binds", () => {
  const pixels = (letter) => letter.repeat(64);
  const witness = (y, letter) => ({
    text: "Example text.",
    x: 100,
    y,
    width: 200.5,
    height: 14,
    pixels: pixels(letter),
  });
  const evidence = (y, height, letter) => ({
    witnesses: [witness(y, letter)],
    witnessRegion: { x: 80, y: 0, width: 800, height },
    overlayHash: reference.hash,
    viewportHash: reference.hash,
  });
  const row = {
    ...companionPair,
    reason: "Owner witnesses differ",
    companions: { viewport, overlay: viewport },
    ownerEvidence: {
      base: evidence(105, 186, "a"),
      candidate: {
        ...evidence(81, 162, "b"),
        overlayHash: viewport.attachments[1].hash,
        viewportHash: viewport.attachments[1].hash,
      },
    },
  };
  assert.ok(bindingFor(row));
  const { base, candidate } = row.ownerEvidence;
  const [moved] = candidate.witnesses;
  for (const change of [
    { witnesses: [{ ...moved, text: moved.text + "!" }] },
    { witnesses: [{ ...moved, occlusion: [null] }] },
    { witnesses: [{ ...moved, x: undefined }] },
    { witnesses: [{ ...moved, value: "x" }] },
    { witnessRegion: undefined },
    { witnessRegion: { x: 80, y: 0, width: 800 } },
    { extraEvidence: true },
  ]) {
    assert.equal(
      bindingFor({
        ...row,
        ownerEvidence: { base, candidate: { ...candidate, ...change } },
      }),
      undefined,
    );
  }
});

test("owner acceptance covers a differing viewport with matching hashes", () => {
  check(companionPair, fullDecision, 1, "accepted by owner");
  check(companionPair, accepted, 0, "acceptance stale");
  check(
    { ...pair, companions: { viewport: { ...viewport, differing: 0 } } },
    accepted,
    1,
    "accepted by owner",
  );
});

test("changing either viewport hash, count or compared image set makes acceptance stale", () => {
  for (const change of [
    { actualSha256: actual.hash },
    { referenceSha256: actual.hash },
    { differing: 3 },
  ]) {
    check(
      companionPair,
      {
        ...accepted,
        companions: { viewport: { ...viewportBinding, ...change } },
      },
      0,
      "acceptance stale",
    );
  }
  check(pair, fullDecision, 0, "acceptance stale");
  check(
    { ...companionPair, companions: { viewport, overlay: viewport } },
    fullDecision,
    0,
    "acceptance stale",
  );
});

test("a failed, timed out, blank, cropped or missing companion never binds", () => {
  for (const change of [
    { captureStatus: "failed" },
    { notes: { candidate: [{ kind: "timeout" }] } },
    { blank: true },
    { cropped: true },
    { attachments: [reference] },
  ]) {
    assert.equal(
      bindingFor({
        ...companionPair,
        companions: { viewport: { ...viewport, ...change } },
      }),
      undefined,
    );
  }
});

test("stale acceptance with failed candidate", () => {
  check(
    { ...pair, captureStatus: "capture failed on one side" },
    accepted,
    0,
    "acceptance stale",
  );
  check({ ...pair, attachments: [reference] }, accepted, 0, "acceptance stale");
  check(
    { ...pair, reason: "Candidate timed out" },
    accepted,
    0,
    "acceptance stale",
  );
});

test("identical scored pixels across both phases pass independently of a stale acceptance", () => {
  const image = {
    ...pair,
    differing: 0,
    attachments: [reference, attachment("actual", "reference")],
  };
  const phase = { ...image, companions: { viewport: image } };
  const row = { ...phase, final: phase, scoredPassed: true };
  check(row, fullDecision, 1, undefined);
  for (const change of [
    { scoredPassed: false },
    { differing: 1 },
    { companions: { viewport } },
    { companions: {} },
    { final: { ...phase, differing: 1 } },
    { final: { ...phase, companions: { viewport } } },
  ]) {
    check({ ...row, ...change }, fullDecision, 0, "acceptance stale");
  }
});

test("stale acceptance with one changed pixel", () => {
  check(
    {
      ...pair,
      passed: true,
      attachments: [reference, attachment("actual", "changed")],
    },
    accepted,
    0,
    "acceptance stale",
  );
  check(
    {
      ...pair,
      attachments: [
        reference,
        { ...actual, path: attachment("actual", "changed").path },
      ],
    },
    accepted,
    0,
    "acceptance stale",
  );
});

test("bound acceptance passes even for a previously threshold-passing pair", () => {
  check(
    { ...companionPair, passed: true },
    fullDecision,
    1,
    "accepted by owner",
  );
});

test("a historical main-only decision cannot cover a pair missing the native viewport", () => {
  for (const companions of [
    undefined,
    {},
    { overlay: { ...viewport, differing: 0 } },
  ]) {
    check(
      { ...pair, passed: true, companions },
      accepted,
      0,
      "acceptance stale",
    );
  }
});

test("a legacy decision cannot cover a recovery whose final phase lacks the native viewport", () => {
  const main = {
    ...pair,
    companions: { viewport: { ...viewport, differing: 0 } },
  };
  check(
    { ...main, phase: "initial", final: { ...pair, differing: 0 } },
    accepted,
    0,
    "acceptance stale",
  );
});

test("one differing pixel fails with its count visible", () => {
  const report = {
    proofVersion: 3,
    pairs: [{ ...pair, passed: true, percent: 99.95 }],
    witnesses: { Component: ["sample"] },
  };
  const stats = counts(report, {});
  assert.equal(stats.passed, 0);
  assert.equal(stats.scopeCovered, 0);
  assert.equal(stats.categories.sample, "within threshold, 1 px");
});

test("Blank final recovery binds the reviewed initial phase", () => {
  const final = {
    ...pair,
    blank: true,
    differing: 0,
    companions: { viewport: { ...viewport, differing: 0 } },
  };
  const row = { ...companionPair, phase: "initial", final };
  const binding = bindingFor(row);
  assert.equal(binding?.final?.actualSha256, actual.hash);
  check(row, binding, 1, "accepted by owner");
  for (const invalid of [
    { differing: 1 },
    { cropped: true },
    { companions: { viewport } },
  ])
    assert.equal(
      bindingFor({ ...row, final: { ...final, ...invalid } }),
      undefined,
    );
});

test("Missing evidence defeats reviewable pixels", async () => {
  const { ownerPairProblem } = await import("./capture-page.mjs");
  check(
    {
      ...companionPair,
      notes: {
        base: [],
        candidate: [{ kind: "missing-fixture", detail: "GET fetch /fixture" }],
      },
    },
    fullDecision,
    0,
    "acceptance stale",
  );
  assert.equal(
    ownerPairProblem({}, { witnesses: [] }, { witnesses: [{}] }, 1),
    "Owner witnesses differ",
  );
  assert.equal(ownerPairProblem({}, {}, {}, 0), undefined);
});

test("zero differing pixels pass only when the viewport also matches", () => {
  const row = {
    ...pair,
    passed: true,
    differing: 0,
    companions: { viewport: { differing: 0 } },
  };
  check(row, undefined, 1, undefined);
  check({ ...pair, final: { differing: 1 } }, accepted, 0, "acceptance stale");
  row.companions.viewport.differing = 1;
  const stats = counts(
    { proofVersion: 3, pairs: [row], witnesses: { Component: ["sample"] } },
    {},
  );
  assert.equal(stats.passed, 0);
  assert.equal(stats.categories.sample, "within threshold, 1 px");
});
