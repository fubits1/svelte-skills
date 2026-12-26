{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const { assertNoInteriorOverlap } = await import("./fixed-overlap.mjs");
  const { layoutHeights, nativeStickyLayout, retainLayoutHeights } =
    await import("./capture-page.mjs");
  const { inlineStyleElement } = await import("../shared/style-helpers.mjs");

  const journal = {
    set: (node, property, value) => node.style.setProperty(property, value),
    record: (_node, _property, change) => change(),
  };
  const region = { x: 0, y: 0, width: 1920, height: 1410 };

  function element(
    localName,
    position,
    left,
    top,
    right,
    bottom,
    parentElement,
  ) {
    const rect = {
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
    };
    return {
      localName,
      position,
      parentElement,
      rect,
      pointerEvents: "auto",
      childNodes: [],
      getBoundingClientRect: () => rect,
      checkVisibility: () => true,
      contains(node) {
        for (; node; node = node.parentElement) if (node === this) return true;
        return false;
      },
    };
  }

  function fixture(position = "fixed", top = 850) {
    const body = element("body", "static", 0, 0, 1920, 1410);
    const card = element("article", "relative", 17, 50, 192, 1410, body);
    const bar = element("footer", position, 0, top, 1920, top + 50, body);
    const stack = [bar, card, body];
    const document = {
      querySelectorAll: () => stack,
      createRange: () => ({
        selectNodeContents(node) {
          this.node = node;
        },
        getClientRects() {
          return this.node.rects;
        },
      }),
      elementsFromPoint: (x, y) =>
        stack.filter(
          ({ rect, pointerEvents }) =>
            pointerEvents !== "none" &&
            x >= rect.left &&
            y >= rect.top &&
            x < rect.right &&
            y < rect.bottom,
        ),
    };
    return {
      bar,
      card,
      body,
      stack,
      inspect: (nativeSticky) =>
        runInNewContext("(" + assertNoInteriorOverlap + ")(region)", {
          region: { ...region, nativeSticky },
          document,
          getComputedStyle: (node) => node,
        }),
    };
  }

  for (const position of ["fixed", "sticky"]) {
    test(
      position +
        " bar covering a content card inside the tall image rejects capture",
      () => {
        assert.throws(fixture(position).inspect, /interior overlap/i);
      },
    );
  }

  test("the interior overlap failure names the overlay id, class and height", () => {
    const { bar, inspect } = fixture();
    bar.id = "backdrop";
    bar.className = "overlay-backdrop";
    assert.throws(
      inspect,
      /overlay=#backdrop class="overlay-backdrop" height=50/,
    );
  });

  test("a registered sticky cannot hide a changed cell after reflow", () => {
    const { bar, inspect } = fixture("sticky");
    const registered = new WeakMap([[bar, false]]);
    assert.throws(() => inspect(registered), /Interior overlap/);
    assert.throws(() => inspect(new WeakMap()), /Interior overlap/);
    bar.position = "fixed";
    assert.throws(() => inspect(registered), /Interior overlap/);
  });

  test("native sticky overlap requests an underlay witness and rejects displacement", () => {
    const { bar, inspect } = fixture("sticky");
    const original = new WeakMap([
      [
        bar,
        { sticky: true, pinned: false, x: 0, y: 850, width: 1920, height: 50 },
      ],
    ]);
    const witnesses = inspect(original);
    assert.equal(witnesses.length, 1);
    assert.deepEqual(
      { ...witnesses[0].clip },
      { x: 0, y: 850, width: 1920, height: 50 },
    );
    bar.rect.top++;
    assert.throws(() => inspect(original), /Interior overlap/);
  });

  test("only the journaled capture-origin shift is permitted for a native sticky", () => {
    const { bar, inspect } = fixture("sticky");
    const original = new WeakMap([
      [bar, { sticky: true, x: -1, y: 843, width: 1920, height: 50 }],
    ]);
    original.captureOffset = { x: 1, y: 7 };
    assert.equal(inspect(original).length, 1);
    bar.rect.top++;
    assert.throws(() => inspect(original), /Interior overlap/);
  });

  test("a native fixed control paints once at its original viewport position after resize", () => {
    const { bar, inspect } = fixture();
    let offset = 0;
    let viewportHeight = 900;
    bar.style = {
      setProperty(property, value) {
        assert.equal(property, "bottom");
        offset = parseFloat(value);
      },
    };
    bar.getBoundingClientRect = () => ({
      ...bar.rect,
      y: viewportHeight - offset - 50,
      x: 0,
      top: viewportHeight - offset - 50,
      bottom: viewportHeight - offset,
    });
    const prepare = (original) =>
      runInNewContext("(" + nativeStickyLayout + ")(original)", {
        document: { __vrtRewrites: journal, querySelectorAll: () => [bar] },
        innerWidth: 1920,
        innerHeight: viewportHeight,
        getComputedStyle: () => ({
          position: "fixed",
          bottom: offset + "px",
          top: "auto",
        }),
        original,
      });
    const original = prepare();
    viewportHeight = 1410;
    prepare(original);
    assert.equal(bar.getBoundingClientRect().top, 850);
    assert.doesNotThrow(() => inspect(original));
    assert.throws(() => inspect(new WeakMap()), /Interior overlap/);
  });

  test("a bottom-anchored fixed control keeps its auto top during capture translation", () => {
    const { bar } = fixture();
    let resized = false;
    const changes = [];
    bar.computedStyleMap = () =>
      new Map([
        ["top", { value: "auto" }],
        ["bottom", { value: 10 }],
      ]);
    bar.getBoundingClientRect = () => ({
      ...bar.rect,
      top: resized ? 857 : 853,
      height: 37,
      bottom: resized ? 894 : 890,
    });
    const document = {
      querySelectorAll: () => [bar],
      __vrtRewrites: {
        set(_element, property, value) {
          changes.push([property, value]);
        },
      },
    };
    const prepare = (original) =>
      runInNewContext("(" + nativeStickyLayout + ")(original)", {
        document,
        innerWidth: 1920,
        innerHeight: resized ? 902 : 900,
        getComputedStyle: () => ({
          position: "fixed",
          bottom: "10px",
          top: "855px",
        }),
        original,
      });
    const original = prepare();
    resized = true;
    document.__vrtCaptureOffset = { x: 0, y: 2 };
    prepare(original);
    assert.deepEqual(changes, [["bottom", "12px"]]);
  });

  test("resize-induced sticky displacement returns to flow and native offsets survive", () => {
    for (const nativeOffset of [0, 4.5]) {
      let offset = nativeOffset;
      const element = inlineStyleElement("top: 4.5px;", {
        position: "sticky",
        getBoundingClientRect: () => ({
          x: 0,
          y:
            227 +
            (element.style.getPropertyValue("top") === "auto" ? 0 : offset),
        }),
      });
      const scope = {
        document: { __vrtRewrites: journal, querySelectorAll: () => [element] },
        getComputedStyle: (node) => node,
      };
      const prepare = (original) =>
        runInNewContext("(" + nativeStickyLayout + ")(original)", {
          ...scope,
          original,
        });
      const original = prepare();
      assert.equal(element.style.getPropertyValue("top"), "4.5px");
      assert.equal(element.style.getPropertyValue("bottom"), "");
      offset = nativeOffset || 12;
      prepare(original);
      assert.equal(element.getBoundingClientRect().y, 227 + nativeOffset);
    }
  });

  test("only persistent sticky inset changes are written to the capture journal", () => {
    const { bar } = fixture("sticky");
    let pinned = false;
    Object.assign(bar, inlineStyleElement("bottom: 0px;"));
    bar.getBoundingClientRect = () => ({
      x: 0,
      y: pinned && bar.style.getPropertyValue("top") !== "auto" ? 850 : 900,
      width: 1920,
      height: 50,
    });
    const entries = [];
    const rewrites = {
      set(node, property, value) {
        entries.push([property, value]);
        node.style.setProperty(property, value);
      },
      record(_node, property, change) {
        entries.push([property, "restore"]);
        change();
      },
    };
    const scope = {
      document: { __vrtRewrites: rewrites, querySelectorAll: () => [bar] },
      getComputedStyle: (node) => node,
    };
    const prepare = (original) =>
      runInNewContext("(" + nativeStickyLayout + ")(original)", {
        ...scope,
        original,
      });
    const original = prepare();
    prepare(original);
    prepare(original);
    assert.deepEqual(entries, []);
    assert.equal(bar.style.getPropertyValue("bottom"), "0px");
    assert.equal(bar.style.getPropertyValue("top"), "");

    pinned = true;
    prepare(original);
    assert.deepEqual(entries, [["inset", "auto"]]);
    assert.equal(original.get(bar).moved, true);
  });

  test("a painted pointer-transparent bar still rejects capture", () => {
    const { bar, inspect } = fixture();
    bar.pointerEvents = "none";
    assert.throws(inspect, /interior overlap/i);
  });

  test("Ordinary native fixed overlap requires an underlay", () => {
    const { bar, inspect } = fixture("fixed", 110);
    const registry = runInNewContext("(" + nativeStickyLayout + ")(false)", {
      document: { querySelectorAll: () => [bar] },
      innerWidth: 1920,
      innerHeight: 900,
      getComputedStyle: (node) => node,
    });
    assert.deepEqual(
      { ...inspect(registry)[0].clip },
      { x: 0, y: 110, width: 1920, height: 50 },
    );
  });

  test("ordinary native sticky overlap requires a witness without rewriting its inset", () => {
    const { bar, inspect } = fixture("sticky", 110);
    const registry = runInNewContext("(" + nativeStickyLayout + ")(false)", {
      document: { querySelectorAll: () => [bar] },
      innerWidth: 1920,
      innerHeight: 900,
      getComputedStyle: (node) => node,
    });
    assert.deepEqual(
      { ...inspect(registry)[0].clip },
      { x: 0, y: 110, width: 1920, height: 50 },
    );
    bar.rect.top++;
    assert.throws(() => inspect(registry), /Interior overlap/);
  });

  function verifyFixedHeight(placement) {
    const { bar, inspect } = fixture("fixed", 100);
    let height = 900;
    class CSSNumericValue {}
    bar.computedStyleMap = () =>
      new Map([["min-height", new CSSNumericValue()]]);
    bar.getPropertyValue = (property) =>
      property === "min-height" ? height + "px" : "auto";
    bar.getBoundingClientRect = () => ({
      ...bar.rect,
      height,
      bottom: 100 + height,
    });
    bar.style = {
      setProperty(property, value) {
        assert.equal(property, "min-height");
        height = parseFloat(value);
      },
    };
    const native = new WeakMap([
      [bar, { ...placement, x: 0, y: 100, width: 1920, height }],
    ]);
    const scope = {
      document: { querySelectorAll: () => [bar], __vrtRewrites: journal },
      getComputedStyle: (node) => node,
      CSSNumericValue,
      native,
    };
    const items = runInNewContext("(" + layoutHeights + ")(native)", scope);
    height = 1620;
    runInNewContext("(" + retainLayoutHeights + ")(items)", {
      ...scope,
      items: { items, onlyNativeFixed: true },
    });
    assert.equal(height, 900);
    assert.deepEqual(
      { ...inspect(native)[0].clip },
      { x: 0, y: 100, width: 1920, height: 900 },
    );
  }

  test("a fixed story backdrop keeps its native height when the tall viewport grows", () => {
    verifyFixedHeight({ storyPosition: "fixed" });
  });

  test("a fixed app backdrop keeps its native height when the tall viewport grows", () => {
    verifyFixedHeight({ fixed: true });
  });

  test("ordinary tall capture retains a floating action button at its translated native position", () => {
    for (const width of [968, 1920]) {
      let viewportHeight = 900;
      let bottom = 10;
      const button = element("button", "fixed", 60, 853, 240.5, 890);
      button.getBoundingClientRect = () => ({
        ...button.rect,
        top: viewportHeight - bottom - 37,
        bottom: viewportHeight - bottom,
      });
      button.computedStyleMap = () =>
        new Map([
          ["top", { value: "auto" }],
          ["bottom", { value: bottom }],
        ]);
      button.style = {
        setProperty(property, value) {
          assert.equal(property, "bottom");
          bottom = parseFloat(value);
        },
      };
      const content = element("div", "static", 0, 0, width, 2079);
      const document = {
        querySelectorAll: () => [button, content],
        elementsFromPoint: () => [button, content],
        __vrtRewrites: journal,
      };
      content.computedStyleMap = () => new Map();
      const run = (fn, arg) =>
        runInNewContext("(" + fn + ")(arg)", {
          document,
          arg,
          innerWidth: width,
          innerHeight: viewportHeight,
          CSSNumericValue: class {},
          getComputedStyle: (node) => ({
            position: node.position,
            top: "auto",
            bottom: bottom + "px",
            getPropertyValue: () => "auto",
          }),
        });
      const native = run(nativeStickyLayout, false);
      document.__vrtCaptureOffset = { x: 0, y: 2 };
      for (const height of [2077, 2079]) {
        const items = run(layoutHeights, native);
        viewportHeight = height;
        run(retainLayoutHeights, { items, onlyNativeFixed: true });
      }
      assert.equal(button.getBoundingClientRect().top, 855);
      const region = { x: 0, y: 0, width, height: 2079, nativeSticky: native };
      assert.deepEqual(
        { ...run(assertNoInteriorOverlap, region)[0].clip },
        {
          x: 60,
          y: 855,
          width: 181,
          height: 37,
        },
      );
      bottom++;
      run(retainLayoutHeights, {
        items: run(layoutHeights, native),
        onlyNativeFixed: true,
      });
      assert.throws(
        () => run(assertNoInteriorOverlap, region),
        /Interior overlap/,
      );
    }
  });

  test("a fixed panel stretched by two insets retains its native coverage after resize", () => {
    const { bar, inspect } = fixture("fixed", 61);
    let viewportHeight = 900;
    let inset = 0;
    class CSSNumericValue {}
    bar.computedStyleMap = () => new Map([["height", { value: "auto" }]]);
    bar.getPropertyValue = () => "auto";
    bar.getBoundingClientRect = () => ({
      ...bar.rect,
      bottom: viewportHeight - inset,
      height: viewportHeight - inset - 61,
    });
    bar.style = {
      setProperty(property, value) {
        assert.equal(property, "bottom");
        inset = parseFloat(value);
      },
    };
    const native = new WeakMap([
      [bar, { fixed: true, x: 0, y: 61, width: 1920, height: 839 }],
    ]);
    const scope = {
      document: { querySelectorAll: () => [bar], __vrtRewrites: journal },
      getComputedStyle: () =>
        Object.assign(bar, { top: "61px", bottom: inset + "px" }),
      CSSNumericValue,
      native,
    };
    const items = runInNewContext("(" + layoutHeights + ")(native)", scope);
    viewportHeight = 1003;
    runInNewContext("(" + retainLayoutHeights + ")(options)", {
      ...scope,
      options: { items, onlyNativeFixed: true },
    });
    assert.equal(bar.getBoundingClientRect().height, 839);
    assert.deepEqual(
      { ...inspect(native)[0].clip },
      { x: 0, y: 61, width: 1920, height: 839 },
    );
  });

  function verifyResizes(heights, stretchFirst) {
    const { bar, inspect } = fixture("fixed", 0);
    let viewportHeight = 900;
    const insets = { top: 0, bottom: 0 };
    class CSSNumericValue {}
    const rect = () => ({
      ...bar.rect,
      top: insets.top,
      bottom: viewportHeight - insets.bottom,
      height: viewportHeight - insets.top - insets.bottom,
    });
    bar.getBoundingClientRect = rect;
    bar.computedStyleMap = () =>
      new Map([
        ["height", { value: "auto" }],
        ["top", { value: insets.top }],
        ["bottom", { value: insets.bottom }],
      ]);
    bar.getPropertyValue = () => "auto";
    bar.style = {
      setProperty(property, value) {
        insets[property] = parseFloat(value);
      },
    };
    const document = {
      querySelectorAll: () => [bar],
      __vrtRewrites: journal,
      __vrtCaptureOffset: undefined,
    };
    const run = (fn, arg) =>
      runInNewContext("(" + fn + ")(arg)", {
        document,
        arg,
        innerWidth: 1920,
        get innerHeight() {
          return viewportHeight;
        },
        CSSNumericValue,
        getComputedStyle: () =>
          Object.assign(bar, {
            top: insets.top + "px",
            bottom: insets.bottom + "px",
          }),
      });
    const native = run(nativeStickyLayout, false);
    document.__vrtCaptureOffset = { x: 0, y: 7 };
    if (stretchFirst) viewportHeight = heights.shift();

    for (const height of heights) {
      const items = run(layoutHeights, native);
      viewportHeight = height;
      run(nativeStickyLayout, native);
      run(retainLayoutHeights, { items, onlyNativeFixed: true });
      run(nativeStickyLayout, native);
      assert.equal(rect().height, 900, "height at " + height);
      assert.equal(rect().top, 7, "top at " + height);
    }
    assert.doesNotThrow(() => inspect(native));
  }

  test("a full-viewport fixed layer keeps its native height across two resizes with a capture offset", () => {
    verifyResizes([1110, 1117], false);
  });

  test("a full-viewport fixed layer already stretched by an earlier resize still returns to its native height", () => {
    verifyResizes([1110, 1117], true);
  });

  test("a rejected overlap reports native and observed rectangles and the capture offset", () => {
    const { bar, inspect } = fixture("sticky", 111);
    const registry = new WeakMap([
      [bar, { sticky: true, x: 0, y: 110, width: 1920, height: 50 }],
    ]);
    assert.throws(
      () => inspect(registry),
      /native=0,110,1920,50 observed=0,111,1920,50 offset=0,0/,
    );
    assert.throws(
      () => inspect(new WeakMap()),
      /native=missing observed=0,111,1920,50 offset=0,0/,
    );
  });

  test("a bar flush with either vertical image edge passes", () => {
    for (const top of [0, 1360])
      assert.doesNotThrow(fixture("fixed", top).inspect);
  });

  test("own descendants and a common ancestor do not count as obscured content", () => {
    const { bar, card, inspect } = fixture();
    card.parentElement = bar;
    assert.doesNotThrow(inspect);
  });

  test("a bar behind the only overlapping card passes", () => {
    const { stack, inspect } = fixture();
    stack.unshift(stack.splice(1, 1)[0]);
    assert.doesNotThrow(inspect);
  });

  test("a fixed descendant covering text painted directly by its ancestor rejects capture", () => {
    const { body, card, stack, inspect } = fixture();
    stack.splice(stack.indexOf(card), 1);
    const text = {
      nodeType: 3,
      textContent: "Content",
      rects: [{ left: 10, top: 856, right: 50, bottom: 880 }],
    };
    body.childNodes.push(text);
    assert.throws(inspect, /interior overlap/i);
    text.rects[0].top = 920;
    text.rects[0].bottom = 944;
    assert.doesNotThrow(inspect);
  });

  test("cards laid out in flow inside an absolute shell are still checked", () => {
    const { body, inspect } = fixture();
    body.position = "absolute";
    assert.throws(inspect, /interior overlap/i);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const { assertNoInteriorOverlap } = await import("./fixed-overlap.mjs");
  const { inlineStyleElement } = await import("../shared/style-helpers.mjs");
  const { nativeStickyLayout } = await import("./capture-page.mjs");

  const region = { x: 0, y: 0, width: 968, height: 1414 };

  function box(localName, position, left, top, right, bottom, parentElement) {
    const rect = {
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
    };
    return {
      localName,
      position,
      parentElement,
      rect,
      pointerEvents: "auto",
      childNodes: [],
      getBoundingClientRect: () => rect,
      checkVisibility: () => true,
      contains(node) {
        for (; node; node = node.parentElement) if (node === this) return true;
        return false;
      },
    };
  }

  /**
   * A full-width sticky footer over a content card. The footer paints at `stuckTop` while its
   * inset applies and at `flowTop` once the guard sets `inset: auto`.
   */
  function page({ stuckTop, flowTop, position = "sticky", style = true }) {
    const body = box("body", "static", 0, 0, 968, 1414);
    const card = box("article", "relative", 17, 50, 192, 1414, body);
    const footer = Object.assign(
      box("footer", position, 0, stuckTop, 968, stuckTop + 50, body),
      style ? inlineStyleElement("bottom: 0px;") : {},
    );
    if (style) {
      footer.getBoundingClientRect = () => {
        const top =
          footer.style.getPropertyValue("top") === "auto" ? flowTop : stuckTop;
        return {
          left: 0,
          right: 968,
          top,
          bottom: top + 50,
          width: 968,
          height: 50,
          x: 0,
          y: top,
        };
      };
    }
    const stack = [footer, card, body];
    const document = {
      querySelectorAll: () => stack,
      createRange: () => ({
        selectNodeContents() {},
        getClientRects: () => [],
      }),
      elementsFromPoint: (x, y) =>
        stack.filter((node) => {
          const rect = node.getBoundingClientRect();
          return (
            x >= rect.left && y >= rect.top && x < rect.right && y < rect.bottom
          );
        }),
    };
    return {
      footer,
      inspect: (nativeSticky) =>
        runInNewContext("(" + assertNoInteriorOverlap + ")(region)", {
          region: { ...region, nativeSticky },
          document,
          getComputedStyle: (node) => node,
        }),
    };
  }

  test("a sticky footer that sits at its flow position after the page was extended is ordinary content", () => {
    const { footer, inspect } = page({ stuckTop: 1236, flowTop: 1236 });
    const native = new WeakMap([
      [
        footer,
        { sticky: true, pinned: true, x: 0, y: 850, width: 968, height: 50 },
      ],
    ]);
    assert.equal(inspect(native)?.length ?? 0, 0);
    assert.equal(inspect(undefined)?.length ?? 0, 0);
  });

  test("a sticky footer that is still held away from its flow position keeps rejecting the capture", () => {
    const { footer, inspect } = page({ stuckTop: 1021, flowTop: 1236 });
    assert.throws(
      () => inspect(undefined),
      /Interior overlap: sticky footer over/,
    );
    const native = new WeakMap([
      [
        footer,
        { sticky: true, pinned: false, x: 0, y: 1020, width: 968, height: 50 },
      ],
    ]);
    assert.throws(() => inspect(native), /Interior overlap/);
  });

  test("a sticky footer held at its native position still yields an underlay witness", () => {
    const { footer, inspect } = page({ stuckTop: 1021, flowTop: 1236 });
    const native = new WeakMap([
      [
        footer,
        { sticky: true, pinned: true, x: 0, y: 1021, width: 968, height: 50 },
      ],
    ]);
    assert.deepEqual(
      JSON.parse(JSON.stringify(inspect(native).map(({ clip }) => clip))),
      [{ x: 0, y: 1021, width: 968, height: 50 }],
    );
  });

  test("probing the flow position leaves the inline style as the page wrote it", () => {
    const { footer, inspect } = page({ stuckTop: 1236, flowTop: 1236 });
    inspect(undefined);
    assert.equal(footer.getAttribute("style"), "bottom: 0px;");
    assert.equal(footer.style.getPropertyValue("bottom"), "0px");
    assert.equal(footer.hasStyleRule("top"), false);
    const ordered = "top: 5px; inset-block-start: 20px;";
    footer.setAttribute("style", ordered);
    inspect(undefined);
    assert.equal(footer.getAttribute("style"), ordered);
  });

  function dialogPage({ topLayer, dialogTop }) {
    const body = box("body", "static", 0, 0, 1920, 907);
    const content = box("div", "relative", 600, 107, 1300, 907, body);
    const dialog = Object.assign(
      box("dialog", "fixed", 699, dialogTop, 1221, dialogTop + 160, body),
      {
        matches: (selector) => topLayer && selector.includes(":modal"),
      },
    );
    const stack = [dialog, content, body];
    const document = {
      __vrtCaptureOffset: { x: 0, y: 7 },
      querySelectorAll: () => stack,
      createRange: () => ({
        selectNodeContents() {},
        getClientRects: () => [],
      }),
      elementsFromPoint: (x, y) =>
        stack.filter(
          ({ rect }) =>
            x >= rect.left &&
            y >= rect.top &&
            x < rect.right &&
            y < rect.bottom,
        ),
    };
    const native = new WeakMap([
      [dialog, { fixed: true, x: 699, y: 100, width: 522, height: 160 }],
    ]);
    return () =>
      runInNewContext("(" + assertNoInteriorOverlap + ")(region)", {
        region: { x: 0, y: 0, width: 1920, height: 907, nativeSticky: native },
        document,
        getComputedStyle: (node) => node,
      });
  }

  test("a modal dialog in the top layer ignores the html capture translation", () => {
    const inspect = dialogPage({ topLayer: true, dialogTop: 100 });
    assert.deepEqual(
      JSON.parse(JSON.stringify(inspect().map(({ clip }) => clip))),
      [{ x: 699, y: 100, width: 522, height: 160 }],
    );
  });

  test("a fixed element outside the top layer still moves with the html capture translation", () => {
    assert.throws(
      dialogPage({ topLayer: false, dialogTop: 100 }),
      /Interior overlap: fixed dialog/,
    );
    assert.equal(dialogPage({ topLayer: false, dialogTop: 107 })().length, 1);
  });

  test("a top-layer dialog displaced from its native rectangle still rejects the capture", () => {
    assert.throws(
      dialogPage({ topLayer: true, dialogTop: 107 }),
      /Interior overlap: fixed dialog/,
    );
  });

  test("the fixed-element correction leaves a top-layer dialog at its native viewport position", () => {
    for (const [topLayer, expected] of [
      [true, []],
      [false, [["top", "7px"]]],
    ]) {
      const dialog = {
        matches: () => topLayer,
        checkVisibility: () => true,
        computedStyleMap: () => new Map([["top", { value: 0 }]]),
        getBoundingClientRect: () => ({
          top: 100,
          left: 699,
          right: 1221,
          bottom: 260,
          width: 522,
          height: 160,
        }),
      };
      const changes = [];
      const document = {
        querySelectorAll: () => [dialog],
        __vrtCaptureOffset: undefined,
        __vrtRewrites: {
          set: (_node, property, value) => changes.push([property, value]),
        },
      };
      const prepare = (original) =>
        runInNewContext("(" + nativeStickyLayout + ")(original)", {
          document,
          innerWidth: 1920,
          innerHeight: 900,
          getComputedStyle: () => ({
            position: "fixed",
            top: "0px",
            bottom: "auto",
          }),
          original,
        });
      const original = prepare();
      document.__vrtCaptureOffset = { x: 0, y: 7 };
      prepare(original);
      assert.deepEqual(
        JSON.parse(JSON.stringify(changes)),
        expected,
        "topLayer=" + topLayer,
      );
    }
  });

  test("an element that cannot be probed stays an overlay, and fixed overlays are never flow", () => {
    assert.throws(
      () =>
        page({ stuckTop: 1236, flowTop: 1236, style: false }).inspect(
          undefined,
        ),
      /Interior overlap/,
    );
    assert.throws(
      () =>
        page({ stuckTop: 1236, flowTop: 1236, position: "fixed" }).inspect(
          undefined,
        ),
      /Interior overlap/,
    );
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const { nativeStickyLayout } = await import("./capture-page.mjs");
  const { inlineStyleElement } = await import("../shared/style-helpers.mjs");

  function probe(element, flowTop) {
    const stickyTop = () =>
      element.style.getPropertyValue("top") === "auto" ? flowTop : 0;
    element.position = "sticky";
    element.getBoundingClientRect = () => ({
      x: 0,
      y: 100 + stickyTop(),
      width: 1920,
      height: 50,
    });
    return runInNewContext("(" + nativeStickyLayout + ")(undefined)", {
      document: { querySelectorAll: () => [element] },
      getComputedStyle: (node) => node,
    });
  }

  const shapes = {
    "a sticky header with no inline style": null,
    "a sticky header whose inline height the capture already rewrote":
      "height: 900px !important;",
    "a sticky header with its own inline top": "top: 4.5px;",
    "a sticky header with a logical override": "top: 5px; inset-block-start: 20px;",
    "a sticky header with an important inline bottom":
      "bottom: 12px !important; z-index: 3;",
  };

  for (const [name, css] of Object.entries(shapes)) {
    test(
      name + " keeps exactly its inline style through the flow probe",
      () => {
        const element = inlineStyleElement(css);
        const longhands = ["inset", "top", "right", "bottom", "left"];
        const read = () =>
          longhands.map((property) => [
            property,
            element.style.getPropertyValue(property),
            element.style.getPropertyPriority(property),
          ]);
        const before = read();
        const states = probe(element, 50);
        assert.deepEqual(read(), before);
        assert.equal(
          element.style.length,
          css === null ? 0 : css.split(";").filter(Boolean).length,
        );
        assert.equal(states.get(element).pinned, true);
        assert.equal(element.getAttribute("style"), css);
      },
    );
  }

  test("a probe that cannot undo its inset still rejects the capture", () => {
    const element = inlineStyleElement("height: 900px !important;");
    Object.defineProperty(element.style, "cssText", { set() {} });
    element.localName = "header";
    assert.throws(
      () => probe(element, 50),
      /Sticky flow probe left an inline rewrite/,
    );
  });

  test("a page that reapplies its own inset while the probe restores still rejects the capture", () => {
    const element = inlineStyleElement("top: 4.5px;");
    Object.defineProperty(element.style, "cssText", {
      set(value) {
        element.setAttribute("style", value);
        element.style.setProperty("top", "0px");
      },
    });
    assert.throws(
      () => probe(element, 50),
      /Sticky flow probe left an inline rewrite/,
    );
  });
}
