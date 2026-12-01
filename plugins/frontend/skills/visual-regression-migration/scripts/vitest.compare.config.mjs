import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

import { freezeAttachments, readJson } from "./evidence.mjs";
import { applyReviewResults } from "./review-result.mjs";
import { reviewCategories } from "./acceptance.mjs";
import { acceptedPairs, componentCoverage } from "./coverage.mjs";

export default defineConfig(async () => {
  const root = import.meta.dirname;
  const include = ["compare.test.mjs"];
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
  const run = join(dirname(reportPath), "ui", randomUUID());

  for (const pair of report.pairs) {
    for (const field of ["coverageAttachments", "attachments"]) {
      if (!pair[field]) continue;
      pair[field] = pair[field].flatMap((image) => {
        try {
          const [frozen] = freezeAttachments([image], join(run, "verified"));
          return [{ ...frozen, hash: image.hash }];
        } catch (error) {
          if (!decisions[pair.key]) throw error;
          if (
            field === "attachments" &&
            ["reference", "actual"].includes(image.name)
          )
            pair.captureStatus = "attachment verification failed";
          pair.unavailableAttachments ??= [];
          pair.unavailableAttachments.push(image.name);
          return [];
        }
      });
    }
  }

  applyReviewResults(report, reviewCategories(report.pairs, decisions));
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
