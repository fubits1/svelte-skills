import { errorLine, protectCli, redactData } from "./shared/redaction.mjs";
import { applyReviewResults, reviewPictures } from "./review/review-result.mjs";
import { acceptedFile, acceptedPairs, counts } from "./review/coverage.mjs";
import assert from "node:assert/strict";
import {
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { setTimeout } from "node:timers/promises";

protectCli(import.meta.main);

const [reportFile, previousFile] = process.argv.slice(2);
if (import.meta.main) assert(reportFile, "proof-watch.mjs REPORT [CHECKPOINT]");

const read = (file) => redactData(JSON.parse(readFileSync(file, "utf8")));

export { counts } from "./review/coverage.mjs";

export function getBindingFiles(pair) {
  const files = [];
  for (const { image } of reviewPictures(pair)) {
    for (const { name, path } of image?.attachments ?? []) {
      if (!path || !["reference", "actual"].includes(name)) continue;

      files.push(path);
      if (
        image.reason === "Missing or different target position inside the story crop" ||
        image.notes?.base?.length || image.notes?.candidate?.length
      ) {
        files.push(path.replace(/\.png$/, ".json"));
      }
    }
  }
  return files;
}

const signed = (value, digits) =>
  (value < 0 ? "-" : "+") + Math.abs(value).toFixed(digits);
function rate(label, now, total, previous, previousTotal) {
  const percent = (100 * now) / total;
  const change =
    previous === undefined
      ? "n/a"
      : `${signed(now - previous, 0)}, ${signed(percent - (100 * previous) / previousTotal, 2)} pp`;
  return `|${label}|${now}/${total} (${percent.toFixed(2)}%)|${change}|`;
}

if (import.meta.main) {
  let previous =
    previousFile && existsSync(previousFile) ? read(previousFile) : undefined;
  let stamp;
  let decisionImages = [];
  let lastError;
  for (;;) {
    try {
      const watched = [reportFile];
      const decisions = acceptedFile();
      if (existsSync(decisions)) watched.push(decisions);

      const revision = [...watched, ...decisionImages]
        .map((file) => {
          const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
          if (!stat) return file + "/missing";

          return [stat.ino, stat.mtimeNs, stat.ctimeNs, stat.size].join("/");
        })
        .join("|");
      if (stamp !== revision) {
        const report = read(reportFile);
        const accepted = acceptedPairs(report);
        decisionImages = report.pairs
          .filter((pair) => accepted[pair.key])
          .flatMap(getBindingFiles);
        const now = counts(report, accepted);
        applyReviewResults(report, now.categories);
        console.log(
          [
            "|Proof|Now|Change|",
            "|---|---|---|",
            rate(
              "Accuracy (proven pairs)",
              now.passed,
              now.total,
              previous?.passed,
              previous?.total,
            ),
            rate(
              "Coverage",
              now.covered,
              now.targets,
              previous?.covered,
              previous?.targets,
            ),
            `|Blank pairs|${now.blank}${now.unchecked ? " confirmed (" + now.unchecked + " unchecked)" : ""}|${previous ? signed(now.blank - previous.blank, 0) : "n/a"}|`,
            ...Object.entries(now.categories)
              .filter(([, category]) => category !== "accepted by owner")
              .map(([key, category]) => `|${key}|${category}|-|`),
            `|Vitest UI FAIL|${now.uiFail}|${Number.isFinite(previous?.uiFail) ? signed(now.uiFail - previous.uiFail, 0) : "n/a"}|`,
          ].join("\n"),
        );
        if (previousFile) {
          const next = previousFile + "." + process.pid;
          writeFileSync(next, JSON.stringify(redactData(now)));
          renameSync(next, previousFile);
        }
        previous = now;
        stamp = revision;
      }
      lastError = undefined;
    } catch (error) {
      if (error.message !== lastError) console.error(errorLine(error.message));

      lastError = error.message;
    }
    await setTimeout(1000);
  }
}
