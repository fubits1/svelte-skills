import {
  errorLine,
  printDiagnostic,
  protectCli,
  redactData,
  writeDiagnostic,
  writeFixture,
} from "./shared/redaction.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { captureLaunchArgs } from "./capture/capture-launch.mjs";
import { scheduledIdentity, scopeToFrameOwner } from "./capture/capture-scope.mjs";
import {
  appReadySelector,
  capturePage,
  settleFloatingPlacement,
  checkStoryPreview,
  pageErrorNote,
  installMapExclusion,
  installStoryPayload,
  pendingStoryRequests,
  entryMapStyle,
} from "./capture/capture-page.mjs";
import {
  captureInputsHash,
  captureStem,
  captureStoryPhases,
  caseKey,
  checkPngWidth,
  digest,
  parseListenerPid,
  probeAccount,
  readJson,
  requiresAccessProof,
  validAccessIntent,
} from "./shared/evidence.mjs";
import {
  assertFixtureHash,
  assertStoryFixtures,
  failedRequestNote,
  fixtureGroupDigests,
  identifyFrameMask,
  installFixtures,
  readAppRecording,
  readSeedAnswers,
  retainAppRecording,
} from "./capture/fixtures.mjs";
import {
  gifSourceManifest,
  trackImageResponses,
  verifyGifSources,
} from "./score/gif-evidence.mjs";

import { identifyStoryHarness, identifyTree } from "./plan/tree-identity.mjs";

protectCli(import.meta.main);

const [planPath, run, treePath, expectedCommit, fixtures, mode, ...selected] =
  process.argv.slice(2);
assert(
  ["record", "replay"].includes(mode),
  "capture.mjs PLAN NEW_RUN TREE EXPECTED_COMMIT FIXTURE_DIR record|replay [KEY_OR_ENTRY ...]",
);
const tree = realpathSync(treePath);
const save = (folder, name, data) =>
  writeDiagnostic(path.join(folder, name), data, {
    flag: "wx",
    mode: 0o600,
  });
const saveAnswers = (name, answers) =>
  writeFixture(path.join(fixtures, name), answers, { flag: "wx", mode: 0o600 });
const split = (name) =>
  (process.env[name] ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
const matches = (entry, selector) =>
  entry.key === selector || entry.key.split("--")[0] === selector;
const plan = readJson(planPath);
for (const selector of selected) {
  assert(
    plan.some((entry) => matches(entry, selector)),
    "Unknown case or entry: " + selector,
  );
}
const requested = selected.length
  ? plan.filter((entry) =>
      selected.some((selector) => matches(entry, selector)),
    )
  : plan;
const recording = mode === "record";
const recordTree =
  process.env.VRT_PROJECT && realpathSync(process.env.VRT_PROJECT) === tree
    ? "candidate"
    : "base";
const mixedSources =
  new Set(requested.map((entry) => entry.fixtureSource ?? "base")).size > 1;
const entries =
  recording && mixedSources && !selected.length
    ? requested.filter(
        (entry) => (entry.fixtureSource ?? "base") === recordTree,
      )
    : requested;
assert(
  entries.length &&
    new Set(entries.map((entry) => entry.key)).size === entries.length,
  "Select distinct planned cases",
);
for (const entry of entries) {
  if (requiresAccessProof(entry)) {
    assert(
      validAccessIntent(entry),
      "Protected capture needs account, grant and success-only marker",
    );
    assert(process.env.AUTH_STATE, "Set AUTH_STATE for this account lane");
  }
  if (entry.mapCanvas) {
    assert(
      entry.kind === "story" && !requiresAccessProof(entry),
      "Offline canvas capture requires a story",
    );
  }
  assert(caseKey.test(entry.key), "Unsafe case key");
}
const authState = entries.some((entry) => entry.auth === "authenticated")
  ? readJson(process.env.AUTH_STATE)
  : undefined;
const storyHarness = entries.some((entry) => entry.kind === "story")
  ? identifyStoryHarness(process.env.VRT_STORY_HARNESS, tree)
  : null;
const apiPaths = split("API_PATHS");
let mayForward, readAccount, repeatableGetPath;
let policyHash;
if (entries.some((entry) => entry.kind !== "story")) {
  assert(
    process.env.LIVE_READS_MODULE,
    "Set LIVE_READS_MODULE to a local policy module",
  );
  const policyFile = realpathSync(process.env.LIVE_READS_MODULE);
  const policy = await import(pathToFileURL(policyFile).href);
  ({ mayForward, readAccount, repeatableGetPath } = policy);
  if (entries.some(requiresAccessProof)) {
    assert.equal(typeof readAccount, "function", "Export readAccount(context, origin) from LIVE_READS_MODULE");
  }
  assert.equal(
    typeof mayForward,
    "function",
    "Export mayForward(method, url) from LIVE_READS_MODULE",
  );
  policyHash = digest(readFileSync(policyFile));
}
const assetPaths = split("ASSET_PATHS");
const appReady = process.env.APP_READY;
const authReady = process.env.AUTH_READY;
if (
  entries.some(
    (entry) => entry.kind !== "story" && entry.auth === "authenticated",
  )
) {
  assert(
    authReady,
    "Set AUTH_READY to a marker visible only in the authenticated app",
  );
}
assert(
  apiPaths.length &&
    [...apiPaths, ...assetPaths].every((prefix) => prefix.startsWith("/")),
  "Set API_PATHS to explicit API path prefixes",
);
const clock = new Date(
  process.env.CAPTURE_TIME ?? "2030-01-01T12:00:00Z",
).toISOString();
const height = Number(process.env.VIEWPORT_HEIGHT ?? 900);
assert(Number.isSafeInteger(height) && height > 0, "Invalid VIEWPORT_HEIGHT");
function originFor(entry) {
  const name = entry.kind === "story" ? "STORY_URL" : "APP_URL";
  const url = new URL(process.env[name]);
  assert(
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      ["http:", "https:"].includes(url.protocol),
    "Use a local " + name,
  );
  return url.origin;
}

function getCaptureServer(origin) {
  const url = new URL(origin);
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const fields = execFileSync(
    "lsof",
    ["-nP", "-a", "-iTCP:" + port, "-sTCP:LISTEN", "-Fp"],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const pid = parseListenerPid(fields, port);
  const directoryFields = execFileSync(
    "lsof",
    ["-a", "-p", pid, "-d", "cwd", "-Fn"],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const directory = directoryFields
    .split("\n")
    .find((field) => field.startsWith("n"))
    ?.slice(1);
  assert(directory, "Could not identify the capture server working directory");
  assert.equal(
    realpathSync(directory),
    tree,
    "Capture server working directory differs from the expected checkout",
  );
  return pid;
}

const servers = new Map();
for (const origin of new Set(entries.map(originFor)))
  servers.set(origin, getCaptureServer(origin));

mkdirSync(run, { mode: 0o700 });
const provenance = identifyTree(
  tree,
  expectedCommit,
  path.join(run, "start-index"),
);
save(run, "tree.json", provenance);
const treeHash = digest(JSON.stringify(provenance));
if (recording) {
  const sources = new Set(
    entries
      .filter((entry) => entry.kind === "story")
      .map((entry) => entry.fixtureSource ?? "base"),
  );
  assert(
    !sources.size ||
      (sources.size === 1 &&
        sources.has(provenance.kind === "candidate" ? "candidate" : "base")),
    "Record the selected stories on their declared fixture tree",
  );
  mkdirSync(fixtures, {
    mode: 0o700,
    recursive: mixedSources || entries.some((entry) => entry.fixtureSource),
  });
}

save(
  run,
  "selected.json",
  entries.map((entry) => entry.key),
);

const browser = await chromium.launch({ args: captureLaunchArgs });
const browserVersion = browser.version();
const captureHarness = () =>
  [
    "capture.mjs",
    "capture/capture-launch.mjs",
    "capture/capture-page.mjs",
    "capture/capture-scope.mjs",
    "shared/redaction.mjs",
    "capture/fixed-overlap.mjs",
    "score/gif-evidence.mjs",
    "build-binding.mjs",
    "score/pixels.mjs",
    "shared/evidence.mjs",
    "capture/fixtures.mjs",
    "plan/tree-identity.mjs",
  ].map((file) => digest(readFileSync(new URL(file, import.meta.url))));
const harness = captureHarness();
const records = [];
const cleanupTimeout = 10000;
async function boundedCleanup(operation, pending) {
  let timer;
  try {
    return await Promise.race([
      pending,
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                operation + " timed out after " + cleanupTimeout + "ms",
              ),
            ),
          cleanupTimeout,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function capturePhase(
  scheduled,
  origin,
  serverPid,
  phasePath,
  phase,
  finalInputsHash,
) {
  const entry = scopeToFrameOwner(scheduled);
  const storageState = entry.auth === "authenticated" ? authState : undefined;
  const context = await browser.newContext({
    viewport: { width: entry.width, height },
    deviceScaleFactor: 1,
    locale: "en-US",
    timezoneId: "UTC",
    offline: entry.mapCanvas === true,
    serviceWorkers: entry.kind === "story" ? "allow" : "block",
    storageState,
  });
  let page;
  let answers;
  let verify;
  let mapExclusion;
  let svelteKitPayload;
  let record;
  let geometry;
  const errors = [];
  const fixtureObservation = {};
  const recordedResponses = new WeakMap();
  const evidence = {};
  const stem = captureStem(entry.key, phase);
  try {
    const access = requiresAccessProof(entry)
      ? await probeAccount(context, origin, entry, readAccount)
      : undefined;
    await installMapExclusion(context, entry);
    mapExclusion = digest(entryMapStyle(entry));
    context.setDefaultTimeout(30000);
    const filename = stem + ".json";
    const story = entry.kind === "story";
    if (story) svelteKitPayload = await installStoryPayload(context);

    answers = recording
      ? readSeedAnswers(
          story ? undefined : process.env.VRT_SEED_DIR,
          filename,
          origin,
        )
      : story
        ? readJson(path.join(fixtures, filename))
        : readAppRecording(fixtures, stem);
    // Story inputs come from MSW. Keep replay possible if play fails before verification.
    if (recording && story && !entry.fixtureSource && !entry.mapCanvas) {
      saveAnswers(filename, answers);
    }
    verify = await installFixtures(
      context,
      origin,
      apiPaths,
      assetPaths,
      mayForward,
      recording,
      answers,
      phasePath,
      story,
      {
        repeatableGetPath: story ? undefined : repeatableGetPath,
        ownerEvidence: evidence,
        fixtureObservation,
        recordedResponses,
        mapCanvas: entry.mapCanvas,
        staticRoot: path.join(tree, "storybook-static"),
        key: entry.key,
        fixtureSource: entry.fixtureSource,
        storyPanel: entry.storyPanel,
        replyDelayMs: entry.replyDelayMs,
        frameStub: entry.frameStub,
      },
    );
    page = await context.newPage();
    page.on("pageerror", (error) => errors.push(pageErrorNote(error)));
    const failedRequest = (request, status) => {
      const note = failedRequestNote(request, apiPaths, status);
      const recorded = recordedResponses.get(request);
      if (recorded) {
        note.fixtureMatch = recorded.match;
        if (recorded.match === "matched" && recorded.status === status) {
          note.recordedResponse = {
            key: recorded.key,
            occurrence: recorded.occurrence,
            status,
          };
        }
      }
      errors.push(
        boundedCleanup(
          "frame mask probe",
          identifyFrameMask(note, request, story && entry.masks),
        ).catch((error) => ({ ...note, diagnostic: errorLine(error.message) })),
      );
    };
    page.on("requestfailed", failedRequest);
    const assets = [];
    const needsBuild =
      entry.requireServedBuild && provenance.kind === "candidate";
    page.on("response", (response) => {
      const url = new URL(response.url());
      const type = response.request().resourceType();
      if (
        needsBuild &&
        ["document", "script", "stylesheet"].includes(type) &&
        ["http:", "https:"].includes(url.protocol)
      ) {
        if (url.origin !== origin) {
          assets.push({ type, path: "external asset", hash: "" });
          return;
        }
        assets.push(
          response.body().then(
            (bytes) => ({ type, path: url.pathname, hash: digest(bytes) }),
            () => ({ type, path: url.pathname, hash: "" }),
          ),
        );
      }
      if (response.status() < 400) return;

      failedRequest(response.request(), response.status());
    });
    const readySelector = appReadySelector(entry, authReady, appReady);
    const gifFile = stem + ".gif-sources.json";
    const gifPath = path.join(fixtures, gifFile);
    const expectedGifSources = recording
      ? undefined
      : existsSync(gifPath)
        ? readJson(gifPath)
        : null;
    const screenshotRecords = {};
    trackImageResponses(page, screenshotRecords, expectedGifSources);
    const {
      scopes,
      png,
      viewportWidth,
      shotGeometry,
      clip,
      contentWidth,
      contentBox,
      state,
      notes,
      capturedPhase,
    } = await capturePage(
      page,
      {
        ...entry,
        path: phasePath,
      },
      origin,
      path.join(run, stem + ".png"),
      readySelector,
      verify.waitForIdle,
      clock,
      evidence,
      screenshotRecords,
    );
    geometry = { shotGeometry, contentBox, scopes };
    if (recording) save(fixtures, gifFile, gifSourceManifest(shotGeometry));
    else verifyGifSources(shotGeometry, expectedGifSources);
    if (evidence.witnesses?.length) {
      const { sharp } = await import("./score/pixels.mjs");
      const { x, y, width, height } = evidence.witnessRegion;
      for (const witness of evidence.witnesses) {
        const left = Math.max(0, Math.floor(witness.x - x));
        const top = Math.max(0, Math.floor(witness.y - y));
        const right = Math.min(width, Math.ceil(witness.x + witness.width - x));
        const bottom = Math.min(
          height,
          Math.ceil(witness.y + witness.height - y),
        );
        const pixels = await sharp(png)
          .extract({ left, top, width: right - left, height: bottom - top })
          .ensureAlpha()
          .raw()
          .toBuffer();
        witness.pixels = digest(pixels);
        if (witness.text) {
          const first = pixels.readUInt32LE(0);
          assert(
            pixels.some(
              (_, offset) =>
                offset % 4 === 0 && pixels.readUInt32LE(offset) !== first,
            ),
            "Uniform pixels at text witness",
          );
        }
      }
    }
    const widthCheck = checkPngWidth(png, viewportWidth, contentWidth, clip);
    const fixtureHash = await boundedCleanup("fixture verification", verify(page));
    if (needsBuild) {
      const binding = readJson(
        path.join(run, "..", "approved-storybook-build.json"),
      );
      assert.equal(
        binding.treeHash,
        treeHash,
        "Approved build working tree differs",
      );
      const css = readFileSync(
        path.join(tree, "src/styles/storybook.css"),
        "utf8",
      );
      const { stylesheetEvidence } = await import("./build-binding.mjs");
      const served = await Promise.all(assets);
      checkStoryPreview(
        entry,
        provenance.kind,
        storyHarness,
        binding,
        expectedCommit,
        stylesheetEvidence(css),
        served,
      );
      evidence.servedBuild = {
        revision: expectedCommit,
        preview: binding.preview,
        stylesheet: binding.stylesheet,
        served,
      };
    }
    if (recording && (!story || entry.fixtureSource || entry.mapCanvas)) {
      saveAnswers(filename, answers);
    }
    let fixtureProvenance;
    if (entry.fixtureSource) {
      const name = stem + ".fixture-source.json";
      if (recording) {
        save(fixtures, name, {
          source: provenance.kind,
          revision: provenance.revision,
          treeHash,
          key: entry.key,
          phase,
          sha256: digest(JSON.stringify(answers)),
          fixtureHash,
        });
      }
      fixtureProvenance = readJson(path.join(fixtures, name));
      assert.equal(fixtureProvenance.source, entry.fixtureSource);
      assert.equal(fixtureProvenance.key, entry.key);
      assert.equal(fixtureProvenance.phase, phase);
      assert.equal(fixtureProvenance.sha256, digest(JSON.stringify(answers)));
      assertFixtureHash(
        fixtureProvenance.fixtureHash,
        fixtureHash,
        answers,
        fixtureObservation,
        phasePath,
        phase,
      );
      if (provenance.kind === entry.fixtureSource) {
        assert.equal(fixtureProvenance.treeHash, treeHash);
      }
    }
    if (story) {
      if (recording) {
        save(fixtures, stem + ".fixture-hash.json", fixtureHash);
        save(
          fixtures,
          stem + ".fixture-groups.json",
          fixtureGroupDigests(fixtureObservation.groups),
        );
      } else
        assertStoryFixtures(
          fixtures,
          stem,
          fixtureHash,
          fixtureObservation.groups,
        );
    }

    const setupHash = captureInputsHash({
      origin,
      height,
      clock,
      browserVersion,
      harness,
      apiPaths,
      assetPaths,
      readySelector,
      svelteKitPayload,
      policyHash: story ? undefined : policyHash,
      storageState,
    });
    record = {
      key: entry.key,
      ownerEvidence: evidence,
      ok: true,
      treeHash,
      serverPid,
      origin,
      caseHash: scheduledIdentity(scheduled, digest).caseHash,
      inputsHash: captureInputsHash({ setupHash, fixtureHash }),
      setupHash,
      fixtureHash,
      fixtureProvenance,
      storyPanel: entry.storyPanel,
      finalInputsHash,
      phase,
      capturedPhase,
      lifecycle: story ? "success" : undefined,
      access: access && {
        ...access,
        visibleMarker: scheduledIdentity(scheduled, digest).visibleMarker,
      },
      storyHarness: story ? storyHarness : undefined,
      mapExclusion,
      svelteKitPayload,
      pngHash: digest(png),
      ...geometry,
      state: digest(state),
      notes: [...notes, ...(await Promise.all(errors)).filter(Boolean)],
      widthCheck,
      mode: recording ? "record" : "replay",
    };
  } catch (error) {
    const notes = [
      errorLine(error.message),
      ...(verify?.requestErrors ?? []),
      ...(await Promise.all(errors)).filter(Boolean),
    ];
    if (
      recording &&
      entry.kind !== "story" &&
      !existsSync(path.join(fixtures, stem + ".json"))
    ) {
      await retainAppRecording(
        verify,
        answers,
        notes,
        (data) => saveAnswers(stem + ".json", data),
        (failure) => save(fixtures, stem + ".record-failure.json", failure),
      );
    }
    if (page && entry.kind === "story") {
      const probe = (label, work) =>
        boundedCleanup(label, (async () => work())()).catch((probeError) => ({
          error: errorLine(probeError.message),
        }));
      evidence.storyDiagnostics = {
        storyWorker: await probe("story worker probe", () =>
          page.evaluate(pendingStoryRequests),
        ),
      };
    }
    const diagnostic = path.join(run, stem + ".png");
    if (!existsSync(diagnostic)) {
      try {
        page ??= await boundedCleanup(
          "diagnostic context.newPage",
          context.newPage(),
        );
        await boundedCleanup(
          "diagnostic floating placement",
          page.locator("html").evaluate(settleFloatingPlacement),
        );
        const png = await boundedCleanup(
          "diagnostic page.screenshot",
          page.screenshot({
            style: entryMapStyle(entry),
            scale: "css",
            timeout: cleanupTimeout,
          }),
        );
        writeFileSync(diagnostic, png);
      } catch (captureError) {
        notes.push("Missing PNG: " + errorLine(captureError.message));
      }
    }
    if (!existsSync(diagnostic)) process.exitCode = 1;

    record = {
      key: entry.key,
      phase,
      ownerEvidence: evidence,
      ok: false,
      ...geometry,
      fixtureSource: entry.fixtureSource,
      mapExclusion,
      svelteKitPayload,
      error: notes.join(", "),
      notes,
    };
  } finally {
    try {
      if (page && record && evidence.viewportHash) {
        const rewrites = await boundedCleanup(
          "read capture rewrites",
          page.evaluate(() => document.__vrtRewrites?.entries),
        );
        if (record.ok) assert(Array.isArray(rewrites), "Missing capture rewrite journal");
        if (rewrites) evidence.rewrites = rewrites;
      }
    } catch (journalError) {
      record.ok = false;
      record.notes.push(
        "Capture rewrite journal failed: " + errorLine(journalError.message),
      );
      record.error = record.notes.join(", ");
    }
    try {
      await boundedCleanup("context.close", context.close());
    } catch (closeError) {
      if (!record) throw closeError;

      record.ok = false;
      record.notes.push("Cleanup failed: " + errorLine(closeError.message));
      record.error = record.notes.join(", ");
    }
  }
  record = redactData(record);
  if (!record.ok) printDiagnostic(process.stderr, "FAIL", entry.key, ...record.notes);

  return record;
}

try {
  for (const entry of entries) {
    const origin = originFor(entry);
    const serverPid = servers.get(origin);
    assert.equal(
      getCaptureServer(origin),
      serverPid,
      "Capture server changed before screenshot",
    );
    const { final, initial } = await captureStoryPhases(
      entry,
      (path, phase, finalInputsHash) =>
        capturePhase(entry, origin, serverPid, path, phase, finalInputsHash),
    );
    records.push(final);
    if (!final.ok) save(run, final.key + ".json", final);
    if (initial) save(run, entry.key + ".initial.json", initial);

    assert.equal(
      getCaptureServer(origin),
      serverPid,
      "Capture server changed during screenshot",
    );
  }
} finally {
  await boundedCleanup("browser.close", browser.close());
}
assert.deepEqual(
  identifyTree(tree, expectedCommit, path.join(run, "end-index")),
  provenance,
  "Served worktree changed during capture",
);
assert.deepEqual(captureHarness(), harness, "Capture input inventory changed");
if (storyHarness) {
  assert.deepEqual(
    identifyStoryHarness(process.env.VRT_STORY_HARNESS, tree),
    storyHarness,
    "Storybook capture harness changed",
  );
}
for (const record of records)
  if (record.ok) save(run, record.key + ".json", record);
save(run, "run.json", {
  tree,
  ...provenance,
  storyHarness,
  harness,
  treeHash,
  clock,
  height,
  browserVersion,
  mode,
});
printDiagnostic(
  process.stdout,
  records.filter((record) => record.ok).length +
    " of " +
    entries.length +
    " captured in " +
    run,
);
