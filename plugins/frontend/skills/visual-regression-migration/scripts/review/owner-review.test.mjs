import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readJson } from "../shared/evidence.mjs";
import { bindingFor } from "./acceptance.mjs";

test("owner review blocks framing and keeps approved case IDs on reload", async (t) => {
  const cwd = mkdtempSync(join(import.meta.dirname, "review-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  const reviewDirectory = join(cwd, "review");
  mkdirSync(reviewDirectory);
  const attachments = ["reference", "actual"].map((name) => {
    const fixture = join(import.meta.dirname, "acceptance-fixtures", name);
    return { name, path: fixture + ".png", hash: readJson(fixture + ".json").pngHash };
  });
  const image = { blank: false, differing: 1, attachments };
  const key = "x-auth-card--1280--screen";
  const pair = { ...image, key, companions: { viewport: image } };
  writeFileSync(join(reviewDirectory, "report.json"), JSON.stringify({ pairs: [pair] }));
  const child = spawn(process.execPath, [join(import.meta.dirname, "../owner-review.mjs"), "0"], {
    cwd,
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => child.kill());
  const [line] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
  const url = new URL(String(line).trim().split(" ").at(-1));
  const page = await fetch(url);
  assert.equal(page.headers.get("content-security-policy"), "frame-ancestors 'none'");
  assert.match(await page.text(), /data-key="x-auth-card--1280--screen"/);
  const response = await fetch(new URL("/accept", url), {
    method: "POST",
    body: JSON.stringify({ key, binding: bindingFor(pair), accepted: true }),
  });
  assert.deepEqual(await response.json(), { count: 1 });
  const reloaded = await fetch(url);
  assert.match(await reloaded.text(), /<input[^>]* checked/);
});
