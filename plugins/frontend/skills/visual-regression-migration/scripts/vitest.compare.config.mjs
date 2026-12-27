import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

import { freezeAttachments, readJson } from "./shared/evidence.mjs";
import { applyReviewResults, reviewPictures } from "./review/review-result.mjs";
import { reviewCategories } from "./review/acceptance.mjs";
import { acceptedPairs, componentCoverage } from "./review/coverage.mjs";

export default defineConfig(async () => {
  const root = import.meta.dirname;
  const include = ["review/compare.test.mjs"];
  if (!process.env.VITEST) return { root, test: { include } };

  assert(process.env.VRT_REPORT, "set VRT_REPORT to the scored report.json");
  const reportPath = realpathSync(process.env.VRT_REPORT);
  const report = readJson(reportPath);
  assert.equal(
    report.proofVersion,
    3,
    "Rescore captures with current blank and capture checks",
  );
  const decisions = acceptedPairs(report);
  if (process.env.VRT_REVIEW_KEYS) {
    const keys = readJson(process.env.VRT_REVIEW_KEYS);
    assert(
      Array.isArray(keys) && keys.length,
      "VRT_REVIEW_KEYS must contain a nonempty JSON array of pair keys",
    );
    const known = new Set(report.pairs.map((pair) => pair.key));
    for (const key of keys) {
      assert(known.has(key), "Unknown review key: " + key);
    }
    report.reviewKeys = keys;
  }
  // measuredStoryOffset in acceptance.mjs needs the JSON beside the original PNG.
  const categories = reviewCategories(report.pairs, decisions);
  const run = join(dirname(reportPath), "ui", randomUUID());

  for (const pair of report.pairs) {
    const sets = [
      { image: pair, field: "coverageAttachments", label: "coverage" },
      ...reviewPictures(pair),
    ];
    for (const { image: owner, field = "attachments", label } of sets) {
      if (!owner?.[field]) continue;

      owner[field] = owner[field].flatMap((image) => {
        try {
          const [frozen] = freezeAttachments([image], join(run, "verified"));
          return [{ ...frozen, hash: image.hash }];
        } catch {
          pair.captureStatus = "attachment verification failed";
          categories[pair.key] = decisions[pair.key]
            ? "acceptance stale"
            : pair.captureStatus;
          pair.unavailableAttachments ??= [];
          pair.unavailableAttachments.push(label + " " + image.name);
          return [];
        }
      });
    }
  }

  applyReviewResults(report, categories);
  if (report.witnesses) {
    const components = componentCoverage(report, report.categories);
    report.uncovered = components
      .filter((row) => row.reason)
      .map((row) => row.component);
    report.coverage = `covered ${components.length - report.uncovered.length} of ${components.length} components`;
  }

  return {
    root,
    cacheDir: join(run, "cache"),
    test: {
      include,
      tags: [{ name: "review", description: "Pairs selected for manual review" }],
      provide: { visualReport: report },
      update: "none",
      api: { host: "127.0.0.1", strictPort: true },
      maxWorkers: 1,
      attachmentsDir: join(run, "attachments"),
      browser: {
        enabled: true,
        provider: playwright(),
        headless: true,
        // The review UI shows the screenshot artifacts; failure-only traces would take over the main view.
        traceView: false,
        instances: [{ browser: "chromium" }],
      },
    },
  };
});
