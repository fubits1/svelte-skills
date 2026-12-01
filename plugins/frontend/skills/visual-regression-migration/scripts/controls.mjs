import { protectCli, writeDiagnostic } from "./redaction.mjs";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { caseKey } from "./evidence.mjs";
import { digest } from "./fixtures.mjs";
import { decodeRgba, sharp } from "./pixels.mjs";
import {
  indexCaptures,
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
if (origin && second.record.origin && origin !== second.record.origin)
  throw new Error("Recapture the control at " + origin);
assert.equal(
  first.record.treeHash,
  second.record.treeHash,
  "controls require two captures of the same tree",
);
mkdirSync(output);
const noise = await score(
  plan,
  targets,
  [noiseA],
  [noiseB],
  join(output, "noise"),
  threshold,
  true,
  false,
  allowThreshold,
);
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
const altered = join(output, "altered");
mkdirSync(altered);
for (const file of ["tree.json", "run.json"])
  writeDiagnostic(
    join(altered, file),
    JSON.parse(readFileSync(join(noiseB, file))),
  );
for (const name of ["viewport", "overlay"]) {
  if (second.record.ownerEvidence?.[name + "Hash"]) {
    const file = key + "." + name + ".png";
    copyFileSync(join(noiseB, file), join(altered, file));
  }
}
const { data, info } = await decodeRgba(second.bytes);
for (let offset = 0; offset < data.length; offset += 4) {
  data[offset] ^= 255;
  data[offset + 1] ^= 255;
  data[offset + 2] ^= 255;
}
await sharp(data, {
  raw: { width: info.width, height: info.height, channels: 4 },
})
  .png()
  .toFile(join(altered, key + ".png"));
writeDiagnostic(
  join(altered, key + ".json"),
  {
    ...second.record,
    pngHash: digest(readFileSync(join(altered, key + ".png"))),
    controlSource: {
      path: second.path,
      pngHash: second.record.pngHash,
      treeHash: second.record.treeHash,
      key,
      operation: "invert RGB",
    },
  },
  { flag: "wx" },
);
writeDiagnostic(join(altered, "selected.json"), [key], { flag: "wx" });
const red = await score(
  plan,
  targets,
  [noiseA],
  [altered],
  join(output, "red"),
  threshold,
  true,
  false,
  allowThreshold,
);
assert(
  red.pairs[0].differing > 0 && !red.pairs[0].passed && !red.pairs[0].reason,
  "altered candidate must fail on pixels",
);
process.stdout.write(
  "Same-tree control passed. Altered candidate failed on pixels.\n",
);
