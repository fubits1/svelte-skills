{
  const { default: assert } = await import("node:assert/strict");
  const { readFileSync } = await import("node:fs");
  const { default: test } = await import("node:test");
  const { captureLaunchArgs } = await import("./capture-launch.mjs");

  const source = readFileSync(new URL("../capture.mjs", import.meta.url), "utf8");

  test("the capture fingerprint includes the frame scoping code", () => {
    assert.match(source, /const captureHarness = [^\]]*"capture\/capture-scope\.mjs"/);
  });

  test("capture launches Chromium with the deterministic raster arguments", () => {
    assert.match(
      source,
      /await chromium\.launch\(\{\s*args:\s*captureLaunchArgs\s*\}\)/,
    );
    assert.deepEqual(captureLaunchArgs, [
      "--force-color-profile=srgb",
      "--disable-gpu",
      "--disable-gpu-rasterization",
      "--disable-partial-raster",
      "--num-raster-threads=1",
      "--run-all-compositor-stages-before-draw",
      "--disable-skia-runtime-opts",
      "--disable-lcd-text",
      "--font-render-hinting=none",
    ]);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } =
    await import("node:fs");
  const { registerHooks } = await import("node:module");
  const { default: path } = await import("node:path");
  const { test } = await import("node:test");

  test("the driver persists the story timeout and advances past stalled diagnostics and cleanup", async (t) => {
    const directory = mkdtempSync(path.join(import.meta.dirname, "probe-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const rows = ["close", "screenshot", "newPage", "last"].map((key) => ({
      key,
      kind: "story",
      path: "/iframe.html?id=story-a--default",
      masks: [".embed"],
      width: 1920,
      steps: [],
    }));
    const run = path.join(directory, "record");
    const plan = path.join(directory, "plan.json");
    writeFileSync(plan, JSON.stringify(rows));
    const failure = "page.waitForFunction: Timeout 30000ms exceeded";
    const never = () => new Promise(() => {});
    const seen = [];
    let index = 0;
    const browser = {
      version: () => "fake",
      newContext() {
        if (index) seen.push(existsSync(path.join(run, rows[index - 1].key + ".json")));

        const { key } = rows[index++];
        let opened = false;
        return {
          setDefaultTimeout() {},
          addInitScript() {},
          route() {},
          request: {
            get: () => ({
              headers: () => ({ "content-type": "text/javascript" }),
              ok: () => true,
              status: () => 200,
              dispose() {},
            }),
          },
          newPage() {
            if (key === "newPage") {
              if (opened) return never();

              opened = true;
              throw new Error("opening page failed");
            }
            return {
              on(event, listener) {
                if (key === "close" && event === "requestfailed") {
                  listener({
                    url: () => "http://localhost:4000/frame",
                    method: () => "GET",
                    resourceType: () => "document",
                    frame: () => ({ parentFrame: () => true, frameElement: never }),
                  });
                }
              },
              addInitScript() {},
              viewportSize: () => ({ width: 1920, height: 900 }),
              emulateMedia() {},
              goto: () => ({ ok: () => true }),
              waitForFunction() {
                throw new Error(failure);
              },
              locator: () => ({
                evaluate: (fn) =>
                  fn({ ownerDocument: { querySelectorAll: () => [] } }),
              }),
              screenshot: ({ path }) => {
                if (key === "screenshot") return never();

                const png = Buffer.from("diagnostic");
                if (path) writeFileSync(path, png);

                return png;
              },
            };
          },
          close: key === "close" ? never : () => {},
        };
      },
      close() {},
    };
    const deps = {
      playwright:
        "export const chromium = {launch: () => globalThis.fakeCaptureBrowser}",
      "./plan/tree-identity.mjs":
        'export const identifyTree = () => ({kind:"base"}), identifyStoryHarness = () => ({})',
      "node:child_process":
        'export const execFileSync = (_, args) => args.includes("cwd") ? "n" + process.argv[4] : "p123"',
    };
    const hooks = registerHooks({
      resolve(id, context, next) {
        if (
          context.parentURL?.endsWith("/capture.mjs") &&
          Object.hasOwn(deps, id)
        ) {
          return {
            shortCircuit: true,
            url: "data:text/javascript," + encodeURIComponent(deps[id]),
          };
        }
        return next(id, context);
      },
    });
    t.after(() => hooks.deregister());
    globalThis.fakeCaptureBrowser = browser;
    t.after(() => {
      delete globalThis.fakeCaptureBrowser;
    });
    t.mock.property(process, "argv", [
      ...process.argv.slice(0, 2),
      plan,
      run,
      directory,
      "revision",
      path.join(directory, "fixtures"),
      "record",
    ]);
    t.mock.property(process, "env", {
      ...process.env,
      API_PATHS: "/api/",
      STORY_URL: "http://localhost:4000",
    });
    const diagnostics = [];
    t.mock.method(process.stderr, "write", (line) => diagnostics.push(String(line)));
    const exitCode = process.exitCode;
    t.after(() => {
      process.exitCode = exitCode;
    });
    const timer = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) =>
      timer(fn, Math.min(ms, 20), ...args),
    );
    let watchdog;
    try {
      await Promise.race([
        import("../capture.mjs"),
        new Promise((_, reject) => {
          watchdog = timer(
            () =>
              reject(new Error("driver stalled before completing the rows")),
            1500,
          );
        }),
      ]);
    } finally {
      clearTimeout(watchdog);
    }
    assert.deepEqual(seen, [true, true, true]);
    for (const { key } of rows) {
      const record = JSON.parse(readFileSync(path.join(run, key + ".json")));
      assert.equal(record.ok, false);
      assert.ok(diagnostics.some((line) => line.startsWith("FAIL " + key + " ")));
      assert.equal(
        record.notes[0],
        key === "newPage" ? "opening page failed" : failure,
      );
      if (key !== "last") assert.match(record.error, new RegExp(key, "i"));
      if (key === "close") {
        const probe = record.notes.find((note) => note.diagnostic);
        assert.match(probe?.diagnostic, /frame mask probe timed out/);
      }
    }
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: childProcess } = await import("node:child_process");
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } =
    await import("node:fs");
  const { syncBuiltinESMExports } = await import("node:module");
  const { default: path } = await import("node:path");
  const { test } = await import("node:test");

  const wrongDirectory = /working directory differs/;
  const expectedListener = /one capture server/;

  await test("capture checks the listening checkout before opening the output", async (t) => {
    const folder = mkdtempSync(path.join(import.meta.dirname, "probe-"));
    t.after(() => rmSync(folder, { recursive: true }));
    const preview = path.join(folder, ".storybook");
    mkdirSync(preview);
    for (const name of ["main.ts", "preview.ts"])
      writeFileSync(path.join(preview, name), "");
    const plan = path.join(folder, "plan.json");
    writeFileSync(plan, JSON.stringify([{ key: "pilot", kind: "story" }]));
    const originalArguments = process.argv;
    process.argv = [
      process.execPath,
      "capture.mjs",
      plan,
      folder,
      folder,
      "HEAD",
      folder,
      "record",
    ];
    t.after(() => {
      process.argv = originalArguments;
    });
    t.mock.property(process, "env", {
      ...process.env,
      VRT_STORY_HARNESS: preview,
      API_PATHS: "/api/",
      STORY_URL: "http://localhost:4000",
    });
    let listeners = "p42\n";
    let workingDirectory = import.meta.dirname;
    const lookup = t.mock.method(
      childProcess,
      "execFileSync",
      (command, args) => {
        assert.equal(command, "lsof");
        if (args.includes("-d")) {
          assert(args.includes("42") && args.includes("cwd"));
          return "p42\nfcwd\nn" + workingDirectory + "\n";
        }
        assert(args.includes("-iTCP:4000") && args.includes("-sTCP:LISTEN"));
        return listeners;
      },
    );
    syncBuiltinESMExports();
    t.after(() => {
      lookup.mock.restore();
      syncBuiltinESMExports();
    });
    await assert.rejects(import("../capture.mjs?wrong"), wrongDirectory);
    workingDirectory = folder;
    listeners += "p43\n";
    await assert.rejects(import("../capture.mjs?ambiguous"), expectedListener);
    listeners = "";
    await assert.rejects(import("../capture.mjs?missing"), expectedListener);
    listeners = "p42\n";
    await assert.rejects(import("../capture.mjs?matching"), { code: "EEXIST" });
    assert.equal(lookup.mock.callCount(), 6);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { readFileSync } = await import("node:fs");
  const { default: test } = await import("node:test");

  const scope = await import("./capture-scope.mjs").catch((error) => ({
    error,
  }));

  const ENTER = " >> internal:control=enter-frame >> ";

  test("frameOwnerSelector cuts a selector at the frame it enters", () => {
    assert.equal(
      scope.frameOwnerSelector('iframe[src*="/frame"]' + ENTER + "a.link"),
      'iframe[src*="/frame"]',
    );
    assert.equal(scope.frameOwnerSelector("#content"), "#content");
    assert.equal(scope.frameOwnerSelector(undefined), undefined);
  });

  test("a stubbed frame cannot prove access to a protected route", () => {
    const marker = "iframe" + ENTER + ".success";
    assert.throws(() => scope.scopeToFrameOwner({ protected: { marker } }), /protected marker.*outside/i);
  });

  test("frame scoping keeps the protected marker outside the frame", () => {
    const inside =
      '.frame-host iframe[src^="/frame"]' + ENTER + "#frame-content";
    const entry = scope.scopeToFrameOwner({
      key: "page-a--968--screen",
      content: inside,
      terminal: inside,
      readySelector: inside,
      protected: { grant: "permission-example", marker: ".success" },
    });
    const owner = '.frame-host iframe[src^="/frame"]';
    assert.equal(entry.content, owner);
    assert.equal(entry.terminal, owner);
    assert.equal(entry.readySelector, owner);
    assert.equal(entry.protected.marker, ".success");
    assert.equal(entry.protected.grant, "permission-example");
    assert.equal(entry.frameStub, true);
  });

  test("scopeToFrameOwner leaves an entry without in-frame selectors untouched", () => {
    const plain = {
      key: "k",
      content: ".form-container",
      protected: { marker: ".form-container" },
    };
    assert.equal(scope.scopeToFrameOwner(plain), plain);
  });

  test("capture records the case hash and visible marker of the scheduled entry, not the frame-scoped copy", async () => {
    const { digest } = await import("./fixtures.mjs");
    const inside = 'iframe[src^="/frame"]' + ENTER + "#frame-content";
    const scheduled = {
      key: "page-a--968--screen",
      content: inside,
      protected: { grant: "g", marker: ".success" },
    };
    const scoped = scope.scopeToFrameOwner(scheduled);
    const identity = scope.scheduledIdentity(scheduled, digest);
    assert.equal(identity.caseHash, digest(JSON.stringify(scheduled)));
    assert.notEqual(identity.caseHash, digest(JSON.stringify(scoped)));
    assert.equal(identity.visibleMarker, ".success");
    const source = readFileSync(
      new URL("../capture.mjs", import.meta.url),
      "utf8",
    );
    assert.ok(
      /caseHash: scheduledIdentity\(scheduled, digest\)\.caseHash/.test(source),
    );
    assert.ok(!/caseHash: digest\(JSON\.stringify\(entry\)\)/.test(source));
    assert.ok(
      /visibleMarker: scheduledIdentity\(scheduled, digest\)\.visibleMarker/.test(
        source,
      ),
    );
    assert.ok(!/visibleMarker: entry\.protected/.test(source));
  });

  test("a child-frame document of a stubbed route gets an empty page, nothing else does", () => {
    const request = (type, child) => ({
      resourceType: () => type,
      frame: () => ({ parentFrame: () => (child ? {} : null) }),
    });
    const stub = scope.frameDocumentStub(
      request("document", true),
      { frameStub: true },
      false,
    );
    assert.equal(stub.status, 200);
    assert.match(stub.body, /<!doctype html>/i);
    assert.equal(
      scope.frameDocumentStub(
        request("document", false),
        { frameStub: true },
        false,
      ),
      undefined,
    );
    assert.equal(
      scope.frameDocumentStub(
        request("script", true),
        { frameStub: true },
        false,
      ),
      undefined,
    );
    assert.equal(
      scope.frameDocumentStub(request("document", true), {}, false),
      undefined,
    );
    assert.equal(
      scope.frameDocumentStub(
        request("document", true),
        { frameStub: true },
        true,
      ),
      undefined,
    );
  });

  test("masksParentFrame flags an iframe mask and nothing else", () => {
    assert.equal(scope.masksParentFrame({ masks: ["iframe#frame"] }), true);
    assert.equal(
      scope.masksParentFrame({ masks: ["#storybook-root iframe#frame"] }),
      true,
    );
    assert.equal(scope.masksParentFrame({ masks: [".map-canvas"] }), false);
    assert.equal(scope.masksParentFrame({ masks: [] }), false);
    assert.equal(scope.masksParentFrame({}), false);
  });
}
