import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { componentCoverage, counts } from "./coverage.mjs";

test("legacy decisions cannot prove a pair or cover a component", (t) => {
  const previous = process.env.VRT_ACCEPTED;
  t.after(() => {
    if (previous === undefined) delete process.env.VRT_ACCEPTED;
    else process.env.VRT_ACCEPTED = previous;
  });
  process.env.VRT_ACCEPTED = join(import.meta.dirname, "accepted.fixture.json");
  const report = {
    proofVersion: 3,
    pairs: [
      { key: "match", differing: 0, passed: true, blank: false },
      { key: "difference", passed: false, blank: false },
      { key: "pending", passed: false, blank: false },
    ],
    witnesses: { A: ["match"], B: ["difference"], C: [] },
  };
  assert.deepEqual(counts(report), {
    categories: Object.assign(Object.create(null), {
      match: "acceptance stale",
      difference: "acceptance stale",
    }),
    passed: 0,
    total: 3,
    covered: 0,
    scopeCovered: 0,
    uiFail: 6,
    targets: 3,
    blank: 0,
    unchecked: 0,
  });
});

test("a scheduled nonblank pair covers its component even when pixels differ", () => {
  const report = {
    proofVersion: 3,
    pairs: [
      {
        key: "match",
        differing: 0,
        passed: true,
        blank: false,
        captureStatus: "captured",
      },
      {
        key: "difference",
        passed: false,
        blank: false,
        captureStatus: "captured",
      },
      { key: "blank", passed: false, captureStatus: "blank" },
      {
        key: "missing",
        passed: false,
        captureStatus: "capture failed on one side",
      },
    ],
    witnesses: { A: ["match"], B: [], C: [], D: [], E: [] },
    attributions: { B: ["difference"], C: ["blank"], D: ["missing"] },
  };
  const result = counts(report, {});
  assert.equal(result.covered, 2);
  assert.equal(result.scopeCovered, 1);
  assert.equal(result.uiFail, 6);
});

test("schedule attribution cannot rescue an invalid capture or target state", () => {
  const pairs = [
    { key: "loading", blank: false, reason: "Different or unknown target state" },
    { key: "cut", blank: false, reason: "Capture problem noted or evidence missing" },
    { key: "scroll", blank: false, reason: "Companion capture pixels differ" },
  ];
  const witnesses = { Card: [], List: [] };
  const attributions = { Card: ["loading", "cut"], List: ["scroll"] };
  const [card, list] = componentCoverage({ pairs, witnesses, attributions }, {});
  assert.equal(card.evidence, undefined);
  assert.equal(list.evidence, "scroll");
});
