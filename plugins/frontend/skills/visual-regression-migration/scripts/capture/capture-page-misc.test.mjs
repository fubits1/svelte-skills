{
  const { default: assert } = await import("node:assert/strict");
  const { createHash } = await import("node:crypto");
  const { default: test } = await import("node:test");
  const { fitTallCapture, stableMapPaint } = await import("./capture-page.mjs");
  const { decodeRgba, sharp } = await import("../score/pixels.mjs");

  test("the tall capture runs its settle step after every viewport resize, before measuring", async () => {
    const events = [];
    let viewport = { width: 100, height: 900 };
    const page = {
      viewportSize: () => viewport,
      setViewportSize: async (size) => {
        events.push("resize");
        viewport = size;
      },
      evaluate: async () => {},
      evaluateHandle: async () => ({ dispose() {} }),
    };
    const geometry = {
      documentClip: { x: 0, y: 0, width: 100, height: 2000 },
      region: { x: 0, y: 0, width: 100, height: 2000 },
      documents: [{ limit: { bottom: 2000, right: 100 } }],
    };
    const measure = async () => {
      events.push("measure");
      return geometry;
    };
    await fitTallCapture(
      page,
      geometry,
      measure,
      900,
      {},
      true,
      undefined,
      async () => events.push("settle"),
    );
    assert.equal(events[0], "resize");
    assert(events.indexOf("settle") > events.indexOf("resize"));
    assert(events.indexOf("settle") < events.indexOf("measure"));
  });

  test("paint stability retains rejected runs and isolated reference hits in exposure order", async () => {
    const png = (rgba) =>
      sharp(Buffer.from(rgba, "hex"), {
        raw: { width: 1, height: 1, channels: 4 },
      })
        .png()
        .toBuffer();
    const recorded = "bb2200ff";
    const reference = await png(recorded);
    const rejected = await png("bc2200ff");
    const expected = createHash("sha256")
      .update("1x1:")
      .update(Buffer.from(recorded, "hex"))
      .digest("hex");
    const sequence = Array.from({ length: 30 }, (_, i) =>
      i === 9 ? reference : rejected,
    );
    const evidence = {};
    const saved = [];
    let index = 0;
    await assert.rejects(
      stableMapPaint(
        () => sequence[index++],
        async () => {},
        evidence,
        undefined,
        (bytes) => bytes.equals(reference),
        {
          surface: "viewport",
          expected,
          save: (surface, id, bytes) => {
            assert.equal(surface, "viewport");
            saved[id] = bytes;
          },
        },
      ),
      /Map paint did not settle at its recorded pixels/,
    );
    const trace = evidence.mapPaintHistory;
    assert.equal(trace.surface, "viewport");
    assert.equal(trace.expected, expected);
    assert.equal(saved.length, 2);
    assert.deepEqual(
      trace.samples.map((id) => saved[id]),
      sequence,
    );
    for (const [id, bytes] of saved.entries()) {
      const { data } = await decodeRgba(bytes);
      assert.equal(
        trace.frames[id],
        createHash("sha256").update("1x1:").update(data).digest("hex"),
      );
    }
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { mock, test } = await import("node:test");
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { default: path } = await import("node:path");
  const fixtures = await import("./fixtures.mjs");
  const driver = await import("./capture-page.mjs");

  test("hover reaches the named row and verifies its open menu", async () => {
    const hover = mock.fn();
    const opened = mock.fn();
    const page = {
      mouse: { move: hover },
      locator: (s) =>
        s === ".row"
          ? {
              scrollIntoViewIfNeeded() {},
              boundingBox: () => ({ x: 10, y: 12, width: 8, height: 4 }),
            }
          : { waitFor: opened },
    };
    await driver.performStep(page, {
      action: "hover",
      selector: ".row",
      opened: ".row.active",
    });
    assert.deepEqual(hover.mock.calls[0].arguments, [14, 14]);
    assert.deepEqual(opened.mock.calls[0].arguments, [{ state: "visible" }]);
  });

  test("a capture error preserves a settled verified tape, while failed verification produces only a diagnostic", async () => {
    const answers = { key: [{ status: 200, headers: {}, body: "b2s=" }] };
    const idle = mock.fn();
    const save = mock.fn();
    const failed = mock.fn();
    const verify = Object.assign(mock.fn(), { waitForIdle: idle });
    await fixtures.retainAppRecording(
      verify,
      answers,
      ["geometry"],
      save,
      failed,
    );
    assert.equal(idle.mock.callCount(), 1);
    assert.equal(verify.mock.callCount(), 1);
    assert.deepEqual(save.mock.calls[0].arguments, [answers]);
    const rejected = Object.assign(
      () => {
        throw new Error("missing exchange");
      },
      { waitForIdle: idle },
    );
    await fixtures.retainAppRecording(
      rejected,
      answers,
      ["geometry"],
      save,
      failed,
    );
    assert.equal(save.mock.callCount(), 1);
    assert.deepEqual(failed.mock.calls[0].arguments, [
      { notes: ["geometry", "missing exchange"] },
    ]);
  });

  test("replay retains the upstream recording failure even when the answer file is absent", (t) => {
    const directory = mkdtempSync(path.join(import.meta.dirname, "probe-"));
    t.after(() => rmSync(directory, { recursive: true }));
    writeFileSync(
      path.join(directory, "case.record-failure.json"),
      JSON.stringify({ notes: ["missing item"] }),
    );
    assert.throws(
      () => fixtures.readAppRecording(directory, "case"),
      /App recording failed: missing item/,
    );
  });

  test("loading waits for the last visible overlay, including duplicate overlays", async () => {
    const hidden = mock.fn();
    await driver.waitForAppLoading({
      locator: (selector) => {
        assert.match(selector, /:visible$/);
        return { first: () => ({ waitFor: hidden }) };
      },
    });
    assert.deepEqual(hidden.mock.calls[0].arguments, [{ state: "hidden" }]);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const { appReadySelector } = await import("./capture-page.mjs");

  test("protected standalone routes wait for their scheduled success marker", () => {
    const marker = ".ready-marker";
    const entry = {
      kind: "route",
      path: "/page",
      auth: "authenticated",
      protected: { marker },
      steps: [],
    };
    assert.equal(appReadySelector(entry, "#avatar"), marker);
    assert.equal(
      appReadySelector({ ...entry, steps: [{ action: "click" }] }, "#avatar"),
      "#avatar",
    );
    assert.equal(
      appReadySelector({ ...entry, protected: undefined }, "#avatar"),
      "#avatar",
    );
    assert.equal(
      appReadySelector({ ...entry, readySelector: ".initial" }, "#avatar"),
      ".initial",
    );
  });

  test("explicit readiness precedes the authenticated default", () => {
    assert.equal(
      appReadySelector({
        path: "/page",
        kind: "state",
        auth: "authenticated",
        readySelector: "#results",
      }),
      "#results",
    );
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const { createContext, runInContext } = await import("node:vm");
  const page = await import("./capture-page.mjs");
  const fixtures = await import("./fixtures.mjs");
  const { acceptableNotes } = await import("../score/capture-notes.mjs");

  test("capture freezes Date before navigation and preserves native timers", async () => {
    const clock = "2000-01-01T12:00:00.000Z";
    const realm = createContext({
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    });
    const reachedNavigation = new Error("navigation checked");
    const stub = {
      viewportSize() {},
      emulateMedia() {},
      addInitScript(callback, input) {
        realm.input = input;
        runInContext("(" + callback + ")(input)", realm);
      },
      async goto() {
        assert.equal(runInContext("new Date().toISOString()", realm), clock);
        assert.equal(runInContext("Date()", realm), new Date(clock).toString());
        assert.equal(runInContext("Date.now()", realm), Date.parse(clock));
        assert.equal(runInContext("new Date(123).getTime()", realm), 123);
        for (const timer of [
          "setTimeout",
          "clearTimeout",
          "setInterval",
          "clearInterval",
        ])
          assert.equal(realm[timer], globalThis[timer]);
        await runInContext(
          "new Promise(resolve => setTimeout(resolve, 1))",
          realm,
        );
        throw reachedNavigation;
      },
    };
    await assert.rejects(
      page.capturePage(
        stub,
        { path: "/" },
        "http://localhost",
        undefined,
        undefined,
        undefined,
        clock,
      ),
      reachedNavigation,
    );
  });

  test("scrolled witness includes visible content beyond the viewport", () => {
    const view = { innerWidth: 100, innerHeight: 80, scrollX: 20, scrollY: 30 };
    const owner = {
      defaultView: view,
      documentElement: { scrollWidth: 250, scrollHeight: 240 },
    };
    const witness = {
      ownerDocument: owner,
      checkVisibility: () => true,
      childNodes: [],
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({
        left: 60,
        top: 65,
        right: 150,
        bottom: 185,
        width: 90,
        height: 120,
      }),
    };
    const result = page.measureStory({ witness });
    assert.deepEqual(result.documentClip, {
      x: 80,
      y: 95,
      width: 90,
      height: 120,
    });
    assert.deepEqual(result.region, { x: 60, y: 65, width: 90, height: 120 });
    assert.equal(result.cropped, false);
  });

  test("full-content measurement collects clipped scroll containers beyond rounding noise", () => {
    const owner = {
      defaultView: {
        scrollX: 0,
        scrollY: 0,
        innerWidth: 90,
        innerHeight: 80,
        getComputedStyle: () => ({ overflowY: "auto" }),
      },
    };
    const witness = {
      ownerDocument: owner,
      clientHeight: 40,
      scrollHeight: 42,
      classList: [],
      checkVisibility: () => true,
      childNodes: [],
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 80,
        bottom: 40,
        width: 80,
        height: 40,
      }),
    };
    const containers = new Set();
    page.measureStory({ witness, fullContent: true, containers });
    assert(containers.has(witness));
    assert.throws(
      () => page.measureStory({ witness, fullContent: true }),
      /scroll container/,
    );
    witness.scrollHeight = 41;
    assert.equal(
      page.measureStory({ witness, fullContent: true }).cropped,
      false,
    );
  });

  test("only a masked frame document failure qualifies on an identical nonblank pair", async () => {
    const top = { parentFrame: () => null };
    const frame = {
      parentFrame: () => top,
      frameElement: () => ({
        evaluate: (fn, selectors) =>
          fn({ closest: (selector) => selector === ".embed" }, selectors),
        dispose() {},
      }),
    };
    const request = { resourceType: () => "document", frame: () => frame };
    const note = await fixtures.identifyFrameMask(
      { kind: "failed-request", detail: "GET document /preview" },
      request,
      [".embed"],
    );
    assert.equal(acceptableNotes([note], 0, [".embed"], false), true);
    for (const args of [
      [1, [".embed"], false],
      [0, [], false],
      [0, [".embed"], true],
    ])
      assert.equal(acceptableNotes([note], ...args), false);
  });
}
