{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const { measureStory } = await import("./capture-page.mjs");
  const { isContentCropped } = await import("../score/pixels.mjs");

  function measure(box, pageSize, id) {
    const witness = {
      id,
      ownerDocument: {
        defaultView: {
          innerWidth: pageSize.width,
          innerHeight: pageSize.height,
          scrollX: 0,
          scrollY: 0,
        },
      },
      checkVisibility: () => true,
      querySelectorAll: () => [],
      childNodes: [],
      getBoundingClientRect: () => ({
        ...box,
        right: box.left + box.width,
        bottom: box.top + box.height,
      }),
    };
    return measureStory({ witness });
  }

  const box = { left: 0, top: 0, width: 960, height: 600.25 };
  const png = { width: 960, height: 600 };

  test("full-story crops keep fractional root movement visible across an integer boundary", () => {
    const page = { width: 968, height: 900 };
    for (const [origin, farEdge] of [
      [10.75, 111],
      [11.25, 112],
    ]) {
      const target = { left: origin, top: origin, width: 100, height: 100 };
      assert.deepEqual(measure(target, page, "storybook-root").documentClip, {
        x: Math.floor(origin),
        y: Math.floor(origin),
        width: farEdge - Math.floor(origin),
        height: farEdge - Math.floor(origin),
      });
      const element = measure(target, page);
      assert.equal(element.documentClip.x, Math.floor(origin));
      assert.deepEqual(element.unroundedDocumentOrigin, {
        x: origin,
        y: origin,
      });
      assert.deepEqual(
        measure(target, page, "storybook-root").unroundedDocumentOrigin,
        {
          x: origin,
          y: origin,
        },
      );
    }
  });

  test("600.25 px story uses row 601 when it fits the page", () => {
    const result = measure(box, { ...png, height: 601 });
    assert.equal(result.documentClip.height, 601);
    assert.equal(result.cropped, false);
  });

  test("600.25 px story fits a page capped at 600 px", () => {
    const result = measure(box, png);
    assert.equal(result.documentClip.height, 600);
    assert.equal(result.cropped, false);
  });

  test("600.25 px target scores as uncropped in a 600 px PNG", () => {
    assert.equal(isContentCropped(box, png), false);
  });

  test("112.9 px right overflow remains cropped at capture and score time", () => {
    const target = { ...box, width: png.width + 112.9, height: png.height };
    assert.equal(measure(target, png).cropped, true);
    assert.equal(isContentCropped(target, png), true);
  });

  test("one whole pixel beyond the bottom edge remains cropped", () => {
    const target = { ...box, height: png.height + 1 };
    assert.equal(measure(target, png).cropped, true);
    assert.equal(isContentCropped(target, png), true);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const { recordScreenshot, settleFloatingPlacement } =
    await import("./capture-page.mjs");

  // Inclusive text-interior bounds, used as moving box fixtures.
  const first = { x: 700, y: 500, width: 300, height: 40 };
  const second = { x: 680, y: 600, width: 340, height: 40 };

  function capture(moving, timeout = 3000) {
    let frame = 0;
    let exposures = 0;
    const updates = [0, 0];
    const roots = [first, second].map((rect, index) => {
      const reference = { getBoundingClientRect: () => rect };
      const box = {
        getBoundingClientRect() {
          const shifted = moving(frame, index);
          return {
            ...rect,
            x: rect.x + (shifted && !index ? 1 : 0),
            y: rect.y - Number(shifted),
          };
        },
      };
      return {
        _tippy: {
          state: { isShown: true },
          reference,
          popperInstance: {
            async update() {
              updates[index]++;
            },
          },
        },
        querySelector: () => box,
        getBoundingClientRect: box.getBoundingClientRect,
      };
    });
    const view = {
      requestAnimationFrame(fn) {
        return setImmediate(() => {
          frame++;
          fn();
        });
      },
      cancelAnimationFrame: clearImmediate,
      setTimeout: (fn) => setTimeout(fn, timeout),
      clearTimeout,
    };
    const document = {
      defaultView: view,
      fonts: { ready: Promise.resolve() },
      querySelectorAll: (selector) =>
        selector.includes("[data-tippy-root]") ? roots : [],
    };
    const element = { ownerDocument: document };
    const target = {
      evaluate(fn, arg) {
        if (fn.name === "shotGeometry") return { window: { scrollX: 0, scrollY: 0 } };

        return runInNewContext("(" + fn + ")(element, arg)", {
          element,
          arg,
          document,
        });
      },
    };
    const shooter = {
      screenshot() {
        exposures++;
        return { frame, updates };
      },
    };
    return {
      shot: () => recordScreenshot(shooter, target, {}, {}, "viewport"),
      exposures: () => exposures,
    };
  }

  test("each exposure refreshes both placements and waits for the last one-pixel movement", async () => {
    const fixture = capture((frame, index) => frame >= index + 2);
    const first = await fixture.shot();
    assert.equal(first.frame, 4);
    assert(first.updates.every((count) => count > 0));
    const previous = [...first.updates];
    const second = await fixture.shot();
    assert.equal(second.frame, 6);
    assert(second.updates.every((count, index) => count > previous[index]));
  });

  test("perpetual one-pixel tooltip motion fails before exposure", async () => {
    const fixture = capture((frame) => Boolean(frame % 2), 100);
    await assert.rejects(fixture.shot(), /floating.*did not settle/i);
    assert.equal(fixture.exposures(), 0);
  });

  test("an open native popover waits for its anchor even when its own rectangle stays fixed", async () => {
    let frame = 0;
    const popover = {
      checkVisibility: () => true,
      getBoundingClientRect: () => second,
    };
    const anchor = {
      popoverTargetElement: popover,
      getAttribute: () => null,
      getBoundingClientRect: () => ({
        ...first,
        x: frame < 2 ? first.x : first.x + 1,
      }),
    };
    const document = {
      querySelectorAll: (selector) =>
        selector.includes(":popover-open") ? [popover] : [anchor],
      defaultView: {
        requestAnimationFrame(fn) {
          return setImmediate(() => {
            frame++;
            fn();
          });
        },
        cancelAnimationFrame: clearImmediate,
        setTimeout,
        clearTimeout,
      },
    };
    await settleFloatingPlacement({ ownerDocument: document });
    assert.equal(frame, 3);
  });

  test("the deadline also bounds an unresolved placement update", async () => {
    let updates = 0;
    const tip = {
      state: { isShown: true },
      popperInstance: {
        update() {
          updates++;
          return new Promise(() => {});
        },
      },
    };
    const document = {
      querySelectorAll: (selector) =>
        selector.includes("[data-tippy-root]")
          ? [{ _tippy: tip, querySelector: () => null }]
          : [],
      defaultView: {
        setTimeout(fn, ms) {
          assert.equal(ms, 3000);
          return setImmediate(fn);
        },
        clearTimeout: clearImmediate,
        cancelAnimationFrame() {},
      },
    };
    await assert.rejects(
      settleFloatingPlacement({ ownerDocument: document }),
      /did not settle within 3000 ms/,
    );
    assert.equal(updates, 1);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");

  // Right edges of a layout that slides left while the root translate settles.
  const sliding = [1400, 1394, 1389, 1386, 1386, 1386, 1386, 1386].map(
    (right) => ({
      documents: [{ bounds: [0, 0, right, 3000] }],
    }),
  );

  const clock = () => {
    let time = 0;
    return { now: () => time, sleep: async (ms) => void (time += ms) };
  };

  test("the layout wait returns only once the bounds stopped moving", async () => {
    const { waitForStableLayout } = await import("./capture-page.mjs");
    let index = 0;
    const result = await waitForStableLayout(
      async () => sliding[Math.min(index++, sliding.length - 1)],
      {
        ...clock(),
        stable: 3,
      },
    );
    assert.equal(result.settled, true);
    assert.deepEqual(result.last.documents[0].bounds, [0, 0, 1386, 3000]);
  });

  test("the layout wait gives up at the limit and says it did not settle", async () => {
    const { waitForStableLayout } = await import("./capture-page.mjs");
    let right = 1200;
    const result = await waitForStableLayout(
      async () => ({ documents: [{ bounds: [0, 0, right++, 3000] }] }),
      {
        ...clock(),
        limit: 500,
        poll: 50,
      },
    );
    assert.equal(result.settled, false);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const { capturePage } = await import("./capture-page.mjs");

  const imageDimensions = /PNG dimensions/;
  const terminalState = /terminal state/i;
  const origin = "http://localhost";
  const width = 320;

  function capture(
    left,
    visible = true,
    kind = "route",
    menu = [],
    dimensions = [width, 100],
  ) {
    class Element {
      classList = [];
      childNodes = [];
      style = {
        setProperty() {},
        getPropertyValue: () => "",
        getPropertyPriority: () => "",
      };
      append(element) {
        element.isConnected = true;
      }
      getBoundingClientRect() {
        return {
          left: this === child ? left : 0,
          right: width,
          top: 0,
          bottom: 40,
          width,
          height: 40,
        };
      }
      checkVisibility() {
        return this !== child || visible;
      }
      closest() {
        return null;
      }
      querySelectorAll() {
        return this === child ? [] : [child];
      }
    }
    const child = new Element();
    const container = Object.assign(new Element(), {
      scrollWidth: kind === "story" ? width : width + 32,
      clientWidth: width,
    });
    const document = {
      createElement: () =>
        Object.assign(new Element(), { ownerDocument: document }),
      defaultView: {
        HTMLElement: Element,
        innerWidth: width,
        innerHeight: 100,
        scrollX: 0,
        scrollY: 0,
        getComputedStyle: () => ({ overflowX: "auto" }),
      },
      documentElement: container,
      querySelectorAll: (selector) =>
        selector === "*" ? [container, child] : [],
    };
    container.scrollHeight = 40;
    container.ownerDocument = child.ownerDocument = document;
    const evaluate = (callback, argument) =>
      runInNewContext("(" + callback.toString() + ")(argument)", {
        document,
        getComputedStyle: document.defaultView.getComputedStyle,
        scrollX: 0,
        scrollY: 0,
        innerWidth: width,
        innerHeight: 100,
        argument: argument?.value ?? argument,
      });
    const page = {
      addInitScript() {},
      viewportSize: () => ({ width, height: 100 }),
      emulateMedia() {},
      goto: () => ({ ok: () => true }),
      url: () => origin + "/",
      bringToFront() {},
      frames: () => [],
      locator: (selector) => ({
        hover() {},
        isVisible: () => selector === ".menu" && menu.shift(),
        innerText: () => "Ready",
        boundingBox: () => ({ x: 0, y: 0, width, height: 40 }),
        evaluate: () => ({ left: 0, right: 0, top: 0, bottom: 0 }),
      }),
      waitForFunction: () => ({ jsonValue: () => "success" }),
      setViewportSize() {},
      evaluate: async (callback, argument) =>
        structuredClone(await evaluate(callback, argument)),
      evaluateHandle(callback) {
        const value = evaluate(callback);
        return {
          value,
          evaluate: (read) => evaluate(read, value),
          dispose() {},
        };
      },
      screenshot({ clip }) {
        const png = Buffer.alloc(33);
        png.writeUInt32BE(
          !clip ? width : kind === "story" ? dimensions[0] : width + 32,
          16,
        );
        png.writeUInt32BE(clip ? dimensions[1] : 100, 20);
        return png;
      },
    };
    const steps =
      kind === "state" ? [{ action: "hover", selector: ".opener" }] : [];
    return capturePage(
      page,
      { kind, path: "/", width, steps, terminal: ".menu", masks: [] },
      origin,
    );
  }

  await test("expanded visible content left of the capture origin records an app bounds note", async () => {
    assert.equal((await capture(-8)).notes[0].kind, "app-bounds");
  });

  await test("story records a visible child beyond the image", async () => {
    assert.equal(
      (await capture(-8, true, "story")).notes[0].kind,
      "story-bounds",
    );
    assert((await capture(0, true, "story")).png);
    await assert.rejects(
      capture(0, true, "story", [], [width, 90]),
      imageDimensions,
    );
  });

  await test("hover must leave the menu visible on both sides of the screenshot", async () => {
    for (const menu of [[false], [true, false]]) {
      await assert.rejects(capture(0, true, "state", menu), terminalState);
    }
    assert((await capture(0, true, "state", [true, true])).png);
  });

  await test("the capture includes content at the origin and ignores hidden left overflow", async () => {
    for (const result of [await capture(0), await capture(-8, false)]) {
      assert.equal(result.png.readUInt32BE(16), width + 32);
      assert.equal(result.contentWidth, width + 32);
    }
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { measureStory } = await import("./capture-page.mjs");

  test("ordinary paint bounds respect an inner scrollport while full-content measurements retain the descendant", () => {
    const rect = (right) => ({
      left: 0,
      top: 0,
      right,
      bottom: 10,
      width: right,
      height: 10,
    });
    const view = {
      innerWidth: 100,
      innerHeight: 100,
      scrollX: 0,
      scrollY: 0,
      getComputedStyle: (node) => node.style,
    };
    const ownerDocument = { defaultView: view };
    const node = (name, right, parentElement) => ({
      localName: name,
      ownerDocument,
      parentElement,
      children: [],
      childNodes: [],
      style: { position: "static", overflowX: "visible", overflowY: "visible" },
      checkVisibility: () => true,
      getBoundingClientRect: () => rect(right),
    });
    const panel = node("section", 90);
    panel.style.overflowX = "auto";
    const cell = node("div", 12000, panel);
    panel.children.push(cell);
    panel.querySelectorAll = () => [cell];
    assert.equal(measureStory({ witness: panel }).cropped, true);
    assert.equal(
      measureStory({ witness: panel, paintedOnly: true }).cropped,
      false,
    );
    panel.style.position = "relative";
    cell.style.position = "absolute";
    cell.offsetParent = panel;
    assert.equal(measureStory({ witness: panel, paintedOnly: true }).cropped, false);
    cell.style.position = "fixed";
    assert.equal(
      measureStory({ witness: panel, paintedOnly: true }).cropped,
      true,
    );
    cell.style.position = "static";
    cell.getBoundingClientRect = () => rect(95);
    assert.equal(measureStory({ witness: panel, paintedOnly: true }).region.width, 90);
    cell.getBoundingClientRect = () => rect(12000);
    panel.style.overflowX = "visible";
    assert.equal(
      measureStory({ witness: panel, paintedOnly: true }).cropped,
      true,
    );
  });

  test("farthest painted edge identifies the owning element and its rectangle", () => {
    const rect = (right) => ({
      left: 0,
      top: 0,
      right,
      bottom: 10,
      width: right,
      height: 10,
    });
    const ownerDocument = {
      defaultView: {
        innerWidth: 100,
        innerHeight: 100,
        scrollX: 0,
        scrollY: 0,
      },
    };
    const witness = {
      localName: "html",
      ownerDocument,
      checkVisibility: () => true,
      getBoundingClientRect: () => rect(101),
      childNodes: [],
    };
    const child = {
      ...witness,
      localName: "div",
      parentElement: witness,
      getBoundingClientRect: () => rect(108),
    };
    witness.children = [child];
    witness.querySelectorAll = () => witness.children;
    const measured = measureStory({ witness });
    assert.deepEqual(measured.documents[0].farthest.right, {
      selector: "html > div:nth-child(1)",
      rect: rect(108),
      excess: 8,
    });
  });

  function measureClippedChild({ left, top = 0, bottom, panelSize }) {
    const ownerDocument = {
      defaultView: {
        innerWidth: 100,
        innerHeight: 100,
        scrollX: 0,
        scrollY: 0,
        getComputedStyle: (element) => element.style,
      },
    };
    const createNode = (left, top) => ({
      localName: "div",
      childNodes: [],
      ownerDocument,
      checkVisibility: () => true,
      style: {
        overflowX: "clip",
        overflowY: "clip",
        overflowClipMargin: "8px",
        position: "static",
      },
      getBoundingClientRect: () => ({
        left,
        right: 80,
        width: 80 - left,
        top,
        bottom,
        height: bottom - top,
      }),
    });
    const panel = { ...createNode(0, 0), ...panelSize };
    const child = createNode(left, top);
    child.parentElement = panel;
    panel.children = [child];
    panel.querySelectorAll = () => [child];
    return measureStory({ witness: panel, paintedOnly: true }).documents[0].bounds;
  }

  test("Clip margin retains six pixels of negative child ink", () => {
    const bounds = measureClippedChild({ left: -6, bottom: 30 });
    assert.equal(bounds[0], -6);
  });

  test("Scaled clip margins retain the child ink in viewport coordinates", () => {
    const bounds = measureClippedChild({
      left: -12,
      top: -20,
      bottom: 60,
      panelSize: { offsetWidth: 40, offsetHeight: 20 },
    });
    assert.deepEqual(bounds.slice(0, 2), [-12, -20]);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const capture = await import("./capture-page.mjs");

  function layout() {
    const changes = new Map();
    const extent = {};
    const root = { append() {} };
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
    return { fit, root, translate: () => changes.get(root)?.translate };
  }

  test("overflow that the root translation cannot move is requested once, not accumulated", () => {
    const { fit, translate } = layout();
    // A modal dialog slid out of the viewport lives in the top layer, which ignores the root translate.
    for (let measure = 0; measure < 3; measure++) fit([-900, -170, 968, 900]);
    assert.equal(translate(), "900px 170px");
  });

  test("a translation that shrank the overflow keeps extending by the remainder", () => {
    const { fit, translate } = layout();
    fit([-10, 0, 968, 900]);
    fit([-4, 0, 968, 900]);
    assert.equal(translate(), "14px 0px");
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { measureStory } = await import("./capture-page.mjs");
  const { isBlankPng, sharp } = await import("../score/pixels.mjs");

  function storyRoot(id) {
    const ownerDocument = {
      defaultView: {
        innerWidth: 1920,
        innerHeight: 900,
        scrollX: 0,
        scrollY: 0,
      },
    };
    const rect = (left, top, right, bottom) => ({
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
    });
    const node = (localName, box) => ({
      localName,
      ownerDocument,
      childNodes: [],
      checkVisibility: () => true,
      getBoundingClientRect: () => box,
    });
    // Centered story: 16px root padding around a 16x16 marker.
    const root = { ...node("div", rect(936, 426, 984, 474)), id };
    const marker = node("span", rect(952, 442, 968, 458));
    root.querySelectorAll = () => [marker];
    return root;
  }

  test("a storybook-root capture starts at the measured target bounds, not the document origin", () => {
    const measured = measureStory({ witness: storyRoot("storybook-root") });
    assert.deepEqual(measured.region, {
      x: 936,
      y: 426,
      width: 48,
      height: 48,
    });
    assert.deepEqual(measured.image, [48, 48]);
  });

  test("storybook-root and any other witness crop identically", () => {
    assert.deepEqual(
      measureStory({ witness: storyRoot("storybook-root") }).region,
      measureStory({ witness: storyRoot("other") }).region,
    );
  });

  test("a tight crop of a small marker is not blank and a truly blank target still is", async () => {
    const solid = (size, marker) =>
      sharp({
        create: { width: size, height: size, channels: 4, background: "#fff" },
      })
        .composite(
          marker
            ? [
                {
                  input: {
                    create: {
                      width: 16,
                      height: 16,
                      channels: 4,
                      background: "#900",
                    },
                  },
                  left: 16,
                  top: 16,
                },
              ]
            : [],
        )
        .png()
        .toBuffer();
    assert.equal(await isBlankPng(await solid(48, true)), false);
    assert.equal(await isBlankPng(await solid(48, false)), true);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const { installRewriteJournal } = await import("./capture-page.mjs");
  const { sharp } = await import("../score/pixels.mjs");
  const { capturePage, expandDocument, ownerPairProblem } =
    await import("./capture-page.mjs");

  test("a settled loader wait is history while the capture witnesses remain comparable", () => {
    const clear = [{ role: "logo", overlaps: false }];
    const evidence = { loadersBefore: clear, loadersAfter: clear };
    const waited = {
      ...evidence,
      loaderWaits: [{ blockers: [{ overlaps: true }] }],
    };
    assert.equal(ownerPairProblem({}, evidence, waited, 0), undefined);
    assert.equal(
      ownerPairProblem({}, evidence, { ...waited, loadersAfter: [] }, 0),
      "Owner witnesses differ",
    );
  });

  test("scrollport expansion fits the textarea client box inside its two borders", () => {
    class Element {}
    const properties = new Map();
    let styleAttribute = null;
    const textarea = Object.assign(new Element(), {
      localName: "textarea",
      getAttribute: () => styleAttribute,
      removeAttribute(name) {
        assert.equal(name, "style");
        styleAttribute = null;
      },
      scrollTop: 1,
      scrollTo({ top }) {
        this.scrollTop = top;
      },
      style: {
        getPropertyValue: (key) => properties.get(key) ?? "",
        getPropertyPriority: () => "",
        setProperty(key, value) {
          if (value) properties.set(key, value);
          else properties.delete(key);
          styleAttribute = Array.from(properties).join(";");
        },
      },
      scrollWidth: 607,
      clientWidth: 607,
      scrollHeight: 129,
      getBoundingClientRect: () => ({ bottom: 131, height: 131 }),
    });
    Object.defineProperty(textarea, "clientHeight", {
      get: () => parseFloat(properties.get("min-height") ?? "129px") - 2,
    });
    const document = {
      documentElement: { scrollHeight: 900 },
      querySelectorAll: () => [textarea],
      defaultView: {
        HTMLElement: Element,
        scrollY: 0,
        getComputedStyle: () => ({
          overflowX: "auto",
          overflowY: "auto",
          boxSizing: "border-box",
          borderTopWidth: "1px",
          borderBottomWidth: "1px",
        }),
      },
    };
    textarea.ownerDocument = document;
    runInNewContext("(" + installRewriteJournal + ")()", { document });
    runInNewContext("(" + expandDocument + ")(new Set())", { document });
    assert.equal(textarea.clientHeight, textarea.scrollHeight);
    textarea.scrollTop = 0;
    document.__vrtRewrites.restore();
    assert.equal(textarea.scrollTop, 1);
    assert.equal(styleAttribute, null);
    assert.deepEqual(Array.from(document.__vrtRewrites.entries), []);
    document.__vrtRewrites.set(textarea, "height", "100px");
    textarea.style.setProperty("color", "red");
    document.__vrtRewrites.restore();
    assert.equal(properties.get("color"), "red");
    assert.ok(styleAttribute);
  });

  function fixture(kind, blockedAt, compact) {
    const width = compact?.viewportWidth ?? 1920;
    let imageWidth = compact?.imageWidth ?? width;
    const origin = "http://localhost";
    const story = kind === "story";
    const path = story
      ? "/iframe.html?id=" + (compact?.storyId ?? "story-a--default")
      : "/route-a";
    const entry = {
      kind,
      width,
      path,
      masks: compact?.masks ?? [],
      steps: [],
      ...(story
        ? { clip: "#storybook-root" }
        : { content: "main", fullContent: !compact?.ordinaryRoute }),
    };
    let viewport = { width, height: 900 };
    let scrollY = compact?.scrollY ?? 0;
    let fixedAnimationSettled = false;
    let guardCalls = 0;
    let retainedHeight;
    class CSSNumericValue {}
    const panel = {
      scrollTop: 0,
      scrollTo({ top }) {
        this.scrollTop = top;
      },
      computedStyleMap: () => ({
        get: (property) =>
          property === "height" ? new CSSNumericValue() : "auto",
      }),
      localName: "section",
      style: {
        getPropertyValue: () =>
          retainedHeight === undefined ? "" : retainedHeight + "px",
        getPropertyPriority: () =>
          retainedHeight === undefined ? "" : "important",
        setProperty(property, value) {
          assert.equal(property, "height");
          retainedHeight = value ? parseFloat(value) : undefined;
        },
      },
    };
    const layout = {
      document: { defaultView: {}, querySelectorAll: () => [panel] },
      CSSNumericValue,
      getComputedStyle: () => ({
        getPropertyValue: () => (retainedHeight ?? viewport.height) + "px",
      }),
    };
    panel.ownerDocument = layout.document;
    runInNewContext("(" + installRewriteJournal + ")()", layout);
    let bodyClipped = false;
    const shots = [];
    const maskOptions = [];
    const viewportMasks = [];
    const native = [];
    let captureBottom = 0;
    const geometry = () => {
      const height = compact?.reflowBottom
        ? Math.max(1410, captureBottom)
        : compact?.feedback
          ? (retainedHeight ?? viewport.height) + 7
          : (compact?.height ?? (viewport.height === 900 ? 1410 : 1420));
      const paintedBottom =
        compact?.reflowBottom && viewport.height > 900 ? 1660 : height;
      const documentClip = {
        x: 0,
        y: compact?.cropY ?? 0,
        width: imageWidth,
        height,
      };
      const region = { ...documentClip, y: documentClip.y - scrollY };
      return {
        documentClip,
        region,
        image: [imageWidth, height],
        documents: [
          {
            bounds: [0, 0, compact?.paintedRight ?? imageWidth, paintedBottom],
            limit: { right: imageWidth, bottom: documentClip.y + height },
            ...(compact?.paintedRight > imageWidth && {
              overflow: {
                right: { edge: compact.paintedRight, limit: imageWidth },
              },
            }),
            ...(paintedBottom > height && {
              overflow: { bottom: { edge: paintedBottom, limit: height } },
            }),
          },
        ],
      };
    };
    const target = {
      boundingBox: () => geometry().region,
      innerText: () => "Content",
      scrollIntoViewIfNeeded() {
        panel.scrollTop = 320;
      },
      evaluate(fn, region) {
        if (fn.name === "rememberClipScroll") {
          return runInNewContext("(" + fn + ")({ parentElement: panel })", {
            ...layout,
            panel,
          });
        }
        if (fn.name === "storyText") return "Content";
        if (region) return { left: 0, top: 0, width, height: region.height };

        return { left: 0, top: 0, right: 0, bottom: 0 };
      },
    };
    const handle = {
      asElement: () => target,
      evaluate: () => bodyClipped,
      dispose() {},
    };
    const frame = {
      evaluate() {},
      locator: (selector) => ({
        selector,
        evaluateAll: () => true,
        and: () => ({ selector, narrowed: true }),
      }),
    };
    const page = {
      addInitScript() {},
      emulateMedia() {},
      bringToFront() {},
      frames: () => (compact?.masks ? [frame] : []),
      goto: () => ({ ok: () => true }),
      url: () => origin + path,
      locator: () => target,
      viewportSize: () => viewport,
      setViewportSize(size) {
        viewport = size;
        bodyClipped = compact?.body;
      },
      waitForFunction(fn, arg) {
        if (
          compact?.enteringNotice &&
          fn.toString().includes("__vrtAnimationBlockers")
        ) {
          class Element {}
          const target = Object.assign(new Element(), { position: "fixed" });
          const effect = {
            target,
            getComputedTiming: () => ({ endTime: 400 }),
          };
          const poll = () =>
            runInNewContext("(" + fn + ")(arg)", {
              arg,
              Element,
              getComputedStyle: (node) => node,
              document: {
                getAnimations: () => [{ playState: "running", effect }],
              },
            });
          assert.equal(poll(), false);
          target.position = "static";
          fixedAnimationSettled = poll();
        }
        return { jsonValue: () => "success" };
      },
      evaluateHandle(fn) {
        if (fn.name === "layoutHeights") {
          return {
            items: runInNewContext("(" + fn + ")()", layout),
            dispose() {},
          };
        }
        return handle;
      },
      evaluate(fn, arg) {
        if (fn.name === "restoreNativeLayout") {
          return runInNewContext("(" + fn + ")()", layout);
        }
        if (fn.name === "expandDocument" && bodyClipped) {
          class Body {}
          const properties = new Map();
          const body = Object.assign(new Body(), {
            localName: "body",
            scrollHeight: 1040,
            clientHeight: 840,
            scrollWidth: 1932,
            clientWidth: 1920,
            getBoundingClientRect: () => ({ bottom: 1040, height: 1040 }),
            style: {
              getPropertyValue: (key) => properties.get(key) ?? "",
              getPropertyPriority: (key) =>
                properties.has(key) ? "important" : "",
              setProperty: (key, value) => properties.set(key, value),
            },
          });
          const document = {
            documentElement: { scrollHeight: 1420 },
            querySelectorAll: () => [body],
            __vrtRewrites: layout.document.__vrtRewrites,
            defaultView: {
              HTMLElement: Body,
              scrollY,
              getComputedStyle: () => ({
                overflowX: "auto",
                overflowY: "scroll",
              }),
            },
          };
          body.ownerDocument = document;
          runInNewContext("(" + fn + ")({ containers: new Set([body]) })", {
            document,
            body,
          });
          bodyClipped = false;
        }
        if (fn.name === "measureStory" && bodyClipped && !arg.containers) {
          throw new Error(
            "Full content is clipped inside a scroll container: body#app",
          );
        }
        if (fn.name === "retainLayoutHeights") {
          runInNewContext("(" + fn + ")(options)", {
            ...layout,
            options: { ...arg, items: arg.items.items },
          });
        }
        if (
          fn.name === "assertNoInteriorOverlap" &&
          compact?.sticky &&
          !arg.nativeSticky
        ) {
          throw new Error("Interior overlap: sticky div over div");
        }
        if (fn.name === "resetCaptureScroll") {
          return runInNewContext("(" + fn + ")()", {
            window: {
              scrollTo({ top }) {
                scrollY = top;
              },
            },
            requestAnimationFrame: (callback) => callback(),
          });
        }
        if (fn.name === "extendCaptureBounds" && compact?.reflowBottom) captureBottom = arg[3];
        if (fn.name === "extendCaptureBounds" && compact?.paintedRight) {
          imageWidth = Math.ceil(arg[2]);
        }
        if (fn.name === "measureStory") return geometry();
        if (fn.name === "loaderObservation" || fn.name === "collectScopes") return [];
        if (fn.name === "storyReady") return true;
        if (fn.name === "assertNoInteriorOverlap" && ++guardCalls === blockedAt) {
          throw new Error("Interior overlay");
        }
        if (fn.name === "assertNoInteriorOverlap" && compact?.underlay) {
          return (
            compact.witnesses ?? [
              {
                selector: ":root > :nth-child(1)",
                clip: { x: 1910, y: 110, width: 20, height: 30 },
              },
            ]
          );
        }
        if (fn.toString().includes("=> innerWidth")) return width;
      },
      async screenshot(options) {
        if (!options.clip) {
          viewportMasks.push(options.mask);
          if (compact?.enteringNotice) assert(fixedAnimationSettled);

          const footerY = compact?.fixed
            ? viewport.height - 1
            : (compact?.height ?? 1420) - 1;
          const headerShadow = scrollY > 0 && !compact?.missingShadow;
          const panelStripe = compact?.feedback && retainedHeight === undefined;
          const bodyWrap = compact?.body && viewport.height === 900;
          const stickyY = compact?.sticky ? 40 : 32;
          native.push({ height: viewport.height, scrollY, footerY });
          if (!story && entry.clip) native.at(-1).panelTop = panel.scrollTop;
          const pixels = Buffer.alloc(width * viewport.height * 3);
          if (compact?.changingPaint && native.length < 3) pixels[0] = native.length;

          for (const y of [
            stickyY,
            footerY,
            panelStripe && 880,
            bodyWrap && 100,
            headerShadow && 50,
          ]) {
            if (Number.isInteger(y) && y >= 0 && y < viewport.height) {
              pixels[3 * width * y] = 255;
            }
          }
          return sharp(pixels, {
            raw: { width, height: viewport.height, channels: 3 },
          })
            .png()
            .toBuffer();
        }
        const { height } = options.clip;
        if (!story && entry.clip) assert.equal(panel.scrollTop, 320);
        if (options.mask) maskOptions.push(options.mask);
        if (compact?.underlay && options.clip.width !== imageWidth) {
          const png = Buffer.alloc(24);
          png.writeUInt32BE(
            options.fullPage && !compact.shortUnderlay
              ? options.clip.width
              : 10,
            16,
          );
          png.writeUInt32BE(height, 20);
          shots.push({
            underlay: true,
            fullPage: options.fullPage,
            style: options.style,
          });
          return png;
        }
        shots.push({
          viewportHeight: viewport.height,
          imageHeight: height,
          fullPage: Boolean(options.fullPage),
        });
        if (compact) shots.at(-1).scrollY = scrollY;

        const png = Buffer.alloc(24);
        if (compact?.imageWidth || compact?.paintedRight) {
          assert.equal(viewport.width, width);
          assert.equal(
            options.clip.width,
            compact.paintedRight ? Math.ceil(compact.paintedRight) : imageWidth,
          );
        }
        png.writeUInt32BE(options.clip.width, 16);
        png.writeUInt32BE(height, 20);
        return png;
      },
    };
    const evidence = {};
    return {
      page,
      entry,
      capture: (waitForIdle) =>
        capturePage(
          page,
          entry,
          origin,
          "capture.png",
          undefined,
          waitForIdle,
          undefined,
          evidence,
        ),
      shots,
      maskOptions,
      viewportMasks,
      native,
      evidence,
      rewrites: layout.document.__vrtRewrites.entries,
    };
  }

  test("a delayed GET after the native screenshot refreshes both app images", async () => {
    const layout = { feedback: true };
    const side = fixture("route", undefined, layout);
    let firstHash;
    await side.capture(() => {
      if (side.native.length) {
        firstHash ??= side.evidence.viewportHash;
        layout.sticky = true;
      }

      return layout.sticky ? 1 : 0;
    });
    const loaded = fixture("route", undefined, layout);
    await loaded.capture();
    assert.deepEqual(side.native.map(({ height }) => height), Array(6).fill(900));
    assert.ok(firstHash);
    assert.notEqual(side.evidence.viewportHash, firstHash);
    assert.equal(side.evidence.viewportHash, loaded.evidence.viewportHash);
    assert.equal(loaded.evidence.viewportResizes.length, 1);
    assert.deepEqual(side.evidence.viewportResizes, loaded.evidence.viewportResizes);
    assert.deepEqual(side.shots.map(({ imageHeight }) => imageHeight), [907, 907]);
  });

  test("a target text change without a request refreshes both app images", async () => {
    const layout = { feedback: true };
    const side = fixture("route", undefined, layout);
    side.page.locator("main").innerText = () => {
      layout.sticky = side.shots.length > 0;
      return layout.sticky ? "Loaded" : "Loading";
    };
    const result = await side.capture();
    assert.equal(result.state, "Loaded");
    const loaded = fixture("route", undefined, layout);
    await loaded.capture();
    assert.equal(side.evidence.viewportHash, loaded.evidence.viewportHash);
  });

  test("a native retry starts before scrolling the app clip into view", async () => {
    const side = fixture("route", undefined, { ordinaryRoute: true, height: 300 });
    side.entry.clip = "main";
    await side.capture(() => Number(side.shots.length > 0));
    assert.deepEqual(side.native.map(({ panelTop }) => panelTop), Array(6).fill(0));
  });

  test("tall replay allows a resize-triggered request before checking final counts", async () => {
    const side = fixture("route", undefined, { ordinaryRoute: true });
    const resize = side.page.setViewportSize;
    let requests = 0;
    let verified = false;
    side.entry.protected = { marker: "#loaded" };
    const locate = side.page.locator;
    side.page.locator = (selector) => selector === "#loaded"
      ? { ...locate(selector), isVisible: () => !requests || verified }
      : locate(selector);
    side.page.setViewportSize = (size) => {
      resize(size);
      if (size.height > 900) requests = 1;
    };
    await side.capture(({ recordedCounts } = {}) => {
      if (recordedCounts) {
        assert.equal(requests, 1, "The lazy request needs viewport expansion");
        verified = true;
      }
      return requests;
    });
    assert.ok(verified);
    assert.deepEqual(side.native.map(({ height }) => height), Array(6).fill(900));
  });

  test("app scope evaluation sends cloneable clip and mask data to the page", async () => {
    const side = fixture("route", undefined, { ordinaryRoute: true });
    const evaluate = side.page.evaluate.bind(side.page);
    let scopeCalls = 0;
    side.page.evaluate = (fn, arg) => {
      if (fn.name === "collectScopes") {
        scopeCalls++;
        assert.deepEqual(structuredClone(arg), {
          clip: side.entry.clip,
          masks: side.entry.masks,
        });
      }
      return evaluate(fn, arg);
    };
    await side.capture();
    assert.equal(scopeCalls, 1);
  });

  for (const width of [968, 1920]) {
    test(`story at ${width} keeps both shots unmasked by default`, async () => {
      const side = fixture("story", undefined, {
        storyId: "story-b--default",
        viewportWidth: width,
        imageWidth: width,
        height: 900,
        masks: [],
      });
      await side.capture();
      assert.ok(side.native.length > 0);
      assert.equal(side.shots.length, 1);
      assert.equal(side.shots[0].imageHeight, 900);
      for (const mask of [...side.viewportMasks, ...side.maskOptions]) {
        assert.deepEqual(mask, []);
      }
      assert.equal(side.maskOptions.length, side.shots.length);
    });
  }

  for (const kind of ["story", "route"]) {
    test(
      kind +
        " masks an embedded frame element so the frame box stays in the screenshot",
      async () => {
        const selector = ".frame-host iframe";
        const side = fixture(kind, undefined, {
          masks: [selector],
          height: 932,
        });
        await side.capture();
        assert.equal(side.maskOptions.length, 1);
        assert.ok(side.viewportMasks.length);
        for (const masks of [...side.viewportMasks, ...side.maskOptions]) {
          assert.deepEqual(
            masks.map((locator) => [locator.selector, Boolean(locator.narrowed)]),
            [[selector, false]],
          );
        }
      },
    );
  }

  for (const [name, layout, height] of [
    [
      "paint extending below the document after resize",
      { reflowBottom: true },
      1660,
    ],
    ["height feedback", { feedback: true }, 907],
    ["horizontal overflow", { imageWidth: 1921 }, 1420],
    ["body overflow after reflow", { body: true }, 1420],
    ["native sticky overlap", { sticky: true }, 1420],
  ]) {
    test("full app capture handles " + name, async () => {
      const { capture, shots } = fixture("route", undefined, layout);
      await capture();
      assert.deepEqual(shots, [
        {
          viewportHeight: height,
          imageHeight: height,
          fullPage: Boolean(layout.imageWidth),
          scrollY: 0,
        },
      ]);
    });
  }

  test("tall story fits viewport height feedback without changing layout width", async () => {
    const { capture, shots } = fixture("story", undefined, { feedback: true });
    await capture();
    assert.deepEqual(shots, [
      { viewportHeight: 907, imageHeight: 907, fullPage: false, scrollY: 0 },
    ]);
  });

  test("ordinary route settles the entering notice before its native comparison", async () => {
    const side = fixture("route", undefined, {
      enteringNotice: true,
      ordinaryRoute: true,
    });
    await side.capture();
    assert.equal(side.shots.length, 1);
  });

  test("native app companion retains three matching paints after a transient", async () => {
    const side = fixture("route", undefined, {
      ordinaryRoute: true,
      changingPaint: true,
    });
    await side.capture();
    assert.equal(side.native.length, 5);
  });

  test("ordinary tall app passes its native chrome to the overlap guard", async () => {
    const side = fixture("route", undefined, {
      sticky: true,
      ordinaryRoute: true,
    });
    await side.capture();
    assert.equal(side.shots.length, 1);
  });

  test("wide captures retain the complete underlay outside the viewport", async () => {
    const side = fixture("route", undefined, {
      imageWidth: 1930,
      underlay: true,
    });
    const result = await side.capture();
    assert.equal(result.shotGeometry.main.stickyUnderlays[0].clip.width, 20);
    assert.equal(side.shots.at(-1).fullPage, true);
  });

  test("a partial underlay image rejects the capture", async () => {
    const side = fixture("route", undefined, {
      imageWidth: 1930,
      underlay: true,
      shortUnderlay: true,
    });
    await assert.rejects(side.capture(), /Incomplete overlap underlay/);
  });

  test("the underlay hides the entire controller without changing its transitioning opacity", async () => {
    const selector =
      ":root" + [2, 1, 3].map((n) => " > :nth-child(" + n + ")").join("");
    const clip = { x: 200, y: 2, width: 968, height: 900 };
    const side = fixture("route", undefined, {
      viewportWidth: 968,
      imageWidth: 1450,
      height: 3000,
      underlay: true,
      witnesses: [{ selector, clip }],
    });
    const result = await side.capture();
    assert.deepEqual(result.shotGeometry.main.stickyUnderlays[0].clip, clip);
    const style = side.shots
      .find((shot) => shot.underlay)
      .style.split(selector)
      .at(-1);
    assert.doesNotMatch(style, /\bopacity\s*:/);
    assert.match(style, /clip-path:\s*inset\(50%\)\s*!important/);
  });

  test("ordinary app routes fit height feedback without expanding nested scrollports", async () => {
    const side = fixture("route", undefined, {
      feedback: true,
      ordinaryRoute: true,
    });
    await side.capture();
    assert.deepEqual(side.shots, [
      { viewportHeight: 907, imageHeight: 907, fullPage: false, scrollY: 0 },
    ]);
    assert.equal(side.native[0].height, 900);
    assert.equal(
      side.rewrites.find((write) => write.property === "height")?.newValue,
      "900px",
    );
  });

  test("tall story captures document overflow at its scheduled layout width", async () => {
    const { capture, shots } = fixture("story", undefined, {
      viewportWidth: 968,
      imageWidth: 984,
      height: 932,
    });
    await capture();
    assert.deepEqual(shots, [
      { viewportHeight: 932, imageHeight: 932, fullPage: true, scrollY: 0 },
    ]);
  });

  for (const kind of ["story", "route"]) {
    test(
      kind +
        " captures paint beyond the root right edge at the scheduled layout width",
      async () => {
        const side = fixture(kind, undefined, {
          viewportWidth: 968,
          paintedRight: 973.8125,
          height: 932,
          ordinaryRoute: true,
        });
        await side.capture();
        assert.deepEqual(side.shots, [
          { viewportHeight: 932, imageHeight: 932, fullPage: true, scrollY: 0 },
        ]);
      },
    );
  }

  test("story includes bottom overflow exposed by a viewport resize", async () => {
    const side = fixture("story", undefined, { reflowBottom: true });
    await side.capture();
    assert.deepEqual(side.shots, [
      { viewportHeight: 1660, imageHeight: 1660, fullPage: false, scrollY: 0 },
    ]);
  });

  for (const kind of ["story", "route"]) {
    test(
      kind +
        " captures page-origin regions at zero scroll and preserves a one-pixel layout difference",
      async () => {
        for (const [scrollY, height] of [
          [1, 829],
          [3, 830],
        ]) {
          const { capture, shots } = fixture(kind, undefined, {
            scrollY,
            height,
          });
          await capture();
          assert.deepEqual(shots, [
            {
              viewportHeight: 900,
              imageHeight: height,
              fullPage: true,
              scrollY: 0,
            },
          ]);
        }
      },
    );

    test(
      kind +
        " lays out a tall capture at the final image height after resize reflow",
      async () => {
        const { capture, shots } = fixture(kind);
        await capture();
        assert.deepEqual(shots, [
          { viewportHeight: 1420, imageHeight: 1420, fullPage: false },
        ]);
      },
    );

    test(
      kind + " rejects interior overlap immediately before or after capture",
      async () => {
        for (const blockedAt of [1, 2]) {
          const { capture, shots } = fixture(kind, blockedAt);
          await assert.rejects(capture, /Interior overlay/);
          assert.equal(shots.length, blockedAt - 1);
        }
      },
    );
  }

  for (const [name, base, candidate] of [
    ["feedback-clamped stripe", { height: 907 }, { feedback: true }],
    [
      "fixed footer and height breakpoint",
      { fixed: true, height: 1420 },
      { height: 1421 },
    ],
    ["resize-induced sticky displacement", { height: 1420 }, { sticky: true }],
    [
      "body scroll and horizontal wrapping",
      { height: 1420 },
      { body: true, imageWidth: 1932, scrollY: 12 },
    ],
    [
      "scrolled header shadow",
      { scrollY: 17 },
      { scrollY: 17, missingShadow: true },
    ],
  ])
    test("retains scheduled pixels before " + name, async () => {
      const sides = [base, candidate].map((layout) =>
        fixture("route", undefined, layout),
      );
      for (const [i, side] of sides.entries()) {
        await side.capture();
        assert.equal(side.native.length, 3);
        assert.equal(side.native[0].height, 900);
        assert.equal(side.native[0].scrollY, [base, candidate][i].scrollY ?? 0);
      }
      assert.notEqual(
        sides[0].evidence.viewportHash,
        sides[1].evidence.viewportHash,
      );
      if (candidate.body) {
        const writes = sides[1].rewrites.filter((write) =>
          write.path.startsWith("body:"),
        );
        assert(
          writes.some(
            (write) =>
              write.property === "overflow-x" && write.newValue === "visible",
          ),
        );
        assert(
          writes.some(
            (write) =>
              write.property === "overflow-y" && write.newValue === "visible",
          ),
        );
        assert.equal(sides[0].rewrites.length, 0);
      }
      if (candidate.feedback) {
        assert.equal(sides[0].rewrites.length, 0);
        assert.deepEqual(structuredClone(sides[1].rewrites), [
          {
            path: "section:nth-child(1)",
            property: "height",
            oldValue: "",
            oldPriority: "",
            newValue: "900px",
            newPriority: "important",
          },
        ]);
      }
    });

  test("short deep crop checks interior overlap across the scheduled bottom edge", async () => {
    for (const height of [200, 900, 901]) {
      const side = fixture("story", 1, { cropY: 1100, height });
      await assert.rejects(side.capture, /Interior overlay/);
      assert.equal(side.native[0].height, 900);
    }
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const { capturePage, recordScreenshot, settledScreenshot } =
    await import("./capture-page.mjs");

  function pageFor(document) {
    const evaluate = (fn, arg) =>
      runInNewContext("(" + fn + ")(arg)", {
        document,
        arg,
        innerWidth: 120,
        innerHeight: 100,
        URL,
      });
    return {
      evaluate,
      waitForFunction: async (fn, arg) =>
        assert(await evaluate(fn, arg), "blocked before screenshot"),
    };
  }

  test("an overflowing app target gates exactly the measured PNG, including pixels outside the target", async () => {
    const viewport = { width: 120, height: 100 };
    const region = { x: 0, y: 0, width: 110, height: 100 };
    const box = { ...region, x: 80, width: 100 };
    let left = 140;
    let measuredLeft = 115;
    const logo = {
      localName: "img",
      id: "spinner",
      checkVisibility: () => true,
      getBoundingClientRect: () => ({
        left,
        top: 20,
        right: left + 8,
        bottom: 30,
      }),
    };
    const page = pageFor({
      getAnimations: () => [],
      querySelectorAll: (selector) =>
        selector.includes("Loading") ? [logo] : [],
    });
    const evaluate = page.evaluate;
    const target = {
      boundingBox: () => box,
      innerText: () => "form",
      evaluate: (fn) =>
        fn.name === "shotGeometry"
          ? { innerHeight: 100 }
          : { left: 0, top: 0, right: 0, bottom: 0 },
    };
    let mainShots = 0;
    let viewportShots = 0;
    Object.assign(page, {
      evaluate(fn, arg) {
        if (fn.name === "measureStory") {
          left = measuredLeft;
          return {
            region,
            documentClip: region,
            image: [region.width, region.height],
            cropped: true,
            documents: [],
          };
        }
        if (fn.name === "collectScopes") return [];
        if (fn.name === "loaderObservation") return evaluate(fn, arg);

        return 120;
      },
      screenshot(options) {
        if (options.clip) {
          assert.deepEqual(options.clip, region);
          mainShots++;
        } else viewportShots++;
        const png = Buffer.alloc(24);
        png.writeUInt32BE(options.clip?.width ?? viewport.width, 16);
        png.writeUInt32BE(100, 20);
        return png;
      },
      addInitScript() {},
      viewportSize: () => viewport,
      emulateMedia() {},
      bringToFront() {},
      frames: () => [],
      goto: () => ({ ok: () => true }),
      url: () => "http://localhost/test",
      locator: () => target,
      evaluateHandle: () => ({ evaluate: () => false, dispose() {} }),
    });
    const entry = {
      path: "/test",
      kind: "route",
      width: 120,
      content: "main",
      steps: [],
      masks: [],
    };
    const evidence = {};
    const run = () =>
      capturePage(
        page,
        entry,
        "http://localhost",
        "capture.png",
        undefined,
        undefined,
        undefined,
        evidence,
      );
    const shot = await run();
    assert.equal(shot.notes[0].kind, "app-bounds");
    assert.equal(shot.shotGeometry.main.innerHeight, 100);
    assert.equal(shot.shotGeometry.main.clipSpace, "document");
    assert.deepEqual(shot.shotGeometry.main.clip, region);
    assert.equal(mainShots, 1);
    assert.equal(viewportShots, 3);
    left = 140;
    measuredLeft = 10;
    await assert.rejects(run, /blocked before screenshot/);
    assert.equal(mainShots, 1);
    assert.equal(viewportShots, 6);
    assert.equal(evidence.loadersBlocked[0].node, "img#spinner");
    assert.deepEqual(evidence.targetRegion, region);
  });

  test("story content can paint a backdrop and inline image throughout capture", async () => {
    const region = { x: 0, y: 0, width: 120, height: 100 };
    const painted = {
      checkVisibility: () => true,
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 120,
        bottom: 100,
      }),
    };
    const page = pageFor({
      querySelectorAll(selector) {
        if (
          selector === ".loading-overlay" ||
          selector === 'img[alt="Loading"]'
        ) {
          return [painted];
        }
        return [];
      },
    });
    assert.equal(
      await settledScreenshot(page, "ordinary", () => "png", region),
      "png",
    );
    await assert.rejects(
      settledScreenshot(page, "ordinary", () => "png", region, {}, true),
      /blocked/,
    );
  });

  test("loading logo blocks any overlap before and after the screenshot", async () => {
    const clip = { x: 20, y: 20, width: 40, height: 40 };
    let left = 60;
    const logo = {
      checkVisibility: () => true,
      getBoundingClientRect: () => ({
        left,
        right: left + 8,
        top: 21,
        bottom: 29,
      }),
    };
    const page = pageFor({
      querySelectorAll: (selector) =>
        selector.includes("Loading") ? [logo] : [],
    });
    const shoot = (callback) =>
      settledScreenshot(page, "ordinary", callback, clip);
    assert.equal(await shoot(() => "png"), "png");
    left = 59.5;
    await assert.rejects(
      shoot(() => assert.fail("unexpected screenshot")),
      /blocked before screenshot/,
    );
    left = 60;
    await assert.rejects(
      shoot(() => {
        left = 59.5;
      }),
      /Loading logo appeared during screenshot/,
    );
    left = 120;
    assert.equal(await settledScreenshot(page, "ordinary", () => "png"), "png");
    left = 119;
    await assert.rejects(
      settledScreenshot(page, "ordinary", () => "png"),
      /blocked before screenshot/,
    );
  });

  test("a standalone loading image inside the story dialog blocks the capture until it clears", async () => {
    const logo = {
      checkVisibility: () => true,
      getBoundingClientRect: () => ({
        left: 400,
        top: 100,
        right: 1500,
        bottom: 800,
      }),
    };
    const page = pageFor({
      querySelectorAll: (selector) =>
        selector === 'img[alt="Loading"]' || selector.includes("dialog[open]")
          ? [logo]
          : [],
    });
    await assert.rejects(
      settledScreenshot(
        page,
        "ordinary",
        () => assert.fail("captured a loading image"),
        {
          x: 0,
          y: 0,
          width: 1920,
          height: 900,
        },
      ),
      /blocked before screenshot/,
    );
  });

  test("a faded off-region logo with a painted backdrop over the target blocks capture", async () => {
    const box = (x) => ({ left: x, right: x + 10, top: 0, bottom: 10 });
    const overlay = {
      checkVisibility: () => true,
      getBoundingClientRect: () => box(0),
    };
    const logo = {
      checkVisibility: () => false,
      getBoundingClientRect: () => box(70),
      closest: () => overlay,
    };
    const page = pageFor({ querySelectorAll: () => [logo] });
    await assert.rejects(
      settledScreenshot(page, "ordinary", () => "png", {
        x: 0,
        y: 0,
        width: 10,
        height: 10,
      }),
      /blocked/,
    );
  });

  test("records fractional document geometry immediately before passing the clip to the screenshot", async () => {
    const clip = { x: 4, y: 9, width: 12, height: 20 };
    const view = {
      scrollX: 2,
      scrollY: 5,
      innerWidth: 968,
      innerHeight: 1210,
      devicePixelRatio: 2,
      visualViewport: {
        width: 960,
        height: 900,
        offsetLeft: 1,
        offsetTop: 2,
        pageLeft: 3,
        pageTop: 7,
        scale: 1,
      },
    };
    const element = {
      ownerDocument: {
        defaultView: view,
        querySelectorAll: () => [],
        scrollingElement: { scrollLeft: 2, scrollTop: 5 },
      },
      getBoundingClientRect: () => ({
        x: 2.25,
        y: 4.75,
        width: 11.5,
        height: 19.5,
      }),
    };
    const calls = [];
    const target = {
      evaluate(fn, shot) {
        calls.push(fn.name);
        return JSON.parse(
          JSON.stringify(
            runInNewContext("(" + fn + ")(element, shot)", { element, shot }),
          ),
        );
      },
    };
    const records = {};
    const page = {
      screenshot(options) {
        calls.push("screenshot");
        assert.equal(options.clip, records.main.clip);
        return "png";
      },
    };
    assert.equal(
      await recordScreenshot(
        page,
        target,
        { fullPage: true, clip },
        records,
        "main",
        {
          x: 4.1,
          y: 9.2,
        },
      ),
      "png",
    );
    assert.deepEqual(calls, [
      "shotGeometry",
      "shotGeometry",
      "settleFloatingPlacement",
      "screenshot",
    ]);
    assert.deepEqual(records.main, {
      window: { scrollX: 2, scrollY: 5 },
      scrollingElement: { scrollLeft: 2, scrollTop: 5 },
      innerWidth: 968,
      innerHeight: 1210,
      visualViewport: view.visualViewport,
      devicePixelRatio: 2,
      targetDocumentRect: { x: 4.25, y: 9.75, width: 11.5, height: 19.5 },
      clip,
      clipSpace: "document",
      unroundedDocumentOrigin: { x: 4.1, y: 9.2 },
    });
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { errorLine } = await import("../shared/redaction.mjs");

  const geometry = (left, owner) => ({
    cropped: true,
    documents: [
      {
        bounds: [0, 0, 1300, 900],
        limit: { left: 0, top: 0, right: 968, bottom: 900 },
        overflow: { right: { tag: "div", edge: 1300, limit: 968 } },
        farthest: {
          right: { rect: { left, right: 1300 }, excess: 332, selector: owner },
        },
      },
    ],
    targetBox: { x: left, y: 285.5, width: 400, height: 500 },
  });

  test("a geometry change reaches the sidecar with both boxes and the element that sticks out", async () => {
    const { assertGeometryUnchanged } = await import("./capture-page.mjs");
    const before = geometry(600.5, "body > div:nth-child(2)");
    const after = geometry(941, "body > div:nth-child(3)");
    let thrown;
    try {
      assertGeometryUnchanged(after, before);
    } catch (error) {
      thrown = error;
    }
    assert(thrown, "different geometry must throw");
    const line = errorLine(thrown.message);
    assert.match(line, /^Content geometry changed during screenshot/);
    assert(!line.includes("\n"), "the sidecar keeps one line");
    assert.match(line, /before=\{.*"x":600\.5.*"bounds":\[0,0,1300,900\]/);
    assert.match(line, /after=\{.*"x":941.*body > div:nth-child\(3\)/);
  });

  test("the message carries the measuring limit, so a clipped extent shows which side moved", async () => {
    const { assertGeometryUnchanged } = await import("./capture-page.mjs");
    const wide = geometry(920, "a");
    const narrow = geometry(920, "a");
    wide.documents[0].limit = { left: 0, top: 0, right: 1400, bottom: 3000 };
    narrow.documents[0].limit = { left: 0, top: 0, right: 968, bottom: 3000 };
    let thrown;
    try {
      assertGeometryUnchanged(narrow, wide);
    } catch (error) {
      thrown = error;
    }
    const line = errorLine(thrown.message);
    assert.match(
      line,
      /before=.*"limit":\{"left":0,"top":0,"right":1400,"bottom":3000\}.*after=/,
    );
    assert.match(
      line,
      /after=.*"limit":\{"left":0,"top":0,"right":968,"bottom":3000\}/,
    );
  });

  test("the message names the ancestors that checkVisibility would skip", async () => {
    const { assertGeometryUnchanged, hiddenChain } =
      await import("./capture-page.mjs");
    const styles = new Map();
    const element = (localName, id, parentElement, style) => {
      const node = { localName, id, classList: [], parentElement };
      styles.set(node, {
        visibility: "visible",
        opacity: "1",
        display: "block",
        contentVisibility: "visible",
        ...style,
      });
      return node;
    };
    const root = element("main", "", null, {});
    const layer = element("div", "details-layer", root, {
      opacity: "0",
    });
    const target = element("form", "", layer, {});
    const hidden = hiddenChain.call(undefined, target, (node) =>
      styles.get(node),
    );
    assert.deepEqual(hidden, [
      {
        node: "div#details-layer",
        opacity: "0",
        visibility: "visible",
        display: "block",
      },
    ]);
    let thrown;
    try {
      assertGeometryUnchanged(geometry(941, "b"), geometry(600.5, "a"), hidden);
    } catch (error) {
      thrown = error;
    }
    assert.match(
      errorLine(thrown.message),
      / hidden=\[\{"node":"div#details-layer","opacity":"0"/,
    );
  });

  test("equal geometry passes", async () => {
    const { assertGeometryUnchanged } = await import("./capture-page.mjs");
    assertGeometryUnchanged(geometry(941, "a"), geometry(941, "a"));
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { readFileSync } = await import("node:fs");
  const { default: path } = await import("node:path");
  const { default: test } = await import("node:test");
  const capture = await import("./capture-page.mjs");
  const { sharp } = await import("../score/pixels.mjs");


  // Two frames that differ in exactly one pixel.
  const pixelAt = (x, y, color) => {
    const raw = Buffer.alloc(300 * 200 * 4, 255);
    raw[(y * 300 + x) * 4] = color;
    return sharp(raw, { raw: { width: 300, height: 200, channels: 4 } })
      .png()
      .toBuffer();
  };

  test("a viewport paint that never settles names the element under the changing pixel", async () => {
    const frames = await Promise.all([
      pixelAt(100, 50, 255),
      pixelAt(100, 50, 0),
    ]);
    const evidence = {};
    const points = [];
    let attempts = 0;
    const entry = {
      kind: "story",
      path: "/iframe.html?viewMode=story&id=story-c--default",
    };
    await assert.rejects(
      capture.routePaint(
        entry,
        () => frames[attempts++ % 2],
        evidence,
        true,
        async (point) => {
          points.push(point);
          return "html > body > div:nth-child(2)";
        },
      ),
      /Viewport paint did not settle/,
    );
    assert.deepEqual(points, [{ x: 100, y: 50 }]);
    assert.deepEqual(evidence.viewportPaint.rect, {
      x: 100,
      y: 50,
      width: 1,
      height: 1,
    });
    assert.deepEqual(evidence.viewportPaint.sample, {
      x: 100,
      y: 50,
      hitTarget: "html > body > div:nth-child(2)",
    });
  });

  test("only configured masks apply in each frame", () => {
    const asked = [];
    const frame = {
      locator: (selector) => (asked.push(selector), { selector }),
    };
    const page = { frames: () => [frame, frame] };
    assert.deepEqual(capture.screenshotMasks(page), []);
    const selector = ".dynamic";
    const masks = capture.screenshotMasks(page, [selector]);
    assert.deepEqual(asked, [selector, selector]);
    assert.deepEqual(masks, [{ selector }, { selector }]);
  });

  test("the native viewport companion uses the scheduled masks", () => {
    const source = readFileSync(
      path.join(import.meta.dirname, "capture-page.mjs"),
      "utf8",
    );
    const block = source.slice(
      source.indexOf("async function retainScheduledViewport"),
    );
    const shot = block.slice(
      0,
      block.indexOf("await settleFiniteAnimations(page)"),
    );
    assert.ok(
      shot
        .replace(/\s+/g, " ")
        .includes(
          "...viewportShotOptions(screenshotPath), mask: screenshotMasks(page, entry.masks)",
        ),
    );
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { default: vm } = await import("node:vm");
  const { capturePage } = await import("./capture-page.mjs");

  async function firstPageDraws(origin, nativeDraw, clock) {
    const scripts = [];
    const realm = vm.createContext({});
    vm.runInContext(`Math.random = () => ${nativeDraw}`, realm);
    const stop = new Error("first page script ran");
    const page = {
      addInitScript(script, arg) {
        scripts.push({ script, arg });
      },
      viewportSize() {
        return { width: 1920, height: 1080 };
      },
      emulateMedia() {},
      goto() {
        for (const { script, arg } of scripts) {
          vm.runInContext(`(${script})(${JSON.stringify(arg)})`, realm);
        }
        throw stop;
      },
    };
    await assert.rejects(
      capturePage(
        page,
        { path: "/" },
        origin,
        undefined,
        undefined,
        undefined,
        clock,
      ),
      (error) => error === stop,
    );
    return Array.from(
      vm.runInContext("Array.from({ length: 16 }, () => Math.random())", realm),
    );
  }

  test("both capture trees start with the same advancing random sequence before page scripts", async () => {
    for (const clock of [undefined, "2000-01-01T00:00:00Z"]) {
      const base = await firstPageDraws("http://base.invalid", 0.147, clock);
      const candidate = await firstPageDraws(
        "http://candidate.invalid",
        0.514,
        clock,
      );
      assert.deepEqual(base, candidate);
      assert.ok(new Set(base).size > 1);
      assert.ok(base.every((value) => value >= 0 && value < 1));
    }
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { createHash } = await import("node:crypto");
  const { stableMapPaint } = await import("./capture-page.mjs");

  const keys = [
    "canvas-a--968--screen",
    "canvas-b--968--screen",
    "canvas-b--1920--screen",
    "canvas-c--1920--screen",
    "canvas-d--1920--screen",
  ];
  const bytesFor = (key, role) =>
    createHash("sha256")
      .update(key + ":" + role)
      .digest();

  for (const key of keys) {
    test(key + " waits past a locally stable alternate paint", async () => {
      const expected = bytesFor(key, "expected");
      const alternate = bytesFor(key, "alternate");
      let samples = 0;
      const result = await stableMapPaint(
        () => (++samples <= 3 ? alternate : expected),
        async () => {},
        undefined,
        undefined,
        (bytes) => bytes.equals(expected),
      );
      assert.equal(result, expected);
    });
  }
}
