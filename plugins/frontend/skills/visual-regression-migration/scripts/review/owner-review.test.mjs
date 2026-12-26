import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { readJson } from "../shared/evidence.mjs";
import { bindingFor } from "./acceptance.mjs";

test("owner review blocks framing and keeps approved case IDs on reload", async (t) => {
  const cwd = mkdtempSync(join(import.meta.dirname, "review-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  const report = join(cwd, "report.json");
  const attachments = ["reference", "actual"].map((name) => {
    const fixture = join(import.meta.dirname, "acceptance-fixtures", name);
    return { name, path: fixture + ".png", hash: readJson(fixture + ".json").pngHash };
  });
  const image = { blank: false, differing: 1, attachments };
  const key = "x-auth-card--1280--screen";
  const pair = { ...image, key, reason: "Companion capture pixels differ", companions: { viewport: image } };
  const exact = { ...image, differing: 0 };
  const resolved = { ...exact, key: "resolved", companions: { viewport: exact }, passed: true };
  writeFileSync(report, JSON.stringify({ pairs: [pair, resolved] }));
  const file = join(cwd, "decisions.json");
  writeFileSync(file, JSON.stringify({ resolved: bindingFor(pair) }));
  const child = spawn(process.execPath, [join(import.meta.dirname, "../owner-review.mjs"), "0"], {
    cwd,
    env: { ...process.env, VRT_REPORT: report, VRT_ACCEPTED: file },
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => child.kill());
  const [line] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
  const url = new URL(String(line).trim().split(" ").at(-1));
  const [untrusted] = await once(get(url, { headers: { Host: "example.invalid" } }), "response");
  assert.equal(untrusted.statusCode, 403);
  untrusted.resume();
  assert.equal((await fetch(url.origin)).status, 403);
  const page = await fetch(url);
  assert.equal(page.headers.get("content-security-policy"), "frame-ancestors 'none'");
  assert.match(await page.text(), /data-key="x-auth-card--1280--screen"/);
  const imageURL = new URL("img?h=" + attachments[0].hash, url);
  assert.equal((await fetch(imageURL)).status, 200);
  assert.equal((await fetch(new URL("/img" + imageURL.search, url))).status, 403);
  const accept = (origin = url.origin, accepted = true) => fetch(new URL("accept", url), {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ key, binding: bindingFor(pair), accepted }),
  });
  assert.equal((await accept("https://example.invalid")).status, 403);
  const missing = { ...pair, attachments: [...attachments, { name: "diff", path: file + ".png", hash: attachments[0].hash }] };
  writeFileSync(report, JSON.stringify({ pairs: [missing] }));
  assert.equal((await accept()).status, 400);
  const unavailable = await (await fetch(url)).text();
  assert.match(unavailable, /<input[^>]* disabled/);
  assert.match(unavailable, /attachment verification failed/);
  writeFileSync(report, JSON.stringify({ pairs: [pair, { ...missing, key: "resolved" }] }));
  const writer = new DatabaseSync(file + ".lock");
  writer.exec("BEGIN IMMEDIATE");
  writeFileSync(file + ".tmp", "interrupted save");
  assert.equal((await accept()).status, 409);
  assert.equal(readJson(file)[key], undefined);
  writer.close();
  const response = await accept();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { count: 1, category: "accepted by owner" });
  assert.ok(readJson(file)[key]);
  const reloaded = await fetch(url);
  assert.match(await reloaded.text(), /<input[^>]* checked/);
  assert.deepEqual(await (await accept(url.origin, false)).json(), { count: 0, category: "" });
});
