{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const driver = await import("./capture-page.mjs");
  const { captureStoryPhases } = await import("../shared/evidence.mjs");

  const phase = {
    name: "state before close",
    action: "click",
    target: "button",
    label: "Close",
    dialog: "dialog[open]",
    text: ["Status text"],
    marker: ".marker",
  };

  function setup(t) {
    const root = { innerText: "Status text", querySelectorAll: () => [target] };
    const target = {
      innerText: "Close",
      isConnected: true,
      matches: () => true,
      closest: () => root,
      checkVisibility: () => true,
      getBoundingClientRect: () => ({ width: 25, height: 10 }),
    };
    Object.assign(root, { ...target, ...root });
    const calls = [];
    driver.installPhaseGate(phase);
    t.after(() => {
      delete globalThis.__STORYBOOK_MODULE_TEST__;
      delete globalThis.__vrtCapturePhase;
    });
    globalThis.__STORYBOOK_MODULE_TEST__ = {
      userEvent: {
        click(element) {
          calls.push(element);
          return "clicked";
        },
      },
    };
    return {
      root,
      target,
      calls,
      click: globalThis.__STORYBOOK_MODULE_TEST__.userEvent.click,
    };
  }

  test("holds the matching action through capture, resumes the original call once", async (t) => {
    const { target, calls, click } = setup(t);
    const pending = click(target);
    const gate = globalThis.__vrtCapturePhase;
    assert.deepEqual(calls, []);
    assert.equal(gate.witness(), target.closest());
    gate.release();
    assert.equal(await pending, "clicked");
    assert.deepEqual(calls, [target]);
  });

  test("wrong text or missing marker cannot arm the screenshot", async (t) => {
    const { root, target, click } = setup(t);
    root.innerText = "Loading";
    assert.equal(await click(target), "clicked");
    root.innerText = "Status text";
    root.querySelectorAll = () => [];
    assert.equal(await click(target), "clicked");
    assert.equal(globalThis.__vrtCapturePhase.witness(), null);
  });

  test("rejects disappearing state while the action is held", async (t) => {
    const { root, target, click } = setup(t);
    const pending = click(target);
    root.innerText = "Background";
    assert.equal(globalThis.__vrtCapturePhase.witness(), null);
    globalThis.__vrtCapturePhase.release();
    await pending;
  });

  test("asserted phase cannot fall back to render-only initial", async () => {
    const phases = [];
    await captureStoryPhases(
      { kind: "story", path: "/iframe.html?id=x", captureAt: phase },
      async (_, name) => {
        phases.push(name);
        return { ok: true };
      },
    );
    assert.deepEqual(phases, ["final"]);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const { settledScreenshot } = await import("./capture-page.mjs");

  const region = { x: 0, y: 0, width: 100, height: 80 };
  const element = (localName) => ({
    localName,
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 80 }),
  });

  function pageWithLoader(late = false) {
    const overlay = element("div");
    const logo = { ...element("img"), closest: () => overlay };
    let loading = !late;
    const document = {
      querySelectorAll(selector) {
        if (selector.includes("Loading")) return loading ? [logo] : [];

        return loading ? [overlay] : [];
      },
    };
    const context = { document };
    const evaluate = (fn, arg) =>
      runInNewContext("(" + fn + ")(arg)", Object.assign(context, { arg }));
    return {
      evaluate,
      waitForFunction(fn, arg) {
        loading = true;
        assert.equal(evaluate(fn, arg), false);
        loading = false;
        assert.equal(evaluate(fn, arg), true, "settled content must pass");
      },
    };
  }

  test("a loader first observed by the wait poll is recorded when the shot succeeds", async () => {
    const evidence = {};
    await settledScreenshot(
      pageWithLoader(true),
      "ordinary",
      () => "png",
      region,
      evidence,
    );
    assert.equal(evidence.loaderWaits[0].blockers[0].role, "logo");
  });

  test("a successful loader wait retains the observed transient in sidecar evidence", async () => {
    const evidence = {};
    await settledScreenshot(
      pageWithLoader(),
      "ordinary",
      () => "png",
      region,
      evidence,
    );
    assert.deepEqual(
      Array.from(evidence.loaderWaits[0].blockers, (b) => b.role),
      ["logo", "overlay"],
    );
    assert.deepEqual(structuredClone(evidence.loadersBefore), []);
    assert.deepEqual(structuredClone(evidence.loadersAfter), []);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const { capturePage } = await import("./capture-page.mjs");

  test("flagged story waits for the visible overlay even when its logo has faded", async () => {
    const path = "/iframe.html?id=flagged";
    const url = "http://localhost" + path;
    const geometry = new Error("geometry reached");
    let overlayVisible = true;
    const page = {
      addInitScript() {},
      viewportSize() {},
      emulateMedia() {},
      bringToFront() {},
      setViewportSize() {},
      goto: () => ({ ok: () => true }),
      url: () => url,
      frames: () => [],
      waitForFunction: () => ({ jsonValue: () => "success" }),
      locator(selector) {
        assert.equal(
          selector,
          '.loading-overlay:has(img[alt="Loading"]):visible',
        );
        return {
          first: () => ({
            waitFor({ state }) {
              assert.equal(state, "hidden");
              overlayVisible = false;
            },
          }),
        };
      },
      evaluateHandle() {
        assert.equal(overlayVisible, false, "visible overlay at geometry");
        throw geometry;
      },
    };
    await assert.rejects(
      capturePage(
        page,
        { kind: "story", path, steps: [], waitForLoading: true },
        "http://localhost",
      ),
      geometry,
    );
  });

  for (const kind of ["story", "route", "state"]) {
    test(
      kind +
        " waits for the last loading logo before retaining the viewport image",
      async () => {
        const path =
          kind === "story" ? "/iframe.html?id=story-a--default" : "/example";
        const viewport = { width: 100, height: 80 };
        let visible = true;
        const logo = {
          checkVisibility: () => visible,
          getBoundingClientRect: () => ({
            left: 0,
            top: 0,
            right: 8,
            bottom: 8,
          }),
        };
        const document = {
          querySelectorAll: (selector) =>
            selector.includes("Loading") ? [logo] : [],
        };
        const evaluate = (fn, arg) =>
          runInNewContext("(" + fn + ")(arg)", { document, arg });
        const reached = new Error("viewport captured");
        const page = {
          evaluateHandle: () => ({}),
          addInitScript() {},
          viewportSize: () => viewport,
          emulateMedia() {},
          bringToFront() {},
          setViewportSize() {},
          goto: () => ({ ok: () => true }),
          url: () => "http://localhost" + path,
          frames: () => [],
          evaluate: (fn, arg) =>
            fn.name === "measureStory" ? {} : evaluate(fn, arg),
          waitForFunction(fn, arg) {
            if (fn.name !== "loaderObservation") return { jsonValue: () => "success" };

            assert.deepEqual(arg.region, { x: 0, y: 0, ...viewport });
            assert.equal(evaluate(fn, arg), false);
            visible = false;
            assert.equal(evaluate(fn, arg), true);
          },
          locator(selector) {
            assert.equal(selector, "html");
            return {
              evaluate(fn) {
                if (fn.name === "settleFloatingPlacement") {
                  return fn({ ownerDocument: document });
                }
                assert.equal(fn.name, "shotGeometry");
                assert.equal(visible, false);
                return {};
              },
            };
          },
          screenshot() {
            assert.equal(visible, false);
            throw reached;
          },
        };
        await assert.rejects(
          capturePage(
            page,
            { kind, path, steps: [], retainViewport: true },
            "http://localhost",
            "proof.png",
          ),
          reached,
        );
      },
    );
  }
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const { capturePage, settledScreenshot } = await import("./capture-page.mjs");

  const origin = "http://localhost";
  const region = { x: 0, y: 0, width: 100, height: 60 };
  const box = {
    left: 0,
    top: 0,
    right: 80,
    bottom: 40,
    x: 0,
    y: 0,
    width: 80,
    height: 40,
  };

  test("an overflowing app target does not gate pixels before screenshot geometry exists", async () => {
    const reached = new Error("reached geometry");
    const path = "/test";
    const page = {
      addInitScript() {},
      viewportSize: () => region,
      emulateMedia() {},
      bringToFront() {},
      frames: () => [],
      goto: () => ({ ok: () => true }),
      url: () => origin + path,
      locator: () => ({ boundingBox: () => ({ ...region, width: 130 }) }),
      waitForFunction: (fn, area) =>
        assert.fail("premature wait over width " + area.width),
      evaluateHandle() {
        throw reached;
      },
    };
    await assert.rejects(
      capturePage(
        page,
        { kind: "route", path, content: "main", steps: [] },
        origin,
      ),
      reached,
    );
  });

  test("the finite animation gate retains its last blocking element at timeout", async () => {
    const rect = { x: 2, y: 8, width: 12, height: 20 };
    const target = {
      localName: "section",
      id: "panel",
      getBoundingClientRect: () => rect,
    };
    const document = {
      getAnimations: () => [
        {
          playState: "running",
          effect: { target, getComputedTiming: () => ({ endTime: 120 }) },
        },
      ],
    };
    const context = { document };
    const evaluate = (fn, arg) =>
      runInNewContext("(" + fn + ")(arg)", Object.assign(context, { arg }));
    const page = {
      addInitScript() {},
      viewportSize: () => region,
      emulateMedia() {},
      bringToFront() {},
      frames: () => [],
      goto: () => ({ ok: () => true }),
      url: () => origin + "/test",
      evaluateHandle: () => ({}),
      evaluate,
      waitForFunction(fn, arg) {
        if (!evaluate(fn, arg)) throw Error("animation timeout");
      },
    };
    const evidence = {};
    await assert.rejects(
      capturePage(
        page,
        { kind: "route", path: "/test", fullContent: true, steps: [] },
        origin,
        undefined,
        undefined,
        undefined,
        undefined,
        evidence,
      ),
      /animation timeout/,
    );
    assert.equal(evidence.failedGate, "finite animation");
    assert.deepEqual(structuredClone(evidence.animationsBlocked), [
      { node: "section#panel", rect },
    ]);
  });

  test("a standalone overlay inside the measured rectangle records its node and edges on timeout", async () => {
    const overlay = {
      localName: "div",
      id: "busy",
      checkVisibility: () => true,
      getBoundingClientRect: () => box,
    };
    let mounted = true;
    const document = {
      querySelectorAll: (selector) =>
        selector === ".loading-overlay" && mounted ? [overlay] : [],
    };
    const context = { document };
    const evaluate = (fn, arg) =>
      runInNewContext("(" + fn + ")(arg)", Object.assign(context, { arg }));
    const page = {
      evaluate,
      waitForFunction(fn, arg) {
        if (!evaluate(fn, arg)) {
          mounted = false;
          throw Error("timeout");
        }
      },
    };
    const evidence = {};
    await assert.rejects(
      settledScreenshot(page, undefined, () => "png", region, evidence),
      /timeout/,
    );
    const [blocker] = evidence.loadersBlocked;
    assert.equal(blocker.node, "div#busy");
    assert.deepEqual(
      [blocker.left, blocker.top, blocker.right, blocker.bottom],
      [0, 0, 80, 40],
    );
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { installPhaseGate, stableStoryShot } =
    await import("./capture-page.mjs");

  test("a geometry retry gives the transition time to finish and still compares exact bounds", async () => {
    let elapsed = 0;
    const shot = await stableStoryShot(
      () => ({ before: elapsed >= 200 ? 0 : 0.015625, after: 0 }),
      async (delay) => {
        elapsed += delay;
      },
    );
    assert.deepEqual(shot, { before: 0, after: 0 });
  });

  test("unhover can reach the asserted visible phase after the story hit test and before dismissal", async (t) => {
    const visible = {
      isConnected: true,
      checkVisibility: () => true,
      getBoundingClientRect: () => ({ width: 20, height: 20 }),
    };
    let painted = false;
    const marker = {
      ...visible,
      textContent: "Tooltip text",
      checkVisibility: () => painted,
    };
    let opacity = "0.4";
    globalThis.getComputedStyle = () => ({ opacity });
    t.after(() => {
      delete globalThis.getComputedStyle;
    });
    const dialog = {
      ...visible,
      innerText: "Tooltip text",
      querySelectorAll: () => [marker],
    };
    const target = { ...visible, matches: () => true, closest: () => dialog };
    installPhaseGate({
      action: "unhover",
      target: ".tooltip-target",
      dialog: "dialog[open]",
      text: ["Tooltip text"],
      marker: ".tippy-box",
    });
    t.after(() => {
      delete globalThis.__vrtCapturePhase;
      delete globalThis.__STORYBOOK_MODULE_TEST__;
    });
    let calls = 0;
    globalThis.__STORYBOOK_MODULE_TEST__ = {
      userEvent: { unhover: () => ++calls },
    };
    const pending =
      globalThis.__STORYBOOK_MODULE_TEST__.userEvent.unhover(target);
    assert.equal(calls, 0);
    assert.equal(globalThis.__vrtCapturePhase.witness(), null);
    painted = true;
    assert.equal(globalThis.__vrtCapturePhase.witness(), null);
    opacity = "1";
    assert.equal(globalThis.__vrtCapturePhase.witness(), dialog);
    painted = false;
    assert.equal(globalThis.__vrtCapturePhase.witness(), null);
    globalThis.__vrtCapturePhase.release();
    assert.equal(await pending, 1);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const { performStep } = await import("./capture-page.mjs");

  const step = { action: "openModal", selector: 'a[href="#details"]:visible' };

  test("a failed step names its action and selector and keeps the original message", async () => {
    const page = {
      locator: () => ({
        click: () =>
          Promise.reject(new Error("locator.click: Timeout 30000ms exceeded.")),
      }),
    };
    await assert.rejects(
      performStep(page, step),
      (error) =>
        error.message.includes("openModal") &&
        error.message.includes(step.selector) &&
        error.message.includes("Timeout 30000ms exceeded."),
    );
  });

  test("a passing step returns without wrapping", async () => {
    let clicks = 0;
    const page = {
      locator: () => ({
        click: async () => {
          clicks++;
        },
      }),
    };
    await performStep(page, step);
    assert.equal(clicks, 1);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const driver = await import("./capture-page.mjs");

  function element(visible, width = 30) {
    return {
      checkVisibility: () => visible,
      getBoundingClientRect: () => ({ width, height: 24 }),
      closest: () => null,
    };
  }

  test("closed Dialog uses the first visible match", (t) => {
    const trigger = element(true);
    globalThis.document = {
      querySelectorAll: () => [
        element(false),
        element(true, 0),
        trigger,
        element(true),
      ],
    };
    t.after(() => {
      delete globalThis.document;
    });
    assert.equal(driver.storyWitness({ selector: "button" }), trigger);
  });

  test("clipped story measures visible overflow and clamps to the screenshot viewport", () => {
    const document = {
      defaultView: { innerWidth: 100, innerHeight: 80, scrollX: 0, scrollY: 0 },
    };
    const box = (left, top, right, bottom) => ({
      ownerDocument: document,
      checkVisibility: () => true,
      childNodes: [],
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({
        left,
        top,
        right,
        bottom,
        width: right - left,
        height: bottom - top,
      }),
    });
    const root = box(10.2, 5, 70, 20);
    root.querySelectorAll = () => [box(-4, 4.2, 94.4, 90)];
    const result = driver.measureStory({ witness: root });
    assert.deepEqual(result.region, { x: 0, y: 4, width: 95, height: 76 });
    assert.deepEqual(result.image, [95, 76]);
    assert.equal(result.cropped, true);
    root.querySelectorAll = () => [box(4.1, 3.2, 94.4, 70)];
    assert.equal(driver.measureStory({ witness: root }).cropped, false);
  });

  test("SVG state uses its text while HTML retains rendered text", () => {
    assert.equal(
      driver.storyText({
        namespaceURI: "http://www.w3.org/2000/svg",
        textContent: "Upload",
      }),
      "Upload",
    );
    assert.equal(
      driver.storyText({ textContent: "hidden", innerText: "visible" }),
      "visible",
    );
  });

  test("unstable geometry repeats the capture and persistent movement fails", async () => {
    let index = 0;
    const shot = () => ({ before: index++, after: 2 });
    assert.deepEqual(await driver.stableStoryShot(shot), {
      before: 2,
      after: 2,
    });
    await assert.rejects(
      driver.stableStoryShot(() => ({ before: 1, after: 2 })),
      /geometry changed/i,
    );
  });

  test("capturePage measures, reads state and screenshots the same portal witness", async (t) => {
    let offset = 0;
    const hidden = element(false);
    const panel = Object.assign(element(true), {
      innerText: "Panel",
      childNodes: [],
      classList: ["panel"],
      querySelectorAll: () => [],
      isConnected: true,
      closest: (selector) => selector.includes("dialog") ? panel : null,
      contains: (hit) => hit === panel,
      getBoundingClientRect: () => ({
        left: -2 + offset,
        top: 15 - view.scrollY,
        right: 40 + offset,
        bottom: 82 - view.scrollY,
        width: 42,
        height: 67,
      }),
    });
    const view = {
      innerWidth: 80,
      innerHeight: 40,
      scrollX: 0,
      scrollY: 12,
      HTMLElement: class {},
    };
    const doc = {
      defaultView: view,
      documentElement: { scrollHeight: 105 },
      elementFromPoint: () => panel,
      querySelectorAll: (selector) =>
        selector === "#storybook-root" ? [hidden, panel] : [],
    };
    panel.ownerDocument = doc;
    const globals = {
      document: doc,
      innerWidth: 80,
      innerHeight: 40,
      window: {
        scrollTo: ({ top }) => {
          view.scrollY = top;
        },
      },
      getComputedStyle: (element) =>
        element.transform ? element : new Proxy({}, { get: () => "0px" }),
      requestAnimationFrame: (callback) => callback(),
    };
    for (const [key, value] of Object.entries(globals)) {
      globalThis[key] = value;
      t.after(() => {
        delete globalThis[key];
      });
    }
    const path = "/iframe.html?id=story-a--default";
    const origin = "http://localhost";
    const page = {
      addInitScript() {},
      viewportSize: () => ({ width: 80, height: view.innerHeight }),
      emulateMedia() {},
      goto: () => ({ ok: () => true }),
      waitForFunction: () => ({ jsonValue: () => "success" }),
      url: () => origin + path,
      frames: () => [],
      bringToFront() {},
      setViewportSize({ height }) {
        view.innerHeight = globalThis.innerHeight = height;
      },
      evaluate: (callback, arg) => {
        if (callback === driver.extendCaptureBounds) {
          offset += Math.max(0, -Math.floor(arg[0]));
          return;
        }
        return callback(arg);
      },
      evaluateHandle(callback, arg) {
        if (callback === driver.storyPositionedLayout) return { dispose() {} };
        if (callback === driver.layoutHeights) return Object.assign([], { dispose() {} });

        const value = callback(arg);
        if (value instanceof Set) return { dispose() {} };

        assert.equal(value, panel);
        return { asElement: () => panel };
      },
      locator: () => ({
        evaluate: () => ({}),
        scrollIntoViewIfNeeded: () => {
          throw Error("hidden Storybook root");
        },
      }),
      screenshot({ fullPage, clip }) {
        if (!clip) {
          const native = Buffer.alloc(24);
          native.writeUInt32BE(80, 16);
          native.writeUInt32BE(40, 20);
          return native;
        }
        assert.equal(fullPage, false);
        assert.equal(view.innerHeight, 105);
        assert.deepEqual(clip, { x: 0, y: 15, width: 42, height: 67 });
        const png = Buffer.alloc(33);
        png.writeUInt32BE(42, 16);
        png.writeUInt32BE(67, 20);
        return png;
      },
    };
    panel.scrollIntoViewIfNeeded = () => {};
    panel.boundingBox = () => ({ x: -2, y: 3, width: 42, height: 67 });
    panel.evaluate = (callback, arg) => callback(panel, arg);
    const result = await driver.capturePage(
      page,
      {
        kind: "story",
        path,
        width: 80,
        steps: [],
        masks: [],
        clip: "#storybook-root",
      },
      origin,
    );
    assert.equal(result.state, "Panel");
    assert.deepEqual(result.scopes, ["panel"]);
    assert.deepEqual(result.notes, []);
    assert.deepEqual(result.contentBox, {
      left: 0,
      top: 0,
      width: 42,
      height: 67,
    });
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const capture = await import("./capture-page.mjs");
  const { assertNoInteriorOverlap } = await import("./fixed-overlap.mjs");
  const { sharp } = await import("../score/pixels.mjs");

  test("scheduled story viewport retains three equal paints after a changing frame", async () => {
    const frames = await Promise.all(
      [1, 2, 2, 2].map((red) =>
        sharp(Buffer.from([red, 0, 0, 255]), {
          raw: { width: 1, height: 1, channels: 4 },
        })
          .png()
          .toBuffer(),
      ),
    );
    const expected = frames.at(-1);
    assert.deepEqual(
      await capture.routePaint(
        { kind: "story" },
        () => frames.shift(),
        {},
        true,
      ),
      expected,
    );
    assert.equal(frames.length, 0);
  });

  for (const position of ["fixed", "sticky"]) {
    test(
      "native story " +
        position +
        " requires an underlay and rejects a displaced overlap",
      () => {
        const rect = {
          left: 0,
          top: 100,
          right: 150,
          bottom: 150,
          width: 150,
          height: 50,
        };
        const node = (position) => ({
          position,
          localName: "div",
          childNodes: [],
          contains(other) {
            return this === other;
          },
          checkVisibility: () => true,
          getBoundingClientRect: () => rect,
        });
        const elements = [node(position), node("static")];
        const scope = {
          document: {
            querySelectorAll: () => elements,
            elementsFromPoint: () => elements,
          },
          getComputedStyle: (element) => element,
          innerWidth: 968,
          innerHeight: 900,
        };
        const nativeSticky = runInNewContext(
          "(" + capture.storyPositionedLayout + ")()",
          scope,
        );
        const inspect = () =>
          runInNewContext("(" + assertNoInteriorOverlap + ")(region)", {
            ...scope,
            region: { x: 0, y: 0, width: 968, height: 1200, nativeSticky },
          });
        assert.equal(inspect().length, 1);
        rect.top++;
        rect.bottom++;
        assert.throws(inspect, /Interior overlap/);
      },
    );
  }

  test("Story registry follows the measured root extension", () => {
    let left = 0;
    const node = (position) => ({
      position,
      childNodes: [],
      contains(other) {
        return other === this;
      },
      checkVisibility: () => true,
      getBoundingClientRect: () => ({
        left,
        right: left + 50,
        top: 20,
        bottom: 30,
        width: 50,
        height: 10,
      }),
    });
    const elements = [node("sticky"), node("static")];
    const document = {
      documentElement: { append() {} },
      createElement: () => ({}),
      querySelectorAll: () => elements,
      elementsFromPoint: () => elements,
      __vrtRewrites: {
        set(_, prop, value) {
          if (prop === "translate") left = parseFloat(value);
        },
      },
    };
    const scope = {
      document,
      innerWidth: 100,
      innerHeight: 100,
      scrollX: 0,
      scrollY: 0,
      getComputedStyle: (node) => node,
    };
    const nativeSticky = runInNewContext(
      "(" + capture.storyPositionedLayout + ")()",
      scope,
    );
    runInNewContext(
      "(" + capture.extendCaptureBounds + ")([-2,0,100,200])",
      scope,
    );
    const inspect = () =>
      runInNewContext("(" + assertNoInteriorOverlap + ")(region)", {
        ...scope,
        region: { x: 0, y: 0, width: 102, height: 200, nativeSticky },
      });
    assert.equal(inspect()[0].clip.x, 2);
    left++;
    assert.throws(inspect, /Interior overlap/);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const { http, HttpResponse } = await import("msw");
  const { setupServer } = await import("msw/node");
  const { mswLoader } = await import("msw-storybook-addon/csf3");
  const { installFixtures } = await import("./fixtures.mjs");

  await test("story init script supplies the static Kit payload before bundle evaluation", async () => {
    const { installStoryPayload } = await import("./capture-page.mjs");
    const realm = {};
    const payload = await installStoryPayload({
      addInitScript(callback, input) {
        runInNewContext(
          "(" + callback + ")(input)",
          Object.assign(realm, { input }),
        );
      },
    });
    assert.deepEqual(payload, { base: "" });
    assert.equal(
      runInNewContext("JSON.stringify(__SVELTEKIT_PAYLOAD__)", realm),
      JSON.stringify(payload),
    );
  });

  const escaped = /escaped MSW/;
  const items = /GET \/api\/items/;
  const frame = /GET \/assets\/frame.html/;
  const activationCount = /one MSW/;
  const origin = "http://localhost";
  const worker = { scriptURL: origin + "/mockServiceWorker.js" };

  async function story(
    mayForward = () => false,
    workerResponse = { status: 200, mime: "text/javascript" },
    options = {},
    recorded,
  ) {
    let handle;
    let listen;
    const sandbox = {
      setTimeout,
      Response,
      crypto,
      URL,
      location: new URL(origin + "/iframe.html?id=pilot"),
      navigator: {
        serviceWorker: {
          controller: worker,
          addEventListener: (_, callback) => {
            listen = callback;
          },
        },
      },
    };
    sandbox.top = sandbox;
    const evaluate = (callback, input) =>
      runInNewContext("(" + callback.toString() + ")(input)", {
        ...sandbox,
        globalThis: sandbox,
        input,
      });
    const context = {
      exposeBinding(name, callback) {
        sandbox[name] = async (...args) => callback({}, ...args);
      },
      request: {
        get: async (url, options) => {
          assert.equal(url, worker.scriptURL);
          assert.equal(options.maxRedirects, 0);
          return {
            ok: () => workerResponse.status === 200,
            status: () => workerResponse.status,
            headers: () => ({ "content-type": workerResponse.mime }),
            dispose() {},
          };
        },
      },
      addInitScript: evaluate,
      routeWebSocket() {},
      route: (_, callback) => {
        handle = callback;
      },
    };
    const verify = await installFixtures(
      context,
      origin,
      ["/api/"],
      ["/assets/"],
      mayForward,
      recorded === undefined,
      recorded ?? {},
      "/iframe.html?id=pilot",
      true,
      options,
    );
    const message = (type, payload, ports) =>
      listen?.({ source: worker, data: { type, payload }, ports });
    const activation = () => message("MOCKING_ENABLED", {});
    const exchange = async (
      pathname,
      mocked,
      status = 200,
      statusText = "",
      mode = "cors",
      body = null,
    ) => {
      const request = {
        id: pathname,
        method: "GET",
        url: origin + pathname,
        mode,
      };
      message("REQUEST", request);
      await message("RESPONSE", {
        request,
        isMockedResponse: mocked,
        response: { status, statusText, body },
      });
    };
    const route = async (pathname, type) => {
      let result;
      await handle({
        request: () => ({
          method: () => "GET",
          url: () => origin + pathname,
          resourceType: () => type,
          postDataBuffer: () => null,
        }),
        abort: () => {
          result = "abort";
        },
        fetch: (options) => context.request.get(options.url, options),
        fulfill: ({ response }) => {
          result = response.status();
        },
      });
      return result;
    };
    return {
      activation,
      exchange,
      message,
      route,
      verify: async () => verify({ evaluate }),
    };
  }

  await test("guarded mock replies wait for the configured delay", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const delay of [undefined, 75]) {
      const probe = await story(undefined, undefined, { replyDelayMs: delay });
      const sent = [];
      const transfer = [new ArrayBuffer(1)];
      const send = (path, type) => {
        const port = {
          postMessage(message, list) {
            assert.equal(this, port);
            assert.equal(list, transfer);
            sent.push(message.path);
          },
        };
        probe.message(
          "REQUEST",
          { id: path, method: "GET", url: origin + path },
          [port],
        );
        port.postMessage({ type, path }, transfer);
      };
      send("/asset", "MOCK_RESPONSE");
      send("/api/pass", "PASSTHROUGH");
      send("/api/one", "MOCK_RESPONSE");
      send("/api/two", "MOCK_RESPONSE");
      if (delay) {
        t.mock.timers.tick(delay - 1);
        assert.deepEqual(sent, ["/asset", "/api/pass"]);
        t.mock.timers.tick(1);
      }
      assert.deepEqual(sent, ["/asset", "/api/pass", "/api/one", "/api/two"]);
    }
    const answer = {
      label: "GET /api/one",
      request: "",
      status: 204,
      body: null,
    };
    const replay = await story(
      undefined,
      undefined,
      { fixtureSource: "candidate", replyDelayMs: 75 },
      { exchanges: [answer] },
    );
    let sent;
    const port = {
      postMessage(message) {
        sent = message;
      },
    };
    replay.message(
      "REQUEST",
      { id: "one", method: "GET", url: origin + "/api/one" },
      [port],
    );
    port.postMessage({ type: "MOCK_RESPONSE" });
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(74);
    assert.equal(sent, undefined);
    t.mock.timers.tick(1);
    assert.equal(sent?.data.status, 204);
  });

  await test("baseline and story overrides retain ownership of API responses", async () => {
    const baseline = http.get("/api/baseline", () => HttpResponse.json([]));
    const override = http.get(
      "/api/override",
      () => new HttpResponse(null, { status: 500 }),
    );
    const worker = setupServer(baseline);
    const load = mswLoader(() => worker);
    const context = { parameters: { msw: [override] } };
    await load(context);
    assert.deepEqual(context.msw.listHandlers(), [override, baseline]);
    await load({ parameters: {} });
    assert.deepEqual(worker.listHandlers(), [baseline]);
    context.msw.use(override);
    assert.deepEqual(worker.listHandlers(), [override, baseline]);
    const probe = await story(null);
    probe.activation();
    probe.exchange("/api/baseline", true);
    probe.exchange("/api/override", true, 500, "Expected fixture failure");
    await probe.verify();
    assert.equal(await probe.route("/api/override", "fetch"), "abort");
    await assert.rejects(probe.verify, escaped);
  });

  await test("successful MSW replies pin the consumed bytes", async () => {
    const hashes = [];
    for (const body of ["[]", "[1]", "[]"]) {
      const probe = await story();
      probe.activation();
      await probe.exchange(
        "/api/items",
        true,
        200,
        "OK",
        "cors",
        new Response(body).body,
      );
      hashes.push(await probe.verify());
    }
    assert.notEqual(hashes[0], hashes[1]);
    assert.equal(hashes[0], hashes[2]);
  });

  await test("a caught MSW-generated 500 fails the case", async () => {
    const probe = await story();
    probe.activation();
    probe.exchange("/api/items", true, 500, "Request Handler Error");
    await assert.rejects(probe.verify, items);
  });

  await test("API prefixes guard common asset extensions", async () => {
    for (const suffix of ["json", "txt", "csv", "xml", "md", "pdf"]) {
      const probe = await story();
      probe.activation();
      probe.exchange("/assets/icon.json", false);
      await probe.verify();
      probe.exchange("/api/items." + suffix, false);
      await assert.rejects(
        probe.verify,
        new RegExp("GET /api/items\\." + suffix),
      );
    }
  });

  await test("same-origin iframe navigation requires a handler even under an asset prefix", async () => {
    const probe = await story();
    probe.activation();
    probe.exchange("/assets/frame.html", true, 200, "OK", "navigate");
    await probe.verify();
    probe.exchange("/assets/frame.html", false, 200, "OK", "navigate");
    await assert.rejects(probe.verify, frame);
    assert.equal(await probe.route("/assets/frame.html", "document"), "abort");
  });

  await test("story worker script is admitted without a broad asset allowance", async () => {
    const probe = await story();
    assert.equal(
      await probe.route("/mockServiceWorker.js", "script"),
      200,
    );
    for (const response of [
      { status: 404, mime: "text/javascript" },
      { status: 200, mime: "text/html" },
    ]) {
      await assert.rejects(story(null, response), {
        message:
          "Expected JavaScript at /mockServiceWorker.js, received " +
          response.status +
          " " +
          response.mime,
      });
    }
  });

  await test("a story needs exactly one worker activation", async () => {
    const probe = await story();
    await assert.rejects(probe.verify, activationCount);
    probe.activation();
    await probe.verify();
    probe.activation();
    await assert.rejects(probe.verify, activationCount);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const capture = await import("./capture-page.mjs");
  const { sharp } = await import("../score/pixels.mjs");

  function layout() {
    const changes = new Map();
    const extent = {};
    const root = {
      append(node) {
        assert.equal(node, extent);
      },
    };
    const document = {
      documentElement: root,
      createElement: () => extent,
      __vrtRewrites: {
        set(node, property, value) {
          if (!changes.has(node)) changes.set(node, {});

          changes.get(node)[property] = value;
        },
      },
    };
    const fit = (bounds) =>
      runInNewContext("(" + capture.extendCaptureBounds + ")(bounds)", {
        document,
        bounds,
        scrollX: 0,
        scrollY: 0,
      });
    return { fit, changes, root, extent };
  }

  test("negative navigation overflow moves into the app capture exactly once", () => {
    const { fit, changes, root, extent } = layout();
    fit([0, -7, 1920, 900]);
    fit([0, 0, 1920, 907]);
    assert.equal(changes.get(root).translate, "0px 7px");
    assert.equal(changes.get(extent).top, "899px");
  });

  test("the capture extent follows content that grows after viewport fitting", () => {
    const { fit, changes, extent } = layout();
    fit([0, 0, 1920, 2000]);
    fit([0, 0, 1920, 2400.75]);
    assert.equal(changes.get(extent).top, "2400px");
  });

  test("moving overlay frames are discarded until three full paints agree", async () => {
    const frames = ["a", "b", "c", "c", "c"];
    const result = await capture.stableOverlayPaint(
      async () => Buffer.from(frames.shift()),
      async () => {},
    );
    assert.equal(String(result), "c");
    assert.equal(frames.length, 0);
  });

  test("map settling counts identical decoded paints across PNG encodings", async () => {
    const raw = Buffer.alloc(32 * 24 * 4, 200);
    const png = (level) =>
      sharp(raw, { raw: { width: 32, height: 24, channels: 4 } })
        .png({ compressionLevel: level })
        .toBuffer();
    const frames = await Promise.all([png(0), png(9)]);
    assert(!frames[0].equals(frames[1]));
    let attempts = 0;
    await capture.stableMapPaint(
      async () => frames[attempts++ % 2],
      async () => {},
    );
    assert.equal(attempts, 3);
  });

  test("a partially entered notice cannot supply a stable overlay witness", () => {
    let left = -300;
    const node = {
      getBoundingClientRect: () => ({
        left,
        right: left + 500,
        top: 100,
        bottom: 140,
        width: 500,
        height: 40,
      }),
    };
    const ready = () =>
      runInNewContext("(" + capture.noticeInViewport + ")(node)", {
        node,
        innerWidth: 968,
        innerHeight: 900,
      });
    assert.equal(ready(), false);
    left = 30;
    assert.equal(ready(), true);
  });

  test("continuously changing map paint retains its changed rectangle and fails", async () => {
    const frame = async (color) => {
      const raw = Buffer.alloc(4 * 3 * 4, 255);
      raw[(4 + 2) * 4] = color;
      return sharp(raw, { raw: { width: 4, height: 3, channels: 4 } })
        .png()
        .toBuffer();
    };
    const frames = await Promise.all([frame(0), frame(200)]);
    const evidence = {};
    let attempts = 0;
    await assert.rejects(
      capture.stableMapPaint(
        async () => frames[attempts++ % 2],
        async () => {},
        evidence,
      ),
      /Map paint did not settle/,
    );
    assert.deepEqual(evidence.mapPaint, {
      attempts: 30,
      differing: 1,
      rect: { x: 2, y: 1, width: 1, height: 1 },
    });
    attempts = 0;
    const finalPair = {};
    await assert.rejects(
      capture.stableMapPaint(
        async () => frames[Math.min(attempts++, 28) % 2],
        async () => {},
        finalPair,
      ),
      /Map paint did not settle/,
    );
    assert.deepEqual(finalPair.mapPaint, evidence.mapPaint);
  });

  test("a map timeout hit-tests a changed pixel even when the rectangle corner is unchanged", async () => {
    const frames = await Promise.all(
      [0, 200].map((color) => {
        const raw = Buffer.alloc(3 * 3 * 4, 255);
        raw[2 * 4] = color;
        raw[6 * 4] = color;
        return sharp(raw, { raw: { width: 3, height: 3, channels: 4 } })
          .png()
          .toBuffer();
      }),
    );
    const evidence = {};
    let attempts = 0;
    const points = [];
    await assert.rejects(
      capture.stableMapPaint(
        () => frames[Math.min(attempts++, 28) % 2],
        () => {},
        evidence,
        async (point) => {
          points.push(point);
          return "html > body > canvas";
        },
      ),
      /Map paint did not settle/,
    );
    assert.equal(attempts, 30);
    assert.deepEqual(points, [{ x: 2, y: 0 }]);
    assert.deepEqual(evidence.mapPaint.sample, {
      x: 2,
      y: 0,
      hitTarget: "html > body > canvas",
    });
  });

  test("a stalled map hit test still returns the unstable paint failure and its evidence", async (t) => {
    const frames = await Promise.all(
      [0, 200].map((value) =>
        sharp(Buffer.from([value, 0, 0, 255]), {
          raw: { width: 1, height: 1, channels: 4 },
        })
          .png()
          .toBuffer(),
      ),
    );
    const watchdog = Promise.withResolvers();
    const timer = setTimeout(
      () => watchdog.reject(new Error("Map diagnostic stalled")),
      2000,
    );
    const entered = Promise.withResolvers();
    const evidence = {};
    let attempts = 0;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const result = capture.stableMapPaint(
        () => frames[attempts++ % 2],
        () => {},
        evidence,
        () => {
          entered.resolve();
          return new Promise(() => {});
        },
      );
      const checked = assert.rejects(
        Promise.race([result, watchdog.promise]),
        /Map paint did not settle/,
      );
      await Promise.race([entered.promise, checked]);
      t.mock.timers.tick(1000);
      await checked;
      assert.equal(attempts, 30);
      assert.deepEqual(evidence.mapPaint, {
        attempts: 30,
        differing: 1,
        rect: { x: 0, y: 0, width: 1, height: 1 },
        sample: { x: 0, y: 0, hitTarget: null },
      });
    } finally {
      t.mock.timers.reset();
      clearTimeout(timer);
    }
  });

  test("a renderer evaluation that never resolves cannot stall the capture phase", async (t) => {
    const watchdog = Promise.withResolvers();
    const timer = setTimeout(
      () => watchdog.reject(new Error("Capture phase stalled")),
      200,
    );
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const page = { addInitScript: () => new Promise(() => {}) };
      const result = capture.capturePage(
        page,
        {},
        "http://localhost",
        "",
        undefined,
      );
      const checked = assert.rejects(
        Promise.race([result, watchdog.promise]),
        /Capture phase timed out after 120000ms/,
      );
      t.mock.timers.tick(120000);
      await checked;
    } finally {
      t.mock.timers.reset();
      clearTimeout(timer);
    }
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const capture = await import("./capture-page.mjs");

  test("pendingStoryRequests names the MSW requests still in flight", (t) => {
    t.after(() => {
      delete globalThis.__vrtStoryWorker;
    });
    assert.deepEqual(capture.pendingStoryRequests(), {
      worker: false,
      pending: [],
    });
    globalThis.__vrtStoryWorker = {
      pending: new Map([
        ["a", { label: "GET /api/items" }],
        ["b", { label: "POST /api/items/assign" }],
      ]),
    };
    assert.deepEqual(capture.pendingStoryRequests(), {
      worker: true,
      pending: ["GET /api/items", "POST /api/items/assign"],
    });
  });
}
