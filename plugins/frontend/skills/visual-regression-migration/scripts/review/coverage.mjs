import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { reviewCategories } from "./acceptance.mjs";

import { readJson, readVerifiedPng } from "../shared/evidence.mjs";
import { reviewPassed, reviewPictures } from "./review-result.mjs";

export function reportedAttachments(pair) {
  return [
    ...(pair.coverageAttachments ?? []),
    ...reviewPictures(pair).flatMap(({ image }) => image?.attachments ?? []),
  ];
}

export function acceptedFile() {
  return process.env.VRT_ACCEPTED || resolve("review", "accepted.json");
}

export function acceptedPairs(report) {
  const file = acceptedFile();
  if (!process.env.VRT_ACCEPTED && !existsSync(file)) return report.accepted ?? {};

  return readJson(file);
}

const pixelDifferences = new Set([
  "Original capture pixels differ",
  "Companion capture pixels differ",
  "Pinned GIF capture pixels differ",
]);

export function componentCoverage(
  report,
  categories = reviewCategories(report.pairs, acceptedPairs(report)),
) {
  const { pairs, witnesses, attributions = {} } = report;
  const byKey = new Map(pairs.map((pair) => [pair.key, pair]));
  return Object.entries(witnesses).map(([component, scopes]) => {
    const keys = [...new Set([...scopes, ...(attributions[component] ?? [])])];
    const rows = keys.map((key) => byKey.get(key));
    const blank = rows.some(
      (pair) => pair?.blank === true || pair?.captureStatus === "blank",
    );
    const unchecked = rows.some((pair) => typeof pair?.blank !== "boolean");
    if (!blank && !unchecked) {
      const match = rows.find((pair) => {
        const category = categories[pair.key];
        if (category === "acceptance stale" || category === "attachment verification failed") return false;
        if ((pair.captureStatus ?? "captured") !== "captured") return false;

        return !pair.reason || pixelDifferences.has(pair.reason) || category === "accepted by owner";
      });
      if (match?.key) return { component, evidence: match.key, reason: undefined, keys };
    }

    let reason = "capture failed on one side";
    if (!keys.length) {
      reason = "no scheduled pair";
    } else if (rows.some((pair) => categories[pair?.key] === "acceptance stale")) {
      reason = "acceptance stale";
    } else if (blank) {
      reason = "blank";
    } else if (unchecked) {
      reason = "unchecked";
    }
    return { component, evidence: undefined, reason, keys };
  });
}

export function attachmentsVerified(pair) {
  try {
    for (const { path, hash } of reportedAttachments(pair)) readVerifiedPng(path, hash);
    return true;
  } catch {
    return false;
  }
}

export function counts(report, accepted = acceptedPairs(report)) {
  assert.equal(report.proofVersion, 3, "Score report lacks proven-pair checks");
  const { pairs, witnesses } = report;
  assert(
    pairs.length && Object.keys(witnesses).length,
    "Missing schedule or inventory",
  );
  const categories = reviewCategories(pairs, accepted);
  for (const pair of pairs) {
    if (!attachmentsVerified(pair)) {
      categories[pair.key] = accepted[pair.key] ? "acceptance stale" : "attachment verification failed";
    }
  }
  const proven = new Set(
    pairs
      .filter((pair) => {
        const category = categories[pair.key];
        return reviewPassed(pair, category === "accepted by owner" ? undefined : category, report.threshold < 100);
      })
      .map((pair) => pair.key),
  );
  const components = Object.values(witnesses);
  const scopeCovered = components.filter((keys) =>
    keys.some((key) => proven.has(key)),
  ).length;
  const covered = componentCoverage(report, categories).filter(
    (row) => row.evidence,
  ).length;
  return {
    categories,
    passed: proven.size,
    total: pairs.length,
    covered,
    scopeCovered,
    uiFail: pairs.filter((pair) => !reviewPassed(pair, categories[pair.key])).length + components.length - covered,
    targets: components.length,
    blank: pairs.filter((pair) => pair.blank === true).length,
    unchecked: pairs.filter((pair) => typeof pair.blank !== "boolean").length,
  };
}
