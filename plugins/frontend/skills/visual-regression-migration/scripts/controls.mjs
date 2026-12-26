import { protectCli, writeDiagnostic } from "./shared/redaction.mjs";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { captureStem, caseKey, digest } from "./shared/evidence.mjs";
import { decodeRgba, sharp } from "./score/pixels.mjs";
import {
  indexCaptures,
  isPixelFailure,
  readCapture,
  readJson,
  readThreshold,
  score,
} from "./score.mjs";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { "allow-threshold": { type: "boolean" } },
});
protectCli(import.meta.main);

const [planPath, targetsPath, noiseA, noiseB, output, key, requestedThreshold] =
  positionals;
assert(
  key && positionals.length <= 7,
  "controls.mjs PLAN TARGETS NOISE_A NOISE_B NEW_OUT KEY [threshold] [--allow-threshold]",
);
const allowThreshold = values["allow-threshold"] === true;
const threshold = readThreshold(requestedThreshold, allowThreshold);
const plan = readJson(planPath).filter((entry) => entry.key === key);
assert(plan.length === 1 && caseKey.test(key), "choose one planned case");
const targets = readJson(targetsPath).map((target) => ({
  ...target,
  candidateExists: target.baseExists,
  candidateScopes: target.baseScopes,
}));
const first = readCapture(indexCaptures([noiseA]), plan[0]);
const second = readCapture(indexCaptures([noiseB]), plan[0]);
const origin = first.record.origin && new URL(first.record.origin).origin;
if (origin && second.record.origin && origin !== second.record.origin) {
  throw new Error("Recapture the control at " + origin);
}
assert.equal(
  first.record.treeHash,
  second.record.treeHash,
  "controls require two captures of the same tree",
);
mkdirSync(output);
const compare = (name, left, right) =>
  score(plan, targets, [left], [right], join(output, name), threshold, true, true, allowThreshold);
const noise = await compare("noise", noiseA, noiseB);
if (noise.pairs[0].reason?.includes("capture inputs differ")) {
  throw new Error(
    "Capture inputs differ. Use identical settings including the origin.",
  );
}
assert(
  noise.pairs[0].passed,
  "same-tree pair failed, equalize inputs and recapture the pilot",
);
assert(
  Object.values(noise.witnesses).some((keys) => keys.includes(key)),
  "choose a pilot showing a touched component",
);
const { phase } = noise.pairs[0];
const reference = join(output, "reference");
const altered = join(output, "altered");
for (const [source, destination, final] of [[noiseA, reference, first], [noiseB, altered, second]]) {
  mkdirSync(destination);
  for (const file of ["tree.json", "run.json"]) {
    writeDiagnostic(join(destination, file), readJson(join(source, file)));
  }
  writeDiagnostic(join(destination, "selected.json"), [key], { flag: "wx" });

  for (const step of phase === "initial" ? ["final", "initial"] : ["final"]) {
    const { record, bytes, path } = step === "final"
      ? final
      : readCapture(indexCaptures([source]), plan[0], step);
    const stem = captureStem(key, step);
    for (const shot of ["viewport", "overlay"]) {
      if (!record.ownerEvidence?.[shot + "Hash"]) continue;
      const file = stem + "." + shot + ".png";
      copyFileSync(join(source, file), join(destination, file));
    }
    const png = join(destination, stem + ".png");
    const invert = destination === altered && step === phase;
    if (invert) {
      const { data, info } = await decodeRgba(bytes);
      await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
        .negate({ alpha: false })
        .png()
        .toFile(png);
    } else copyFileSync(path, png);

    // Noise scoring already checked request notes that require identical pixels.
    writeDiagnostic(join(destination, stem + ".json"), {
      ...record,
      notes: step === phase ? [] : record.notes,
      pngHash: digest(readFileSync(png)),
      controlSource: {
        path, pngHash: record.pngHash, treeHash: record.treeHash, key,
        operation: invert ? "invert RGB" : "reference",
      },
    }, { flag: "wx" });
  }
}
const red = await compare("red", reference, altered);
assert(
  isPixelFailure(red.pairs[0]),
  "altered candidate must fail on pixels",
);
process.stdout.write(
  "Same-tree control passed. Altered candidate failed on pixels.\n",
);
