import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { bindingFor } from "./acceptance.mjs";
import { counts } from "./coverage.mjs";
import { applyReviewResults } from "./review-result.mjs";
import { captureInputsHash, digest } from "../shared/evidence.mjs";

function attachment(name, file = name) {
  const path = join(import.meta.dirname, "acceptance-fixtures", file + ".png");
  return {
    name,
    path,
    hash: digest(readFileSync(path)),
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
  const proven = category === "accepted by owner" ? 0 : pass;
  assert.deepEqual([stats.passed, stats.scopeCovered], [proven, proven]);
  assert.deepEqual([stats.covered, stats.uiFail], [pass, 2 - 2 * pass]);
  assert.equal(stats.categories.sample, category);
}

test("an incomplete script GET on one side binds only with successful matching captures", (t) => {
  const inputs = { setupHash: "a".repeat(64), fixtureHash: "b".repeat(64) };
  const directory = mkdtempSync(join(import.meta.dirname, "probe-"));
  t.after(() => rmSync(directory, { recursive: true }));
  const notes = { base: [], candidate: [{ kind: "incomplete-request", detail: "GET script /app.js" }] };
  function saveCapture(name, treeHash, captureNotes, changes = {}) {
    const capture = {
      ...inputs, inputsHash: captureInputsHash(inputs), ok: true, key: pair.key,
      phase: "final", pngHash: reference.hash, treeHash, notes: captureNotes, ...changes,
    };
    writeFileSync(join(directory, name + ".json"), JSON.stringify(capture));
  }
  const attachments = ["reference", "actual"].map((name) => {
    const path = join(directory, name + ".png");
    copyFileSync(reference.path, path);
    return { ...reference, name, path };
  });
  const image = { attachments, blank: false, differing: 0 };
  const row = {
    ...pair, ...image, notes, phase: "final", passed: true,
    baseTree: "base", candidateTree: "candidate", companions: { viewport: image },
  };
  saveCapture("reference", row.baseTree, notes.base);
  saveCapture("actual", row.candidateTree, notes.candidate);
  assert.ok(bindingFor(row));
  check(row, accepted, 1, undefined);
  for (const change of [{ ok: false }, { inputsHash: "c".repeat(64) }, { notes: [] }]) {
    saveCapture("actual", row.candidateTree, notes.candidate, change);
    assert.equal(bindingFor(row), undefined);
  }

  const frame = [{ kind: "incomplete-request", detail: "GET document /frame", frameMask: ".embed" }];
  saveCapture("reference", row.baseTree, frame);
  saveCapture("actual", row.candidateTree, frame);
  const masked = { ...row, notes: { base: frame, candidate: frame } };
  assert.equal(bindingFor(masked), undefined);
  assert.ok(bindingFor({ ...masked, masks: [".embed"] }));
});

test("owner decisions watch both phases, companions and story geometry", async () => {
  const { getBindingFiles } = await import("../proof-watch.mjs");
  const createImage = (name) => ({
    attachments: ["reference", "actual", "diff"].map((role) => ({
      name: role, path: name + "-" + role + ".png",
    })),
  });
  const row = {
    ...createImage("initial"),
    reason: "Missing or different target position inside the story crop",
    companions: { viewport: createImage("viewport"), overlay: createImage("overlay") },
    final: { ...createImage("final"), companions: { viewport: createImage("final-viewport") } },
  };
  const expected = ["reference", "actual"].flatMap((role) => [
    "initial-" + role + ".json",
    ...["initial", "viewport", "overlay", "final", "final-viewport"].map((name) => name + "-" + role + ".png"),
  ]);
  for (const name of ["initial", "viewport", "overlay", "final", "final-viewport"]) {
    expected.push(name + "-diff.png");
  }
  assert.deepEqual(getBindingFiles(row).sort(), expected.sort());
  const noted = { ...createImage("request"), notes: { base: [{ kind: "failed-request" }] } };
  assert.ok(getBindingFiles(noted).includes("request-actual.json"));
});

test("review config binds story geometry before freezing and checks companion files", async (t) => {
  const row = {
    ...companionPair,
    reason: "Missing or different target position inside the story crop",
    phase: "final",
    baseTree: "test-tree",
    candidateTree: "test-tree",
  };
  const original = process.env;
  process.env = {
    ...original,
    VITEST: "true",
    VRT_REPORT: import.meta.filename,
    VRT_REVIEW_KEYS: "review.json",
  };
  let keys = ["sample"];
  let missing = false;
  const pairs = [row];
  const decisions = { sample: fullDecision };
  globalThis.__reviewEvidence = {
    readJson: (path) =>
      path === "review.json"
        ? keys
        : { proofVersion: 3, pairs: structuredClone(pairs) },
    freezeAttachments: ([image]) => {
      if (missing && image.path.endsWith("changed.png")) {
        throw new Error("Missing viewport");
      }

      return [{ ...image, path: "/verified/" + image.hash + ".png" }];
    },
    acceptedPairs: () => decisions,
    componentCoverage: () => [],
  };
  const stubs = new Map([
    ["vitest/config", "export const defineConfig = fn => fn"],
    ["@vitest/browser-playwright", "export const playwright = () => ({})"],
    [
      "./review/coverage.mjs",
      "export const { acceptedPairs, componentCoverage } = globalThis.__reviewEvidence",
    ],
    [
      "./shared/evidence.mjs",
      "export const { readJson, freezeAttachments } = globalThis.__reviewEvidence",
    ],
  ]);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (
        context.parentURL?.endsWith("vitest.compare.config.mjs") &&
        stubs.has(specifier)
      ) {
        return {
          url: "data:text/javascript," + encodeURIComponent(stubs.get(specifier)),
          shortCircuit: true,
        };
      }
      return next(specifier, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.__reviewEvidence;
    process.env = original;
  });
  const { default: configure } = await import("../vitest.compare.config.mjs");
  const { test: options } = await configure();
  const report = options.provide.visualReport;
  assert.deepEqual(options.tags.map(({ name }) => name), ["review"]);
  assert.deepEqual(report.reviewKeys, ["sample"]);
  assert.equal(report.categories.sample, "accepted by owner");
  assert.match(
    report.pairs[0].companions.viewport.attachments[1].path,
    /^\/verified\//,
  );
  missing = true;
  const stale = (await configure()).test.provide.visualReport;
  assert.equal(stale.categories.sample, "acceptance stale");
  assert.equal(stale.passed, 0);
  assert.deepEqual(stale.pairs[0].unavailableAttachments, [
    "final viewport actual",
  ]);
  delete decisions.sample;
  const intact = { key: "intact", passed: true, differing: 0 };
  pairs.push(intact);
  Object.assign(row, { passed: true, differing: 0, reason: undefined });
  row.companions = { viewport: { ...viewport, differing: 0 } };
  keys = ["intact"];
  const partial = (await configure()).test.provide.visualReport;
  assert.deepEqual(partial.reviewKeys, keys);
  assert.deepEqual(partial.pairs.map((item) => item.passed), [false, true]);
  assert.deepEqual(partial.pairs[0].unavailableAttachments, ["final viewport actual"]);
  assert.equal(partial.pairs[0].captureStatus, "attachment verification failed");
  keys = ["unknown"];
  await assert.rejects(configure(), /Unknown review key/);
});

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
        servedBuild: { revision: "b".repeat(40), served: ["app.css"] },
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

test("a previous image approval cannot waive a different target state", () => {
  const row = { ...companionPair, reason: "Different or unknown target state" };
  assert.equal(bindingFor(row), undefined);
  check(row, fullDecision, 0, "acceptance stale");
});

test("an undecided exact match loses proof when a reported PNG changes or disappears", (t) => {
  const directory = mkdtempSync(join(import.meta.dirname, "probe-"));
  t.after(() => rmSync(directory, { recursive: true }));
  const path = join(directory, "actual.png");
  copyFileSync(reference.path, path);
  const row = { ...pair, passed: true, differing: 0, attachments: [reference, { ...actual, path, hash: reference.hash }] };
  check(row, undefined, 1, undefined);
  copyFileSync(attachment("actual", "changed").path, path);
  check(row, undefined, 0, "attachment verification failed");
  rmSync(path);
  check(row, undefined, 0, "attachment verification failed");
});

test("below-threshold pixels keep the scorer's failure group", () => {
  for (const row of [{ ...pair, group: "Below accuracy threshold" }, companionPair]) {
    const report = { proofVersion: 3, pairs: [row], witnesses: { Component: ["sample"] } };
    assert.equal(counts(report, {}).categories.sample, undefined);
  }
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
  const allowed = counts({ ...report, threshold: 99.9 }, {});
  assert.equal(allowed.passed, 1);
  assert.equal(allowed.uiFail, 1);
});

test("owner approval changes the review verdict without changing measured accuracy", () => {
  for (const threshold of [99.9, 99.99]) {
    const row = {
      ...pair,
      percent: 99.95,
      passed: 99.95 >= threshold,
      companions: { viewport: { blank: false, differing: 0, attachments: [reference, attachment("actual", "reference")] } },
    };
    const report = { proofVersion: 3, threshold, pairs: [row], witnesses: { Component: ["sample"] } };
    const decisions = { sample: accepted };
    const before = counts(report, {});
    assert.equal(before.passed, Number(99.95 >= threshold));
    assert.equal(before.scopeCovered, before.passed);
    applyReviewResults(report, counts(report, decisions).categories, true);
    const after = counts(report, decisions);
    assert.equal(report.passed, 1);
    assert.equal(after.passed, before.passed);
    assert.equal(after.scopeCovered, before.scopeCovered);
    assert.equal(after.uiFail, 0);
    assert.equal(after.covered, 1);
  }
});

test("Blank final recovery binds the reviewed initial phase", () => {
  const final = {
    ...pair,
    blank: true,
    differing: 0,
    companions: { viewport: { ...viewport, differing: 0, blank: true } },
  };
  const row = { ...companionPair, phase: "initial", final };
  const binding = bindingFor(row);
  assert.equal(binding?.final?.actualSha256, actual.hash);
  check(row, binding, 1, "accepted by owner");
  for (const invalid of [
    { differing: 1 },
    { cropped: true },
    { companions: { viewport } },
    { companions: { ...final.companions, overlay: final.companions.viewport } },
  ])
    assert.equal(
      bindingFor({ ...row, final: { ...final, ...invalid } }),
      undefined,
    );
});

test("Missing evidence defeats reviewable pixels", async () => {
  const { ownerPairProblem } = await import("../capture/capture-page.mjs");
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
